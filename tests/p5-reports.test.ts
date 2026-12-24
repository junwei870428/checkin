import { describe, expect, it } from 'vitest';
import { utils } from 'xlsx';
import type { Scope } from '../src/shared/event';
import { rosterActor, type EventBreakdown, type EventRoster, type EventSummary } from '../src/shared/reports';
import type { Bindings } from '../src/worker/env';
import { buildRosterWorkbook } from '../src/web/export';
import { serializeScope } from '../src/worker/scope';
import { call, makeEnv, seedEmployees, seedEvent, seedScan, seedStaff, seedUser } from './helpers/d1';

const T = Date.now() - 1800_000;

async function setup(o: { startAt?: number; endAt?: number; rehearsal?: boolean } = {}) {
  const env = makeEnv();
  await seedEmployees(env, [
    { empNo: '001', name: '王小明', plant: '台中廠', dept: '資訊室' },
    { empNo: '002', name: '李小華', plant: '台中廠', dept: '資訊室' },
    { empNo: '003', name: '陳大同', plant: '台中廠', dept: '人資室' },
    { empNo: '004', name: '林美玲', plant: '高雄廠', dept: '資訊室' },
    { empNo: '005', name: '張志明', plant: '高雄廠', dept: '資訊室', active: false },
  ]);
  const owner = await seedUser(env);
  const ev = await seedEvent(env, { ownerId: owner.id, endAt: Date.now() + 86_400_000 * 2, ...o });
  const [checkin, gift] = ev.stationIds;
  const scan = (stationId: string, empNo: string, x: Partial<Parameters<typeof seedScan>[1]> = {}) =>
    seedScan(env, { eventId: ev.id, stationId, empNo, scannedAt: T, ...x });
  await scan(checkin, '001', { manual: true, byAccount: 'XMAS-02' });
  await scan(checkin, '002', { scannedAt: T + 1000 });
  await scan(checkin, '004');
  await scan(checkin, '005');
  await scan(checkin, '003', { voided: true });
  await scan(checkin, '003', { rehearsal: true });
  await scan(gift, '001');
  return { env, owner, ev, checkin, gift };
}

async function setScope(env: Bindings, eventId: string, scope: Scope) {
  const { scope_type, scope_values } = serializeScope(scope);
  await env.DB.prepare('UPDATE events SET scope_type = ?, scope_values = ? WHERE id = ?').bind(scope_type, scope_values, eventId).run();
}

const STATIONS = (checkin: string, gift: string) => [
  { id: checkin, name: '入場報到', kind: 'checkin' },
  { id: gift, name: '領取禮品', kind: 'gift' },
];

describe('GET /api/events/:id/summary', () => {
  it('回傳各關卡已通過人數；total=1 時另回傳應到人數，兩者都含已停用但有正式紀錄的人', async () => {
    const { env, owner, ev, checkin, gift } = await setup();
    const res = await call<EventSummary>(env, 'GET', `/api/events/${ev.id}/summary`, { cookie: owner.cookie });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      stations: STATIONS(checkin, gift).map((s, i) => ({ ...s, passed: [4, 1][i], giftMode: 'souvenir', giftQuantity: null, prizeCount: 0 })),
    });

    const withTotal = await call<EventSummary>(env, 'GET', `/api/events/${ev.id}/summary?total=1`, { cookie: owner.cookie });
    expect(withTotal.json.total).toBe(5);
    expect(withTotal.json.rehearsal).toBeUndefined();
  });

  it('演練模式中另回傳各關卡演練人數，不含已撤銷的演練紀錄', async () => {
    const { env, owner, ev, checkin, gift } = await setup({ startAt: Date.now() + 86_400_000, rehearsal: true });
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '004', rehearsal: true, voided: true });
    const res = await call<EventSummary>(env, 'GET', `/api/events/${ev.id}/summary`, { cookie: owner.cookie });
    expect(res.json.rehearsal).toEqual({ [checkin]: 1, [gift]: 0 });
  });

  it('尚未開始且沒開演練模式時不回傳演練人數', async () => {
    const { env, owner, ev } = await setup({ startAt: Date.now() + 86_400_000 });
    const res = await call<EventSummary>(env, 'GET', `/api/events/${ev.id}/summary`, { cookie: owner.cookie });
    expect(res.json.rehearsal).toBeUndefined();
  });

  it('total 不是 1 時回 400', async () => {
    const { env, owner, ev } = await setup();
    const res = await call(env, 'GET', `/api/events/${ev.id}/summary?total=yes`, { cookie: owner.cookie });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('bad_request');
  });
});

