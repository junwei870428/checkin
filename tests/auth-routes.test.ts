import { describe, expect, it } from 'vitest';
import type { Me } from '../src/shared/types';
import { call, makeEnv, seedEvent, seedStaff, seedUser } from './helpers/d1';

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

  it('活動已結束時報到人員被登出', async () => {
    const env = makeEnv();
    const owner = await seedUser(env);
    const ev = await seedEvent(env, { ownerId: owner.id, endAt: Date.now() - 1 });
    const staff = await seedStaff(env, { eventId: ev.id, account: 'END-01' });
    const res = await call(env, 'GET', '/api/me', { cookie: staff.cookie });
    expect(res.status).toBe(401);
    expect(res.json.error.message).toBe('活動已結束，報到帳號已失效');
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
