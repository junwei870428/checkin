import { describe, expect, it } from 'vitest';
import type { GiftMode } from '../src/shared/event';
import type { PrizeInput, PrizeRow } from '../src/shared/events-admin';
import type { ApiErrorBody } from '../src/shared/types';
import type { Bindings } from '../src/worker/env';
import { call, makeEnv, seedEmployees, seedEvent, seedStaff, seedUser } from './helpers/d1';

const WANG = { empNo: '001001', name: '王小明', dept: '資訊室', plant: '台中廠' };
const LEE = { empNo: '001002', name: '李小華', dept: '業務部', plant: '台中廠' };
const CHEN = { empNo: '001003', name: '陳大同', dept: '人資室', plant: '台中廠' };

const FIRST = { no: 1, name: '頭獎 iPad', winner: null };
const SECOND = { no: 2, name: '二獎 氣炸鍋', winner: null };
const THIRD = { no: 3, name: '三獎 禮券', winner: null };

/** 清單內容：[編號, 名稱, 得獎工號] */
const contents = (prizes: PrizeInput[]) => prizes.map(p => [p.no, p.name, p.winner]);

/** 甲、乙是兩位同時開著獎項分頁的工作人員，獎項關卡一開始有三項、都還沒有得獎人 */
async function setup(mode: GiftMode = 'prize') {
  const env = makeEnv();
  const a = await seedUser(env, { username: 'amy', name: '甲' });
  const b = await seedUser(env, { username: 'bob', name: '乙', role: 'admin' });
  const ev = await seedEvent(env, { ownerId: a.id, name: '春酒', code: 'SPRING', stations: [{ name: '入場報到', kind: 'checkin' }, { name: '摸彩', kind: 'gift' }] });
  const gift = ev.stationIds[1]!;
  await env.DB.prepare("UPDATE stations SET gift_mode = 'prize', prize_draw = ? WHERE id = ?").bind(mode === 'draw' ? 1 : 0, gift).run();
  await seedEmployees(env, [WANG, LEE, CHEN]);
  const staff = await seedStaff(env, { eventId: ev.id, account: 'SPRING-01' });
  const url = `/api/events/${ev.id}/stations/${gift}/prizes`;
  const put = (cookie: string, body: { prizes: PrizeInput[]; base?: unknown }) => call<ApiErrorBody>(env, 'PUT', url, { cookie, body });
  const rows = async () => (await call<PrizeRow[]>(env, 'GET', url, { cookie: a.cookie })).json;
  const stored = async () => contents(await rows());
  const claim = (empNo: string, prizeNo?: number) => call(env, 'POST', '/api/checkin/scan', { cookie: staff.cookie, body: { stationId: gift, code: empNo, prizeNo } });
  const rev = () => env.DB.prepare('SELECT board_rev FROM events WHERE id = ?').bind(ev.id).first<number>('board_rev');
  const saves = () => env.DB.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'prize_update'").first<number>('n');
  expect((await put(a.cookie, { prizes: [FIRST, SECOND, THIRD] })).status).toBe(200);
  return { env, ev, gift, a: a.cookie, b: b.cookie, put, rows, stored, claim, rev, saves };
}

/** 兩個請求都讀完清單之後才放行，讓它們的寫入一定撞在一起 */
function readTogether(env: Bindings) {
  const batch = env.DB.batch.bind(env.DB);
  let reads = 0;
  let release = () => {};
  const bothRead = new Promise<void>(r => { release = r; });
  env.DB.batch = async <T>(stmts: D1PreparedStatement[]) => {
    const out = await batch<T>(stmts);
    if (++reads === 2) release();
    await bothRead;
    return out;
  };
}

