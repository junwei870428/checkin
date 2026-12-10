import { describe, expect, it } from 'vitest';
import type { CheckinContext, ScanResponse } from '../src/shared/checkin';
import type { EventDetail } from '../src/shared/event';
import type { PrizeRow } from '../src/shared/events-admin';
import type { EventRoster } from '../src/shared/reports';
import type { ApiErrorBody } from '../src/shared/types';
import { call, makeEnv, seedEmployees, seedEvent, seedStaff, seedUser } from './helpers/d1';
import type { EventSummary } from '../src/shared/reports';

const WANG = { empNo: '001023', name: '王小明', dept: '資訊室', plant: '台中廠' };
const LEE = { empNo: '002001', name: '李小華', dept: '業務部', plant: '台中廠' };
const CHEN = { empNo: '003001', name: '陳大同', dept: '人資室', plant: '台中廠' };

async function setup(o: { startAt?: number; endAt?: number; rehearsal?: boolean } = {}) {
  const env = makeEnv();
  const owner = await seedUser(env, { username: 'amy', name: '林承辦' });
  const ev = await seedEvent(env, { ownerId: owner.id, name: '尾牙', code: 'XMAS', ...o, stations: [{ name: '入場報到', kind: 'checkin' }, { name: '領取紀念品', kind: 'gift' }] });
  await seedEmployees(env, [WANG, LEE, CHEN, { empNo: '009001', name: '林停用', active: false }]);
  const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01' });
  const [checkin, gift] = ev.stationIds as [string, string];
  const scan = (body: Record<string, unknown>) => call<ScanResponse & Partial<ApiErrorBody>>(env, 'POST', '/api/checkin/scan', { body, cookie: staff.cookie });
  const detail = async () => (await call<EventDetail>(env, 'GET', `/api/events/${ev.id}`, { cookie: owner.cookie })).json;
  const putStations = async (patch: Record<string, unknown>) => {
    const d = await detail();
    return call<ApiErrorBody>(env, 'PUT', `/api/events/${ev.id}`, {
      cookie: owner.cookie,
      body: {
        name: d.name, startAt: d.startAt, endAt: d.endAt, scope: d.scope, version: d.version,
        stations: d.stations.map(s => ({ id: s.id, name: s.name, requireCheckin: s.requireCheckin, ...(s.id === gift ? patch : {}) })),
      },
    });
  };
  const prizesUrl = `/api/events/${ev.id}/stations/${gift}/prizes`;
  const putPrizes = (prizes: unknown) => call<ApiErrorBody>(env, 'PUT', prizesUrl, { cookie: owner.cookie, body: { prizes } });
  const getPrizes = async () => (await call<PrizeRow[]>(env, 'GET', prizesUrl, { cookie: owner.cookie })).json;
  return { env, owner, ev, checkin, gift, scan, detail, putStations, putPrizes, getPrizes };
}

describe('禮品關卡只接受即時連線的刷卡', () => {
  it('帶 scannedAt 的離線補送：禮品關卡回 400，入場報到照常收', async () => {
    const { scan, checkin, gift } = await setup();
    const res = await scan({ stationId: gift, code: WANG.empNo, clientId: 'offline-0001-abcd', scannedAt: Date.now() - 1000 });
    expect(res.status).toBe(400);
    expect(res.json.error).toEqual({ code: 'gift_online_only', message: '禮品關卡需要連線才能登記，請恢復連線後重新刷卡' });
    expect((await scan({ stationId: checkin, code: WANG.empNo, clientId: 'offline-0002-abcd', scannedAt: Date.now() - 1000 })).json.status).toBe('ok');
  });
});

