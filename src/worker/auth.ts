import type { MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { RETAIN_MS, STAFF_GRACE_MS } from '../shared/event';
import type { BadgeEventChoice } from '../shared/types';
import { b64urlDecode, b64urlEncode, hashSecret, hmacSha256, timingSafeEqual, verifySecret } from './crypto';
import { apiError, type AppEnv, type Bindings } from './env';

export const COOKIE_NAME = 'ck_session';
export const MAX_FAILS = 5;
export const LOCK_MS = 15 * 60_000;
export const USER_SESSION_MS = 12 * 3600_000;

export interface SessionPayload {
  t: 'u' | 's';
  id: string;
  ver: number;
  exp: number;
}

export async function signToken<T extends { exp: number }>(secret: string, p: T): Promise<string> {
  const body = b64urlEncode(new TextEncoder().encode(JSON.stringify(p)));
  const sig = b64urlEncode(await hmacSha256(secret, body));
  return `${body}.${sig}`;
}

export async function readToken(secret: string, token: string | undefined, now: number): Promise<Record<string, unknown> | null> {
  if (!token) return null;
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return null;
  const expected = b64urlEncode(await hmacSha256(secret, body));
  if (!timingSafeEqual(sig, expected)) return null;
  const raw = b64urlDecode(body);
  if (!raw) return null;
  let p: unknown;
  try {
    p = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return null;
  }
  if (typeof p !== 'object' || p === null) return null;
  const r = p as Record<string, unknown>;
  return typeof r.exp === 'number' && r.exp > now ? r : null;
}

export const signSession = (secret: string, p: SessionPayload) => signToken(secret, p);

export async function verifySession(secret: string, token: string | undefined, now: number): Promise<SessionPayload | null> {
  const p = await readToken(secret, token, now);
  if (!p || (p.t !== 'u' && p.t !== 's') || typeof p.id !== 'string' || typeof p.ver !== 'number') return null;
  return p as unknown as SessionPayload;
}

const taipeiTime = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false });
export const fmtTaipeiTime = (t: number) => taipeiTime.format(new Date(t));

export type LoginResult =
  | { ok: true; payload: SessionPayload }
  | { ok: false; code: 'invalid' | 'locked' | 'disabled' | 'ended'; message: string };

interface Credential {
  id: string;
  salt: string;
  hash: string;
  disabled: number;
  session_ver: number;
}

const DUMMY_SALT = '00000000000000000000000000000000';

export async function checkCredential(
  env: Bindings,
  table: 'users' | 'staff_accounts',
  row: Credential | null,
  secret: string,
  now: number,
  invalidMessage: string,
): Promise<{ ok: true; row: Credential } | Extract<LoginResult, { ok: false }>> {
  const invalid = { ok: false, code: 'invalid', message: invalidMessage } as const;
  if (!row) {
    await hashSecret(env.PEPPER, DUMMY_SALT, secret);
    return invalid;
  }
  const [reserved, current] = await env.DB.batch<{ lock_until: number }>([
    env.DB.prepare(
      `UPDATE ${table}
          SET fails = CASE WHEN fails + 1 >= ${MAX_FAILS} THEN 0 ELSE fails + 1 END,
              lock_until = CASE WHEN fails + 1 >= ${MAX_FAILS} THEN ? ELSE lock_until END
        WHERE id = ? AND lock_until <= ?
        RETURNING lock_until`,
    ).bind(now + LOCK_MS, row.id, now),
    env.DB.prepare(`SELECT lock_until FROM ${table} WHERE id = ?`).bind(row.id),
  ]);
  const state = current.results[0];
  if (!state) return invalid;
  if (!reserved.results.length) {
    return { ok: false, code: 'locked', message: `此帳號已鎖定，請於 ${fmtTaipeiTime(state.lock_until)} 後再試` };
  }
  if (await verifySecret(env.PEPPER, row.salt, secret, row.hash)) {
    await env.DB.prepare(`UPDATE ${table} SET fails = 0, lock_until = 0 WHERE id = ?`).bind(row.id).run();
    return { ok: true, row };
  }
  if (state.lock_until > now) {
    return { ok: false, code: 'locked', message: `輸入錯誤次數過多，此帳號已鎖定至 ${fmtTaipeiTime(state.lock_until)}` };
  }
  return invalid;
}

export async function adminLogin(env: Bindings, username: string, password: string, now: number): Promise<LoginResult> {
  const row = await env.DB.prepare(
    'SELECT id, pwd_salt AS salt, pwd_hash AS hash, disabled, session_ver FROM users WHERE username = ?',
  ).bind(username).first<Credential>();
  const r = await checkCredential(env, 'users', row, password, now, '帳號或密碼錯誤');
  if (!r.ok) return r;
  if (r.row.disabled) return { ok: false, code: 'disabled', message: '此帳號已停用' };
  return { ok: true, payload: { t: 'u', id: r.row.id, ver: r.row.session_ver, exp: now + USER_SESSION_MS } };
}

