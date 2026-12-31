import { Hono, type Context } from 'hono';
import { EMP_MAX_LEN, type EmployeeData } from '../../shared/employees';
import { canExtend, deleteAt, eventPhase, STAFF_GRACE_HOURS, type EventDetail, type GiftMode, type Scope, type StationKind } from '../../shared/event';
import { giftModeColumns, giftModeSql } from '../scan';
import {
  CODE_RE, END_IN_PAST, EXTEND_IN_PAST, GIFT_QUANTITY_MAX, MAX_MEMBERS, MAX_STATIONS, NAME_MAX, STATION_NAME_MAX,
  type CreateEventBody, type EventListItem, type MembersResult, type PromoteResult, type ScopeGroup, type ScopeOptions, type StationInput, type UpdateEventBody, type MembersPreview,
} from '../../shared/events-admin';
import { EVENT_COLUMNS, loadEventFor, toEventRecord, type EventRecord, type EventRow } from '../access';
import { audit, employeeLabel, eventLabel, userLabel } from '../audit';
import { requireAuth, requireUser } from '../auth';
import { notifyBoard } from '../boardHub';
import { boardRevStmt, recalcStatements } from '../counts';
import { newId } from '../crypto';
import { apiError, type AppEnv } from '../env';
import { adhocOnlySql, expectedSql, scopeSql, serializeScope } from '../scope';

interface StationRow {
  id: string;
  name: string;
  kind: StationKind;
  require_checkin: number;
  gift_mode: GiftMode;
  gift_quantity: number | null;
  prize_count: number;
  sort_order: number;
  passed_count: number;
}

const LIST_COLUMNS = `${EVENT_COLUMNS}, (SELECT u.name FROM users u WHERE u.id = events.owner_id) AS owner_name`;

type ListRow = EventRow & { owner_name: string };

const DEFAULT_STATIONS = [
  { name: '入場報到', kind: 'checkin', requireCheckin: 0, giftMode: 'souvenir' },
  { name: '領取禮品', kind: 'gift', requireCheckin: 1, giftMode: 'souvenir' },
] as const;
const LOTTERY_STATIONS = [{ name: '摸彩領獎', kind: 'gift', requireCheckin: 0, giftMode: 'prize' }] as const;

const bad = (c: Context, message: string) => apiError(c, 400, 'bad_request', message);
const stale = (c: Context) => apiError(c, 409, 'stale', '活動設定已被其他人或其他裝置修改，請重新整理後再改');
const isStale = (e: unknown) => String((e as Error).message).includes('NOT NULL constraint failed: events.version');
const readJson = (c: Context): Promise<any> => c.req.json().catch(() => null);

const taipeiParts = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** 自己組字串：Intl 整串輸出的空白會隨執行環境的版本不同 */
function taipeiDT(t: number): string {
  const p = Object.fromEntries(taipeiParts.formatToParts(t).map(x => [x.type, x.value]));
  return `${p.month}/${p.day} ${p.hour}:${p.minute}`;
}

async function batchAtVersion(db: D1Database, ev: EventRecord, stmts: D1PreparedStatement[]): Promise<D1Result[] | null> {
  try {
    const [, ...rest] = await db.batch([
      db.prepare('UPDATE events SET version = CASE WHEN version = ? THEN version + 1 END WHERE id = ?').bind(ev.version, ev.id),
      ...stmts,
    ]);
    return rest;
  } catch (e) {
    if (isStale(e)) return null;
    throw e;
  }
}

const listActiveStmt = (db: D1Database, eventId: string) =>
  db.prepare('SELECT COUNT(*) AS n FROM event_members m JOIN employees e ON e.emp_no = m.emp_no WHERE m.event_id = ? AND e.active = 1').bind(eventId);

const rehearsalScansStmt = (db: D1Database, eventId: string) =>
  db.prepare('SELECT COUNT(*) AS n FROM scans WHERE event_id = ? AND rehearsal = 1 AND voided_at IS NULL').bind(eventId);

function text(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s && s.length <= max ? s : null;
}

const isTime = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

function parseTimes(b: any): { startAt: number; endAt: number } | string {
  if (!isTime(b?.startAt) || !isTime(b?.endAt)) return '請輸入開始與結束時間';
  if (b.endAt <= b.startAt) return '結束時間必須晚於開始時間';
  return { startAt: b.startAt, endAt: b.endAt };
}

