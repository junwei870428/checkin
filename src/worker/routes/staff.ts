import { Hono, type Context } from 'hono';
import { eventPhase, STAFF_GRACE_MS } from '../../shared/event';
import { parseHolder, STAFF_BATCH_MAX, type StaffAccount, type StaffAction, type StaffSecret } from '../../shared/events-admin';
import { loadEventFor, type EventRecord } from '../access';
import { audit, employeeLabel, eventLabel } from '../audit';
import { requireAuth, requireUser } from '../auth';
import { genPin, hashSecret, newId, newSalt } from '../crypto';
import { apiError, type AppEnv } from '../env';

interface StaffRow {
  id: string;
  account: string;
  holder: string;
  emp_no: string | null;
  disabled: number;
  lock_until: number;
  last_seen_at: number | null;
  last_seen_pending: number;
  last_seen_station_id: string | null;
  last_seen_station: string | null;
}

const STAFF_COLUMNS = `id, account, holder, emp_no, disabled, lock_until, last_seen_at, last_seen_pending, last_seen_station_id,
  (SELECT st.name FROM stations st WHERE st.id = last_seen_station_id) AS last_seen_station`;

const toStaffAccount = (r: StaffRow): StaffAccount => ({
  id: r.id, account: r.account, holder: r.holder, empNo: r.emp_no, disabled: r.disabled === 1, lockUntil: r.lock_until,
  lastSeen: r.last_seen_at === null ? null : { agoMs: Date.now() - r.last_seen_at, station: r.last_seen_station ?? (r.last_seen_station_id && '關卡已刪除'), pending: r.last_seen_pending },
});

interface Holder {
  holder: string;
  empNo: string | null;
}

const holderLabel = (h: Holder) => (h.empNo ? employeeLabel({ name: h.holder, empNo: h.empNo }) : h.holder || '（未填）');

