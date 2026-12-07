import { describe, expect, it } from 'vitest';
import { STAFF_GRACE_MS } from '../src/shared/event';
import type { Me } from '../src/shared/types';
import { LOCK_MS, USER_SESSION_MS, verifySession } from '../src/worker/auth';
import type { Bindings } from '../src/worker/env';
import { call, cookieFor, makeEnv, seedEvent, seedStaff, seedUser } from './helpers/d1';

const HOUR = 3600_000;

const session = async (env: Bindings, setCookie: string) =>
  (await verifySession(env.SESSION_SECRET, setCookie.split(';')[0].split('=')[1], Date.now()))!;

describe('POST /api/auth/admin-login', () => {
  it('帳密正確時發 Cookie，帶著 Cookie 可讀 /api/me', async () => {
    const env = makeEnv();
    const admin = await seedUser(env, { username: 'boss', name: '系統管理員', role: 'admin' });
    const res = await call(env, 'POST', '/api/auth/admin-login', { body: { username: 'boss', password: admin.password } });
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie')!.split(';')[0];
    expect(cookie).toMatch(/^ck_session=/);

    const me = await call<Me>(env, 'GET', '/api/me', { cookie });
    expect(me.status).toBe(200);
    expect(me.json).toEqual({ type: 'user', id: admin.id, username: 'boss', name: '系統管理員', role: 'admin' });
  });

  it('密碼錯誤回 401 invalid，不發 Cookie', async () => {
    const env = makeEnv();
    await seedUser(env, { username: 'boss', role: 'admin' });
    const res = await call(env, 'POST', '/api/auth/admin-login', { body: { username: 'boss', password: 'wrong' } });
    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe('invalid');
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('缺少帳號或密碼回 400', async () => {
    const res = await call(makeEnv(), 'POST', '/api/auth/admin-login', { body: { username: 'boss' } });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('bad_request');
  });
});

describe('GET /api/me', () => {
  it('沒有 Cookie 回 401', async () => {
    const res = await call(makeEnv(), 'GET', '/api/me');
    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe('unauthorized');
  });

  it('報到人員回傳所屬活動與依順序排列的關卡', async () => {
    const env = makeEnv();
    const owner = await seedUser(env);
    const ev = await seedEvent(env, { ownerId: owner.id, name: '聖誕晚會', code: 'XMAS' });
    const staff = await seedStaff(env, { eventId: ev.id, account: 'xmas-01' });
    const res = await call<Me>(env, 'GET', '/api/me', { cookie: staff.cookie });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      type: 'staff',
      account: 'XMAS-01',
      event: { id: ev.id, name: '聖誕晚會', rehearsal: false },
      stations: [
        { id: ev.stationIds[0], name: '入場報到', kind: 'checkin', requireCheckin: false },
        { id: ev.stationIds[1], name: '領取禮品', kind: 'gift', requireCheckin: true },
      ],
    });
  });

  it('活動結束後的寬限時間內報到人員仍可使用，超過後被登出', async () => {
    const env = makeEnv();
    const owner = await seedUser(env);
    const ev = await seedEvent(env, { ownerId: owner.id, startAt: Date.now() - 5 * HOUR, endAt: Date.now() - STAFF_GRACE_MS + 60_000 });
    const staff = await seedStaff(env, { eventId: ev.id, account: 'END-01' });
    expect((await call(env, 'GET', '/api/me', { cookie: staff.cookie })).status).toBe(200);

    await env.DB.prepare('UPDATE events SET end_at = ? WHERE id = ?').bind(Date.now() - STAFF_GRACE_MS - 1000, ev.id).run();
    const res = await call(env, 'GET', '/api/me', { cookie: staff.cookie });
    expect(res.status).toBe(401);
    expect(res.json.error.message).toBe('活動已結束，報到帳號已失效');
  });
});

