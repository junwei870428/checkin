import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PassedSnapshot } from '../src/shared/checkin';
import type { StaffAccount } from '../src/shared/events-admin';
import { fmtAgo } from '../src/web/format';
import { call, makeEnv, seedEmployees, seedEvent, seedScan, seedStaff, seedUser } from './helpers/d1';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const T0 = Date.UTC(2027, 2, 5, 10);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setup() {
  const env = makeEnv();
  const owner = await seedUser(env);
  const other = await seedUser(env);
  const ev = await seedEvent(env, { ownerId: owner.id, code: 'XMAS', endAt: T0 + 5 * HOUR });
  const otherEv = await seedEvent(env, { ownerId: other.id, code: 'SPRING', endAt: T0 + 5 * HOUR });
  await seedEmployees(env, [{ empNo: '001023', name: '王小明' }]);
  const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01', holder: '王小明', empNo: '001023', pin: '111111' });
  const [checkin, gift] = ev.stationIds as [string, string];
  const report = (station: string, pending: number | string, cookie = staff.cookie) =>
    call<PassedSnapshot>(env, 'GET', `/api/checkin/passed?after=0&station=${station}&pending=${pending}`, { cookie });
  const list = async () => (await call<StaffAccount[]>(env, 'GET', `/api/events/${ev.id}/staff`, { cookie: owner.cookie })).json;
  const lastSeen = async () => (await list()).find(x => x.id === staff.id)!.lastSeen;
  return { env, owner, other, ev, otherEv, staff, checkin, gift, report, list, lastSeen };
}

describe('報到端定期回報，後台帳號清單顯示最後連線', () => {
  it('回報後看得到時間、關卡與沒上傳的筆數，其他帳號不受影響', async () => {
    const s = await setup();
    await seedStaff(s.env, { eventId: s.ev.id, account: 'XMAS-02' });
    expect((await s.report(s.gift, 3)).status).toBe(200);
    expect((await s.list()).map(x => [x.account, x.lastSeen])).toEqual([
      ['XMAS-01', { agoMs: 0, station: '領取禮品', pending: 3 }],
      ['XMAS-02', null],
    ]);
  });

  it('同一個帳號一分鐘內再回報不會更新，滿一分鐘才更新', async () => {
    const s = await setup();
    await s.report(s.checkin, 0);
    vi.setSystemTime(T0 + MIN - 1);
    await s.report(s.gift, 2);
    expect(await s.lastSeen()).toEqual({ agoMs: MIN - 1, station: '入場報到', pending: 0 });
    vi.setSystemTime(T0 + MIN);
    await s.report(s.gift, 2);
    expect(await s.lastSeen()).toEqual({ agoMs: 0, station: '領取禮品', pending: 2 });
  });

  it('補送完馬上關掉手機，後台不會一直顯示還有紀錄沒上傳', async () => {
    const s = await setup();
    await s.report(s.checkin, 3);
    vi.setSystemTime(T0 + 10 * SEC);
    await s.report(s.checkin, 0);
    expect(await s.lastSeen()).toEqual({ agoMs: 0, station: '入場報到', pending: 0 });
  });

  it('登入後還沒選關卡就看得到登入過，選了關卡馬上顯示是哪一關', async () => {
    const s = await setup();
    expect(await s.lastSeen()).toBeNull();
    await call(s.env, 'POST', '/api/auth/staff-login', { body: { account: 'XMAS-01', pin: '111111' } });
    expect(await s.lastSeen()).toEqual({ agoMs: 0, station: null, pending: 0 });
    vi.setSystemTime(T0 + 5 * SEC);
    await s.report(s.checkin, 0);
    expect(await s.lastSeen()).toEqual({ agoMs: 0, station: '入場報到', pending: 0 });
  });

  it('掃識別證登入也算登入過，PIN 碼輸錯不算', async () => {
    const s = await setup();
    await call(s.env, 'POST', '/api/auth/staff-login', { body: { account: 'XMAS-01', pin: '999999' } });
    expect(await s.lastSeen()).toBeNull();
    await call(s.env, 'POST', '/api/auth/badge-login', { body: { empNo: '001023' } });
    expect(await s.lastSeen()).toEqual({ agoMs: 0, station: null, pending: 0 });
  });

  it('再次登入不會蓋掉上次回報的關卡與沒上傳的筆數', async () => {
    const s = await setup();
    await s.report(s.checkin, 3);
    vi.setSystemTime(T0 + 10 * MIN);
    await call(s.env, 'POST', '/api/auth/staff-login', { body: { account: 'XMAS-01', pin: '111111' } });
    expect(await s.lastSeen()).toEqual({ agoMs: 10 * MIN, station: '入場報到', pending: 3 });
  });

  it('停用、改使用人之後，回傳的帳號仍帶著最後連線', async () => {
    const s = await setup();
    await s.report(s.checkin, 1);
    for (const body of [{ holder: '李小華' }, { action: 'disable' }]) {
      const res = await call<StaffAccount>(s.env, 'PATCH', `/api/staff/${s.staff.id}`, { cookie: s.owner.cookie, body });
      expect(res.json.lastSeen).toEqual({ agoMs: 0, station: '入場報到', pending: 1 });
    }
  });

  it('關卡改名後顯示新名稱，關卡刪除後顯示已刪除，不會說成還沒選關卡', async () => {
    const s = await setup();
    await s.report(s.gift, 0);
    await s.env.DB.prepare("UPDATE stations SET name = '領紅包' WHERE id = ?").bind(s.gift).run();
    expect((await s.lastSeen())!.station).toBe('領紅包');
    await s.env.DB.prepare('DELETE FROM stations WHERE id = ?').bind(s.gift).run();
    expect(await s.lastSeen()).toEqual({ agoMs: 0, station: '關卡已刪除', pending: 0 });
  });
});