describe('紀念品數量', () => {
  it('發完後拒絕，撤銷一筆後可以再發', async () => {
    const { env, scan, gift, putStations, detail } = await setup();
    expect((await putStations({ giftMode: 'souvenir', giftQuantity: 2 })).status).toBe(200);
    expect((await detail()).stations[1]).toMatchObject({ giftMode: 'souvenir', giftQuantity: 2 });
    const first = await scan({ stationId: gift, code: WANG.empNo });
    expect(first.json).toMatchObject({ status: 'ok', passedCount: 1, prize: null });
    expect((await scan({ stationId: gift, code: LEE.empNo })).json).toMatchObject({ status: 'ok', passedCount: 2 });
    expect((await scan({ stationId: gift, code: CHEN.empNo })).json).toMatchObject({ status: 'error', reason: 'sold_out', employee: CHEN, passedCount: 2 });
    expect((await scan({ stationId: gift, code: WANG.empNo })).json).toMatchObject({ status: 'dup' });
    await call(env, 'POST', '/api/checkin/void', { body: { scanId: first.json.scan!.id }, cookie: (await seedStaff(env, { eventId: (await detail()).id, account: 'XMAS-02' })).cookie });
    expect((await scan({ stationId: gift, code: CHEN.empNo })).json).toMatchObject({ status: 'ok', passedCount: 2 });
  });

  it('沒給禮品設定時沿用原本的；數量格式錯誤回 400', async () => {
    const { putStations, detail } = await setup();
    await putStations({ giftQuantity: 5 });
    await putStations({});
    expect((await detail()).stations[1]).toMatchObject({ giftMode: 'souvenir', giftQuantity: 5 });
    await putStations({ giftQuantity: null });
    expect((await detail()).stations[1].giftQuantity).toBeNull();
    for (const q of [0, 1.5, '3', 100_001]) {
      const res = await putStations({ giftQuantity: q });
      expect(res.status).toBe(400);
      expect(res.json.error.message).toContain('數量要填 1 到 100000 的整數');
    }
  });

  it('已有掃描紀錄的關卡不能變更禮品類型', async () => {
    const { scan, gift, putStations } = await setup();
    await scan({ stationId: gift, code: WANG.empNo });
    const res = await putStations({ giftMode: 'prize' });
    expect(res.status).toBe(400);
    expect(res.json.error.message).toBe('「領取紀念品」已有掃描紀錄，不能變更禮品類型');
  });
});

