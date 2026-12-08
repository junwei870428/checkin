import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditLog } from '../src/shared/audit';
import type { Me, PasskeyInfo } from '../src/shared/types';
import { USER_SESSION_MS, verifySession } from '../src/worker/auth';
import { b64urlEncode } from '../src/worker/crypto';
import type { Bindings } from '../src/worker/env';
import { makeAuthenticator, type SoftAuthenticator } from './helpers/authenticator';
import { call, makeEnv, seedEvent, seedStaff, seedUser } from './helpers/d1';

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

type User = Awaited<ReturnType<typeof seedUser>>;

const cookieFrom = (h: Headers, name: string) => h.getSetCookie().find(c => c.startsWith(`${name}=`));
const challengeOf = (h: Headers) => cookieFrom(h, 'ck_pk')!.split(';')[0];

async function register(env: Bindings, user: User, auth: SoftAuthenticator, headers?: Record<string, string>) {
  const opts = await call(env, 'POST', '/api/auth/passkey/register-options', { cookie: user.cookie });
  return call(env, 'POST', '/api/auth/passkey/register', {
    cookie: `${user.cookie}; ${challengeOf(opts.headers)}`,
    body: await auth.register(opts.json),
    headers,
  });
}

async function login(env: Bindings, auth: SoftAuthenticator, uv?: boolean) {
  const opts = await call(env, 'POST', '/api/auth/passkey/login-options');
  return call(env, 'POST', '/api/auth/passkey/login', { cookie: challengeOf(opts.headers), body: await auth.login(opts.json, uv) });
}

const list = async (env: Bindings, user: User) => (await call<PasskeyInfo[]>(env, 'GET', '/api/passkeys', { cookie: user.cookie })).json;

async function setup() {
  const env = makeEnv();
  const admin = await seedUser(env, { username: 'boss', name: '管理員', role: 'admin' });
  const org = await seedUser(env, { username: 'org1', name: '福委會' });
  const logs = async () => (await call<AuditLog[]>(env, 'GET', '/api/audit-logs', { cookie: admin.cookie })).json;
  return { env, admin, org, logs };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('通行金鑰新增與登入', () => {
  it('新增後可以用通行金鑰登入，拿到跟密碼登入一樣的 Cookie', async () => {
    const { env, org, logs } = await setup();
    const auth = await makeAuthenticator();
    const created = await register(env, org, auth, { 'User-Agent': IPHONE_UA });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ id: auth.id, name: 'iPhone', lastUsedAt: null });
    await env.DB.prepare('UPDATE users SET session_ver = 2 WHERE id = ?').bind(org.id).run();

    const res = await login(env, auth);
    expect(res.status).toBe(200);
    const sessionCookie = cookieFrom(res.headers, 'ck_session')!;
    expect(sessionCookie).toMatch(/HttpOnly/);
    expect(sessionCookie).toMatch(/SameSite=Strict/);
    const s = (await verifySession(env.SESSION_SECRET, sessionCookie.split(';')[0].split('=')[1], Date.now()))!;
    expect(s).toMatchObject({ t: 'u', id: org.id, ver: 2 });
    expect(Math.abs(s.exp - (Date.now() + USER_SESSION_MS))).toBeLessThan(5000);

    const cookie = sessionCookie.split(';')[0];
    const me = await call<Me>(env, 'GET', '/api/me', { cookie });
    expect(me.json).toEqual({ type: 'user', id: org.id, username: 'org1', name: '福委會', role: 'organizer' });
    expect((await login(env, auth)).status).toBe(200);

    const [pk] = (await call<PasskeyInfo[]>(env, 'GET', '/api/passkeys', { cookie })).json;
    expect(pk.lastUsedAt).not.toBeNull();
    expect((await logs()).map(l => [l.actor, l.action, l.target])).toEqual([
      ['福委會（org1）', 'passkey_login', 'iPhone'],
      ['福委會（org1）', 'passkey_login', 'iPhone'],
      ['福委會（org1）', 'passkey_register', 'iPhone'],
    ]);
  });

  it('驗證後清掉挑戰 Cookie', async () => {
    const { env } = await setup();
    const res = await login(env, await makeAuthenticator());
    expect(cookieFrom(res.headers, 'ck_pk')).toMatch(/Max-Age=0/);
  });

  it('不是本系統的通行金鑰回 401 passkey_not_found，不發 Cookie', async () => {
    const { env } = await setup();
    const res = await login(env, await makeAuthenticator());
    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe('passkey_not_found');
    expect(cookieFrom(res.headers, 'ck_session')).toBeUndefined();
  });

  it('用別的私鑰簽的登入回應被拒絕', async () => {
    const { env, org } = await setup();
    const auth = await makeAuthenticator();
    await register(env, org, auth);
    const imposter = await makeAuthenticator({ credentialId: auth.id, userHandle: b64urlEncode(new TextEncoder().encode(org.id)) });
    const res = await login(env, imposter);
    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe('invalid');
    expect(cookieFrom(res.headers, 'ck_session')).toBeUndefined();
  });

  it('沒有通過使用者驗證（Face ID、指紋）的裝置不能新增', async () => {
    const { env, org } = await setup();
    const res = await register(env, org, await makeAuthenticator({ uv: false }));
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('passkey_invalid');
    expect(await list(env, org)).toEqual([]);
  });

  it('登入時沒有通過使用者驗證（Face ID、指紋）被拒絕', async () => {
    const { env, org } = await setup();
    const auth = await makeAuthenticator();
    await register(env, org, auth);
    const res = await login(env, auth, false);
    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe('invalid');
    expect(cookieFrom(res.headers, 'ck_session')).toBeUndefined();
  });

  it('停用的帳號不能用通行金鑰登入', async () => {
    const { env, admin, org } = await setup();
    const auth = await makeAuthenticator();
    await register(env, org, auth);
    await call(env, 'PATCH', `/api/users/${org.id}`, { cookie: admin.cookie, body: { disabled: true } });
    const res = await login(env, auth);
    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe('disabled');
    expect(cookieFrom(res.headers, 'ck_session')).toBeUndefined();
  });
});

