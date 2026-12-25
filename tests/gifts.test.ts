import { describe, expect, it } from 'vitest';
import type { CheckinContext, PrizeRef, ScanResponse } from '../src/shared/checkin';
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

  it('已領的人之後停用，那一份照樣算已發出，不會再多發', async () => {
    const { env, scan, gift, putStations, detail } = await setup();
    await putStations({ giftMode: 'souvenir', giftQuantity: 2 });
    await scan({ stationId: gift, code: WANG.empNo });
    await scan({ stationId: gift, code: LEE.empNo });
    const admin = await seedUser(env, { role: 'admin' });
    expect((await call(env, 'PATCH', `/api/employees/${WANG.empNo}`, { cookie: admin.cookie, body: { active: false } })).status).toBe(200);
    expect((await scan({ stationId: gift, code: CHEN.empNo })).json).toMatchObject({ status: 'error', reason: 'sold_out', passedCount: 2 });
    expect((await detail()).stations[1].passedCount).toBe(2);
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

describe('現場抽（扭蛋）', () => {
  async function drawSetup() {
    const s = await setup();
    expect((await s.putStations({ giftMode: 'draw' })).status).toBe(200);
    expect((await s.putPrizes([{ no: 1, name: '頭獎 iPad', winner: null }, { no: 2, name: '禮券', winner: null }])).status).toBe(200);
    const addPresetStation = async () => {
      const d = await s.detail();
      await call(s.env, 'PUT', `/api/events/${s.ev.id}`, {
        cookie: s.owner.cookie,
        body: {
          name: d.name, startAt: d.startAt, endAt: d.endAt, scope: d.scope, version: d.version,
          stations: [...d.stations.map(x => ({ id: x.id, name: x.name, requireCheckin: x.requireCheckin })), { name: '指定獎', requireCheckin: false, giftMode: 'prize' }],
        },
      });
      return (await s.detail()).stations[2].id;
    };
    return { ...s, addPresetStation };
  }

  it('刷卡時輸入編號就記錄領了第幾項；同一項不能再發；沒有這一項時拒絕；重複刷顯示已領的那一項', async () => {
    const { env, ev, scan, gift, detail, getPrizes } = await drawSetup();
    expect((await detail()).stations[1]).toMatchObject({ giftMode: 'draw', prizeCount: 2 });

    const missing = await scan({ stationId: gift, code: WANG.empNo });
    expect(missing.status).toBe(400);
    expect(missing.json.error).toEqual({ code: 'need_prize_no', message: '請輸入扭蛋上的獎項編號' });
    expect((await scan({ stationId: gift, code: WANG.empNo, prizeNo: 0 })).json.error!.message).toBe('獎項編號要是 1 到 9999 的整數');

    const ok = await scan({ stationId: gift, code: WANG.empNo, prizeNo: 2 });
    expect(ok.json).toMatchObject({ status: 'ok', employee: WANG, prize: { no: 2, name: '禮券' }, passedCount: 1 });
    expect((await scan({ stationId: gift, code: WANG.empNo, prizeNo: 1 })).json).toMatchObject({ status: 'dup', prize: { no: 2, name: '禮券' } });
    expect((await scan({ stationId: gift, code: LEE.empNo, prizeNo: 2 })).json).toMatchObject({ status: 'error', reason: 'prize_taken', employee: LEE, prize: { no: 2, name: '禮券' } });
    expect((await scan({ stationId: gift, code: LEE.empNo, prizeNo: 9 })).json).toMatchObject({ status: 'error', reason: 'no_such_prize', employee: LEE, prize: null });
    expect((await scan({ stationId: gift, code: '009001', prizeNo: 1 })).json).toMatchObject({ status: 'error', reason: 'inactive' });

    expect(await getPrizes()).toEqual([
      { no: 1, name: '頭獎 iPad', winner: null, winnerName: null, winnerDept: null, claimedAt: null },
      { no: 2, name: '禮券', winner: WANG.empNo, winnerName: WANG.name, winnerDept: WANG.dept, claimedAt: ok.json.scan!.scannedAt },
    ]);
    const ctx = (await call<CheckinContext>(env, 'GET', '/api/checkin/context', { cookie: (await seedStaff(env, { eventId: ev.id, account: 'XMAS-03' })).cookie })).json;
    expect(ctx.stations[1]).toMatchObject({ giftMode: 'draw', prizeCount: 2, passedCount: 1 });
  });

  it('沒帶編號時先跑完其他檢查：不能領的人直接拒絕，能領的人才要求輸入編號', async () => {
    const { scan, gift, checkin, putStations, addPresetStation, env, ev, owner } = await drawSetup();
    expect((await putStations({ giftMode: 'draw', requireCheckin: true })).status).toBe(200);
    expect((await scan({ stationId: gift, code: WANG.empNo })).json).toMatchObject({ status: 'error', reason: 'need_checkin', employee: WANG });
    await scan({ stationId: checkin, code: WANG.empNo });
    expect((await scan({ stationId: gift, code: WANG.empNo })).json.error!.code).toBe('need_prize_no');
    const preset = await addPresetStation();
    await call(env, 'PUT', `/api/events/${ev.id}/stations/${preset}/prizes`, { cookie: owner.cookie, body: { prizes: [{ no: 5, name: '腳踏車', winner: WANG.empNo }] } });
    expect((await scan({ stationId: gift, code: WANG.empNo })).json).toMatchObject({ status: 'error', reason: 'already_won' });
  });

  it('同一個 clientId 重送時回傳實際寫入的那一項，不看重送帶的編號', async () => {
    const { scan, gift } = await drawSetup();
    const clientId = 'draw-0001-abcd';
    expect((await scan({ stationId: gift, code: WANG.empNo, prizeNo: 2, clientId })).json).toMatchObject({ status: 'ok', prize: { no: 2, name: '禮券' } });
    expect((await scan({ stationId: gift, code: WANG.empNo, clientId })).json).toMatchObject({ status: 'ok', prize: { no: 2, name: '禮券' } });
    expect((await scan({ stationId: gift, code: WANG.empNo, prizeNo: 1, clientId })).json).toMatchObject({ status: 'ok', prize: { no: 2, name: '禮券' } });
  });

  it('撤銷後這一項可以再發給別人，這個人也可以重抽', async () => {
    const { env, ev, scan, gift } = await drawSetup();
    const ok = await scan({ stationId: gift, code: WANG.empNo, prizeNo: 2 });
    const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-02' });
    expect((await call(env, 'POST', '/api/checkin/void', { body: { scanId: ok.json.scan!.id }, cookie: staff.cookie })).status).toBe(200);
    expect((await scan({ stationId: gift, code: LEE.empNo, prizeNo: 2 })).json).toMatchObject({ status: 'ok', prize: { no: 2 } });
    expect((await scan({ stationId: gift, code: WANG.empNo, prizeNo: 1 })).json).toMatchObject({ status: 'ok', prize: { no: 1 } });
  });

  it('一人最多得一項：其他關卡已指定或已領獎的人拒絕', async () => {
    const { env, ev, owner, scan, gift, addPresetStation } = await drawSetup();
    const preset = await addPresetStation();
    await call(env, 'PUT', `/api/events/${ev.id}/stations/${preset}/prizes`, { cookie: owner.cookie, body: { prizes: [{ no: 5, name: '腳踏車', winner: WANG.empNo }] } });
    expect((await scan({ stationId: gift, code: WANG.empNo, prizeNo: 1 })).json).toMatchObject({ status: 'error', reason: 'already_won', employee: WANG });

    expect((await scan({ stationId: gift, code: LEE.empNo, prizeNo: 1 })).json.status).toBe('ok');
    const res = await call<ApiErrorBody>(env, 'PUT', `/api/events/${ev.id}/stations/${preset}/prizes`, {
      cookie: owner.cookie, body: { prizes: [{ no: 5, name: '腳踏車', winner: LEE.empNo }] },
    });
    expect(res.json.error.message).toBe('工號 002001 已經是「領取紀念品」第 1 項的得獎人，一人最多得一項');
  });

  it('同時寫入同一項時由資料庫擋下，不會發出兩次', async () => {
    const { env, ev, gift } = await drawSetup();
    const insert = (id: string, emp: string) => env.DB.prepare(
      `INSERT INTO scans (id, event_id, station_id, emp_no, rehearsal, scanned_at, by_account, by_holder, device, manual, prize_no)
       VALUES (?, ?, ?, ?, 0, 1, 'x', '', 'mobile', 0, 1) ON CONFLICT DO NOTHING`,
    ).bind(id, ev.id, gift, emp).run();
    await insert('a', WANG.empNo);
    await insert('b', LEE.empNo);
    expect((await env.DB.prepare('SELECT emp_no FROM scans WHERE prize_no = 1').all()).results).toEqual([{ emp_no: WANG.empNo }]);
  });

  it('現場抽的關卡不能填得獎工號；已領取的獎項不能刪除，改名稱可以', async () => {
    const { scan, gift, putPrizes } = await drawSetup();
    expect((await putPrizes([{ no: 1, name: 'A', winner: WANG.empNo }])).json.error.message)
      .toBe('「領取紀念品」是現場抽的關卡，得獎人在刷卡時輸入扭蛋編號決定，不用填得獎工號');
    await scan({ stationId: gift, code: WANG.empNo, prizeNo: 2 });
    expect((await putPrizes([{ no: 1, name: '頭獎 iPad', winner: null }])).json.error.message).toContain('第 2 項已經領取');
    expect((await putPrizes([{ no: 1, name: '頭獎 iPad', winner: null }, { no: 2, name: '禮券 500 元', winner: null }])).status).toBe(200);
  });

  it('從指定得獎人改成現場抽時清掉得獎人；已有紀錄後不能再改', async () => {
    const { env, putStations, putPrizes, scan, gift } = await setup();
    await putStations({ giftMode: 'prize' });
    await putPrizes([{ no: 1, name: 'A', winner: WANG.empNo }]);
    expect((await putStations({ giftMode: 'draw' })).status).toBe(200);
    expect(await env.DB.prepare('SELECT winner FROM prizes').first('winner')).toBeNull();
    await scan({ stationId: gift, code: WANG.empNo, prizeNo: 1 });
    expect((await putStations({ giftMode: 'prize' })).json.error.message).toBe('「領取紀念品」已有掃描紀錄，不能變更禮品類型');
  });

  it('演練紀錄轉正式時，跟正式紀錄衝突的領獎紀錄略過', async () => {
    const { env, ev, owner, scan, gift } = await drawSetup();
    await env.DB.prepare(
      `INSERT INTO scans (id, event_id, station_id, emp_no, rehearsal, scanned_at, by_account, by_holder, device, manual, prize_no)
       VALUES ('r1', ?, ?, ?, 1, 1, 'x', '', 'mobile', 0, 2)`,
    ).bind(ev.id, gift, CHEN.empNo).run();
    await scan({ stationId: gift, code: WANG.empNo, prizeNo: 2 });
    const res = await call<{ promoted: number; skipped: number }>(env, 'POST', `/api/events/${ev.id}/promote-rehearsal`, { cookie: owner.cookie });
    expect(res.status).toBe(200);
    expect(res.json.promoted).toBe(0);
    expect(await env.DB.prepare("SELECT rehearsal FROM scans WHERE id = 'r1'").first('rehearsal')).toBe(1);
  });
});

describe('現場抽：送出前先查編號是什麼獎項', () => {
  async function lookupSetup(o: Parameters<typeof setup>[0] = {}) {
    const s = await setup(o);
    await s.putStations({ giftMode: 'draw' });
    await s.putPrizes([{ no: 1, name: '頭獎 iPad', winner: null }, { no: 2, name: '禮券', winner: null }]);
    const staff = await seedStaff(s.env, { eventId: s.ev.id, account: 'XMAS-02' });
    const lookup = (no: number | string, stationId = s.gift, cookie: string | undefined = staff.cookie, base = '/api/checkin') =>
      call<PrizeRef & Partial<ApiErrorBody>>(s.env, 'GET', `${base}/stations/${stationId}/prizes/${no}`, { cookie });
    return { ...s, staff, lookup };
  }

  it('回傳這個編號的獎項名稱，只查不登記；活動中改名後查到新名稱', async () => {
    const { lookup, getPrizes, putPrizes } = await lookupSetup();
    const res = await lookup(2);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ no: 2, name: '禮券' });
    expect((await getPrizes()).map(p => p.claimedAt)).toEqual([null, null]);
    await putPrizes([{ no: 1, name: '頭獎 iPad', winner: null }, { no: 2, name: '禮券 500 元', winner: null }]);
    expect((await lookup(2)).json).toEqual({ no: 2, name: '禮券 500 元' });
  });

  it('沒有這個編號時回 404 並說明', async () => {
    const { lookup } = await lookupSetup();
    const res = await lookup(9);
    expect(res.status).toBe(404);
    expect(res.json.error).toEqual({ code: 'no_such_prize', message: '沒有第 9 項，請確認扭蛋編號' });
  });

  it('已經發出的編號回 409 並說明是哪一項；撤銷後又查得到', async () => {
    const { env, lookup, scan, gift, staff } = await lookupSetup();
    const ok = await scan({ stationId: gift, code: WANG.empNo, prizeNo: 2 });
    const taken = await lookup(2);
    expect(taken.status).toBe(409);
    expect(taken.json.error).toEqual({ code: 'prize_taken', message: '第 2 項「禮券」已經發出，請確認扭蛋編號；之前輸錯的紀錄請撤銷後重刷' });
    expect((await lookup(1)).json).toEqual({ no: 1, name: '頭獎 iPad' });
    await call(env, 'POST', '/api/checkin/void', { body: { scanId: ok.json.scan!.id }, cookie: staff.cookie });
    expect((await lookup(2)).json).toEqual({ no: 2, name: '禮券' });
  });

  it('演練時發出的獎項只在演練中算已發出，正式開始後可以再發', async () => {
    const start = Date.now() + 3600_000;
    const { env, ev, lookup, scan, gift } = await lookupSetup({ startAt: start, endAt: start + 3600_000, rehearsal: true });
    expect((await scan({ stationId: gift, code: WANG.empNo, prizeNo: 2 })).json).toMatchObject({ status: 'ok', rehearsal: true });
    expect((await lookup(2)).json.error!.code).toBe('prize_taken');
    await env.DB.prepare('UPDATE events SET start_at = ? WHERE id = ?').bind(Date.now() - 1000, ev.id).run();
    expect((await lookup(2)).json).toEqual({ no: 2, name: '禮券' });
    expect((await scan({ stationId: gift, code: LEE.empNo, prizeNo: 2 })).json).toMatchObject({ status: 'ok', rehearsal: false });
    expect((await lookup(2)).json.error!.code).toBe('prize_taken');
  });

  it.each(['0', '10000', '1.5', 'abc'])('編號格式錯誤時回 400：%s', async no => {
    const { lookup } = await lookupSetup();
    const res = await lookup(no);
    expect(res.status).toBe(400);
    expect(res.json.error).toEqual({ code: 'bad_request', message: '獎項編號要是 1 到 9999 的整數' });
  });

  it('只能查自己活動的現場抽關卡：入場報到、事先指定得獎人的關卡、別場活動的關卡都回 404', async () => {
    const { env, owner, checkin, lookup } = await lookupSetup();
    const other = await seedEvent(env, { ownerId: owner.id, code: 'SPRING', stations: [{ name: '指定獎', kind: 'gift' }, { name: '扭蛋', kind: 'gift' }] });
    const [preset, draw] = other.stationIds as [string, string];
    for (const [id, prizeDraw] of [[preset, 0], [draw, 1]] as const) {
      await env.DB.prepare("UPDATE stations SET gift_mode = 'prize', prize_draw = ? WHERE id = ?").bind(prizeDraw, id).run();
      await env.DB.prepare("INSERT INTO prizes (station_id, event_id, no, name) VALUES (?, ?, 1, '腳踏車')").bind(id, other.id).run();
    }
    const otherStaff = (await seedStaff(env, { eventId: other.id, account: 'SPRING-01' })).cookie;
    expect((await lookup(1, draw, otherStaff)).json).toEqual({ no: 1, name: '腳踏車' });
    for (const res of [await lookup(1, checkin), await lookup(1, preset, otherStaff), await lookup(1, draw), await lookup(1, 'x')]) {
      expect(res.status).toBe(404);
      expect(res.json.error).toEqual({ code: 'not_found', message: '找不到這個關卡' });
    }
  });

  it('後台帳號只能查自己的活動；沒登入回 401，報到帳號不能走後台網址', async () => {
    const { env, ev, owner, gift, staff, lookup } = await lookupSetup();
    const base = `/api/events/${ev.id}/checkin`;
    expect((await lookup(1, gift, owner.cookie, base)).json).toEqual({ no: 1, name: '頭獎 iPad' });
    expect((await lookup(1, gift, (await seedUser(env, { username: 'bob' })).cookie, base)).status).toBe(404);
    expect((await lookup(1, gift, staff.cookie, base)).status).toBe(403);
    expect((await lookup(1, gift, owner.cookie)).status).toBe(403);
    expect((await lookup(1, gift, '')).status).toBe(401);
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