describe('GET /api/events/:id/breakdown', () => {
  it('依廠別、部門回傳應到與各關卡通過數，含廠別小計與已停用但有正式紀錄的人', async () => {
    const { env, owner, ev, checkin, gift } = await setup();
    const res = await call<EventBreakdown>(env, 'GET', `/api/events/${ev.id}/breakdown`, { cookie: owner.cookie });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      stations: STATIONS(checkin, gift),
      plants: [
        {
          plant: '台中廠', expected: 3, passed: [2, 1],
          depts: [
            { dept: '人資室', expected: 1, passed: [0, 0] },
            { dept: '資訊室', expected: 2, passed: [2, 1] },
          ],
        },
        { plant: '高雄廠', expected: 2, passed: [2, 0], depts: [{ dept: '資訊室', expected: 2, passed: [2, 0] }] },
      ],
    });
  });

  it('範圍內沒有人時回傳空的廠別列表', async () => {
    const { env, owner } = await setup();
    const ev = await seedEvent(env, { ownerId: owner.id, scope: { type: 'list' } });
    const res = await call<EventBreakdown>(env, 'GET', `/api/events/${ev.id}/breakdown`, { cookie: owner.cookie });
    expect(res.json.plants).toEqual([]);
  });
});

describe('GET /api/events/:id/roster', () => {
  it('回傳應到的人與各關卡的正式通過紀錄，依廠別、部門、工號排序，已停用但有紀錄的人標示原因', async () => {
    const { env, owner, ev, checkin, gift } = await setup();
    const res = await call<EventRoster>(env, 'GET', `/api/events/${ev.id}/roster`, { cookie: owner.cookie });
    expect(res.status).toBe(200);
    const pass = (at: number, by = 'TEST-01', manual = false) => ({ id: expect.any(String), at, by, byHolder: '', byUser: false, manual, prize: null });
    expect(res.json).toEqual({
      stations: STATIONS(checkin, gift),
      people: [
        { empNo: '003', name: '陳大同', plant: '台中廠', dept: '人資室', adhoc: false, former: null, passes: {} },
        { empNo: '001', name: '王小明', plant: '台中廠', dept: '資訊室', adhoc: false, former: null, passes: { [checkin]: pass(T, 'XMAS-02', true), [gift]: pass(T) } },
        { empNo: '002', name: '李小華', plant: '台中廠', dept: '資訊室', adhoc: false, former: null, passes: { [checkin]: pass(T + 1000) } },
        { empNo: '004', name: '林美玲', plant: '高雄廠', dept: '資訊室', adhoc: false, former: null, passes: { [checkin]: pass(T) } },
        { empNo: '005', name: '張志明', plant: '高雄廠', dept: '資訊室', adhoc: false, former: 'inactive', passes: { [checkin]: pass(T) } },
      ],
      voids: [
        {
          empNo: '003', name: '陳大同', plant: '台中廠', dept: '人資室', stationId: checkin,
          at: T, by: 'TEST-01', byHolder: '', voidedAt: T, voidedBy: 'TEST-01', voidedByHolder: '',
        },
      ],
    });
  });

  it('後台帳號刷的紀錄：處理帳號是那個帳號目前的登入帳號，處理人員是刷的當下存的名稱；帳號資料不在時兩欄都用存下的名稱；畫面上仍只顯示名稱', async () => {
    const { env, owner, ev, gift } = await setup();
    const amy = await seedUser(env, { username: 'amy', name: '林承辦' });
    await seedScan(env, { eventId: ev.id, stationId: gift, empNo: '002', scannedAt: T, byAccount: '林承辦', byUserId: amy.id });
    await seedScan(env, { eventId: ev.id, stationId: gift, empNo: '003', scannedAt: T, byAccount: '已經不在的人', byUserId: 'no-such-user' });
    await seedScan(env, { eventId: ev.id, stationId: gift, empNo: '004', scannedAt: T, byAccount: 'XMAS-03', byHolder: '陳小美' });
    const passes = async () => {
      const r = (await call<EventRoster>(env, 'GET', `/api/events/${ev.id}/roster`, { cookie: owner.cookie })).json;
      return Object.fromEntries(r.people.filter(p => p.passes[gift]).map(p => [p.empNo, p.passes[gift]]));
    };
    expect(await passes()).toEqual({
      '001': { id: expect.any(String), at: T, by: 'TEST-01', byHolder: '', byUser: false, manual: false, prize: null },
      '002': { id: expect.any(String), at: T, by: 'amy', byHolder: '林承辦', byUser: true, manual: false, prize: null },
      '003': { id: expect.any(String), at: T, by: '已經不在的人', byHolder: '已經不在的人', byUser: true, manual: false, prize: null },
      '004': { id: expect.any(String), at: T, by: 'XMAS-03', byHolder: '陳小美', byUser: false, manual: false, prize: null },
    });
    expect(Object.fromEntries(Object.entries(await passes()).map(([empNo, x]) => [empNo, rosterActor(x)]))).toEqual({
      '001': 'TEST-01', '002': '林承辦', '003': '已經不在的人', '004': 'XMAS-03',
    });

    await env.DB.prepare('UPDATE users SET username = ?, name = ? WHERE id = ?').bind('amy-lin', '林小姐', amy.id).run();
    expect((await passes())['002']).toEqual({ id: expect.any(String), at: T, by: 'amy-lin', byHolder: '林承辦', byUser: true, manual: false, prize: null });
    expect(rosterActor((await passes())['002'])).toBe('林承辦');
  });

  it('撤銷紀錄：依撤銷時間列出這場活動被撤銷的正式紀錄，含原本與撤銷的帳號、人員；演練紀錄與其他活動的不算', async () => {
    const { env, owner, ev, checkin, gift } = await setup();
    const amy = await seedUser(env, { username: 'amy', name: '林承辦' });
    const other = await seedEvent(env, { ownerId: owner.id });
    await seedScan(env, {
      eventId: ev.id, stationId: gift, empNo: '002', scannedAt: T + 1000, byAccount: 'XMAS-01', byHolder: '王大明',
      voidedAt: T + 9000, voidedBy: '林承辦', voidedByUserId: amy.id,
    });
    await seedScan(env, {
      eventId: ev.id, stationId: gift, empNo: '005', scannedAt: T + 2000, byAccount: '林承辦', byUserId: amy.id,
      voidedAt: T + 3000, voidedBy: 'XMAS-02', voidedByHolder: '李小華',
    });
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '004', rehearsal: true, voided: true });
    await seedScan(env, { eventId: other.id, stationId: other.stationIds[0], empNo: '001', voided: true });

    const res = await call<EventRoster>(env, 'GET', `/api/events/${ev.id}/roster`, { cookie: owner.cookie });
    expect(res.json.voids).toEqual([
      {
        empNo: '003', name: '陳大同', plant: '台中廠', dept: '人資室', stationId: checkin,
        at: T, by: 'TEST-01', byHolder: '', voidedAt: T, voidedBy: 'TEST-01', voidedByHolder: '',
      },
      {
        empNo: '005', name: '張志明', plant: '高雄廠', dept: '資訊室', stationId: gift,
        at: T + 2000, by: 'amy', byHolder: '林承辦', voidedAt: T + 3000, voidedBy: 'XMAS-02', voidedByHolder: '李小華',
      },
      {
        empNo: '002', name: '李小華', plant: '台中廠', dept: '資訊室', stationId: gift,
        at: T + 1000, by: 'XMAS-01', byHolder: '王大明', voidedAt: T + 9000, voidedBy: 'amy', voidedByHolder: '林承辦',
      },
    ]);
    expect((await call<EventRoster>(env, 'GET', `/api/events/${other.id}/roster`, { cookie: owner.cookie })).json.voids).toHaveLength(1);
  });

  it('範圍外的人：有未撤銷的正式紀錄就留在名單上；只剩已撤銷或演練紀錄的不在名單上，被撤銷的正式紀錄照樣列在撤銷紀錄', async () => {
    const { env, owner, ev, checkin, gift } = await setup();
    await seedEmployees(env, [{ empNo: '006', plant: '高雄廠' }, { empNo: '007', plant: '高雄廠', active: false }]);
    await setScope(env, ev.id, { type: 'plants', plants: ['台中廠'] });
    await seedScan(env, { eventId: ev.id, stationId: gift, empNo: '006', scannedAt: T + 1000, voidedAt: T + 2000 });
    await seedScan(env, { eventId: ev.id, stationId: gift, empNo: '007', rehearsal: true });
    const r = (await call<EventRoster>(env, 'GET', `/api/events/${ev.id}/roster`, { cookie: owner.cookie })).json;
    expect(r.people.map(p => [p.empNo, p.former])).toEqual([['003', null], ['001', null], ['002', null], ['004', 'out_of_scope'], ['005', 'inactive']]);
    expect(r.voids.map(v => [v.empNo, v.plant, v.stationId])).toEqual([['003', '台中廠', checkin], ['006', '高雄廠', gift]]);
  });

  it('沒有人也沒有撤銷紀錄時，名單與撤銷紀錄都是空陣列', async () => {
    const env = makeEnv();
    const owner = await seedUser(env);
    const ev = await seedEvent(env, { ownerId: owner.id });
    const res = await call<EventRoster>(env, 'GET', `/api/events/${ev.id}/roster`, { cookie: owner.cookie });
    expect(res.json).toEqual({ stations: STATIONS(ev.stationIds[0], ev.stationIds[1]), people: [], voids: [] });
  });

  it('報到帳號刷、後台帳號撤銷的紀錄出現在撤銷紀錄：報到帳號列出帳號與使用人，後台帳號列出登入帳號與名稱', async () => {
    const { env, ev, gift } = await setup();
    const amy = await seedUser(env, { username: 'amy', name: '林承辦', role: 'admin' });
    const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01', holder: '王大明' });
    const scan = await call(env, 'POST', '/api/checkin/scan', { body: { stationId: gift, code: '002' }, cookie: staff.cookie });
    await call(env, 'POST', `/api/events/${ev.id}/checkin/void`, { body: { scanId: scan.json.scan.id }, cookie: amy.cookie });
    const res = await call<EventRoster>(env, 'GET', `/api/events/${ev.id}/roster`, { cookie: amy.cookie });
    expect(res.json.voids.at(-1)).toEqual({
      empNo: '002', name: '李小華', plant: '台中廠', dept: '資訊室', stationId: gift,
      at: scan.json.scan.scannedAt, by: 'XMAS-01', byHolder: '王大明', voidedAt: expect.any(Number), voidedBy: 'amy', voidedByHolder: '林承辦',
    });
  });

  it('承辦人可用名單上的紀錄 id 撤銷報到帳號刷的紀錄，撤銷後名單與人數都更新', async () => {
    const { env, owner, ev, gift } = await setup();
    const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01', holder: '王大明' });
    await call(env, 'POST', '/api/checkin/scan', { body: { stationId: gift, code: '002' }, cookie: staff.cookie });
    const roster = async () => (await call<EventRoster>(env, 'GET', `/api/events/${ev.id}/roster`, { cookie: owner.cookie })).json;
    const pass = (await roster()).people.find(p => p.empNo === '002')!.passes[gift];
    const res = await call(env, 'POST', `/api/events/${ev.id}/checkin/void`, { body: { scanId: pass.id }, cookie: owner.cookie });
    expect(res.status).toBe(200);
    const after = await roster();
    expect(after.people.find(p => p.empNo === '002')!.passes[gift]).toBeUndefined();
    expect(after.voids.at(-1)).toMatchObject({ empNo: '002', stationId: gift, by: 'XMAS-01', byHolder: '王大明', voidedBy: owner.username });
    expect(res.json.passedCount).toBe(1);
  });

  it('撤銷後重新通過的人只回傳未撤銷的那筆', async () => {
    const { env, owner, ev, checkin } = await setup();
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '003', scannedAt: T + 5000, byAccount: 'XMAS-03', byHolder: '陳小美' });
    const res = await call<EventRoster>(env, 'GET', `/api/events/${ev.id}/roster`, { cookie: owner.cookie });
    expect(res.json.people.find(p => p.empNo === '003')?.passes).toEqual({ [checkin]: { id: expect.any(String), at: T + 5000, by: 'XMAS-03', byHolder: '陳小美', byUser: false, manual: false, prize: null } });
  });
});