function parseCreate(b: any, now: number): CreateEventBody | string {
  const name = text(b?.name, NAME_MAX);
  if (!name) return `請輸入活動名稱（${NAME_MAX} 字以內）`;
  const code = typeof b?.code === 'string' ? b.code.trim().toUpperCase() : '';
  if (!CODE_RE.test(code)) return '帳號代碼必須是 2 到 8 碼英文字母或數字';
  const t = parseTimes(b);
  if (typeof t === 'string') return t;
  if (t.endAt <= now) return '結束時間必須晚於現在';
  return { name, code, ...t, lottery: b.lottery === true };
}

function uniqStrings(v: unknown, max: number): string[] | null {
  if (!Array.isArray(v) || v.length > max) return null;
  const out = new Set<string>();
  for (const x of v) {
    const s = text(x, 100);
    if (!s) return null;
    out.add(s);
  }
  return [...out];
}

function parseScopeInput(v: any): Scope | string {
  switch (v?.type) {
    case 'all':
      return { type: 'all' };
    case 'list':
      return { type: 'list' };
    case 'plants': {
      const plants = uniqStrings(v.plants, 500);
      if (!plants) return '廠別格式錯誤';
      if (!plants.length) return '請至少選擇一個廠別';
      return { type: 'plants', plants };
    }
    case 'depts': {
      if (!Array.isArray(v.depts) || v.depts.length > 2000) return '部門格式錯誤';
      const seen = new Map<string, [string, string]>();
      for (const p of v.depts) {
        const plant = Array.isArray(p) && p.length === 2 ? text(p[0], 100) : null;
        const dept = plant ? text(p[1], 100) : null;
        if (!plant || !dept) return '部門格式錯誤';
        seen.set(JSON.stringify([plant, dept]), [plant, dept]);
      }
      if (!seen.size) return '請至少選擇一個部門';
      return { type: 'depts', depts: [...seen.values()] };
    }
  }
  return '參加範圍格式錯誤';
}

function parseUpdate(b: any): UpdateEventBody | string {
  const name = text(b?.name, NAME_MAX);
  if (!name) return `請輸入活動名稱（${NAME_MAX} 字以內）`;
  const t = parseTimes(b);
  if (typeof t === 'string') return t;
  const scope = parseScopeInput(b?.scope);
  if (typeof scope === 'string') return scope;
  if (!Array.isArray(b?.stations) || b.stations.length > MAX_STATIONS) return `關卡最多 ${MAX_STATIONS} 個`;
  const stations: StationInput[] = [];
  for (const s of b.stations) {
    const sname = text(s?.name, STATION_NAME_MAX);
    if (!sname) return `請輸入關卡名稱（${STATION_NAME_MAX} 字以內）`;
    if (s.id !== undefined && typeof s.id !== 'string') return '關卡格式錯誤';
    const { giftMode, giftQuantity: q } = s;
    if (giftMode !== undefined && giftMode !== 'souvenir' && giftMode !== 'prize' && giftMode !== 'draw') return '禮品類型格式錯誤';
    if (q !== undefined && q !== null && (!Number.isSafeInteger(q) || q < 1 || q > GIFT_QUANTITY_MAX)) {
      return `「${sname}」的數量要填 1 到 ${GIFT_QUANTITY_MAX} 的整數，不限數量請留空`;
    }
    stations.push({ id: s.id, name: sname, requireCheckin: s.requireCheckin === true, giftMode, giftQuantity: q });
  }
  return { name, ...t, scope, stations, version: b.version };
}

function parseEmpNos(v: unknown): string[] | string {
  if (!Array.isArray(v) || v.length > MAX_MEMBERS * 2) return `名單最多 ${MAX_MEMBERS} 人`;
  const out = new Set<string>();
  for (const x of v) {
    if (typeof x !== 'string' || x.trim().length > 64) return '工號格式錯誤';
    if (x.trim()) out.add(x.trim());
  }
  if (out.size > MAX_MEMBERS) return `名單最多 ${MAX_MEMBERS} 人`;
  return [...out];
}

const MEMBERS_IN_ORDER = '(SELECT emp_no FROM event_members WHERE event_id = ? ORDER BY emp_no)';

async function previewMembers(db: D1Database, eventId: string, empNos: string[]): Promise<MembersPreview> {
  const list = JSON.stringify(empNos);
  const [diff, issues] = await db.batch([
    db.prepare(
      `SELECT COUNT(*) AS current, COALESCE(SUM(emp_no IN (SELECT value FROM json_each(?))), 0) AS same, json_group_array(emp_no) AS snapshot FROM ${MEMBERS_IN_ORDER}`,
    ).bind(list, eventId),
    db.prepare(
      'SELECT j.value AS emp_no, e.active FROM json_each(?) j LEFT JOIN employees e ON e.emp_no = j.value WHERE e.active IS NOT 1 ORDER BY j.value',
    ).bind(list),
  ]);
  const { current, same, snapshot } = diff.results[0] as { current: number; same: number; snapshot: string };
  const rows = issues.results as Array<{ emp_no: string; active: number | null }>;
  return {
    total: empNos.length,
    added: empNos.length - same,
    removed: current - same,
    same,
    snapshot,
    unknown: rows.filter(x => x.active === null).map(x => x.emp_no),
    inactive: rows.filter(x => x.active !== null).map(x => x.emp_no),
  };
}