describe('不會記錄的回報', () => {
  it('筆數格式錯誤或關卡不屬於這場活動時不記錄，報到端照樣拿到離線資料', async () => {
    const s = await setup();
    await seedScan(s.env, { eventId: s.ev.id, stationId: s.checkin, empNo: '001023' });
    const bad: Array<[string, string]> = [[s.checkin, ''], [s.checkin, '-1'], [s.checkin, '1.5'], [s.checkin, 'abc'], [s.otherEv.stationIds[0], '0'], ['no-such-station', '0']];
    for (const [station, pending] of bad) {
      const res = await s.report(station, pending);
      expect(res.status).toBe(200);
      expect(res.json.items).toEqual([[s.checkin, '001023']]);
    }
    expect((await call(s.env, 'GET', '/api/checkin/passed', { cookie: s.staff.cookie })).status).toBe(200);
    expect(await s.lastSeen()).toBeNull();
  });

  it('後台帳號直接掃描不記錄，未登入與已停用的帳號回 401', async () => {
    const s = await setup();
    const byUser = await call(s.env, 'GET', `/api/events/${s.ev.id}/checkin/passed?after=0&station=${s.checkin}&pending=2`, { cookie: s.owner.cookie });
    expect(byUser.status).toBe(200);
    expect((await s.report(s.checkin, 2, '')).status).toBe(401);
    await call(s.env, 'PATCH', `/api/staff/${s.staff.id}`, { cookie: s.owner.cookie, body: { action: 'disable' } });
    expect((await s.report(s.checkin, 2)).status).toBe(401);
    expect(await s.lastSeen()).toBeNull();
  });

  it('別的承辦人看不到這場活動的帳號，不存在的活動回 404', async () => {
    const s = await setup();
    for (const id of [s.ev.id, 'no-such-event']) {
      expect((await call(s.env, 'GET', `/api/events/${id}/staff`, { cookie: s.other.cookie })).status).toBe(404);
    }
  });

  it('資料庫寫不進去時，報到端仍拿得到離線資料', async () => {
    const s = await setup();
    await seedScan(s.env, { eventId: s.ev.id, stationId: s.checkin, empNo: '001023' });
    await s.env.DB.prepare("CREATE TRIGGER no_write BEFORE UPDATE ON staff_accounts BEGIN SELECT RAISE(ABORT, 'quota'); END").run();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await s.report(s.checkin, 1);
    expect(res.status).toBe(200);
    expect(res.json.items).toEqual([[s.checkin, '001023']]);
    expect(await s.lastSeen()).toBeNull();
  });
});

describe('fmtAgo', () => {
  it.each([
    [-30 * SEC, '剛剛'],
    [59 * SEC, '剛剛'],
    [MIN, '1 分鐘前'],
    [HOUR - 1, '59 分鐘前'],
    [HOUR, '1 小時前'],
    [24 * HOUR - 1, '23 小時前'],
    [24 * HOUR, '1 天前'],
  ])('相差 %d 毫秒顯示「%s」', (ms, text) => {
    expect(fmtAgo(ms)).toBe(text);
  });
});