describe('存獎項時比對畫面載入時的清單', () => {
  const base = [FIRST, SECOND, THIRD];

  it('甲存了第 1 項，乙用舊清單存第 2 項：回 409，甲的得獎人還在，看板與操作紀錄都不動', async () => {
    const { a, b, put, stored, rev, saves } = await setup();
    expect((await put(a, { base, prizes: [{ ...FIRST, winner: WANG.empNo }, SECOND, THIRD] })).status).toBe(200);
    const before = [await rev(), await saves()];
    const res = await put(b, { base, prizes: [FIRST, { ...SECOND, winner: LEE.empNo }, THIRD] });
    expect(await stored()).toEqual([[1, FIRST.name, WANG.empNo], [2, SECOND.name, null], [3, THIRD.name, null]]);
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe('stale');
    expect([await rev(), await saves()]).toEqual(before);
  });

  it('兩個請求同時到：只有一個回成功，成功的那份內容完整留著', async () => {
    const { env, a, b, put, stored } = await setup();
    readTogether(env);
    const mine = [{ ...FIRST, winner: WANG.empNo }, SECOND, THIRD];
    const yours = [FIRST, { ...SECOND, winner: LEE.empNo }, THIRD];
    const [ra, rb] = await Promise.all([put(a, { base, prizes: mine }), put(b, { base, prizes: yours })]);
    expect([ra.status, rb.status].sort()).toEqual([200, 409]);
    expect(await stored()).toEqual(contents(ra.status === 200 ? mine : yours));
  });

  it.each<[string, PrizeInput[]]>([
    ['改名稱', [{ ...FIRST, name: '頭獎 MacBook' }, SECOND, THIRD]],
    ['新增一項', [FIRST, SECOND, THIRD, { no: 4, name: '加碼獎', winner: null }]],
    ['刪除一項', [FIRST, SECOND]],
    ['全部刪除', []],
  ])('甲%s、乙改第 3 項的名稱：乙後到或兩個請求同時到，都只有一個回成功，不會互相蓋掉', async (_, theirs) => {
    const yours = [FIRST, SECOND, { ...THIRD, name: '三獎 餐券' }];
    const s = await setup();
    expect((await s.put(s.a, { base, prizes: theirs })).status).toBe(200);
    expect((await s.put(s.b, { base, prizes: yours })).status).toBe(409);
    expect(await s.stored()).toEqual(contents(theirs));

    const t = await setup();
    readTogether(t.env);
    const [ra, rb] = await Promise.all([t.put(t.a, { base, prizes: theirs }), t.put(t.b, { base, prizes: yours })]);
    expect([ra.status, rb.status].sort()).toEqual([200, 409]);
    expect(await t.stored()).toEqual(contents(ra.status === 200 ? theirs : yours));
  });

  it('清單沒有被別人改過時照常存檔，看板與操作紀錄各更新一次', async () => {
    const { a, put, stored, rev, saves } = await setup();
    const before = [(await rev())!, (await saves())!];
    expect((await put(a, { base, prizes: [{ ...FIRST, winner: WANG.empNo }, SECOND] })).status).toBe(200);
    expect(await stored()).toEqual([[1, FIRST.name, WANG.empNo], [2, SECOND.name, null]]);
    expect([await rev(), await saves()]).toEqual(before.map(n => n + 1));
  });

  it('別人剛填的得獎人已經領走：舊清單回 409，不會誤報「第 1 項已經領取」；用最新清單改他的得獎人仍然被擋', async () => {
    const { a, b, put, claim } = await setup();
    const latest = [{ ...FIRST, winner: WANG.empNo }, SECOND, THIRD];
    await put(a, { base, prizes: latest });
    expect((await claim(WANG.empNo)).json.status).toBe('ok');
    expect((await put(b, { base, prizes: [FIRST, { ...SECOND, winner: LEE.empNo }, THIRD] })).status).toBe(409);
    const res = await put(b, { base: latest, prizes: [{ ...FIRST, winner: LEE.empNo }, SECOND, THIRD] });
    expect(res.status).toBe(400);
    expect(res.json.error.message).toBe('第 1 項已經領取，不能刪除或更換得獎人。要更換請先到名單撤銷領獎紀錄');
  });

  it('演練時領走、之後清空得獎人又轉成正式紀錄：帶著畫面上的清單存檔時，照舊提示要先撤銷', async () => {
    const { env, ev, gift, a, put, rows } = await setup();
    await env.DB.prepare(
      `INSERT INTO scans (id, event_id, station_id, emp_no, rehearsal, scanned_at, by_account, by_holder, device, manual, prize_no)
       VALUES ('r1', ?, ?, ?, 0, 1, 'x', '', 'mobile', 0, 1)`,
    ).bind(ev.id, gift, WANG.empNo).run();
    const screen = (await rows()).map(p => ({ no: p.no, name: p.name, winner: p.winner }));
    expect(screen[0]!.winner).toBe(WANG.empNo);
    const res = await put(a, { base: screen, prizes: screen });
    expect(res.status).toBe(400);
    expect(res.json.error.message).toContain('要更換請先到名單撤銷領獎紀錄');
  });

  it('現場抽的關卡：載入後有人刷卡領獎，不算清單被改過', async () => {
    const { a, put, claim, stored } = await setup('draw');
    expect((await claim(WANG.empNo, 2)).json.status).toBe('ok');
    expect((await put(a, { base, prizes: [{ ...FIRST, name: '頭獎 MacBook' }, SECOND, THIRD] })).status).toBe(200);
    expect(await stored()).toEqual([[1, '頭獎 MacBook', null], [2, SECOND.name, WANG.empNo], [3, THIRD.name, null]]);
  });

  it('沒帶 base 的舊畫面與腳本照舊接受；base 格式不對時不寫入', async () => {
    const { a, b, put, stored } = await setup();
    await put(a, { base, prizes: [{ ...FIRST, winner: WANG.empNo }, SECOND, THIRD] });
    for (const bad of [null, 'x', [null, null, null], {}]) expect((await put(b, { base: bad, prizes: [] })).status).toBe(409);
    expect(await stored()).toHaveLength(3);
    expect((await put(b, { prizes: [SECOND] })).status).toBe(200);
    expect(await stored()).toEqual([[2, SECOND.name, null]]);
  });
});