describe('通行金鑰的挑戰值', () => {
  it('沒有挑戰 Cookie 或被竄改時回 400 challenge_expired', async () => {
    const { env } = await setup();
    const auth = await makeAuthenticator();
    const opts = await call(env, 'POST', '/api/auth/passkey/login-options');
    const body = await auth.login(opts.json);
    const missing = await call(env, 'POST', '/api/auth/passkey/login', { body });
    expect(missing.status).toBe(400);
    expect(missing.json.error.code).toBe('challenge_expired');
    const tampered = challengeOf(opts.headers).slice(0, -2) + 'xx';
    expect((await call(env, 'POST', '/api/auth/passkey/login', { cookie: tampered, body })).json.error.code).toBe('challenge_expired');
  });

  it('超過 5 分鐘就失效', async () => {
    const { env, org } = await setup();
    const auth = await makeAuthenticator();
    await register(env, org, auth);
    vi.useFakeTimers({ toFake: ['Date'] });
    const opts = await call(env, 'POST', '/api/auth/passkey/login-options');
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1000);
    const res = await call(env, 'POST', '/api/auth/passkey/login', { cookie: challengeOf(opts.headers), body: await auth.login(opts.json) });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('challenge_expired');
  });

  it('新增用的挑戰不能拿來登入，登入用的也不能拿來新增', async () => {
    const { env, org } = await setup();
    const auth = await makeAuthenticator();
    await register(env, org, auth);
    const reg = await call(env, 'POST', '/api/auth/passkey/register-options', { cookie: org.cookie });
    const asLogin = await call(env, 'POST', '/api/auth/passkey/login', {
      cookie: challengeOf(reg.headers),
      body: await auth.login({ challenge: reg.json.challenge, rpId: 'localhost' }),
    });
    expect(asLogin.json.error.code).toBe('challenge_expired');

    const other = await makeAuthenticator();
    const lo = await call(env, 'POST', '/api/auth/passkey/login-options');
    const asRegister = await call(env, 'POST', '/api/auth/passkey/register', {
      cookie: `${org.cookie}; ${challengeOf(lo.headers)}`,
      body: await other.register({ ...reg.json, challenge: lo.json.challenge }),
    });
    expect(asRegister.json.error.code).toBe('challenge_expired');
    expect(await list(env, org)).toHaveLength(1);
  });

  it('別人的新增挑戰不能拿來幫自己新增', async () => {
    const { env, admin, org } = await setup();
    const opts = await call(env, 'POST', '/api/auth/passkey/register-options', { cookie: admin.cookie });
    const res = await call(env, 'POST', '/api/auth/passkey/register', {
      cookie: `${org.cookie}; ${challengeOf(opts.headers)}`,
      body: await (await makeAuthenticator()).register(opts.json),
    });
    expect(res.json.error.code).toBe('challenge_expired');
    expect(await list(env, org)).toEqual([]);
  });
});

describe('通行金鑰的權限', () => {
  it('沒登入不能新增，回 401', async () => {
    const env = makeEnv();
    expect((await call(env, 'POST', '/api/auth/passkey/register-options')).status).toBe(401);
    expect((await call(env, 'POST', '/api/auth/passkey/register', { body: {} })).status).toBe(401);
    expect((await call(env, 'GET', '/api/passkeys')).status).toBe(401);
  });

  it('報到人員帳號不能新增，回 403', async () => {
    const { env, org } = await setup();
    const ev = await seedEvent(env, { ownerId: org.id });
    const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01' });
    expect((await call(env, 'POST', '/api/auth/passkey/register-options', { cookie: staff.cookie })).status).toBe(403);
  });

  it('只列出自己的通行金鑰，刪除別人的回 404 且不會被刪掉', async () => {
    const { env, admin, org, logs } = await setup();
    const mine = await makeAuthenticator();
    const theirs = await makeAuthenticator();
    await register(env, admin, mine);
    await register(env, org, theirs);
    expect((await list(env, admin)).map(p => p.id)).toEqual([mine.id]);

    const denied = await call(env, 'DELETE', `/api/passkeys/${theirs.id}`, { cookie: admin.cookie });
    expect(denied.status).toBe(404);
    expect((await list(env, org)).map(p => p.id)).toEqual([theirs.id]);
    expect((await login(env, theirs)).status).toBe(200);

    expect((await call(env, 'DELETE', `/api/passkeys/${mine.id}`, { cookie: admin.cookie })).status).toBe(200);
    expect(await list(env, admin)).toEqual([]);
    expect((await login(env, mine)).json.error.code).toBe('passkey_not_found');
    expect((await logs()).filter(l => l.action === 'passkey_delete').map(l => [l.actor, l.target])).toEqual([['管理員（boss）', '其他裝置']]);
  });

  it('管理員重設密碼時一併刪除對方的通行金鑰，不影響其他人', async () => {
    const { env, admin, org } = await setup();
    const orgKey = await makeAuthenticator();
    const adminKey = await makeAuthenticator();
    await register(env, org, orgKey);
    await register(env, admin, adminKey);
    expect((await call(env, 'POST', `/api/users/${org.id}/reset-password`, { cookie: admin.cookie })).status).toBe(200);
    expect((await login(env, orgKey)).json.error.code).toBe('passkey_not_found');
    expect((await login(env, adminKey)).status).toBe(200);
  });
});