describe('POST /api/auth/staff-login', () => {
  async function setup(endAt: number) {
    const env = makeEnv();
    const owner = await seedUser(env);
    const ev = await seedEvent(env, { ownerId: owner.id, startAt: endAt - 4 * HOUR, endAt });
    const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01' });
    const login = () => call(env, 'POST', '/api/auth/staff-login', { body: { account: 'xmas-01', pin: staff.pin } });
    return { env, login };
  }

  it('登入的有效期限是活動結束後加上寬限時間，不會在活動中途過期', async () => {
    const endAt = Date.now() + 72 * HOUR;
    const { env, login } = await setup(endAt);
    const res = await login();
    expect(res.status).toBe(200);
    expect((await session(env, res.headers.get('set-cookie')!)).exp).toBe(endAt + STAFF_GRACE_MS);
  });

  it('活動結束後的寬限時間內還可以登入，用來上傳離線紀錄', async () => {
    const endAt = Date.now() - STAFF_GRACE_MS + 60_000;
    const { env, login } = await setup(endAt);
    const res = await login();
    expect(res.status).toBe(200);
    const setCookie = res.headers.get('set-cookie')!;
    expect((await session(env, setCookie)).exp).toBe(endAt + STAFF_GRACE_MS);
    expect((await call(env, 'GET', '/api/me', { cookie: setCookie.split(';')[0] })).status).toBe(200);
  });

  it('超過寬限時間後不能登入', async () => {
    const { login } = await setup(Date.now() - STAFF_GRACE_MS - 1000);
    const res = await login();
    expect(res.status).toBe(401);
    expect(res.json.error).toEqual({ code: 'ended', message: '活動已結束，報到帳號已失效' });
    expect(res.headers.get('set-cookie')).toBeNull();
  });
});

