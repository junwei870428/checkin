import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditLog } from '../src/shared/audit';
import { RETAIN_MS, STAFF_GRACE_MS } from '../src/shared/event';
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

  it('Cookie 留到活動資料刪除為止，不會在活動中途過期', async () => {
    const endAt = Date.now() + 72 * HOUR;
    const { env, login } = await setup(endAt);
    const res = await login();
    expect(res.status).toBe(200);
    expect((await session(env, res.headers.get('set-cookie')!)).exp).toBe(endAt + RETAIN_MS);
  });

  it('活動結束後的寬限時間內還可以登入，用來上傳離線紀錄', async () => {
    const endAt = Date.now() - STAFF_GRACE_MS + 60_000;
    const { env, login } = await setup(endAt);
    const res = await login();
    expect(res.status).toBe(200);
    expect((await call(env, 'GET', '/api/me', { cookie: res.headers.get('set-cookie')!.split(';')[0] })).status).toBe(200);
  });

  it('超過寬限時間後不能登入', async () => {
    const { login } = await setup(Date.now() - STAFF_GRACE_MS - 1000);
    const res = await login();
    expect(res.status).toBe(401);
    expect(res.json.error).toEqual({ code: 'ended', message: '活動已結束，報到帳號已失效' });
    expect(res.headers.get('set-cookie')).toBeNull();
  });
});

