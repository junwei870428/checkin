import { Hono } from 'hono';
import { parseEmpNo, PASSWORD_MAX, PASSWORD_MIN } from '../../shared/employees';
import type { BadgeLoginResponse, Me } from '../../shared/types';
import { audit, employeeLabel, eventLabel, writeAudit } from '../audit';
import { adminLogin, badgeLogin, checkCredential, clearCookie, issueCookie, markFirstLogin, requireAuth, requireUser, staffLogin, USER_SESSION_MS } from '../auth';
import { hashSecret, newSalt } from '../crypto';
import { apiError, type AppEnv } from '../env';

const LOGIN_STATUS = { invalid: 401, locked: 401, disabled: 401, ended: 401 } as const;

function str(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.length > 0 && v.length <= max ? v : null;
}

export const authRoutes = new Hono<AppEnv>()
  .post('/auth/admin-login', async c => {
    const b = await c.req.json().catch(() => null);
    const username = str(b?.username, 64);
    const password = str(b?.password, 128);
    if (!username || !password) return apiError(c, 400, 'bad_request', '請輸入帳號與密碼');
    const r = await adminLogin(c.env, username.trim(), password, Date.now());
    if (!r.ok) return apiError(c, LOGIN_STATUS[r.code], r.code, r.message);
    await writeAudit(c.env.DB, r.payload.id, 'login');
    await issueCookie(c, r.payload);
    return c.json({ ok: true });
  })
  .post('/auth/staff-login', async c => {
    const b = await c.req.json().catch(() => null);
    const account = str(b?.account, 32);
    const pin = str(b?.pin, 6);
    if (!account || !pin || !/^\d{6}$/.test(pin)) return apiError(c, 400, 'bad_request', '請輸入報到帳號與 6 位數 PIN 碼');
    const now = Date.now();
    const r = await staffLogin(c.env, account, pin, now);
    if (!r.ok) return apiError(c, LOGIN_STATUS[r.code], r.code, r.message);
    await markFirstLogin(c.env.DB, r.payload.id, now);
    await issueCookie(c, r.payload);
    return c.json({ ok: true });
  })
  .post('/auth/badge-login', async c => {
    const b = await c.req.json().catch(() => null);
    const empNo = parseEmpNo(b?.empNo);
    if (!empNo) return apiError(c, 400, 'bad_request', '請掃描識別證上的 QR code');
    const now = Date.now();
    const r = await badgeLogin(c.env, empNo, typeof b?.eventId === 'string' ? b.eventId : null, c.req.header('CF-Connecting-IP') ?? '', now);
    if (!r.ok) return apiError(c, LOGIN_STATUS[r.code], r.code, r.message);
    if ('choose' in r) return c.json<BadgeLoginResponse>({ choose: r.choose });
    const s = r.staff;
    await writeAudit(c.env.DB, s.id, 'badge_login', `${eventLabel(s)}：${s.account} ${employeeLabel({ name: s.holder, empNo })}`, s.event_id);
    await markFirstLogin(c.env.DB, s.id, now);
    await issueCookie(c, r.payload);
    return c.json<BadgeLoginResponse>({ ok: true });
  })
  .post('/auth/password', requireAuth, requireUser(), async c => {
    const b = await c.req.json().catch(() => null);
    const current = str(b?.current, PASSWORD_MAX);
    const next = typeof b?.next === 'string' ? b.next : '';
    if (!current) return apiError(c, 400, 'bad_request', '請輸入目前的密碼');
    if (next.length < PASSWORD_MIN || next.length > PASSWORD_MAX) {
      return apiError(c, 400, 'bad_request', `新密碼需為 ${PASSWORD_MIN} 到 ${PASSWORD_MAX} 個字元`);
    }
    if (next === current) return apiError(c, 400, 'same_password', '新密碼不能和目前的密碼相同');
    const id = c.get('auth').id;
    const now = Date.now();
    const row = await c.env.DB.prepare(
      'SELECT id, pwd_salt AS salt, pwd_hash AS hash, disabled, session_ver FROM users WHERE id = ?',
    ).bind(id).first<Parameters<typeof checkCredential>[2]>();
    const r = await checkCredential(c.env, 'users', row, current, now, '目前的密碼不正確');
    if (!r.ok) return apiError(c, 400, r.code === 'invalid' ? 'wrong_password' : r.code, r.message);
    const salt = newSalt();
    const u = await c.env.DB.prepare(
      'UPDATE users SET pwd_salt = ?, pwd_hash = ?, session_ver = session_ver + 1 WHERE id = ? RETURNING session_ver, name, username',
    ).bind(salt, await hashSecret(c.env.PEPPER, salt, next), id).first<{ session_ver: number; name: string; username: string }>();
    await audit(c, 'password_change', `${u!.name}（${u!.username}）`);
    await issueCookie(c, { t: 'u', id, ver: u!.session_ver, exp: now + USER_SESSION_MS });
    return c.json({ ok: true });
  })
  .post('/auth/logout', c => {
    clearCookie(c);
    return c.json({ ok: true });
  })
  .get('/me', requireAuth, async c => {
    const a = c.get('auth');
    if (a.t === 'u') {
      const u = await c.env.DB.prepare('SELECT id, username, name, role FROM users WHERE id = ?')
        .bind(a.id).first<{ id: string; username: string; name: string; role: 'admin' | 'organizer' }>();
      const me: Me = { type: 'user', ...u! };
      return c.json(me);
    }
    const [s, st] = await c.env.DB.batch([
      c.env.DB.prepare(
        `SELECT s.id, s.account, e.id AS event_id, e.name, e.start_at, e.end_at, e.rehearsal
           FROM staff_accounts s JOIN events e ON e.id = s.event_id WHERE s.id = ?`,
      ).bind(a.id),
      c.env.DB.prepare('SELECT id, name, kind, require_checkin FROM stations WHERE event_id = ? ORDER BY sort_order, rowid').bind(a.eventId),
    ]);
    const r = s.results[0] as { id: string; account: string; event_id: string; name: string; start_at: number; end_at: number; rehearsal: number };
    const me: Me = {
      type: 'staff',
      id: r.id,
      account: r.account,
      event: { id: r.event_id, name: r.name, startAt: r.start_at, endAt: r.end_at, rehearsal: r.rehearsal === 1 },
      stations: (st.results as Array<{ id: string; name: string; kind: 'checkin' | 'gift'; require_checkin: number }>).map(x => ({
        id: x.id, name: x.name, kind: x.kind, requireCheckin: x.require_checkin === 1,
      })),
    };
    return c.json(me);
  });