interface CurrentStation {
  id: string;
  name: string;
  kind: StationKind;
  gift_mode: GiftMode;
  gift_quantity: number | null;
  used: number;
}

type GiftSettings = { giftMode: GiftMode; giftQuantity: number | null };

interface StationPlan {
  updates: Array<{ id: string; name: string; requireCheckin: boolean; sortOrder: number } & GiftSettings>;
  inserts: Array<{ name: string; requireCheckin: boolean; sortOrder: number } & GiftSettings>;
  deletes: string[];
}

function planStations(current: CurrentStation[], input: StationInput[]): StationPlan | string {
  const byId = new Map(current.map(s => [s.id, s]));
  const kept = new Set<string>();
  const plan: StationPlan = { updates: [], inserts: [], deletes: [] };
  for (const [sortOrder, s] of input.entries()) {
    if (s.id === undefined) {
      const giftMode = s.giftMode ?? 'souvenir';
      plan.inserts.push({ name: s.name, requireCheckin: s.requireCheckin, sortOrder, giftMode, giftQuantity: giftMode === 'souvenir' ? s.giftQuantity ?? null : null });
      continue;
    }
    const cur = byId.get(s.id);
    if (!cur || kept.has(s.id)) return '關卡資料已變更，請重新整理後再試';
    kept.add(s.id);
    if (cur.kind === 'checkin') {
      plan.updates.push({ id: s.id, name: s.name, requireCheckin: false, sortOrder, giftMode: 'souvenir', giftQuantity: null });
      continue;
    }
    const giftMode = s.giftMode ?? cur.gift_mode;
    if (cur.used && giftMode !== cur.gift_mode) return `「${cur.name}」已有掃描紀錄，不能變更禮品類型`;
    const giftQuantity = giftMode === 'souvenir' ? (s.giftQuantity === undefined ? cur.gift_quantity : s.giftQuantity) : null;
    plan.updates.push({ id: s.id, name: s.name, requireCheckin: s.requireCheckin, sortOrder, giftMode, giftQuantity });
  }
  for (const s of current) {
    if (kept.has(s.id)) continue;
    if (s.kind === 'checkin') return '入場報到關卡不能刪除';
    if (s.used) return `「${s.name}」已有掃描紀錄，不能刪除`;
    plan.deletes.push(s.id);
  }
  return plan;
}

async function findAddable(
  c: Context<AppEnv>,
  ev: EventRecord,
  input: unknown,
): Promise<{ ok: true; employee: EmployeeData } | { ok: false; response: Response }> {
  const fail = (response: Response) => ({ ok: false as const, response });
  const empNo = typeof input === 'string' ? input.trim() : '';
  if (!empNo || empNo.length > EMP_MAX_LEN.empNo) return fail(bad(c, '請輸入工號'));
  if (ev.scope.type === 'all') return fail(bad(c, '參加範圍是全公司在職員工，不需要臨時加入人員'));
  const s = scopeSql(ev.scope, ev.id);
  const row = await c.env.DB.prepare(
    `SELECT e.emp_no AS empNo, e.name, e.dept, e.plant, e.active, ${s.sql} AS inScope FROM employees e WHERE e.emp_no = ?`,
  ).bind(...s.binds, empNo).first<EmployeeData & { active: number; inScope: number }>();
  const a = c.get('auth');
  const who = a.t === 'u' && a.role === 'admin' ? '請先到「員工資料」' : '請先請系統管理員到「員工資料」';
  if (!row) return fail(apiError(c, 404, 'employee_not_found', `員工資料裡沒有工號 ${empNo}。${who}新增這位員工，再回來加入`));
  const employee: EmployeeData = { empNo: row.empNo, name: row.name, dept: row.dept, plant: row.plant };
  if (row.active !== 1) return fail(apiError(c, 400, 'employee_inactive', `${employeeLabel(employee)}已停用。${who}啟用這位員工，再回來加入`));
  if (row.inScope) return fail(apiError(c, 409, 'already_in_scope', `${employeeLabel(employee)}已經在這場活動的參加名單內，不需要再加入`));
  return { ok: true, employee };
}