export async function staffLogin(env: Bindings, account: string, pin: string, now: number): Promise<LoginResult> {
  const row = await env.DB.prepare(
    `SELECT s.id, s.pin_salt AS salt, s.pin_hash AS hash, s.disabled, s.session_ver, e.end_at
       FROM staff_accounts s JOIN events e ON e.id = s.event_id WHERE s.account = ?`,
  ).bind(account.trim().toUpperCase()).first<Credential & { end_at: number }>();
  const r = await checkCredential(env, 'staff_accounts', row, pin, now, '帳號或 PIN 碼錯誤');
  if (!r.ok) return r.code === 'locked' ? { ...r, message: `${r.message}，或請活動承辦人解鎖` } : r;
  if (r.row.disabled) return { ok: false, code: 'disabled', message: '此帳號已停用，請洽活動承辦人' };
  return staffSession(row!, now);
}

const staffExpired = (endAt: number, now: number) => endAt + STAFF_GRACE_MS <= now;
/** Cookie 留到活動資料刪除為止，能不能用由 staffExpired 每次照目前的結束時間判斷：活動延長後才喚醒的手機不用重新登入 */
const staffCookieExp = (endAt: number) => endAt + RETAIN_MS;

function staffSession(row: { id: string; session_ver: number; end_at: number }, now: number): LoginResult {
  if (staffExpired(row.end_at, now)) return { ok: false, code: 'ended', message: '活動已結束，報到帳號已失效' };
  return { ok: true, payload: { t: 's', id: row.id, ver: row.session_ver, exp: staffCookieExp(row.end_at) } };
}

interface BadgeStaffRow {
  id: string;
  account: string;
  holder: string;
  session_ver: number;
  event_id: string;
  name: string;
  code: string;
  start_at: number;
  end_at: number;
}

export type BadgeLoginResult =
  | Extract<LoginResult, { ok: false }>
  | { ok: true; payload: SessionPayload; staff: BadgeStaffRow }
  | { ok: true; choose: BadgeEventChoice[] };

export async function badgeLogin(env: Bindings, empNo: string, eventId: string | null, now: number): Promise<BadgeLoginResult> {
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.account, s.holder, s.session_ver, e.id AS event_id, e.name, e.code, e.start_at, e.end_at
       FROM staff_accounts s JOIN events e ON e.id = s.event_id
      WHERE s.emp_no = ? AND s.disabled = 0 AND e.badge_login = 1
      ORDER BY e.start_at, e.id`,
  ).bind(empNo).all<BadgeStaffRow>();
  const open = results.flatMap(staff => {
    const r = staffSession(staff, now);
    return r.ok && (eventId === null || staff.event_id === eventId) ? [{ staff, payload: r.payload }] : [];
  });
  if (open.length === 0) return { ok: false, code: 'invalid', message: '這個工號不能用識別證登入，請改用帳號與 PIN 碼登入' };
  if (open.length > 1) {
    return {
      ok: true,
      choose: open.map(({ staff: s }) => ({ eventId: s.event_id, eventName: s.name, startAt: s.start_at, endAt: s.end_at, account: s.account })),
    };
  }
  return { ok: true, ...open[0] };
}

export async function issueCookie(c: Parameters<MiddlewareHandler<AppEnv>>[0], p: SessionPayload) {
  setCookie(c, COOKIE_NAME, await signSession(c.env.SESSION_SECRET, p), {
    httpOnly: true,
    secure: true,
    sameSite: 'Strict',
    path: '/',
    expires: new Date(p.exp),
  });
}

export function clearCookie(c: Parameters<MiddlewareHandler<AppEnv>>[0]) {
  deleteCookie(c, COOKIE_NAME, { path: '/', secure: true, httpOnly: true, sameSite: 'Strict' });
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const now = Date.now();
  const p = await verifySession(c.env.SESSION_SECRET, getCookie(c, COOKIE_NAME), now);
  const unauth = (message = '請重新登入') => {
    clearCookie(c);
    return apiError(c, 401, 'unauthorized', message);
  };
  if (!p) return unauth();
  let exp = p.exp;
  if (p.t === 'u') {
    const u = await c.env.DB.prepare('SELECT role, name, disabled, session_ver FROM users WHERE id = ?')
      .bind(p.id).first<{ role: 'admin' | 'organizer'; name: string; disabled: number; session_ver: number }>();
    if (!u || u.disabled || u.session_ver !== p.ver) return unauth();
    if (p.exp - now < USER_SESSION_MS / 2) exp = now + USER_SESSION_MS;
    c.set('auth', { t: 'u', id: p.id, role: u.role, name: u.name });
  } else {
    const s = await c.env.DB.prepare(
      'SELECT s.event_id, s.account, s.holder, s.disabled, s.session_ver, e.end_at FROM staff_accounts s JOIN events e ON e.id = s.event_id WHERE s.id = ?',
    ).bind(p.id).first<{ event_id: string; account: string; holder: string; disabled: number; session_ver: number; end_at: number }>();
    if (!s || s.disabled || s.session_ver !== p.ver) return unauth();
    if (staffExpired(s.end_at, now)) return unauth('活動已結束，報到帳號已失效');
    exp = staffCookieExp(s.end_at);
    c.set('auth', { t: 's', id: p.id, eventId: s.event_id, account: s.account, holder: s.holder });
  }
  await next();
  if (exp !== p.exp && !c.res.headers.has('Set-Cookie')) await issueCookie(c, { ...p, exp });
};

export function requireUser(roles: Array<'admin' | 'organizer'> = ['admin', 'organizer']): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const a = c.get('auth');
    if (a.t !== 'u' || !roles.includes(a.role)) return apiError(c, 403, 'forbidden', '沒有權限');
    await next();
  };
}