describe('獎項', () => {
  async function prizeSetup() {
    const s = await setup();
    await s.putStations({ giftMode: 'prize' });
    return s;
  }

  it('得獎人刷卡時自動帶出第幾項並記錄；不在名單的人拒絕；重複刷顯示同一項', async () => {
    const { env, scan, gift, putPrizes, getPrizes, ev, owner } = await prizeSetup();
    expect((await putPrizes([{ no: 47, name: '保溫瓶', winner: WANG.empNo }, { no: 1, name: '頭獎 iPad', winner: null }])).status).toBe(200);

    const ok = await scan({ stationId: gift, code: WANG.empNo });
    expect(ok.json).toMatchObject({ status: 'ok', employee: WANG, prize: { no: 47, name: '保溫瓶' }, passedCount: 1 });
    expect(await env.DB.prepare('SELECT prize_no FROM scans WHERE id = ?').bind(ok.json.scan!.id).first('prize_no')).toBe(47);
    expect((await scan({ stationId: gift, code: WANG.empNo })).json).toMatchObject({ status: 'dup', prize: { no: 47, name: '保溫瓶' } });
    expect((await scan({ stationId: gift, code: LEE.empNo })).json).toMatchObject({ status: 'error', reason: 'not_winner', employee: LEE });

    const rows = await getPrizes();
    expect(rows).toEqual([
      { no: 1, name: '頭獎 iPad', winner: null, winnerName: null, winnerDept: null, claimedAt: null },
      { no: 47, name: '保溫瓶', winner: WANG.empNo, winnerName: WANG.name, winnerDept: WANG.dept, claimedAt: ok.json.scan!.scannedAt },
    ]);
    const roster = (await call<EventRoster>(env, 'GET', `/api/events/${ev.id}/roster`, { cookie: owner.cookie })).json;
    expect(roster.people.find(p => p.empNo === WANG.empNo)!.passes[gift]).toMatchObject({ prize: 47 });

    const ctx = (await call<CheckinContext>(env, 'GET', '/api/checkin/context', { cookie: (await seedStaff(env, { eventId: ev.id, account: 'XMAS-03' })).cookie })).json;
    expect(ctx.stations[1]).toMatchObject({ giftMode: 'prize', giftQuantity: null, prizeCount: 2, passedCount: 1 });
  });

  it('已領取的獎項不能刪除或更換得獎人，改名稱可以；撤銷後可以更換', async () => {
    const { env, scan, gift, putPrizes, getPrizes, ev } = await prizeSetup();
    await putPrizes([{ no: 47, name: '保溫瓶', winner: WANG.empNo }]);
    const ok = await scan({ stationId: gift, code: WANG.empNo });

    for (const prizes of [[], [{ no: 47, name: '保溫瓶', winner: LEE.empNo }], [{ no: 48, name: '保溫瓶', winner: WANG.empNo }]]) {
      const res = await putPrizes(prizes);
      expect(res.status).toBe(400);
      expect(res.json.error.message).toBe('第 47 項已經領取，不能刪除或更換得獎人。要更換請先到名單撤銷領獎紀錄');
    }
    expect((await putPrizes([{ no: 47, name: '不鏽鋼保溫瓶', winner: WANG.empNo }])).status).toBe(200);

    const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-02' });
    await call(env, 'POST', '/api/checkin/void', { body: { scanId: ok.json.scan!.id }, cookie: staff.cookie });
    expect((await putPrizes([{ no: 47, name: '不鏽鋼保溫瓶', winner: LEE.empNo }])).status).toBe(200);
    expect((await getPrizes())[0]).toMatchObject({ winner: LEE.empNo, claimedAt: null });
  });

  it.each([
    [[{ no: 1, name: 'A', winner: WANG.empNo }, { no: 2, name: 'B', winner: WANG.empNo }], '工號 001023 同時填在第 1 項和第 2 項，一人最多得一項'],
    [[{ no: 1, name: 'A', winner: '999999' }], '員工資料裡沒有這些工號：999999'],
    [[{ no: 1, name: 'A', winner: null }, { no: 1, name: 'B', winner: null }], '第 1 項重複了'],
    [[{ no: 0, name: 'A', winner: null }], '獎項編號要是 1 到 9999 的整數'],
    [[{ no: 1, name: ' ', winner: null }], '第 1 項的獎項名稱沒有填'],
    [[{ no: 1, name: 'A'.repeat(101), winner: null }], '第 1 項的獎項名稱太長（101 個字，最多 100 個字）'],
    ['x', '獎項格式錯誤'],
  ])('格式或內容錯誤時回 400：%j', async (prizes, message) => {
    const { putPrizes } = await prizeSetup();
    const res = await putPrizes(prizes);
    expect(res.status).toBe(400);
    expect(res.json.error.message).toBe(message);
  });

  it('同一場活動的其他獎項關卡已經有這位得獎人時回 400', async () => {
    const { env, ev, owner, putPrizes, detail } = await prizeSetup();
    const d = await detail();
    await call(env, 'PUT', `/api/events/${ev.id}`, {
      cookie: owner.cookie,
      body: {
        name: d.name, startAt: d.startAt, endAt: d.endAt, scope: d.scope, version: d.version,
        stations: [...d.stations.map(s => ({ id: s.id, name: s.name, requireCheckin: s.requireCheckin })), { name: '摸彩', requireCheckin: false, giftMode: 'prize' }],
      },
    });
    const other = (await detail()).stations[2];
    expect(other).toMatchObject({ name: '摸彩', giftMode: 'prize' });
    await call(env, 'PUT', `/api/events/${ev.id}/stations/${other.id}/prizes`, { cookie: owner.cookie, body: { prizes: [{ no: 3, name: '腳踏車', winner: WANG.empNo }] } });
    const res = await putPrizes([{ no: 1, name: 'A', winner: WANG.empNo }]);
    expect(res.json.error.message).toBe('工號 001023 已經是「摸彩」第 3 項的得獎人，一人最多得一項');
  });

  it('紀念品關卡不能設定獎項；別人的活動與入場報到關卡回 404', async () => {
    const { env, ev, checkin, putPrizes } = await setup();
    expect((await putPrizes([])).json.error.message).toBe('「領取紀念品」不是獎項關卡，請先到活動設定把禮品類型改成「獎項」');
    const other = await seedUser(env, { username: 'bob' });
    expect((await call(env, 'GET', `/api/events/${ev.id}/stations/${checkin}/prizes`, { cookie: (await seedUser(env, { role: 'admin' })).cookie })).status).toBe(404);
    expect((await call(env, 'GET', `/api/events/${ev.id}/stations/x/prizes`, { cookie: other.cookie })).status).toBe(404);
  });

  it('刪除活動時一併刪除獎項', async () => {
    const { env, ev, owner, putPrizes } = await prizeSetup();
    await putPrizes([{ no: 1, name: 'A', winner: WANG.empNo }]);
    expect((await call(env, 'DELETE', `/api/events/${ev.id}`, { cookie: owner.cookie })).status).toBe(200);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM prizes').first('n')).toBe(0);
  });

  it('改成紀念品時清掉獎項清單，得獎人可以再填到其他獎項關卡', async () => {
    const { env, putStations, putPrizes } = await prizeSetup();
    await putPrizes([{ no: 1, name: 'A', winner: WANG.empNo }]);
    expect((await putStations({ giftMode: 'souvenir' })).status).toBe(200);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM prizes').first('n')).toBe(0);
    expect((await putStations({ giftMode: 'prize' })).status).toBe(200);
    expect((await putPrizes([{ no: 2, name: 'B', winner: WANG.empNo }])).status).toBe(200);
  });

  it('刪除獎項關卡時一併刪除獎項', async () => {
    const { env, ev, owner, putPrizes, detail } = await prizeSetup();
    await putPrizes([{ no: 1, name: 'A', winner: WANG.empNo }]);
    const d = await detail();
    const res = await call(env, 'PUT', `/api/events/${ev.id}`, {
      cookie: owner.cookie,
      body: { name: d.name, startAt: d.startAt, endAt: d.endAt, scope: d.scope, version: d.version, stations: [{ id: d.stations[0].id, name: '入場報到', requireCheckin: false }] },
    });
    expect(res.status).toBe(200);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM prizes').first('n')).toBe(0);
  });

  it('停用的員工與不在參加名單的人不能當得獎人', async () => {
    const { env, ev, owner, putPrizes, detail } = await prizeSetup();
    expect((await putPrizes([{ no: 1, name: 'A', winner: '009001' }])).json.error.message).toBe('這些員工已停用，不能當得獎人：林停用（009001）');
    const d = await detail();
    await call(env, 'PUT', `/api/events/${ev.id}`, {
      cookie: owner.cookie,
      body: { name: d.name, startAt: d.startAt, endAt: d.endAt, version: d.version, scope: { type: 'list' }, stations: d.stations.map(s => ({ id: s.id, name: s.name, requireCheckin: s.requireCheckin })) },
    });
    expect((await putPrizes([{ no: 1, name: 'A', winner: LEE.empNo }])).json.error.message)
      .toBe('這些員工不在這場活動的參加名單，刷卡時會被擋下：李小華（002001）。請先到「名單與報表」臨時加入');
  });
});

