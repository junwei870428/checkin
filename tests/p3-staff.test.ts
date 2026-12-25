import { describe, expect, it } from 'vitest';
import { STAFF_GRACE_MS } from '../src/shared/event';
import type { StaffAccount, StaffSecret } from '../src/shared/events-admin';
import { call, makeEnv, seedEmployees, seedEvent, seedStaff, seedUser } from './helpers/d1';

const HOUR = 3600_000;

async function setup(o: { endAt?: number } = {}) {
  const env = makeEnv();
  const owner = await seedUser(env);
  const other = await seedUser(env);
  const ev = await seedEvent(env, { ownerId: owner.id, code: 'XMAS', ...(o.endAt ? { startAt: o.endAt - 2 * HOUR, endAt: o.endAt } : {}) });
  return { env, owner, other, ev };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const list = async (s: Setup) => (await call<StaffAccount[]>(s.env, 'GET', `/api/events/${s.ev.id}/staff`, { cookie: s.owner.cookie })).json;
const login = (s: Setup, account: string, pin: string) => call(s.env, 'POST', '/api/auth/staff-login', { body: { account, pin } });
const create = (s: Setup, holders: unknown[], eventId = s.ev.id) =>
  call(s.env, 'POST', `/api/events/${eventId}/staff`, { cookie: s.owner.cookie, body: { holders } });
const badge = (s: Setup, empNo: string) => call(s.env, 'POST', '/api/auth/badge-login', { body: { empNo } });

describe('POST /api/events/:id/staff', () => {
  it('批次產生帳號與 6 位數 PIN，PIN 可以直接登入（帳號不分大小寫）', async () => {
    const s = await setup();
    const res = await call<StaffSecret[]>(s.env, 'POST', `/api/events/${s.ev.id}/staff`, { cookie: s.owner.cookie, body: { holders: ['王小明', '李小華', '陳大同'] } });
    expect(res.status).toBe(201);
    expect(res.json.map(x => x.account)).toEqual(['XMAS-01', 'XMAS-02', 'XMAS-03']);
    for (const x of res.json) expect(x.pin).toMatch(/^\d{6}$/);
    expect((await login(s, 'xmas-02', res.json[1].pin)).status).toBe(200);
  });

  it('流水號接在目前最大號之後，超過 99 自然變成 3 位數', async () => {
    const s = await setup();
    for (const account of ['XMAS-01', 'XMAS-98']) await seedStaff(s.env, { eventId: s.ev.id, account });
    const res = await call<StaffSecret[]>(s.env, 'POST', `/api/events/${s.ev.id}/staff`, { cookie: s.owner.cookie, body: { holders: ['王小明', '李小華', '陳大同'] } });
    expect(res.json.map(x => x.account)).toEqual(['XMAS-99', 'XMAS-100', 'XMAS-101']);
    expect((await list(s)).map(x => x.account)).toEqual(['XMAS-01', 'XMAS-98', 'XMAS-99', 'XMAS-100', 'XMAS-101']);
  });

  it('一次可產生 50 組', async () => {
    const s = await setup();
    const res = await call<StaffSecret[]>(s.env, 'POST', `/api/events/${s.ev.id}/staff`, { cookie: s.owner.cookie, body: { holders: Array.from({ length: 50 }, (_, i) => `人員${i + 1}`) } });
    expect(res.status).toBe(201);
    expect(res.json.at(-1)!.account).toBe('XMAS-50');
    expect(await list(s)).toHaveLength(50);
  });

  it('每組帳號依順序記下使用人，姓名前後空白會去掉', async () => {
    const s = await setup();
    const res = await call<StaffSecret[]>(s.env, 'POST', `/api/events/${s.ev.id}/staff`, { cookie: s.owner.cookie, body: { holders: [' 王小明 ', '李小華'] } });
    expect(res.json.map(x => [x.account, x.holder])).toEqual([['XMAS-01', '王小明'], ['XMAS-02', '李小華']]);
    expect((await list(s)).map(x => x.holder)).toEqual(['王小明', '李小華']);
  });

  it('填在職員工的工號時綁定工號、使用人帶入員工姓名；查不到或已離職的工號當作姓名', async () => {
    const s = await setup();
    await seedEmployees(s.env, [{ empNo: '11107017', name: '陳志明' }, { empNo: '11100001', name: '林已離', active: false }]);
    const res = await create(s, [' 11107017 ', '王小明', '99999999', '11100001']);
    expect(res.status).toBe(201);
    expect((res.json as StaffSecret[]).map(x => x.holder)).toEqual(['陳志明', '王小明', '99999999', '11100001']);
    expect((await list(s)).map(x => [x.account, x.holder, x.empNo])).toEqual([
      ['XMAS-01', '陳志明', '11107017'],
      ['XMAS-02', '王小明', null],
      ['XMAS-03', '99999999', null],
      ['XMAS-04', '11100001', null],
    ]);
  });

  it('同一場活動的工號不能重複：同一批重複或已經是其他帳號的使用人都回 400，不產生帳號；其他活動可以再用', async () => {
    const s = await setup();
    await seedEmployees(s.env, [{ empNo: '11107017', name: '陳志明' }]);
    const dup = await create(s, ['11107017', '王小明', '11107017']);
    expect(dup.status).toBe(400);
    expect(dup.json.error).toEqual({ code: 'duplicate_emp_no', message: '第 3 組：陳志明（11107017）和第 1 組重複' });
    expect(await list(s)).toEqual([]);

    await seedStaff(s.env, { eventId: s.ev.id, account: 'XMAS-01', holder: '陳志明', empNo: '11107017' });
    const taken = await create(s, ['王小明', '11107017']);
    expect(taken.status).toBe(400);
    expect(taken.json.error).toEqual({ code: 'duplicate_emp_no', message: '第 2 組：陳志明（11107017）已經是 XMAS-01 的使用人' });
    expect((await list(s)).map(x => x.account)).toEqual(['XMAS-01']);

    const spring = await seedEvent(s.env, { ownerId: s.owner.id, code: 'SPRING' });
    expect((await create(s, ['11107017'], spring.id)).status).toBe(201);
  });

  it.each([
    ['沒有 holders', { count: 3 }],
    ['空陣列', { holders: [] }],
    ['超過 50 組', { holders: Array.from({ length: 51 }, () => '王小明') }],
    ['有一組是空白', { holders: ['王小明', '  '] }],
    ['姓名超過 20 字', { holders: ['王'.repeat(21)] }],
    ['姓名不是字串', { holders: [123] }],
  ])('%s 回 400，不產生任何帳號', async (_, body) => {
    const s = await setup();
    const res = await call(s.env, 'POST', `/api/events/${s.ev.id}/staff`, { cookie: s.owner.cookie, body });
    expect(res.status).toBe(400);
    expect(await list(s)).toEqual([]);
  });

  it('活動已結束不能產生', async () => {
    const s = await setup({ endAt: Date.now() - HOUR });
    const res = await call(s.env, 'POST', `/api/events/${s.ev.id}/staff`, { cookie: s.owner.cookie, body: { holders: ['王小明'] } });
    expect(res.status).toBe(400);
    expect(res.json.error.message).toBe('活動已結束，不能再產生帳號');
  });

  it('其他承辦人的活動回 404', async () => {
    const s = await setup();
    const res = await call(s.env, 'POST', `/api/events/${s.ev.id}/staff`, { cookie: s.other.cookie, body: { holders: ['王小明'] } });
    expect(res.status).toBe(404);
    expect(await list(s)).toEqual([]);
  });
});

describe('GET /api/events/:id/staff', () => {
  it('列出帳號狀態，不含 PIN 與雜湊', async () => {
    const s = await setup();
    const a = await seedStaff(s.env, { eventId: s.ev.id, account: 'XMAS-01' });
    await seedStaff(s.env, { eventId: s.ev.id, account: 'XMAS-02', disabled: true });
    const res = await call<StaffAccount[]>(s.env, 'GET', `/api/events/${s.ev.id}/staff`, { cookie: s.owner.cookie });
    expect(res.status).toBe(200);
    expect(res.json[0]).toEqual({ id: a.id, account: 'XMAS-01', holder: '', empNo: null, disabled: false, lockUntil: 0, lastSeen: null });
    expect(res.json[1].disabled).toBe(true);
  });

  it('其他承辦人的活動與不存在的活動回 404', async () => {
    const s = await setup();
    for (const id of [s.ev.id, 'no-such-event']) {
      expect((await call(s.env, 'GET', `/api/events/${id}/staff`, { cookie: s.other.cookie })).status).toBe(404);
    }
  });
});

describe('POST /api/staff/:id/reset-pin', () => {
  it('回傳新 PIN：新 PIN 可登入、舊 PIN 與舊登入失效，並清除鎖定', async () => {
    const s = await setup();
    const a = await seedStaff(s.env, { eventId: s.ev.id, account: 'XMAS-01', pin: '111111' });
    await s.env.DB.prepare('UPDATE staff_accounts SET fails = 4, lock_until = ? WHERE id = ?').bind(Date.now() + HOUR, a.id).run();

    const res = await call<StaffSecret>(s.env, 'POST', `/api/staff/${a.id}/reset-pin`, { cookie: s.owner.cookie });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ id: a.id, account: 'XMAS-01' });
    expect(res.json.pin).toMatch(/^\d{6}$/);
    expect((await list(s))[0].lockUntil).toBe(0);
    expect((await call(s.env, 'GET', '/api/me', { cookie: a.cookie })).status).toBe(401);
    if (res.json.pin !== '111111') expect((await login(s, 'XMAS-01', '111111')).status).toBe(401);
    expect((await login(s, 'XMAS-01', res.json.pin)).status).toBe(200);
  });

  it('其他承辦人的帳號與不存在的帳號回 404', async () => {
    const s = await setup();
    const a = await seedStaff(s.env, { eventId: s.ev.id, account: 'XMAS-01', pin: '111111' });
    for (const id of [a.id, 'no-such-staff']) {
      const res = await call(s.env, 'POST', `/api/staff/${id}/reset-pin`, { cookie: s.other.cookie });
      expect(res.status).toBe(404);
      expect(res.json.error.message).toBe('找不到這個報到帳號');
    }
    expect((await login(s, 'XMAS-01', '111111')).status).toBe(200);
  });

  it('活動結束後的寬限時間內仍可重設', async () => {
    const s = await setup({ endAt: Date.now() - HOUR });
    const a = await seedStaff(s.env, { eventId: s.ev.id, account: 'XMAS-01' });
    expect((await call(s.env, 'POST', `/api/staff/${a.id}/reset-pin`, { cookie: s.owner.cookie })).status).toBe(200);
  });

  it('寬限時間過後回 400', async () => {
    const s = await setup({ endAt: Date.now() - STAFF_GRACE_MS - 1 });
    const a = await seedStaff(s.env, { eventId: s.ev.id, account: 'XMAS-01' });
    const res = await call(s.env, 'POST', `/api/staff/${a.id}/reset-pin`, { cookie: s.owner.cookie });
    expect(res.status).toBe(400);
    expect(res.json.error.message).toBe('報到帳號已失效，不能再重設 PIN 碼');
  });
});