describe('POST /api/auth/badge-login', () => {
  const INVALID = { code: 'invalid', message: '這個工號不能用識別證登入，請改用帳號與 PIN 碼登入' };

  async function setup(o: { endAt?: number } = {}) {
    const env = makeEnv();
    const owner = await seedUser(env);
    const endAt = o.endAt ?? Date.now() + 4 * HOUR;
    const startAt = endAt - 4 * HOUR;
    const ev = await seedEvent(env, { ownerId: owner.id, name: '聖誕晚會', code: 'XMAS', startAt, endAt });
    const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01', holder: '陳志明', empNo: '11107017' });
    return { env, owner, ev, startAt, endAt, staff };
  }
  const badge = (env: Bindings, body: unknown) => call(env, 'POST', '/api/auth/badge-login', { body });
  const pinLogin = (env: Bindings, pin: string) => call(env, 'POST', '/api/auth/staff-login', { body: { account: 'XMAS-01', pin } });

  it('掃到綁定的工號就登入，發的 Cookie 和帳號密碼登入一樣，可以讀 /api/me', async () => {
    const { env, ev, staff } = await setup();
    const res = await badge(env, { empNo: ' 11107017 ' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });
    const byBadge = res.headers.get('set-cookie')!;
    const byPin = (await pinLogin(env, staff.pin)).headers.get('set-cookie')!;
    expect(await session(env, byBadge)).toEqual(await session(env, byPin));
    expect(byBadge.split(';').slice(1)).toEqual(byPin.split(';').slice(1));
    const me = await call<Me>(env, 'GET', '/api/me', { cookie: byBadge.split(';')[0] });
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({ type: 'staff', id: staff.id, account: 'XMAS-01', event: { id: ev.id } });
  });

  it('停用的帳號不能登入', async () => {
    const { env, owner, staff } = await setup();
    await call(env, 'PATCH', `/api/staff/${staff.id}`, { cookie: owner.cookie, body: { action: 'disable' } });
    const res = await badge(env, { empNo: '11107017' });
    expect(res.status).toBe(401);
    expect(res.json.error).toEqual(INVALID);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('活動結束後的寬限時間內可以登入，超過後回 401', async () => {
    expect((await badge((await setup({ endAt: Date.now() - STAFF_GRACE_MS + 60_000 })).env, { empNo: '11107017' })).status).toBe(200);
    const res = await badge((await setup({ endAt: Date.now() - STAFF_GRACE_MS - 1000 })).env, { empNo: '11107017' });
    expect(res.status).toBe(401);
    expect(res.json.error).toEqual(INVALID);
  });

  it('活動還沒開始也可以登入，和帳號密碼登入一樣', async () => {
    const { env, staff } = await setup({ endAt: Date.now() + 30 * HOUR });
    expect((await pinLogin(env, staff.pin)).status).toBe(200);
    expect((await badge(env, { empNo: '11107017' })).status).toBe(200);
  });

  it('只填姓名的帳號不能用識別證登入，即使姓名看起來像工號', async () => {
    const { env, owner, ev } = await setup();
    expect((await call(env, 'POST', `/api/events/${ev.id}/staff`, { cookie: owner.cookie, body: { holders: ['99999999'] } })).status).toBe(201);
    const res = await badge(env, { empNo: '99999999' });
    expect(res.status).toBe(401);
    expect(res.json.error).toEqual(INVALID);
  });

  it('同時是兩場活動的工作人員：先回活動清單、不發 Cookie，帶活動再登入那場的帳號；不在清單裡的活動回 401', async () => {
    const { env, owner, ev, startAt, endAt } = await setup();
    const now = Date.now();
    const spring = await seedEvent(env, { ownerId: owner.id, name: '春酒', code: 'SPRING', startAt: now + 24 * HOUR, endAt: now + 28 * HOUR });
    const springStaff = await seedStaff(env, { eventId: spring.id, account: 'SPRING-03', holder: '陳志明', empNo: '11107017' });
    const old = await seedEvent(env, { ownerId: owner.id, code: 'OLD', startAt: now - 10 * HOUR, endAt: now - STAFF_GRACE_MS - 1000 });
    await seedStaff(env, { eventId: old.id, account: 'OLD-01', empNo: '11107017' });
    const off = await seedEvent(env, { ownerId: owner.id, code: 'OFF' });
    await seedStaff(env, { eventId: off.id, account: 'OFF-01', empNo: '11107017', disabled: true });

    const res = await badge(env, { empNo: '11107017' });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.json).toEqual({
      choose: [
        { eventId: ev.id, eventName: '聖誕晚會', startAt, endAt, account: 'XMAS-01' },
        { eventId: spring.id, eventName: '春酒', startAt: now + 24 * HOUR, endAt: now + 28 * HOUR, account: 'SPRING-03' },
      ],
    });

    const pick = await badge(env, { empNo: '11107017', eventId: spring.id });
    expect(pick.status).toBe(200);
    expect(await session(env, pick.headers.get('set-cookie')!)).toMatchObject({ t: 's', id: springStaff.id });

    for (const eventId of [old.id, off.id, 'no-such-event']) {
      const r = await badge(env, { empNo: '11107017', eventId });
      expect(r.status).toBe(401);
      expect(r.json.error).toEqual(INVALID);
      expect(r.headers.get('set-cookie')).toBeNull();
    }
  });

  it('活動關閉識別證登入後，掃識別證回 401，帳號加 PIN 碼照常登入，已登入的裝置不受影響；重新開放後又可以掃', async () => {
    const { env, owner, ev, staff } = await setup();
    const toggle = (on: boolean, version: number) =>
      call(env, 'POST', `/api/events/${ev.id}/badge-login`, { cookie: owner.cookie, body: { on, version } });
    const signedIn = (await badge(env, { empNo: '11107017' })).headers.get('set-cookie')!.split(';')[0];

    expect((await toggle(false, 0)).status).toBe(200);
    for (const body of [{ empNo: '11107017' }, { empNo: '11107017', eventId: ev.id }]) {
      const res = await badge(env, body);
      expect(res.status).toBe(401);
      expect(res.json.error).toEqual(INVALID);
      expect(res.headers.get('set-cookie')).toBeNull();
    }
    expect((await pinLogin(env, staff.pin)).status).toBe(200);
    expect((await call(env, 'GET', '/api/me', { cookie: signedIn })).status).toBe(200);

    expect((await toggle(true, 1)).status).toBe(200);
    expect((await badge(env, { empNo: '11107017' })).status).toBe(200);
  });

  it('兩場活動其中一場關閉識別證登入：不列入選單，直接登入另一場', async () => {
    const { env, owner, ev } = await setup();
    const spring = await seedEvent(env, { ownerId: owner.id, code: 'SPRING' });
    const springStaff = await seedStaff(env, { eventId: spring.id, account: 'SPRING-01', empNo: '11107017' });
    expect((await badge(env, { empNo: '11107017' })).json.choose).toHaveLength(2);

    await call(env, 'POST', `/api/events/${ev.id}/badge-login`, { cookie: owner.cookie, body: { on: false, version: 0 } });
    const res = await badge(env, { empNo: '11107017' });
    expect(res.json).toEqual({ ok: true });
    expect(await session(env, res.headers.get('set-cookie')!)).toMatchObject({ t: 's', id: springStaff.id });
  });

  it.each([{}, { empNo: '  ' }, { empNo: 'x'.repeat(65) }, { empNo: 11107017 }])('工號空白、太長或不是字串回 400：%j', async body => {
    const { env } = await setup();
    const res = await badge(env, body);
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('bad_request');
  });

  it('登入成功時記一筆操作紀錄，記下活動、帳號與工號；失敗不記', async () => {
    const { env } = await setup();
    const admin = await seedUser(env, { role: 'admin' });
    await badge(env, { empNo: '99999999' });
    await badge(env, { empNo: '11107017' });
    const logs = await call<AuditLog[]>(env, 'GET', '/api/audit-logs', { cookie: admin.cookie });
    expect(logs.json).toMatchObject([{ actor: '陳志明（XMAS-01）', action: 'badge_login', target: '聖誕晚會（XMAS）：XMAS-01 陳志明（11107017）' }]);
  });
});

describe('識別證登入防亂試', () => {
  const MINUTE = 60_000;
  const EMP_NO = '11107017';
  const HOME = '203.0.113.7';

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function setup() {
    // 台灣時間 18:00
    let now = Date.UTC(2027, 2, 6, 10, 0);
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const env = makeEnv();
    const owner = await seedUser(env);
    const ev = await seedEvent(env, { ownerId: owner.id, startAt: now - HOUR, endAt: now + 4 * HOUR });
    const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01', empNo: EMP_NO });
    const badge = (empNo: string, ip = HOME) => call(env, 'POST', '/api/auth/badge-login', { body: { empNo }, headers: { 'CF-Connecting-IP': ip } });
    const guess = async (times: number, ip?: string) => {
      const codes: string[] = [];
      for (let i = 0; i < times; i++) codes.push((await badge(`9${i}`, ip)).json.error.code);
      return codes;
    };
    return { env, owner, staff, badge, guess, wait: (ms: number) => { now += ms; } };
  }

  it('同一個來源失敗 10 次就擋 15 分鐘，這段時間正確的識別證也不能登入；其他來源與帳號加 PIN 碼不受影響，時間到就恢復', async () => {
    const { env, staff, badge, guess, wait } = await setup();
    expect(await guess(9)).toEqual(Array(9).fill('invalid'));
    const tenth = await badge('99999999');
    expect(tenth.status).toBe(401);
    expect(tenth.json.error).toEqual({ code: 'locked', message: '嘗試次數過多，請於 18:15 後再試，或改用帳號與 PIN 碼登入' });

    wait(15 * MINUTE - 1);
    expect(await guess(3)).toEqual(['locked', 'locked', 'locked']);
    const refused = await badge(EMP_NO);
    expect(refused.status).toBe(401);
    expect(refused.json.error).toEqual(tenth.json.error);
    expect(refused.headers.get('set-cookie')).toBeNull();
    expect((await badge(EMP_NO, '203.0.113.8')).status).toBe(200);
    const pin = await call(env, 'POST', '/api/auth/staff-login', { body: { account: 'XMAS-01', pin: staff.pin }, headers: { 'CF-Connecting-IP': HOME } });
    expect(pin.status).toBe(200);

    wait(1);
    expect((await badge(EMP_NO)).status).toBe(200);
    expect(await guess(9)).toEqual(Array(9).fill('invalid'));
  });

  it('登入成功不會把失敗次數歸零：手上有一張能用的識別證也不能一直試別人的', async () => {
    const { badge, guess } = await setup();
    await guess(9);
    expect((await badge(EMP_NO)).status).toBe(200);
    expect(await guess(1)).toEqual(['locked']);
  });

  it('成功登入與要選活動的回應都不算失敗：會場很多支手機從同一個網路登入不會被擋', async () => {
    const { env, owner, badge } = await setup();
    const all = () => Promise.all(Array.from({ length: 20 }, () => badge(EMP_NO)));
    expect((await all()).map(r => r.status)).toEqual(Array(20).fill(200));
    const spring = await seedEvent(env, { ownerId: owner.id, code: 'SPRING' });
    await seedStaff(env, { eventId: spring.id, account: 'SPRING-01', empNo: EMP_NO });
    expect((await all()).map(r => r.json.choose?.length)).toEqual(Array(20).fill(2));
  });

  it('同時送出 20 個猜的工號：只有前 9 個得到答案，之後正確的識別證也被擋', async () => {
    const { badge } = await setup();
    const codes = (await Promise.all(Array.from({ length: 20 }, (_, i) => badge(`9${i}`)))).map(r => r.json.error.code);
    expect(codes.filter(c => c === 'invalid')).toHaveLength(9);
    expect(codes.filter(c => c === 'locked')).toHaveLength(11);
    const res = await badge(EMP_NO);
    expect(res.json.error.code).toBe('locked');
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('偶爾掃錯不會累積一整天：第一次失敗過了 15 分鐘就重新算', async () => {
    const { guess, wait } = await setup();
    expect(await guess(9)).toEqual(Array(9).fill('invalid'));
    wait(15 * MINUTE);
    expect(await guess(9)).toEqual(Array(9).fill('invalid'));
    expect(await guess(1)).toEqual(['locked']);
  });

  it('IPv6 同一個 /64 網段換位址也算同一個來源，不同網段分開算', async () => {
    const { badge, guess } = await setup();
    expect(await guess(5, '2001:db8:1::1')).toEqual(Array(5).fill('invalid'));
    expect(await guess(5, '2001:db8:1:0:aaaa:bbbb:cccc:dddd')).toEqual([...Array(4).fill('invalid'), 'locked']);
    expect((await badge(EMP_NO, '2001:db8:1::2')).json.error.code).toBe('locked');
    expect((await badge(EMP_NO, '2001:db8:1:1::1')).status).toBe(200);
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

  it('報到人員的 Cookie 期限跟著活動結束時間：承辦人延長活動後重發 Cookie，沒有變動時不重發', async () => {
    const env = makeEnv();
    const owner = await seedUser(env);
    const endAt = Date.now() + HOUR;
    const ev = await seedEvent(env, { ownerId: owner.id, endAt });
    const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01' });
    const cookie = await cookieFor(env, { t: 's', id: staff.id, exp: endAt + RETAIN_MS });
    expect((await call(env, 'GET', '/api/me', { cookie })).headers.get('set-cookie')).toBeNull();

    await env.DB.prepare('UPDATE events SET end_at = ? WHERE id = ?').bind(endAt + 5 * HOUR, ev.id).run();
    const res = await call(env, 'GET', '/api/me', { cookie });
    expect(res.status).toBe(200);
    expect(await session(env, res.headers.get('set-cookie')!)).toMatchObject({ t: 's', id: staff.id, ver: 0, exp: endAt + 5 * HOUR + RETAIN_MS });
  });
});