describe('臨時加入的人員', () => {
  it('名單標出只因為臨時加入才在範圍內的人，三支報表的人數都算進去；停用後仍標臨時加入，另外標示已停用', async () => {
    const { env, owner, ev } = await setup();
    await setScope(env, ev.id, { type: 'plants', plants: ['台中廠'] });
    await env.DB.prepare('INSERT INTO event_adhoc_members (event_id, emp_no) VALUES (?, ?), (?, ?), (?, ?)').bind(ev.id, '004', ev.id, '002', ev.id, '005').run();
    const cookie = owner.cookie;
    const r = (await call<EventRoster>(env, 'GET', `/api/events/${ev.id}/roster`, { cookie })).json;
    expect(r.people.map(p => [p.empNo, p.adhoc, p.former])).toEqual([
      ['003', false, null], ['001', false, null], ['002', false, null], ['004', true, null], ['005', true, 'inactive'],
    ]);
    const s = (await call<EventSummary>(env, 'GET', `/api/events/${ev.id}/summary?total=1`, { cookie })).json;
    expect([s.total, s.stations.map(x => x.passed)]).toEqual([5, [4, 1]]);
    const b = (await call<EventBreakdown>(env, 'GET', `/api/events/${ev.id}/breakdown`, { cookie })).json;
    expect(b.plants.map(p => [p.plant, p.expected, p.passed])).toEqual([['台中廠', 3, [2, 1]], ['高雄廠', 2, [2, 0]]]);
  });
});

