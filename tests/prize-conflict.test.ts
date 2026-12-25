import { describe, expect, it } from 'vitest';
import type { GiftMode } from '../src/shared/event';
import type { PrizeInput, PrizeRow, PutPrizesBody } from '../src/shared/events-admin';
import type { ApiErrorBody } from '../src/shared/types';
import { ApiError } from '../src/web/apiError';
import { savePrizes, toInputs } from '../src/web/prizeSave';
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

  /** 打開一個獎項分頁：載入清單後，edit 改畫面上的內容、save 按「儲存」、screen 是畫面上現在的內容 */
  const openTab = async (cookie: string) => {
    const draw = mode === 'draw';
    let saved = await rows();
    let draft = toInputs(saved, draw);
    const api = {
      get: rows,
      put: async (body: PutPrizesBody) => {
        const res = await put(cookie, body);
        if (res.status !== 200) throw new ApiError(res.status, res.json.error.code, res.json.error.message);
      },
    };
    return {
      api,
      screen: () => contents(draft),
      edit: (no: number, patch: Partial<PrizeInput>) => { draft = draft.map(p => (p.no === no ? { ...p, ...patch } : p)); },
      add: (p: PrizeInput) => { draft = [...draft, p]; },
      remove: (no: number) => { draft = draft.filter(p => p.no !== no); },
      save: async () => {
        const r = await savePrizes(api, saved, draft, draw, (latest, prizes) => { saved = latest; draft = prizes; });
        if (!r.conflicts.length) {
          saved = await rows();
          draft = toInputs(saved, draw);
        }
        return r;
      },
    };
  };
  return { env, ev, gift, a: a.cookie, b: b.cookie, put, rows, stored, claim, rev, saves, openTab };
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