describe('登入鎖定', () => {
  async function setup() {
    const env = makeEnv();
    const admin = await seedUser(env, { username: 'boss', role: 'admin' });
    const ev = await seedEvent(env, { ownerId: admin.id });
    const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01' });
    return { env, admin, staff };
  }
  const adminLogin = (env: Bindings, password: string) => call(env, 'POST', '/api/auth/admin-login', { body: { username: 'boss', password } });
  const staffLogin = (env: Bindings, pin: string) => call(env, 'POST', '/api/auth/staff-login', { body: { account: 'XMAS-01', pin } });

  it('後台帳號連續輸錯 5 次鎖定 15 分鐘，鎖定中輸入正確的密碼也不能登入，到期後可以', async () => {
    const { env, admin } = await setup();
    for (let i = 0; i < 4; i++) expect((await adminLogin(env, 'wrong')).json.error).toEqual({ code: 'invalid', message: '帳號或密碼錯誤' });
    const fifth = await adminLogin(env, 'wrong');
    expect(fifth.status).toBe(401);
    expect(fifth.json.error.code).toBe('locked');
    expect(fifth.json.error.message).toMatch(/^輸入錯誤次數過多，此帳號已鎖定至 \d\d:\d\d$/);
    const lockUntil = (await env.DB.prepare('SELECT lock_until FROM users WHERE id = ?').bind(admin.id).first<number>('lock_until'))!;
    expect(Math.abs(lockUntil - (Date.now() + LOCK_MS))).toBeLessThan(5000);

    const refused = await adminLogin(env, admin.password);
    expect(refused.status).toBe(401);
    expect(refused.json.error.code).toBe('locked');
    expect(refused.json.error.message).toMatch(/^此帳號已鎖定，請於 \d\d:\d\d 後再試$/);
    expect(refused.headers.get('set-cookie')).toBeNull();

    await env.DB.prepare('UPDATE users SET lock_until = ? WHERE id = ?').bind(Date.now() - 1, admin.id).run();
    for (let i = 0; i < 4; i++) expect((await adminLogin(env, 'wrong')).json.error.code).toBe('invalid');
    expect((await adminLogin(env, admin.password)).status).toBe(200);
  });

  it('後台帳號同時送出 20 次錯誤的密碼：帳號被鎖定，之後正確的密碼也不能登入', async () => {
    const { env, admin } = await setup();
    const codes = (await Promise.all(Array.from({ length: 20 }, () => adminLogin(env, 'wrong')))).map(r => r.json.error.code);
    expect(codes.filter(c => c === 'invalid')).toHaveLength(4);
    expect(codes.filter(c => c === 'locked')).toHaveLength(16);
    const res = await adminLogin(env, admin.password);
    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe('locked');
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('報到帳號同時送出 20 次錯誤的 PIN 碼：帳號被鎖定，之後正確的 PIN 碼也不能登入，訊息提示可請承辦人解鎖', async () => {
    const { env, staff } = await setup();
    const codes = (await Promise.all(Array.from({ length: 20 }, () => staffLogin(env, '000000')))).map(r => r.json.error.code);
    expect(codes.filter(c => c === 'invalid')).toHaveLength(4);
    expect(codes.filter(c => c === 'locked')).toHaveLength(16);
    const res = await staffLogin(env, staff.pin);
    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe('locked');
    expect(res.json.error.message).toMatch(/^此帳號已鎖定，請於 \d\d:\d\d 後再試，或請活動承辦人解鎖$/);
  });

  it('改密碼時同時送出 20 次錯誤的目前密碼：帳號被鎖定，之後正確的目前密碼也被拒絕', async () => {
    const { env, admin } = await setup();
    const change = (current: string) => call(env, 'POST', '/api/auth/password', { cookie: admin.cookie, body: { current, next: 'new-pass-123' } });
    const codes = (await Promise.all(Array.from({ length: 20 }, () => change('wrong-pass')))).map(r => r.json.error.code);
    expect(codes.filter(c => c === 'wrong_password')).toHaveLength(4);
    expect(codes.filter(c => c === 'locked')).toHaveLength(16);
    expect((await change(admin.password)).json.error.code).toBe('locked');
    expect((await adminLogin(env, admin.password)).json.error.code).toBe('locked');
  });
});

describe('POST /api/auth/password', () => {
  const change = (env: Parameters<typeof call>[0], cookie: string, body: unknown) =>
    call(env, 'POST', '/api/auth/password', { cookie, body });
  const login = (env: Parameters<typeof call>[0], username: string, password: string) =>
    call(env, 'POST', '/api/auth/admin-login', { body: { username, password } });

  it('承辦人改密碼後新密碼可登入、舊密碼失效，其他裝置被登出，目前裝置拿到新 Cookie', async () => {
    const env = makeEnv();
    const u = await seedUser(env, { username: 'xmas', name: '福委會', role: 'organizer' });
    const res = await change(env, u.cookie, { current: u.password, next: 'new-pass-123' });
    expect(res.status).toBe(200);
    const fresh = res.headers.get('set-cookie')!.split(';')[0];
    expect((await call(env, 'GET', '/api/me', { cookie: fresh })).status).toBe(200);
    expect((await call(env, 'GET', '/api/me', { cookie: u.cookie })).status).toBe(401);
    expect((await login(env, 'xmas', 'new-pass-123')).status).toBe(200);
    expect((await login(env, 'xmas', u.password)).status).toBe(401);
    const log = await env.DB.prepare('SELECT actor_id, action, target FROM audit_logs WHERE action = ?').bind('password_change').first();
    expect(log).toEqual({ actor_id: u.id, action: 'password_change', target: '福委會（xmas）' });
  });

  it('管理員也可以改自己的密碼', async () => {
    const env = makeEnv();
    const a = await seedUser(env, { username: 'boss', role: 'admin' });
    expect((await change(env, a.cookie, { current: a.password, next: 'boss-new-pass' })).status).toBe(200);
    expect((await login(env, 'boss', 'boss-new-pass')).status).toBe(200);
  });

  it('目前密碼錯誤回 400 且不登出；連錯 5 次鎖定帳號', async () => {
    const env = makeEnv();
    const u = await seedUser(env, { username: 'xmas' });
    const bad = await change(env, u.cookie, { current: 'wrong-pass', next: 'new-pass-123' });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toEqual({ code: 'wrong_password', message: '目前的密碼不正確' });
    expect((await call(env, 'GET', '/api/me', { cookie: u.cookie })).status).toBe(200);
    for (let i = 0; i < 4; i++) await change(env, u.cookie, { current: 'wrong-pass', next: 'new-pass-123' });
    const locked = await change(env, u.cookie, { current: u.password, next: 'new-pass-123' });
    expect(locked.status).toBe(400);
    expect(locked.json.error.code).toBe('locked');
    expect((await login(env, 'xmas', u.password)).json.error.code).toBe('locked');
  });

  it('新密碼太短、太長、與目前相同或缺少目前密碼時回 400，密碼不變', async () => {
    const env = makeEnv();
    const u = await seedUser(env, { username: 'xmas' });
    for (const [body, code] of [
      [{ current: u.password, next: '1234567' }, 'bad_request'],
      [{ current: u.password, next: 'x'.repeat(129) }, 'bad_request'],
      [{ current: u.password, next: u.password }, 'same_password'],
      [{ next: 'new-pass-123' }, 'bad_request'],
    ] as const) {
      const res = await change(env, u.cookie, body);
      expect(res.status).toBe(400);
      expect(res.json.error.code).toBe(code);
    }
    expect((await login(env, 'xmas', u.password)).status).toBe(200);
  });

  it('報到人員回 403，未登入回 401', async () => {
    const env = makeEnv();
    const owner = await seedUser(env);
    const ev = await seedEvent(env, { ownerId: owner.id });
    const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01' });
    expect((await change(env, staff.cookie, { current: '123456', next: 'new-pass-123' })).status).toBe(403);
    expect((await call(env, 'POST', '/api/auth/password', { body: { current: 'a', next: 'new-pass-123' } })).status).toBe(401);
  });
});

describe('登入期限自動延長', () => {
  it('後台帳號的登入剩不到一半時重發 12 小時的 Cookie，版本不變；還在前半段時不重發', async () => {
    const env = makeEnv();
    const u = await seedUser(env);
    await env.DB.prepare('UPDATE users SET session_ver = 3 WHERE id = ?').bind(u.id).run();
    const me = (exp: number) => cookieFor(env, { t: 'u', id: u.id, ver: 3, exp }).then(cookie => call(env, 'GET', '/api/me', { cookie }));

    for (const left of [USER_SESSION_MS - 60_000, USER_SESSION_MS / 2 + 60_000]) {
      const res = await me(Date.now() + left);
      expect(res.status).toBe(200);
      expect(res.headers.get('set-cookie')).toBeNull();
    }

    const before = Date.now();
    const res = await me(before + USER_SESSION_MS / 2 - 60_000);
    expect(res.status).toBe(200);
    const setCookie = res.headers.get('set-cookie')!;
    const p = await session(env, setCookie);
    expect(p).toMatchObject({ t: 'u', id: u.id, ver: 3 });
    expect(p.exp).toBeGreaterThanOrEqual(before + USER_SESSION_MS);
    expect(p.exp).toBeLessThanOrEqual(Date.now() + USER_SESSION_MS);
    expect((await call(env, 'GET', '/api/me', { cookie: setCookie.split(';')[0] })).status).toBe(200);
  });

  it('被停用或版本不符的登入不會被延長', async () => {
    const env = makeEnv();
    const u = await seedUser(env);
    const off = await seedUser(env, { disabled: true });
    for (const p of [{ id: u.id, ver: 9 }, { id: off.id, ver: 0 }]) {
      const cookie = await cookieFor(env, { t: 'u', ...p, exp: Date.now() + HOUR });
      const res = await call(env, 'GET', '/api/me', { cookie });
      expect(res.status).toBe(401);
      expect(res.headers.getSetCookie()).toEqual([expect.stringMatching(/^ck_session=;/)]);
    }
  });

  it('登入剩不到一半時改密碼：只發一個 Cookie，而且是新版本的', async () => {
    const env = makeEnv();
    const u = await seedUser(env);
    const cookie = await cookieFor(env, { t: 'u', id: u.id, ver: 0, exp: Date.now() + HOUR });
    const res = await call(env, 'POST', '/api/auth/password', { cookie, body: { current: u.password, next: 'new-pass-123' } });
    expect(res.status).toBe(200);
    const cookies = res.headers.getSetCookie();
    expect(cookies).toHaveLength(1);
    expect(await session(env, cookies[0])).toMatchObject({ t: 'u', id: u.id, ver: 1 });
  });

  it('報到人員的登入期限跟著活動結束時間：承辦人延長活動後重發 Cookie，沒有變動時不重發', async () => {
    const env = makeEnv();
    const owner = await seedUser(env);
    const endAt = Date.now() + HOUR;
    const ev = await seedEvent(env, { ownerId: owner.id, endAt });
    const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01' });
    const cookie = await cookieFor(env, { t: 's', id: staff.id, exp: endAt + STAFF_GRACE_MS });
    expect((await call(env, 'GET', '/api/me', { cookie })).headers.get('set-cookie')).toBeNull();

    await env.DB.prepare('UPDATE events SET end_at = ? WHERE id = ?').bind(endAt + 5 * HOUR, ev.id).run();
    const res = await call(env, 'GET', '/api/me', { cookie });
    expect(res.status).toBe(200);
    expect(await session(env, res.headers.get('set-cookie')!)).toMatchObject({ t: 's', id: staff.id, ver: 0, exp: endAt + 5 * HOUR + STAFF_GRACE_MS });
  });
});