describe('即時人數、分組表、名單、匯出四個數字一致', () => {
  async function report(env: Bindings, cookie: string, id: string) {
    const s = (await call<EventSummary>(env, 'GET', `/api/events/${id}/summary?total=1`, { cookie })).json;
    const b = (await call<EventBreakdown>(env, 'GET', `/api/events/${id}/breakdown`, { cookie })).json;
    const r = (await call<EventRoster>(env, 'GET', `/api/events/${id}/roster`, { cookie })).json;
    const [, , total, ...cells] = utils.sheet_to_json<Array<string | number>>(buildRosterWorkbook(r).Sheets['統計'], { header: 1 }).at(-1)!;
    return {
      summary: { total: s.total, passed: s.stations.map(x => x.passed) },
      breakdown: {
        total: b.plants.reduce((n, p) => n + p.expected, 0),
        passed: b.stations.map((_, i) => b.plants.reduce((n, p) => n + p.passed[i], 0)),
      },
      roster: { total: r.people.length, passed: r.stations.map(st => r.people.filter(p => p.passes[st.id]).length) },
      workbook: { total, passed: r.stations.map((_, i) => cells[i * 2]) },
    };
  }
  const all = (x: { total: number; passed: number[] }) => ({ summary: x, breakdown: x, roster: x, workbook: x });

  it.each([
    ['進行中', {}],
    ['已結束', { startAt: T - 7200_000, endAt: T + 60_000 }],
  ])('活動%s：已通過的人在新匯入的員工檔裡不見了，仍留在四處；沒有紀錄的人才扣掉', async (_, o) => {
    const { env, owner, ev } = await setup(o);
    expect(await report(env, owner.cookie, ev.id)).toEqual(all({ total: 5, passed: [4, 1] }));

    const admin = await seedUser(env, { role: 'admin' });
    const rows = [{ r: 2, empNo: '002', name: '李小華', plant: '台中廠', dept: '資訊室' }];
    const res = await call(env, 'POST', '/api/employees/import/commit', { cookie: admin.cookie, body: { fileName: '活動後.xlsx', rows } });
    expect(res.json).toMatchObject({ deactivated: 3 });
    expect(await report(env, owner.cookie, ev.id)).toEqual(all({ total: 4, passed: [4, 1] }));
    const r = (await call<EventRoster>(env, 'GET', `/api/events/${ev.id}/roster`, { cookie: owner.cookie })).json;
    expect(r.people.map(p => [p.empNo, p.former])).toEqual([['001', 'inactive'], ['002', null], ['004', 'inactive'], ['005', 'inactive']]);
  });

  it('改參加範圍後，有紀錄的人仍留在四處；撤銷他最後一筆紀錄後才從四處一起扣掉', async () => {
    const { env, owner, ev, checkin } = await setup();
    await setScope(env, ev.id, { type: 'plants', plants: ['台中廠'] });
    expect(await report(env, owner.cookie, ev.id)).toEqual(all({ total: 5, passed: [4, 1] }));

    const r = (await call<EventRoster>(env, 'GET', `/api/events/${ev.id}/roster`, { cookie: owner.cookie })).json;
    const scanId = r.people.find(p => p.empNo === '004')!.passes[checkin].id;
    expect((await call(env, 'POST', `/api/events/${ev.id}/checkin/void`, { cookie: owner.cookie, body: { scanId } })).json).toEqual({ passedCount: 3 });
    expect(await report(env, owner.cookie, ev.id)).toEqual(all({ total: 4, passed: [3, 1] }));
  });
});

describe.each(['summary', 'breakdown', 'roster'])('GET /api/events/:id/%s 權限', route => {
  it('系統管理員可讀任何人的活動', async () => {
    const { env, ev } = await setup();
    const admin = await seedUser(env, { role: 'admin' });
    expect((await call(env, 'GET', `/api/events/${ev.id}/${route}`, { cookie: admin.cookie })).status).toBe(200);
  });

  it('其他承辦人的活動與不存在的活動都回 404', async () => {
    const { env, ev } = await setup();
    const other = await seedUser(env);
    for (const id of [ev.id, 'no-such-event']) {
      const res = await call(env, 'GET', `/api/events/${id}/${route}`, { cookie: other.cookie });
      expect(res.status).toBe(404);
      expect(res.json.error.code).toBe('not_found');
    }
  });

  it('未登入回 401，報到人員回 403', async () => {
    const { env, ev } = await setup();
    expect((await call(env, 'GET', `/api/events/${ev.id}/${route}`)).status).toBe(401);
    const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01' });
    expect((await call(env, 'GET', `/api/events/${ev.id}/${route}`, { cookie: staff.cookie })).status).toBe(403);
  });
});