describe('紀念品與獎項並用', () => {
  it('同一人可以各領一次紀念品和獎項；即時概況依類型回傳數量', async () => {
    const s = await setup();
    const { env, ev, owner, detail, scan, gift } = s;
    const d = await detail();
    await call(env, 'PUT', `/api/events/${ev.id}`, {
      cookie: owner.cookie,
      body: {
        name: d.name, startAt: d.startAt, endAt: d.endAt, scope: d.scope, version: d.version,
        stations: [...d.stations.map(x => ({ id: x.id, name: x.name, requireCheckin: x.requireCheckin, ...(x.id === gift ? { giftQuantity: 10 } : {}) })), { name: '摸彩', requireCheckin: false, giftMode: 'prize' }],
      },
    });
    const prize = (await detail()).stations[2].id;
    await call(env, 'PUT', `/api/events/${ev.id}/stations/${prize}/prizes`, { cookie: owner.cookie, body: { prizes: [{ no: 47, name: '保溫瓶', winner: WANG.empNo }, { no: 1, name: 'iPad', winner: null }] } });
    expect((await scan({ stationId: gift, code: WANG.empNo })).json).toMatchObject({ status: 'ok', prize: null });
    expect((await scan({ stationId: prize, code: WANG.empNo })).json).toMatchObject({ status: 'ok', prize: { no: 47 } });
    const sum = (await call<EventSummary>(env, 'GET', `/api/events/${ev.id}/summary`, { cookie: owner.cookie })).json;
    expect(sum.stations.map(x => [x.giftMode, x.giftQuantity, x.prizeCount, x.passed])).toEqual([['souvenir', null, 0, 0], ['souvenir', 10, 0, 1], ['prize', null, 2, 1]]);
  });

  it('演練時紀念品數量只算演練紀錄，不影響正式人數', async () => {
    const { env, scan, gift, putStations } = await setup({ startAt: Date.now() + 3600_000, endAt: Date.now() + 7200_000, rehearsal: true });
    await putStations({ giftQuantity: 1 });
    expect((await scan({ stationId: gift, code: WANG.empNo })).json).toMatchObject({ status: 'ok', rehearsal: true, passedCount: 1 });
    expect((await scan({ stationId: gift, code: LEE.empNo })).json).toMatchObject({ status: 'error', reason: 'sold_out', rehearsal: true });
    expect(await env.DB.prepare('SELECT passed_count FROM stations WHERE id = ?').bind(gift).first('passed_count')).toBe(0);
  });
});