export const eventRoutes = new Hono<AppEnv>()
  .get('/events', requireAuth, requireUser(), async c => {
    const a = c.get('auth');
    const db = c.env.DB;
    const rows = (a.t === 'u' && a.role === 'admin'
      ? await db.prepare(`SELECT ${LIST_COLUMNS} FROM events ORDER BY start_at DESC`).all<ListRow>()
      : await db.prepare(`SELECT ${LIST_COLUMNS} FROM events WHERE owner_id = ? ORDER BY start_at DESC`).bind(a.id).all<ListRow>()
    ).results;
    if (!rows.length) return c.json([] satisfies EventListItem[]);
    const events = rows.map(toEventRecord);
    const [st, ...totals] = await db.batch([
      db.prepare(
        `SELECT event_id, id, name, kind, passed_count FROM stations
          WHERE event_id IN (SELECT value FROM json_each(?)) ORDER BY sort_order, rowid`,
      ).bind(JSON.stringify(events.map(e => e.id))),
      ...events.map(e => {
        const s = expectedSql(e.scope, e.id);
        return db.prepare(`SELECT COUNT(*) AS n FROM employees e WHERE ${s.sql}`).bind(...s.binds);
      }),
    ]);
    const stations = st.results as Array<{ event_id: string; id: string; name: string; kind: StationKind; passed_count: number }>;
    const list: EventListItem[] = events.map((e, i) => ({
      id: e.id,
      name: e.name,
      code: e.code,
      ownerId: e.ownerId,
      ownerName: rows[i].owner_name,
      startAt: e.startAt,
      endAt: e.endAt,
      rehearsal: e.rehearsal,
      deleteAt: deleteAt(e),
      total: (totals[i].results[0] as { n: number }).n,
      stations: stations.filter(s => s.event_id === e.id).map(s => ({ id: s.id, name: s.name, kind: s.kind, passedCount: s.passed_count })),
    }));
    return c.json(list);
  })

  .post('/events', requireAuth, requireUser(), async c => {
    const now = Date.now();
    const b = parseCreate(await readJson(c), now);
    if (typeof b === 'string') return bad(c, b);
    const db = c.env.DB;
    const id = newId();
    const codeTaken = () => apiError(c, 400, 'code_taken', `帳號代碼 ${b.code} 已被其他活動使用，請換一個`);
    if (await db.prepare('SELECT 1 FROM events WHERE code = ?').bind(b.code).first()) return codeTaken();
    try {
      await db.batch([
        db.prepare(
          `INSERT INTO events (id, name, code, owner_id, start_at, end_at, rehearsal, scope_type, scope_values, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, 'all', '[]', ?)`,
        ).bind(id, b.name, b.code, c.get('auth').id, b.startAt, b.endAt, now),
        ...(b.lottery ? LOTTERY_STATIONS : DEFAULT_STATIONS).map((s, i) =>
          db.prepare('INSERT INTO stations (id, event_id, name, kind, require_checkin, sort_order, gift_mode) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .bind(newId(), id, s.name, s.kind, s.requireCheckin, i, s.giftMode),
        ),
      ]);
    } catch (e) {
      if (String((e as Error).message).includes('UNIQUE constraint failed: events.code')) return codeTaken();
      throw e;
    }
    await audit(c, 'event_create', eventLabel(b), id);
    return c.json({ id }, 201);
  })

  .get('/events/:id', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const ev = r.event;
    const sc = scopeSql(ev.scope, ev.id);
    const ad = adhocOnlySql(ev.scope, ev.id);
    const [st, mc, ac, rs, ow] = await c.env.DB.batch([
      c.env.DB.prepare(
        `SELECT s.id, s.name, s.kind, s.require_checkin, ${giftModeSql('s')} AS gift_mode, s.gift_quantity, s.sort_order, s.passed_count,
                (SELECT COUNT(*) FROM prizes p WHERE p.station_id = s.id) AS prize_count
           FROM stations s WHERE s.event_id = ? ORDER BY s.sort_order, s.rowid`,
      ).bind(ev.id),
      c.env.DB.prepare('SELECT COUNT(*) AS n FROM event_members WHERE event_id = ?').bind(ev.id),
      c.env.DB.prepare(`SELECT COUNT(*) AS n FROM employees e WHERE ${sc.sql} AND ${ad.sql}`).bind(...sc.binds, ...ad.binds),
      rehearsalScansStmt(c.env.DB, ev.id),
      c.env.DB.prepare('SELECT name FROM users WHERE id = ?').bind(ev.ownerId),
    ]);
    const detail: EventDetail = {
      ...ev,
      ownerName: (ow.results[0] as { name: string }).name,
      memberCount: (mc.results[0] as { n: number }).n,
      adhocCount: (ac.results[0] as { n: number }).n,
      stations: (st.results as StationRow[]).map(s => ({
        id: s.id,
        name: s.name,
        kind: s.kind,
        requireCheckin: s.require_checkin === 1,
        giftMode: s.gift_mode,
        giftQuantity: s.gift_quantity,
        prizeCount: s.prize_count,
        sortOrder: s.sort_order,
        passedCount: s.passed_count,
      })),
      deleteAt: deleteAt(ev),
      rehearsalScans: (rs.results[0] as { n: number }).n,
    };
    return c.json(detail);
  })

  .put('/events/:id', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const ev = r.event;
    const u = parseUpdate(await readJson(c));
    if (typeof u === 'string') return bad(c, u);
    if (u.version !== ev.version) return stale(c);
    const now = Date.now();
    const ended = eventPhase(ev, now) === 'ended';
    const extended = ended && u.endAt !== ev.endAt;
    if (ended && !canExtend(ev, now) && (extended || u.startAt !== ev.startAt)) {
      return bad(c, `活動已結束超過 ${STAFF_GRACE_HOURS} 小時，開始與結束時間不能再修改`);
    }
    if (ended && u.startAt !== ev.startAt) return bad(c, '活動已結束，開始時間不能再修改');
    if ((extended || !ended) && u.endAt <= now) return bad(c, ended ? EXTEND_IN_PAST : END_IN_PAST);
    const db = c.env.DB;
    const { results: current } = await db.prepare(
      `SELECT s.id, s.name, s.kind, ${giftModeSql('s')} AS gift_mode, s.gift_quantity, EXISTS (SELECT 1 FROM scans x WHERE x.event_id = s.event_id AND x.station_id = s.id) AS used
         FROM stations s WHERE s.event_id = ?`,
    ).bind(ev.id).all<CurrentStation>();
    const plan = planStations(current, u.stations);
    if (typeof plan === 'string') return bad(c, plan);

    const next = serializeScope(u.scope);
    const prev = serializeScope(ev.scope);
    try {
      await db.batch([
        db.prepare(
          `UPDATE events SET name = ?, start_at = ?, end_at = ?, scope_type = ?, scope_values = ?,
                  version = CASE WHEN version = ? THEN version + 1 END
            WHERE id = ?`,
        ).bind(u.name, u.startAt, u.endAt, next.scope_type, next.scope_values, u.version, ev.id),
        ...plan.deletes.flatMap(id => [
          db.prepare('DELETE FROM prizes WHERE station_id = ? AND NOT EXISTS (SELECT 1 FROM scans WHERE event_id = ? AND station_id = ?)')
            .bind(id, ev.id, id),
          db.prepare('DELETE FROM stations WHERE id = ? AND NOT EXISTS (SELECT 1 FROM scans WHERE event_id = ? AND station_id = ?)')
            .bind(id, ev.id, id),
        ]),
        // 改成紀念品時清掉原本的獎項清單，避免得獎人被看不到的獎項佔住（已有紀錄的關卡不能改類型，所以沒有已領的獎項）
        ...plan.updates.filter(s => s.giftMode === 'souvenir').map(s => db.prepare('DELETE FROM prizes WHERE station_id = ?').bind(s.id)),
        // 改成現場抽時清掉事先指定的得獎人，得獎人改由刷卡時決定
        ...plan.updates.filter(s => s.giftMode === 'draw').map(s => db.prepare('UPDATE prizes SET winner = NULL WHERE station_id = ?').bind(s.id)),
        ...plan.updates.map(s => {
          const m = giftModeColumns(s.giftMode);
          return db.prepare('UPDATE stations SET name = ?, require_checkin = ?, sort_order = ?, gift_mode = ?, prize_draw = ?, gift_quantity = ? WHERE id = ?')
            .bind(s.name, s.requireCheckin ? 1 : 0, s.sortOrder, m.gift_mode, m.prize_draw, s.giftQuantity, s.id);
        }),
        ...plan.inserts.map(s => {
          const m = giftModeColumns(s.giftMode);
          return db.prepare(
            "INSERT INTO stations (id, event_id, name, kind, require_checkin, sort_order, gift_mode, prize_draw, gift_quantity) VALUES (?, ?, ?, 'gift', ?, ?, ?, ?, ?)",
          ).bind(newId(), ev.id, s.name, s.requireCheckin ? 1 : 0, s.sortOrder, m.gift_mode, m.prize_draw, s.giftQuantity);
        }),
        ...(next.scope_type !== prev.scope_type ? [db.prepare('DELETE FROM event_adhoc_members WHERE event_id = ?').bind(ev.id)] : []),
      ]);
    } catch (e) {
      if (isStale(e)) return stale(c);
      throw e;
    }
    const label = eventLabel({ name: u.name, code: ev.code });
    if (extended) await audit(c, 'event_extend', `${label}：結束時間從 ${taipeiDT(ev.endAt)} 延到 ${taipeiDT(u.endAt)}`, ev.id);
    else await audit(c, 'event_update', label, ev.id);
    return c.json({ ok: true });
  })

  .put('/events/:id/owner', requireAuth, requireUser(['admin']), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const ev = r.event;
    const ownerId = (await readJson(c))?.ownerId;
    if (typeof ownerId !== 'string' || !ownerId) return bad(c, '請選擇新的承辦人');
    const db = c.env.DB;
    const user = (id: string) => db.prepare('SELECT name, username, disabled FROM users WHERE id = ?').bind(id);
    const [prev, next] = (await db.batch<{ name: string; username: string; disabled: number }>([user(ev.ownerId), user(ownerId)])).map(x => x.results[0]);
    if (!next) return apiError(c, 404, 'not_found', '找不到這個帳號');
    if (next.disabled) return bad(c, `${userLabel(next)}已停用，請選擇其他人`);
    if (ownerId === ev.ownerId) return bad(c, `${userLabel(next)}已經是這場活動的承辦人`);
    // 比對原承辦人，兩位管理員同時更換時只有一位成功，操作紀錄的原承辦人才不會寫錯
    const res = await db.prepare('UPDATE events SET owner_id = ? WHERE id = ? AND owner_id = ?').bind(ownerId, ev.id, ev.ownerId).run();
    if (!res.meta.changes) return stale(c);
    await audit(c, 'event_owner_change', `${eventLabel(ev)}：${userLabel(prev)} → ${userLabel(next)}`, ev.id);
    return c.json({ ok: true });
  })

  .post('/events/:id/members/preview', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const empNos = parseEmpNos((await readJson(c))?.empNos);
    if (typeof empNos === 'string') return bad(c, empNos);
    return c.json(await previewMembers(c.env.DB, r.event.id, empNos));
  })

  .post('/events/:id/members', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const ev = r.event;
    const b = await readJson(c);
    const empNos = parseEmpNos(b?.empNos);
    if (typeof empNos === 'string') return bad(c, empNos);
    const db = c.env.DB;
    const p = await previewMembers(db, ev.id, empNos);
    // 名單已經跟檔案相同時不比對：上一次確認其實有寫入、只是回應沒送到，再按一次要算成功
    const checkSnapshot = typeof b.snapshot === 'string' && (p.added > 0 || p.removed > 0);
    try {
      await db.batch([
        // 名單跟預覽時不同，version 會變成 NULL 而讓整批失敗；相同時 version 不變
        ...(checkSnapshot ? [
          db.prepare(`UPDATE events SET version = CASE WHEN (SELECT json_group_array(emp_no) FROM ${MEMBERS_IN_ORDER}) = ? THEN version END WHERE id = ?`)
            .bind(ev.id, b.snapshot, ev.id),
        ] : []),
        db.prepare('DELETE FROM event_members WHERE event_id = ?').bind(ev.id),
        db.prepare('INSERT INTO event_members (event_id, emp_no) SELECT ?, value FROM json_each(?)').bind(ev.id, JSON.stringify(empNos)),
      ]);
    } catch (e) {
      if (isStale(e)) return apiError(c, 409, 'stale', '參加名單在預覽之後被改過，這次沒有取代。請重新選檔確認');
      throw e;
    }
    const out: MembersResult = {
      count: p.total,
      unknown: p.unknown,
      inactive: p.inactive,
      active: p.total - p.unknown.length - p.inactive.length,
    };
    await audit(c, 'event_members', `${eventLabel(ev)}：${empNos.length} 人`, ev.id);
    return c.json(out);
  })

  .get('/events/:id/members/lookup', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const f = await findAddable(c, r.event, c.req.query('empNo'));
    if (!f.ok) return f.response;
    return c.json(f.employee);
  })

  .post('/events/:id/members/add', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const ev = r.event;
    const f = await findAddable(c, ev, (await readJson(c))?.empNo);
    if (!f.ok) return f.response;
    const db = c.env.DB;
    const res = await batchAtVersion(db, ev, [
      db.prepare('INSERT INTO event_adhoc_members (event_id, emp_no) VALUES (?, ?) ON CONFLICT DO NOTHING').bind(ev.id, f.employee.empNo),
    ]);
    if (!res) return stale(c);
    await audit(c, 'event_member_add', `${eventLabel(ev)}：${employeeLabel(f.employee)}`, ev.id);
    return c.json(f.employee, 201);
  })

  .delete('/events/:id/members/:empNo', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const ev = r.event;
    const empNo = c.req.param('empNo');
    const db = c.env.DB;
    const res = await batchAtVersion(db, ev, [
      db.prepare('DELETE FROM event_adhoc_members WHERE event_id = ? AND emp_no = ?').bind(ev.id, empNo),
      db.prepare('SELECT name FROM employees WHERE emp_no = ?').bind(empNo),
    ]);
    if (!res) return stale(c);
    const [del, emp] = res;
    if (!del.meta.changes) return apiError(c, 404, 'not_found', '這位人員不是臨時加入的');
    const name = (emp.results[0] as { name: string } | undefined)?.name ?? '';
    await audit(c, 'event_member_remove', `${eventLabel(ev)}：${employeeLabel({ empNo, name })}`, ev.id);
    return c.json({ ok: true });
  })

  .post('/events/:id/rehearsal', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const on = (await readJson(c))?.on;
    if (typeof on !== 'boolean') return bad(c, '請指定開啟或關閉演練模式');
    const phase = eventPhase(r.event, Date.now());
    if (phase !== 'not_started' && phase !== 'rehearsal') {
      return bad(c, phase === 'ended' ? '活動已結束，不能切換演練模式' : '活動已開始，不能切換演練模式');
    }
    await c.env.DB.prepare('UPDATE events SET rehearsal = ? WHERE id = ?').bind(on ? 1 : 0, r.event.id).run();
    // 演練中看板只顯示演練紀錄，切換後看板要換一份
    notifyBoard(c, r.event.id);
    await audit(c, on ? 'event_rehearsal_on' : 'event_rehearsal_off', eventLabel(r.event), r.event.id);
    return c.json({ rehearsal: on });
  })

  .post('/events/:id/badge-login', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const b = await readJson(c);
    const on = b?.on;
    if (typeof on !== 'boolean') return bad(c, '請指定開放或關閉識別證登入');
    if (b.version !== r.event.version) return stale(c);
    const res = await c.env.DB.prepare('UPDATE events SET badge_login = ?, version = version + 1 WHERE id = ? AND version = ?')
      .bind(on ? 1 : 0, r.event.id, r.event.version).run();
    if (!res.meta.changes) return stale(c);
    await audit(c, on ? 'event_badge_login_on' : 'event_badge_login_off', eventLabel(r.event), r.event.id);
    return c.json({ badgeLogin: on });
  })

  .post('/events/:id/open-now', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const now = Date.now();
    const phase = eventPhase(r.event, now);
    if (phase !== 'not_started' && phase !== 'rehearsal') {
      return bad(c, phase === 'ended' ? '活動已結束，不能提早開放報到' : '活動已經開始，不需要提早開放報到');
    }
    const res = await c.env.DB.prepare(
      'UPDATE events SET start_at = ?, rehearsal = 0, version = version + 1 WHERE id = ? AND start_at > ? AND end_at > ?',
    ).bind(now, r.event.id, now, now).run();
    if (!res.meta.changes) return stale(c);
    notifyBoard(c, r.event.id);
    await audit(c, 'event_open_now', eventLabel(r.event), r.event.id);
    return c.json({ startAt: now });
  })

  .post('/events/:id/close', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const now = Date.now();
    if (eventPhase(r.event, now) === 'ended') return bad(c, '活動已經結束');
    // 還沒開始就結束時保留原訂的開始時間，按錯再延長才會回到尚未開始或演練中，不會變成正式報到
    await c.env.DB.prepare('UPDATE events SET end_at = ?, version = version + 1 WHERE id = ?').bind(now, r.event.id).run();
    await audit(c, 'event_close', eventLabel(r.event), r.event.id);
    return c.json({ endAt: now });
  })

  .post('/events/:id/extend-retention', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const ev = r.event;
    const now = Date.now();
    if (eventPhase(ev, now) !== 'ended') return bad(c, '活動還沒結束，結束後才能延長保存');
    if (ev.retentionExtended) return bad(c, '這場活動已經延長過一次，不能再延長');
    // 過了刪除時間，排程可能已經刪掉一部分紀錄，延長會留下不完整的資料
    if (now >= deleteAt(ev)) return bad(c, '已經超過刪除時間，資料正在刪除，不能再延長');
    const res = await c.env.DB.prepare('UPDATE events SET retention_extended = 1 WHERE id = ? AND retention_extended = 0').bind(ev.id).run();
    if (!res.meta.changes) return stale(c);
    await audit(c, 'event_extend_retention', eventLabel(ev), ev.id);
    return c.json({ deleteAt: deleteAt({ ...ev, retentionExtended: true }) });
  })

  .post('/events/:id/promote-rehearsal', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const ev = r.event;
    const phase = eventPhase(ev, Date.now());
    if (phase !== 'live') {
      return bad(c, phase === 'ended' ? '活動已結束，不能再把演練紀錄轉為正式' : '活動尚未開始，請先按「提早開放報到」再把演練紀錄轉為正式');
    }
    const db = c.env.DB;
    const gated = `SELECT id FROM stations WHERE event_id = ? AND kind = 'gift' AND require_checkin = 1`;
    const promote = (where: string) => db.prepare(
      `UPDATE scans SET rehearsal = 0
        WHERE event_id = ? AND rehearsal = 1 AND voided_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM scans f
             WHERE f.station_id = scans.station_id AND f.emp_no = scans.emp_no AND f.rehearsal = 0 AND f.voided_at IS NULL
          )
          AND (scans.prize_no IS NULL OR NOT EXISTS (
            SELECT 1 FROM scans f
             WHERE f.rehearsal = 0 AND f.voided_at IS NULL AND f.prize_no IS NOT NULL
               AND ((f.station_id = scans.station_id AND f.prize_no = scans.prize_no) OR (f.event_id = scans.event_id AND f.emp_no = scans.emp_no))
          ))
          AND ${where}`,
    ).bind(ev.id, ev.id);
    const res = await db.batch([
      promote(`station_id NOT IN (${gated})`),
      promote(`station_id IN (${gated})
          AND EXISTS (
            SELECT 1 FROM scans k JOIN stations ks ON ks.id = k.station_id
             WHERE k.event_id = scans.event_id AND k.emp_no = scans.emp_no AND ks.kind = 'checkin' AND k.rehearsal = 0 AND k.voided_at IS NULL
          )`),
      boardRevStmt(db, ev.id),
      ...recalcStatements(db, ev.id),
      rehearsalScansStmt(db, ev.id),
    ]);
    const out: PromoteResult = { promoted: res[0].meta.changes + res[1].meta.changes, skipped: (res.at(-1)!.results[0] as { n: number }).n };
    notifyBoard(c, ev.id);
    await audit(c, 'event_promote_rehearsal', `${eventLabel(ev)}：轉正式 ${out.promoted} 筆，略過 ${out.skipped} 筆`, ev.id);
    return c.json(out);
  })

  .post('/events/:id/clear-rehearsal', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const db = c.env.DB;
    const [del] = await db.batch([
      db.prepare('DELETE FROM scans WHERE event_id = ? AND rehearsal = 1').bind(r.event.id),
      db.prepare('UPDATE events SET rehearsal = 0, board_rev = board_rev + 1 WHERE id = ?').bind(r.event.id),
    ]);
    notifyBoard(c, r.event.id);
    await audit(c, 'event_clear_rehearsal', `${eventLabel(r.event)}：${del.meta.changes} 筆`, r.event.id);
    return c.json({ deleted: del.meta.changes });
  })

  .delete('/events/:id', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const db = c.env.DB;
    const id = r.event.id;
    await db.batch(
      ['scans', 'staff_accounts', 'event_members', 'event_adhoc_members', 'prizes', 'stations', 'board_images'].map(t => db.prepare(`DELETE FROM ${t} WHERE event_id = ?`).bind(id))
        .concat(db.prepare('DELETE FROM events WHERE id = ?').bind(id)),
    );
    await audit(c, 'event_delete', eventLabel(r.event), r.event.id);
    return c.json({ ok: true });
  })

  .get('/scope-options', requireAuth, requireUser(), async c => {
    const db = c.env.DB;
    const groups = db.prepare(
      'SELECT plant, dept, COUNT(*) AS count FROM employees WHERE active = 1 GROUP BY plant, dept ORDER BY plant, dept',
    );
    const eventId = c.req.query('eventId');
    if (!eventId) {
      const out: ScopeOptions = { groups: (await groups.all<ScopeGroup>()).results };
      return c.json(out);
    }
    const r = await loadEventFor(c, eventId);
    if (!r.ok) return r.response;
    const [g, m] = await db.batch([groups, listActiveStmt(db, r.event.id)]);
    const out: ScopeOptions = { groups: g.results as unknown as ScopeGroup[], listActive: (m.results[0] as { n: number }).n };
    return c.json(out);
  });