async function resolveHolders(db: D1Database, raw: unknown[]): Promise<Holder[] | { index: number; error: string }> {
  const lines = raw.map(v => (typeof v === 'string' ? v.trim() : ''));
  const { results } = await db.prepare('SELECT emp_no, name FROM employees WHERE active = 1 AND emp_no IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(lines)).all<{ emp_no: string; name: string }>();
  const names = new Map(results.map(e => [e.emp_no, e.name]));
  const out: Holder[] = [];
  for (const [i, v] of raw.entries()) {
    const name = names.get(lines[i]);
    if (name !== undefined) {
      out.push({ holder: name, empNo: lines[i] });
      continue;
    }
    const h = parseHolder(v);
    if (typeof h !== 'string') return { index: i, error: h.error };
    out.push({ holder: h, empNo: null });
  }
  return out;
}

export const staffAccountName = (code: string, n: number) => `${code}-${String(n).padStart(2, '0')}`;

function maxSerial(code: string, accounts: string[]): number {
  let max = 0;
  for (const a of accounts) {
    const n = Number(a.slice(code.length + 1));
    if (a.startsWith(`${code}-`) && Number.isInteger(n) && n > max) max = n;
  }
  return max;
}

async function loadStaffFor(
  c: Context<AppEnv>,
  id: string,
): Promise<{ ok: true; staff: StaffRow; event: EventRecord } | { ok: false; response: Response }> {
  const staff = await c.env.DB.prepare(`SELECT ${STAFF_COLUMNS}, event_id FROM staff_accounts WHERE id = ?`)
    .bind(id).first<StaffRow & { event_id: string }>();
  const r = staff ? await loadEventFor(c, staff.event_id) : null;
  if (!staff || !r?.ok) return { ok: false, response: apiError(c, 404, 'not_found', '找不到這個報到帳號') };
  return { ok: true, staff, event: r.event };
}

const ENDED_MESSAGE = '活動已結束，不能再產生帳號';

const ACTION_SQL: Record<StaffAction, string> = {
  disable: 'disabled = 1, session_ver = session_ver + 1',
  enable: 'disabled = 0',
  unlock: 'fails = 0, lock_until = 0',
};

export const staffRoutes = new Hono<AppEnv>()
  .get('/events/:id/staff', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const { results } = await c.env.DB.prepare(
      `SELECT ${STAFF_COLUMNS} FROM staff_accounts WHERE event_id = ? ORDER BY length(account), account`,
    ).bind(r.event.id).all<StaffRow>();
    return c.json(results.map(toStaffAccount));
  })

  .post('/events/:id/staff', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const ev = r.event;
    const raw = (await c.req.json().catch(() => null))?.holders;
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > STAFF_BATCH_MAX) {
      return apiError(c, 400, 'bad_request', `一次可產生 1 到 ${STAFF_BATCH_MAX} 組帳號，每組都要填使用人姓名`);
    }
    const db = c.env.DB;
    const holders = await resolveHolders(db, raw);
    if (!Array.isArray(holders)) return apiError(c, 400, 'bad_request', `第 ${holders.index + 1} 組：${holders.error}`);
    const count = holders.length;
    const now = Date.now();
    if (eventPhase(ev, now) === 'ended') return apiError(c, 400, 'ended', ENDED_MESSAGE);
    const { results } = await db.prepare('SELECT account, emp_no FROM staff_accounts WHERE event_id = ?').bind(ev.id).all<{ account: string; emp_no: string | null }>();
    const taken = new Map<string, string>(results.flatMap(x => (x.emp_no ? [[x.emp_no, `已經是 ${x.account} 的使用人`]] : [])));
    for (const [i, h] of holders.entries()) {
      if (!h.empNo) continue;
      const clash = taken.get(h.empNo);
      if (clash) return apiError(c, 400, 'duplicate_emp_no', `第 ${i + 1} 組：${holderLabel(h)}${clash}`);
      taken.set(h.empNo, `和第 ${i + 1} 組重複`);
    }
    const first = maxSerial(ev.code, results.map(x => x.account)) + 1;
    const batch: StaffSecret[] = [];
    const rows: Array<{ id: string; account: string; holder: string; empNo: string | null; salt: string; hash: string }> = [];
    for (let i = 0; i < count; i++) {
      const s: StaffSecret = { id: newId(), account: staffAccountName(ev.code, first + i), holder: holders[i].holder, pin: genPin() };
      const salt = newSalt();
      batch.push(s);
      rows.push({ id: s.id, account: s.account, holder: s.holder, empNo: holders[i].empNo, salt, hash: await hashSecret(c.env.PEPPER, salt, s.pin) });
    }
    await db.prepare(
      `INSERT INTO staff_accounts (id, event_id, account, holder, emp_no, pin_salt, pin_hash, created_at)
       SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.account'), json_extract(value, '$.holder'), json_extract(value, '$.empNo'),
              json_extract(value, '$.salt'), json_extract(value, '$.hash'), ?
         FROM json_each(?)`,
    ).bind(ev.id, now, JSON.stringify(rows)).run();
    await audit(c, 'staff_create', `${eventLabel(ev)}：${count} 組`, ev.id);
    return c.json(batch, 201);
  })

  .post('/staff/:id/reset-pin', requireAuth, requireUser(), async c => {
    const r = await loadStaffFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    if (Date.now() >= r.event.endAt + STAFF_GRACE_MS) return apiError(c, 400, 'ended', '報到帳號已失效，不能再重設 PIN 碼');
    const pin = genPin();
    const salt = newSalt();
    await c.env.DB.prepare(
      'UPDATE staff_accounts SET pin_salt = ?, pin_hash = ?, session_ver = session_ver + 1, fails = 0, lock_until = 0 WHERE id = ?',
    ).bind(salt, await hashSecret(c.env.PEPPER, salt, pin), r.staff.id).run();
    await audit(c, 'staff_reset_pin', r.staff.account, r.event.id);
    const out: StaffSecret = { id: r.staff.id, account: r.staff.account, holder: r.staff.holder, pin };
    return c.json(out);
  })

  .patch('/staff/:id', requireAuth, requireUser(), async c => {
    const r = await loadStaffFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const b = await c.req.json().catch(() => null);
    if (b && typeof b === 'object' && 'holder' in b) {
      const resolved = await resolveHolders(c.env.DB, [b.holder]);
      if (!Array.isArray(resolved)) return apiError(c, 400, 'bad_request', resolved.error);
      const [h] = resolved;
      const prev: Holder = { holder: r.staff.holder, empNo: r.staff.emp_no };
      if (h.empNo) {
        const other = await c.env.DB.prepare('SELECT account FROM staff_accounts WHERE event_id = ? AND emp_no = ? AND id <> ?')
          .bind(r.event.id, h.empNo, r.staff.id).first<string>('account');
        if (other) return apiError(c, 400, 'duplicate_emp_no', `${holderLabel(h)}已經是 ${other} 的使用人`);
      }
      const row = await c.env.DB.prepare(`UPDATE staff_accounts SET holder = ?, emp_no = ? WHERE id = ? RETURNING ${STAFF_COLUMNS}`)
        .bind(h.holder, h.empNo, r.staff.id).first<StaffRow>();
      if (holderLabel(h) !== holderLabel(prev)) await audit(c, 'staff_rename', `${r.staff.account}：${holderLabel(prev)} → ${holderLabel(h)}`, r.event.id);
      return c.json(toStaffAccount(row!));
    }
    const action = b?.action;
    if (!Object.hasOwn(ACTION_SQL, action)) return apiError(c, 400, 'bad_request', '操作必須是 disable、enable 或 unlock');
    const row = await c.env.DB.prepare(`UPDATE staff_accounts SET ${ACTION_SQL[action as StaffAction]} WHERE id = ? RETURNING ${STAFF_COLUMNS}`)
      .bind(r.staff.id).first<StaffRow>();
    await audit(c, `staff_${action as StaffAction}` as const, r.staff.account, r.event.id);
    return c.json(toStaffAccount(row!));
  });