describe('兩個獎項分頁同時開著', () => {
  /** 甲、乙都載入同一份清單後，甲先改完存好 */
  async function twoTabs(mode: GiftMode = 'prize') {
    const s = await setup(mode);
    const [a, b] = [await s.openTab(s.a), await s.openTab(s.b)];
    return { ...s, a, b };
  }

  it('甲填第 1 項、乙填第 2 項：乙按一次儲存就成功，兩個人的內容都在', async () => {
    const { a, b, stored } = await twoTabs();
    a.edit(1, { winner: WANG.empNo });
    expect(await a.save()).toEqual({ conflicts: [], merged: false, undecided: false });
    b.edit(2, { winner: LEE.empNo });
    expect(await b.save()).toEqual({ conflicts: [], merged: true, undecided: false });
    expect(await stored()).toEqual([[1, FIRST.name, WANG.empNo], [2, SECOND.name, LEE.empNo], [3, THIRD.name, null]]);
    expect(b.screen()).toEqual(await stored());
  });

  it('兩個人同一瞬間按儲存，改不同的獎項：兩個人都成功，內容都在', async () => {
    const { env, a, b, stored } = await twoTabs();
    a.edit(1, { winner: WANG.empNo });
    b.edit(2, { winner: LEE.empNo });
    readTogether(env);
    const done = await Promise.all([a.save(), b.save()]);
    expect(done.map(r => r.conflicts)).toEqual([[], []]);
    expect(await stored()).toEqual([[1, FIRST.name, WANG.empNo], [2, SECOND.name, LEE.empNo], [3, THIRD.name, null]]);
  });

  it('同一項填了不同的得獎人：不會覆蓋，告訴乙別人填了誰；乙改的其他獎項留在畫面上，再存一次才照乙的', async () => {
    const { a, b, stored } = await twoTabs();
    a.edit(1, { winner: WANG.empNo });
    await a.save();
    b.edit(1, { winner: LEE.empNo });
    b.edit(2, { winner: CHEN.empNo });
    expect((await b.save()).conflicts).toEqual(['第 1 項：別人剛改成「頭獎 iPad」，得獎人 王小明（001001）。你的畫面上是「頭獎 iPad」，得獎人 001002。']);
    expect(await stored()).toEqual([[1, FIRST.name, WANG.empNo], [2, SECOND.name, null], [3, THIRD.name, null]]);
    expect(b.screen()).toEqual([[1, FIRST.name, LEE.empNo], [2, SECOND.name, CHEN.empNo], [3, THIRD.name, null]]);
    expect((await b.save()).conflicts).toEqual([]);
    expect(await stored()).toEqual(b.screen());
  });

  it('決定之前同一項又被改一次：再告訴乙一次，不會覆蓋', async () => {
    const { env, a, b, stored, openTab } = await twoTabs();
    a.edit(1, { winner: WANG.empNo });
    await a.save();
    b.edit(1, { winner: LEE.empNo });
    await b.save();
    const again = await openTab((await seedUser(env, { role: 'admin' })).cookie);
    again.edit(1, { winner: CHEN.empNo });
    await again.save();
    expect((await b.save()).conflicts).toEqual(['第 1 項：別人剛改成「頭獎 iPad」，得獎人 陳大同（001003）。你的畫面上是「頭獎 iPad」，得獎人 001002。']);
    expect((await stored())[0]).toEqual([1, FIRST.name, CHEN.empNo]);
  });

  it('兩個人在同一項填一樣的內容：直接成功，不用問', async () => {
    const { a, b, stored } = await twoTabs();
    for (const tab of [a, b]) {
      tab.edit(1, { winner: WANG.empNo });
      expect((await tab.save()).conflicts).toEqual([]);
    }
    expect((await stored())[0]).toEqual([1, FIRST.name, WANG.empNo]);
  });

  it('兩個人把名稱改成一樣，甲還多填了得獎人：直接成功，不用問', async () => {
    const { a, b, stored } = await twoTabs();
    a.edit(1, { name: '頭獎 MacBook', winner: WANG.empNo });
    await a.save();
    b.edit(1, { name: '頭獎 MacBook' });
    expect((await b.save()).conflicts).toEqual([]);
    expect((await stored())[0]).toEqual([1, '頭獎 MacBook', WANG.empNo]);
  });

  it('甲填第 1 項的得獎人、乙改第 1 項的名稱：告訴乙，再存一次時兩個人改的欄位都在', async () => {
    const { a, b, stored } = await twoTabs();
    a.edit(1, { winner: WANG.empNo });
    await a.save();
    b.edit(1, { name: '頭獎 MacBook' });
    expect((await b.save()).conflicts).toEqual(['第 1 項：別人剛改成「頭獎 iPad」，得獎人 王小明（001001）。你的畫面上是「頭獎 MacBook」，得獎人 王小明（001001）。']);
    await b.save();
    expect((await stored())[0]).toEqual([1, '頭獎 MacBook', WANG.empNo]);
  });

  it('甲刪掉第 3 項、乙在改第 3 項的名稱：告訴乙已經被刪除，再存一次會加回來', async () => {
    const { a, b, stored } = await twoTabs();
    a.remove(3);
    await a.save();
    b.edit(3, { name: '三獎 餐券' });
    expect((await b.save()).conflicts).toEqual(['第 3 項：別人剛刪除了這一項。你的畫面上是「三獎 餐券」，還沒有得獎人。']);
    expect((await stored()).map(p => p[0])).toEqual([1, 2]);
    await b.save();
    expect((await stored())[2]).toEqual([3, '三獎 餐券', null]);
  });

  it('甲填了第 3 項的得獎人、乙要刪掉第 3 項：告訴乙，再存一次才刪除', async () => {
    const { a, b, stored } = await twoTabs();
    a.edit(3, { winner: WANG.empNo });
    await a.save();
    b.remove(3);
    expect((await b.save()).conflicts).toEqual(['第 3 項：別人剛改成「三獎 禮券」，得獎人 王小明（001001）。你的畫面上已經刪除了這一項。']);
    expect((await stored())[2]).toEqual([3, THIRD.name, WANG.empNo]);
    await b.save();
    expect((await stored()).map(p => p[0])).toEqual([1, 2]);
  });

  it('一個人改編號、另一個人填同一項的得獎人：說明寫出改成第幾項，不會說成刪除', async () => {
    const s = await twoTabs();
    s.a.edit(2, { winner: WANG.empNo });
    await s.a.save();
    s.b.edit(2, { no: 9 });
    expect((await s.b.save()).conflicts).toEqual(['第 2 項：別人剛改成「二獎 氣炸鍋」，得獎人 王小明（001001）。你的畫面上已經改成第 9 項「二獎 氣炸鍋」，還沒有得獎人。']);

    const t = await twoTabs();
    t.a.edit(2, { no: 9 });
    await t.a.save();
    t.b.edit(2, { winner: WANG.empNo });
    expect((await t.b.save()).conflicts).toEqual(['第 2 項：別人剛改成第 9 項「二獎 氣炸鍋」，還沒有得獎人。你的畫面上是「二獎 氣炸鍋」，得獎人 001001。']);
  });

  it('兩個人都新增第 4 項：兩項都留著，乙的改排到第 5 項，再存一次就存進去', async () => {
    const { a, b, stored } = await twoTabs();
    a.add({ no: 4, name: '加碼獎 咖啡機', winner: null });
    await a.save();
    b.add({ no: 4, name: '加碼獎 電風扇', winner: LEE.empNo });
    expect((await b.save()).conflicts).toEqual(['第 4 項：別人剛新增了「加碼獎 咖啡機」，還沒有得獎人。你新增的「加碼獎 電風扇」改排到第 5 項。']);
    await b.save();
    expect((await stored()).slice(3)).toEqual([[4, '加碼獎 咖啡機', null], [5, '加碼獎 電風扇', LEE.empNo]]);
  });

  it('甲新增、乙刪除不同的獎項：乙按一次就成功', async () => {
    const { a, b, stored } = await twoTabs();
    a.add({ no: 4, name: '加碼獎', winner: null });
    await a.save();
    b.remove(2);
    expect((await b.save()).conflicts).toEqual([]);
    expect((await stored()).map(p => p[0])).toEqual([1, 3, 4]);
  });

  it('甲填的得獎人已經領走，乙在同一項填了別人：換回領獎的人，告訴乙要先撤銷；乙的其他修改再存一次就進去', async () => {
    const { a, b, stored, claim } = await twoTabs();
    a.edit(1, { winner: WANG.empNo });
    await a.save();
    await claim(WANG.empNo);
    b.edit(1, { winner: LEE.empNo });
    b.edit(2, { winner: CHEN.empNo });
    expect((await b.save()).conflicts).toEqual([
      '第 1 項「頭獎 iPad」已經被王小明（001001）領走，不能刪除或更換得獎人，畫面已換回他的資料。你填的 001002 沒有存。要更換請先到「名單與報表」撤銷領獎紀錄。',
    ]);
    expect((await b.save()).conflicts).toEqual([]);
    expect(await stored()).toEqual([[1, FIRST.name, WANG.empNo], [2, SECOND.name, CHEN.empNo], [3, THIRD.name, null]]);
  });

  it('甲改了名稱也填了得獎人而且已經領走，乙在同一項改名又填了別人：告訴乙名稱還是他改的那個', async () => {
    const { a, b, claim } = await twoTabs();
    a.edit(1, { name: '頭獎 MacBook', winner: WANG.empNo });
    await a.save();
    await claim(WANG.empNo);
    b.edit(1, { name: '頭獎 相機', winner: LEE.empNo });
    expect((await b.save()).conflicts).toEqual([
      '第 1 項「頭獎 MacBook」已經被王小明（001001）領走，不能刪除或更換得獎人，畫面已換回他的資料，名稱保留你改的「頭獎 相機」。你填的 001002 沒有存。要更換請先到「名單與報表」撤銷領獎紀錄。',
    ]);
    expect(b.screen()[0]).toEqual([1, '頭獎 相機', WANG.empNo]);
  });

  it('撞到同一項要請乙決定；乙的內容已經全部換回別人的、沒有東西要存時不用決定', async () => {
    const s = await twoTabs();
    s.a.edit(1, { winner: WANG.empNo });
    await s.a.save();
    s.b.edit(1, { winner: LEE.empNo });
    expect((await s.b.save()).undecided).toBe(true);

    const t = await twoTabs();
    t.a.edit(1, { winner: WANG.empNo });
    await t.a.save();
    await t.claim(WANG.empNo);
    t.b.edit(1, { winner: LEE.empNo });
    const r = await t.b.save();
    expect(r.conflicts).toHaveLength(1);
    expect(r.undecided).toBe(false);
  });

  it('甲把王小明填在第 1 項、乙把他填在第 2 項：乙存不進去，畫面換成最新的清單讓他看到重複', async () => {
    const { a, b, stored } = await twoTabs();
    a.edit(1, { winner: WANG.empNo });
    await a.save();
    b.edit(2, { winner: WANG.empNo });
    await expect(b.save()).rejects.toThrow('別人剛改過獎項清單，最新的內容已經帶進畫面。工號 001001 同時填在第 1 項和第 2 項，一人最多得一項');
    expect(b.screen().slice(0, 2)).toEqual([[1, FIRST.name, WANG.empNo], [2, SECOND.name, WANG.empNo]]);
    expect((await stored())[1]).toEqual([2, SECOND.name, null]);
  });

  it('存進去了但回應斷線：再改一項後按儲存就成功，不會說成是別人改的', async () => {
    const { b, stored } = await twoTabs();
    const put = b.api.put;
    b.api.put = async body => { await put(body); throw new ApiError(0, 'network', '無法連線，請確認網路後再試'); };
    b.edit(1, { winner: WANG.empNo });
    await expect(b.save()).rejects.toThrow('無法連線');
    b.api.put = put;
    b.edit(2, { winner: LEE.empNo });
    expect(await b.save()).toEqual({ conflicts: [], merged: false, undecided: false });
    expect(await stored()).toEqual([[1, FIRST.name, WANG.empNo], [2, SECOND.name, LEE.empNo], [3, THIRD.name, null]]);
  });

  it('一直有人在存：試幾次後停下來請他再按一次，他改的內容還在畫面上', async () => {
    const { a, b } = await twoTabs();
    const put = b.api.put;
    let n = 0;
    b.api.put = async body => { a.edit(3, { name: `三獎 第 ${++n} 版` }); await a.save(); return put(body); };
    b.edit(1, { winner: WANG.empNo });
    await expect(b.save()).rejects.toMatchObject({ code: 'stale', message: expect.stringContaining('請再按一次「儲存」') });
    expect(b.screen()[0]).toEqual([1, FIRST.name, WANG.empNo]);
    b.api.put = put;
    expect((await b.save()).conflicts).toEqual([]);
  });

  it('現場抽的關卡：兩個人改不同獎項的名稱都留著；別人改過又已經領走的獎項不能刪除', async () => {
    const { a, b, stored, claim } = await twoTabs('draw');
    a.edit(1, { name: '頭獎 MacBook' });
    a.edit(2, { name: '二獎 吸塵器' });
    await a.save();
    await claim(WANG.empNo, 2);
    b.edit(3, { name: '三獎 餐券' });
    expect((await b.save()).conflicts).toEqual([]);
    expect(await stored()).toEqual([[1, '頭獎 MacBook', null], [2, '二獎 吸塵器', WANG.empNo], [3, '三獎 餐券', null]]);

    a.remove(2);
    expect((await a.save()).conflicts).toEqual(['第 2 項「二獎 吸塵器」已經被王小明（001001）領走，不能刪除或更換得獎人，畫面已換回他的資料。要更換請先到「名單與報表」撤銷領獎紀錄。']);
  });
});