describe('PATCH /api/staff/:id', () => {
  it('停用後舊登入立即失效、不能登入；啟用後可再登入', async () => {
    const s = await setup();
    const a = await seedStaff(s.env, { eventId: s.ev.id, account: 'XMAS-01', pin: '111111' });
    const off = await call<StaffAccount>(s.env, 'PATCH', `/api/staff/${a.id}`, { cookie: s.owner.cookie, body: { action: 'disable' } });
    expect(off.status).toBe(200);
    expect(off.json).toEqual({ id: a.id, account: 'XMAS-01', holder: '', empNo: null, disabled: true, lockUntil: 0, lastSeen: null });
    expect((await call(s.env, 'GET', '/api/me', { cookie: a.cookie })).status).toBe(401);
    expect((await login(s, 'XMAS-01', '111111')).json.error.code).toBe('disabled');

    const on = await call<StaffAccount>(s.env, 'PATCH', `/api/staff/${a.id}`, { cookie: s.owner.cookie, body: { action: 'enable' } });
    expect(on.json.disabled).toBe(false);
    expect((await login(s, 'XMAS-01', '111111')).status).toBe(200);
  });

  it('解鎖後可立即登入', async () => {
    const s = await setup();
    const a = await seedStaff(s.env, { eventId: s.ev.id, account: 'XMAS-01', pin: '111111' });
    await s.env.DB.prepare('UPDATE staff_accounts SET lock_until = ? WHERE id = ?').bind(Date.now() + HOUR, a.id).run();
    expect((await login(s, 'XMAS-01', '111111')).json.error.code).toBe('locked');
    const res = await call<StaffAccount>(s.env, 'PATCH', `/api/staff/${a.id}`, { cookie: s.owner.cookie, body: { action: 'unlock' } });
    expect(res.json.lockUntil).toBe(0);
    expect((await login(s, 'XMAS-01', '111111')).status).toBe(200);
  });

  it('不明的操作回 400，其他承辦人的帳號回 404', async () => {
    const s = await setup();
    const a = await seedStaff(s.env, { eventId: s.ev.id, account: 'XMAS-01' });
    expect((await call(s.env, 'PATCH', `/api/staff/${a.id}`, { cookie: s.owner.cookie, body: { action: 'delete' } })).status).toBe(400);
    expect((await call(s.env, 'PATCH', `/api/staff/${a.id}`, { cookie: s.other.cookie, body: { action: 'disable' } })).status).toBe(404);
    expect((await list(s))[0].disabled).toBe(false);
  });

  it('更換使用人：不會登出正在使用的裝置，空白姓名回 400', async () => {
    const s = await setup();
    const a = await seedStaff(s.env, { eventId: s.ev.id, account: 'XMAS-01', holder: '王小明' });
    const res = await call<StaffAccount>(s.env, 'PATCH', `/api/staff/${a.id}`, { cookie: s.owner.cookie, body: { holder: ' 李小華 ' } });
    expect(res.json).toMatchObject({ account: 'XMAS-01', holder: '李小華', disabled: false });
    expect((await call(s.env, 'GET', '/api/me', { cookie: a.cookie })).status).toBe(200);
    expect((await call(s.env, 'PATCH', `/api/staff/${a.id}`, { cookie: s.owner.cookie, body: { holder: ' ' } })).status).toBe(400);
    expect((await list(s))[0].holder).toBe('李小華');
  });

  it('更換使用人：填工號綁定或改綁另一個工號，改填姓名解除綁定；同活動其他帳號的工號回 400', async () => {
    const s = await setup();
    await seedEmployees(s.env, [{ empNo: '11107017', name: '陳志明' }, { empNo: '11107018', name: '張美玲' }, { empNo: '11107019', name: '吳建宏' }]);
    const a = await seedStaff(s.env, { eventId: s.ev.id, account: 'XMAS-01', holder: '王小明' });
    await seedStaff(s.env, { eventId: s.ev.id, account: 'XMAS-02', holder: '張美玲', empNo: '11107018' });
    const rename = (holder: string) => call(s.env, 'PATCH', `/api/staff/${a.id}`, { cookie: s.owner.cookie, body: { holder } });

    expect((await rename(' 11107017 ')).json).toMatchObject({ account: 'XMAS-01', holder: '陳志明', empNo: '11107017' });
    expect((await badge(s, '11107017')).status).toBe(200);

    expect((await rename('11107019')).json).toMatchObject({ holder: '吳建宏', empNo: '11107019' });
    expect((await badge(s, '11107017')).status).toBe(401);
    expect((await badge(s, '11107019')).status).toBe(200);

    const dup = await rename('11107018');
    expect(dup.status).toBe(400);
    expect(dup.json.error).toEqual({ code: 'duplicate_emp_no', message: '張美玲（11107018）已經是 XMAS-02 的使用人' });
    expect((await list(s)).find(x => x.id === a.id)).toMatchObject({ holder: '吳建宏', empNo: '11107019' });

    expect((await rename('李小華')).json).toMatchObject({ holder: '李小華', empNo: null });
    expect((await badge(s, '11107019')).status).toBe(401);
  });
});
