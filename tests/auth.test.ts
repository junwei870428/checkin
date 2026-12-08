import { describe, expect, it, vi } from 'vitest';
import { checkCredential, fmtTaipeiTime, LOCK_MS, MAX_FAILS, signSession, verifySession, type SessionPayload } from '../src/worker/auth';
import { makeEnv, seedUser } from './helpers/d1';

const SECRET = 'test-secret';
const NOW = 1_764_000_000_000;
const payload: SessionPayload = { t: 's', id: 'staff-1', ver: 2, exp: NOW + 60_000 };

describe('signSession / verifySession', () => {
  it('簽章後可驗證並取回內容', async () => {
    const token = await signSession(SECRET, payload);
    expect(await verifySession(SECRET, token, NOW)).toEqual(payload);
  });

  it('過期的 Cookie 驗證失敗', async () => {
    const token = await signSession(SECRET, payload);
    expect(await verifySession(SECRET, token, payload.exp)).toBeNull();
  });

  it('不同 secret 簽的 Cookie 驗證失敗', async () => {
    const token = await signSession('other-secret', payload);
    expect(await verifySession(SECRET, token, NOW)).toBeNull();
  });

  it('竄改內容後驗證失敗', async () => {
    const token = await signSession(SECRET, payload);
    const [, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...payload, id: 'staff-2' })).toString('base64url');
    expect(await verifySession(SECRET, `${forged}.${sig}`, NOW)).toBeNull();
  });

  it('格式錯誤或沒有 Cookie 回傳 null', async () => {
    expect(await verifySession(SECRET, undefined, NOW)).toBeNull();
    expect(await verifySession(SECRET, 'abc', NOW)).toBeNull();
    expect(await verifySession(SECRET, 'a.b.c', NOW)).toBeNull();
  });
});

describe('checkCredential 的鎖定', () => {
  const INVALID = { ok: false, code: 'invalid', message: '帳號或密碼錯誤' };
  const lockedAt = (until: number) => ({ ok: false, code: 'locked', message: `此帳號已鎖定，請於 ${fmtTaipeiTime(until)} 後再試` });

  async function setup() {
    const env = makeEnv();
    const u = await seedUser(env, { username: 'boss' });
    const stale = (await env.DB.prepare('SELECT id, pwd_salt AS salt, pwd_hash AS hash, disabled, session_ver FROM users WHERE id = ?')
      .bind(u.id).first<NonNullable<Parameters<typeof checkCredential>[2]>>())!;
    const attempt = (secret: string, now = NOW) => checkCredential(env, 'users', stale, secret, now, '帳號或密碼錯誤');
    const state = () => env.DB.prepare('SELECT fails, lock_until FROM users WHERE id = ?').bind(u.id).first();
    return { env, u, attempt, state };
  }

  it('前 4 次輸錯只累加次數，第 5 次鎖定 15 分鐘並把次數歸零', async () => {
    const { attempt, state } = await setup();
    for (let i = 1; i < MAX_FAILS; i++) {
      expect(await attempt('wrong')).toEqual(INVALID);
      expect(await state()).toEqual({ fails: i, lock_until: 0 });
    }
    expect(await attempt('wrong')).toEqual({ ok: false, code: 'locked', message: `輸入錯誤次數過多，此帳號已鎖定至 ${fmtTaipeiTime(NOW + LOCK_MS)}` });
    expect(await state()).toEqual({ fails: 0, lock_until: NOW + LOCK_MS });
    expect(LOCK_MS).toBe(15 * 60_000);
  });

  it('已經輸錯 4 次，第 5 次輸入正確的密碼可以通過，次數歸零', async () => {
    const { u, attempt, state } = await setup();
    for (let i = 1; i < MAX_FAILS; i++) await attempt('wrong');
    expect(await attempt(u.password)).toMatchObject({ ok: true, row: { id: u.id } });
    expect(await state()).toEqual({ fails: 0, lock_until: 0 });
  });

  it('鎖定中：輸錯不會解除鎖定也不累加次數，輸入正確的密碼也被拒絕', async () => {
    const { u, attempt, state } = await setup();
    for (let i = 0; i < MAX_FAILS; i++) await attempt('wrong');
    const locked = { fails: 0, lock_until: NOW + LOCK_MS };
    expect(await attempt('wrong', NOW + 1000)).toEqual(lockedAt(NOW + LOCK_MS));
    expect(await state()).toEqual(locked);
    expect(await attempt(u.password, NOW + 1000)).toEqual(lockedAt(NOW + LOCK_MS));
    expect(await state()).toEqual(locked);
  });

  it('鎖定到期後重新有 5 次機會；輸錯不會把鎖定時間寫成 0，輸入正確才清除', async () => {
    const { u, attempt, state } = await setup();
    for (let i = 0; i < MAX_FAILS; i++) await attempt('wrong');
    const later = NOW + LOCK_MS;
    for (let i = 1; i < MAX_FAILS; i++) {
      expect(await attempt('wrong', later)).toEqual(INVALID);
      expect(await state()).toEqual({ fails: i, lock_until: later });
    }
    expect(await attempt(u.password, later)).toMatchObject({ ok: true });
    expect(await state()).toEqual({ fails: 0, lock_until: 0 });
  });

  it('同時送出 20 次錯誤的密碼：只有前 4 次算輸錯，其餘都被鎖定擋下，之後正確的密碼也被拒絕', async () => {
    const { u, attempt, state } = await setup();
    const codes = (await Promise.all(Array.from({ length: 20 }, () => attempt('wrong')))).map(r => (r.ok ? 'ok' : r.code));
    expect(codes.filter(c => c === 'invalid')).toHaveLength(MAX_FAILS - 1);
    expect(codes.filter(c => c === 'locked')).toHaveLength(20 - (MAX_FAILS - 1));
    expect(await state()).toEqual({ fails: 0, lock_until: NOW + LOCK_MS });
    expect(await attempt(u.password, NOW + 1000)).toEqual(lockedAt(NOW + LOCK_MS));
  });

  it('已經輸錯 4 次時同時送出正確與錯誤的密碼：先記下嘗試的那一個決定結果，正確的先到就登入並清除鎖定，錯誤的先到就鎖定', async () => {
    const tooMany = { ok: false, code: 'locked', message: `輸入錯誤次數過多，此帳號已鎖定至 ${fmtTaipeiTime(NOW + LOCK_MS)}` };

    const a = await setup();
    for (let i = 1; i < MAX_FAILS; i++) await a.attempt('wrong');
    const [good, late] = await Promise.all([a.attempt(a.u.password), a.attempt('wrong')]);
    expect(good).toMatchObject({ ok: true, row: { id: a.u.id } });
    expect(late).toEqual(lockedAt(NOW + LOCK_MS));
    expect(await a.state()).toEqual({ fails: 0, lock_until: 0 });

    const b = await setup();
    for (let i = 1; i < MAX_FAILS; i++) await b.attempt('wrong');
    const [bad, refused] = await Promise.all([b.attempt('wrong'), b.attempt(b.u.password)]);
    expect(bad).toEqual(tooMany);
    expect(refused).toEqual(lockedAt(NOW + LOCK_MS));
    expect(await b.state()).toEqual({ fails: 0, lock_until: NOW + LOCK_MS });
  });

  it('讀到帳號資料後帳號被刪除：回帳號或密碼錯誤，不丟例外', async () => {
    const { env, u, attempt } = await setup();
    await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(u.id).run();
    expect(await attempt(u.password)).toEqual(INVALID);
    expect(await attempt('wrong')).toEqual(INVALID);
  });

  it('輸錯時只送出一句 UPDATE：次數在資料庫裡加一，而且只在沒有鎖定時才寫入', async () => {
    const { env, attempt } = await setup();
    const prepare = vi.spyOn(env.DB, 'prepare');
    await attempt('wrong');
    const writes = prepare.mock.calls.map(c => c[0].replace(/\s+/g, ' ')).filter(sql => !sql.startsWith('SELECT'));
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatch(/^UPDATE users SET fails = CASE WHEN fails \+ 1 >= /);
    expect(writes[0]).toMatch(/ WHERE id = \? AND lock_until <= \? RETURNING /);
    expect(writes[0]).not.toMatch(/lock_until = [0?]/);
  });
});
