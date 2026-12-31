import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditLog } from '../src/shared/audit';
import type { CheckinContext, CheckinPerson, ScanResponse } from '../src/shared/checkin';
import { eventPhase, type EventDetail, type Scope } from '../src/shared/event';
import { scopeCount, type EventListItem, type MembersResult, type PromoteResult, type ScopeOptions, type MembersPreview } from '../src/shared/events-admin';
import type { EventRoster } from '../src/shared/reports';
import { call, makeEnv, seedEmployees, seedEvent, seedScan, seedStaff, seedUser } from './helpers/d1';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

const EMPLOYEES = [
  { empNo: '001', plant: '台中廠', dept: '資訊室' },
  { empNo: '002', plant: '台中廠', dept: '人資室' },
  { empNo: '003', plant: '高雄廠', dept: '資訊室' },
  { empNo: '004', plant: '台中廠', dept: '資訊室', active: false },
  { empNo: '005', plant: '台北廠', dept: '業務部' },
];

async function setup() {
  const env = makeEnv();
  await seedEmployees(env, EMPLOYEES);
  const owner = await seedUser(env);
  const other = await seedUser(env);
  const admin = await seedUser(env, { role: 'admin' });
  return { env, owner, other, admin };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const detail = async (s: Setup, id: string) => (await call<EventDetail>(s.env, 'GET', `/api/events/${id}`, { cookie: s.owner.cookie })).json;

async function putBody(s: Setup, id: string, patch: Record<string, unknown> = {}) {
  const d = await detail(s, id);
  return {
    name: d.name,
    startAt: d.startAt,
    endAt: d.endAt,
    scope: d.scope,
    stations: d.stations.map(x => ({ id: x.id, name: x.name, requireCheckin: x.requireCheckin })),
    version: d.version,
    ...patch,
  };
}

const passed = async (s: Setup, id: string) => (await detail(s, id)).stations.map(x => x.passedCount);

const auditLogs = async (s: Setup) => (await call<AuditLog[]>(s.env, 'GET', '/api/audit-logs', { cookie: s.admin.cookie })).json;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /api/events', () => {
  it('承辦人只看到自己的活動，含各關卡已通過人數與應到人數（範圍內在職的人加上已有正式紀錄的人）', async () => {
    const s = await setup();
    const mine = await seedEvent(s.env, { ownerId: s.owner.id, code: 'MINE', scope: { type: 'plants', plants: ['台中廠'] } });
    await seedEvent(s.env, { ownerId: s.other.id, code: 'OTHER' });
    for (const empNo of ['001', '003', '004']) await seedScan(s.env, { eventId: mine.id, stationId: mine.stationIds[0], empNo });

    const res = await call<EventListItem[]>(s.env, 'GET', '/api/events', { cookie: s.owner.cookie });
    expect(res.status).toBe(200);
    expect(res.json).toHaveLength(1);
    const [e] = res.json;
    expect(e.code).toBe('MINE');
    expect(e.total).toBe(4);
    expect(e.deleteAt).toBe(e.endAt + 10 * DAY);
    expect(e.stations).toEqual([
      { id: mine.stationIds[0], name: '入場報到', kind: 'checkin', passedCount: 3 },
      { id: mine.stationIds[1], name: '領取禮品', kind: 'gift', passedCount: 0 },
    ]);
  });

  it('系統管理員看到全部活動，依開始時間新到舊', async () => {
    const s = await setup();
    const now = Date.now();
    await seedEvent(s.env, { ownerId: s.owner.id, code: 'OLD', startAt: now - 2 * HOUR, endAt: now + HOUR });
    await seedEvent(s.env, { ownerId: s.other.id, code: 'NEW', startAt: now + DAY, endAt: now + DAY + HOUR, scope: { type: 'list' }, members: ['001', '004', '999'] });
    const res = await call<EventListItem[]>(s.env, 'GET', '/api/events', { cookie: s.admin.cookie });
    expect(res.json.map(e => [e.code, e.total])).toEqual([['NEW', 1], ['OLD', 4]]);
  });

  it('未登入回 401，報到人員回 403', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    expect((await call(s.env, 'GET', '/api/events')).status).toBe(401);
    const staff = await seedStaff(s.env, { eventId: ev.id, account: `${ev.code}-01` });
    expect((await call(s.env, 'GET', '/api/events', { cookie: staff.cookie })).status).toBe(403);
  });
});

describe('POST /api/events', () => {
  const body = () => ({ name: ' 2027 春酒 ', code: 'spring', startAt: Date.now() + DAY, endAt: Date.now() + DAY + 4 * HOUR });

  it('建立活動，代碼轉大寫，範圍為全公司，並產生兩個預設關卡', async () => {
    const s = await setup();
    const b = body();
    const res = await call<{ id: string }>(s.env, 'POST', '/api/events', { cookie: s.owner.cookie, body: b });
    expect(res.status).toBe(201);
    const d = await detail(s, res.json.id);
    expect(d).toMatchObject({
      name: '2027 春酒', code: 'SPRING', ownerId: s.owner.id, startAt: b.startAt, endAt: b.endAt,
      rehearsal: false, scope: { type: 'all' }, memberCount: 0,
    });
    expect(d.stations.map(x => [x.name, x.kind, x.requireCheckin, x.sortOrder])).toEqual([
      ['入場報到', 'checkin', false, 0],
      ['領取禮品', 'gift', true, 1],
    ]);
  });

  it('摸彩活動只有領獎關卡，不用入場報到；登記後可以直接領獎，儲存設定不會多出報到關卡', async () => {
    const s = await setup();
    const req = <T>(method: string, path: string, body?: unknown) => call<T>(s.env, method, `/api${path}`, { cookie: s.owner.cookie, body });
    const { id } = (await req<{ id: string }>('POST', '/events', { ...body(), startAt: Date.now() - HOUR, lottery: true })).json;
    const d = await detail(s, id);
    expect(d.stations.map(x => [x.name, x.kind, x.requireCheckin, x.giftMode])).toEqual([['摸彩領獎', 'gift', false, 'prize']]);

    const station = `/events/${id}/stations/${d.stations[0].id}`;
    expect((await req('PUT', `${station}/prizes`, { prizes: [{ no: 1, name: '頭獎', winner: null }] })).status).toBe(200);
    expect((await req('POST', `${station}/winners`, { name: '頭獎', code: '001' })).status).toBe(200);
    const scan = await req<ScanResponse>('POST', `/events/${id}/checkin/scan`, { stationId: d.stations[0].id, code: '001' });
    expect(scan.json).toMatchObject({ status: 'ok', prize: { no: 1, name: '頭獎' } });

    expect((await req('PUT', `/events/${id}`, await putBody(s, id))).status).toBe(200);
    expect((await detail(s, id)).stations).toHaveLength(1);
  });

  it('代碼已被使用時回 400 並說明', async () => {
    const s = await setup();
    await seedEvent(s.env, { ownerId: s.other.id, code: 'SPRING' });
    const res = await call(s.env, 'POST', '/api/events', { cookie: s.owner.cookie, body: body() });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('code_taken');
    expect(res.json.error.message).toContain('SPRING');
  });

  it('同時建立同一代碼時，後到的一筆由唯一索引擋下並回 400', async () => {
    const s = await setup();
    await seedEvent(s.env, { ownerId: s.other.id, code: 'SPRING' });
    const prepare = s.env.DB.prepare.bind(s.env.DB);
    s.env.DB.prepare = ((sql: string) =>
      prepare(sql.startsWith('SELECT 1 FROM events WHERE code') ? 'SELECT 1 WHERE ? IS NULL AND 0' : sql)) as typeof s.env.DB.prepare;
    const res = await call(s.env, 'POST', '/api/events', { cookie: s.owner.cookie, body: body() });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('code_taken');
    s.env.DB.prepare = prepare;
    expect(await s.env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE code = 'SPRING'").first('n')).toBe(1);
  });

  it.each([
    ['代碼太短', { code: 'A' }],
    ['代碼太長', { code: 'ABCDEFGHI' }],
    ['代碼含符號', { code: 'XM-AS' }],
    ['名稱空白', { name: '  ' }],
    ['結束早於開始', { endAt: Date.now() + HOUR }],
    ['結束時間已過', { startAt: Date.now() - 2 * HOUR, endAt: Date.now() - HOUR }],
    ['時間不是數字', { startAt: '明天' }],
  ])('%s回 400', async (_, patch) => {
    const s = await setup();
    const res = await call(s.env, 'POST', '/api/events', { cookie: s.owner.cookie, body: { ...body(), ...patch } });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('bad_request');
    expect((await call<EventListItem[]>(s.env, 'GET', '/api/events', { cookie: s.owner.cookie })).json).toEqual([]);
  });
});

describe('PUT /api/events/:id', () => {
  it('改名稱、時間與關卡：修改、新增領取關卡、刪除沒有紀錄的關卡', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, {
      ownerId: s.owner.id,
      stations: [{ name: '入場報到', kind: 'checkin' }, { name: '領取禮品', kind: 'gift', requireCheckin: true }, { name: '摸彩券', kind: 'gift' }],
    });
    const [checkin, gift] = ev.stationIds;
    const startAt = Date.now() - HOUR;
    const endAt = Date.now() + 5 * HOUR;
    const res = await call(s.env, 'PUT', `/api/events/${ev.id}`, {
      cookie: s.owner.cookie,
      body: await putBody(s, ev.id, {
        name: '新名稱',
        startAt,
        endAt,
        stations: [
          { id: gift, name: '領取禮品', requireCheckin: false },
          { id: checkin, name: '報到', requireCheckin: true },
          { name: '領取紀念品', requireCheckin: true },
        ],
      }),
    });
    expect(res.status).toBe(200);
    const d = await detail(s, ev.id);
    expect(d).toMatchObject({ name: '新名稱', startAt, endAt });
    expect(d.stations.map(x => [x.name, x.kind, x.requireCheckin, x.sortOrder])).toEqual([
      ['領取禮品', 'gift', false, 0],
      ['報到', 'checkin', false, 1],
      ['領取紀念品', 'gift', true, 2],
    ]);
    expect(d.stations.map(x => x.id).slice(0, 2)).toEqual([gift, checkin]);
  });

  it('修改範圍後，已經通過的人照樣計入', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    for (const empNo of ['001', '002', '003']) await seedScan(s.env, { eventId: ev.id, stationId: ev.stationIds[0], empNo });
    expect(await passed(s, ev.id)).toEqual([3, 0]);
    const res = await call(s.env, 'PUT', `/api/events/${ev.id}`, {
      cookie: s.owner.cookie,
      body: await putBody(s, ev.id, { scope: { type: 'depts', depts: [['台中廠', '資訊室'], ['高雄廠', '資訊室'], ['台中廠', '資訊室']] } }),
    });
    expect(res.status).toBe(200);
    const d = await detail(s, ev.id);
    expect(d.scope).toEqual({ type: 'depts', depts: [['台中廠', '資訊室'], ['高雄廠', '資訊室']] });
    expect(d.stations.map(x => x.passedCount)).toEqual([3, 0]);
  });

  it('刪除入場報到關卡回 400，整個請求不寫入', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    const body = await putBody(s, ev.id, { name: '不該被存', stations: [{ id: ev.stationIds[1], name: '領取禮品', requireCheckin: true }] });
    const res = await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body });
    expect(res.status).toBe(400);
    expect(res.json.error.message).toBe('入場報到關卡不能刪除');
    const d = await detail(s, ev.id);
    expect(d.name).not.toBe('不該被存');
    expect(d.stations).toHaveLength(2);
  });

  it.each([
    ['已撤銷', { voided: true }],
    ['演練', { rehearsal: true }],
  ])('關卡只有%s紀錄也不能刪除', async (_, scan) => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    await seedScan(s.env, { eventId: ev.id, stationId: ev.stationIds[1], empNo: '001', ...scan });
    const body = await putBody(s, ev.id, { name: '不該被存', stations: [{ id: ev.stationIds[0], name: '入場報到', requireCheckin: false }] });
    const res = await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body });
    expect(res.status).toBe(400);
    expect(res.json.error.message).toBe('「領取禮品」已有掃描紀錄，不能刪除');
    expect((await detail(s, ev.id)).stations).toHaveLength(2);
  });

  it('活動已結束超過 2 小時：不能改時間，名稱與關卡名稱仍可改', async () => {
    const s = await setup();
    const now = Date.now();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, startAt: now - 5 * HOUR, endAt: now - 3 * HOUR });
    const moved = await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body: await putBody(s, ev.id, { endAt: now + HOUR }) });
    expect(moved.status).toBe(400);
    expect(moved.json.error.message).toBe('活動已結束超過 2 小時，開始與結束時間不能再修改');
    const renamed = await call(s.env, 'PUT', `/api/events/${ev.id}`, {
      cookie: s.owner.cookie,
      body: await putBody(s, ev.id, {
        name: '已結束的活動',
        stations: [{ id: ev.stationIds[0], name: '進場', requireCheckin: false }, { id: ev.stationIds[1], name: '禮品', requireCheckin: true }],
      }),
    });
    expect(renamed.status).toBe(200);
    const d = await detail(s, ev.id);
    expect(d.name).toBe('已結束的活動');
    expect(d.endAt).toBe(now - 3 * HOUR);
    expect(d.stations.map(x => x.name)).toEqual(['進場', '禮品']);
  });

  it('每次修改都會遞增版本；帶舊版本回 409，活動與關卡都不變', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    const stale = await putBody(s, ev.id, {
      name: '舊分頁的名稱',
      endAt: Date.now() + 2 * HOUR,
      scope: { type: 'plants', plants: ['台中廠'] },
      stations: [{ id: ev.stationIds[0], name: '舊分頁的關卡', requireCheckin: false }],
    });
    expect(stale.version).toBe(0);
    const first = await call(s.env, 'PUT', `/api/events/${ev.id}`, {
      cookie: s.owner.cookie,
      body: await putBody(s, ev.id, { name: '別人先改了', endAt: Date.now() + 5 * HOUR }),
    });
    expect(first.status).toBe(200);
    const before = await detail(s, ev.id);
    expect(before.version).toBe(1);

    const res = await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body: stale });
    expect(res.status).toBe(409);
    expect(res.json.error).toEqual({ code: 'stale', message: '活動設定已被其他人或其他裝置修改，請重新整理後再改' });
    expect(await detail(s, ev.id)).toEqual(before);
  });

  it('沒有帶版本回 409，不寫入', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    const { version: _, ...body } = await putBody(s, ev.id, { name: '不該被存' });
    const res = await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body });
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe('stale');
    expect((await detail(s, ev.id)).name).not.toBe('不該被存');
  });

  it('檢查版本之後、寫入之前被別人搶先修改時，整個請求不寫入並回 409', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    const body = await putBody(s, ev.id, {
      name: '後到的修改',
      stations: [{ id: ev.stationIds[0], name: '後到的關卡', requireCheckin: false }],
    });
    const prepare = s.env.DB.prepare.bind(s.env.DB);
    let raced = false;
    s.env.DB.prepare = ((sql: string) => {
      if (!raced && sql.startsWith('SELECT s.id, s.name, s.kind')) {
        raced = true;
        void prepare('UPDATE events SET version = version + 1 WHERE id = ?').bind(ev.id).run();
      }
      return prepare(sql);
    }) as typeof s.env.DB.prepare;
    const res = await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body });
    s.env.DB.prepare = prepare;
    expect(raced).toBe(true);
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe('stale');
    const d = await detail(s, ev.id);
    expect(d.version).toBe(1);
    expect(d.name).not.toBe('後到的修改');
    expect(d.stations.map(x => x.name)).toEqual(['入場報到', '領取禮品']);
  });

  it.each([
    ['進行中', -3 * HOUR],
    ['尚未開始', HOUR],
  ])('%s的活動，結束時間不能改到現在之前', async (_, startOffset) => {
    const s = await setup();
    const now = Date.now();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, startAt: now + startOffset, endAt: now + 2 * HOUR });
    const res = await call(s.env, 'PUT', `/api/events/${ev.id}`, {
      cookie: s.owner.cookie,
      body: await putBody(s, ev.id, { name: '不該被存', startAt: now - 3 * HOUR, endAt: now - HOUR }),
    });
    expect(res.status).toBe(400);
    expect(res.json.error.message).toBe('結束時間必須晚於現在。要提早結束請用「立即結束活動」');
    const d = await detail(s, ev.id);
    expect(d.name).not.toBe('不該被存');
    expect(d.endAt).toBe(now + 2 * HOUR);
  });

  it('結束時間剛好等於現在也不行，晚一毫秒就可以', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const put = async (endAt: number) => call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body: await putBody(s, ev.id, { endAt }) });
    expect((await put(now)).json.error.message).toBe('結束時間必須晚於現在。要提早結束請用「立即結束活動」');
    expect((await put(now + 1)).status).toBe(200);
    expect((await detail(s, ev.id)).endAt).toBe(now + 1);
  });

  it.each([
    ['範圍類型不明', { scope: { type: 'company' } }],
    ['指定廠別但沒選', { scope: { type: 'plants', plants: [] } }],
    ['部門不是成對', { scope: { type: 'depts', depts: [['資訊室']] } }],
    ['關卡名稱空白', { stations: [{ name: ' ', requireCheckin: false }] }],
    ['結束早於開始', { endAt: 1 }],
  ])('%s回 400', async (_, patch) => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    const res = await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body: await putBody(s, ev.id, patch) });
    expect(res.status).toBe(400);
  });

  it('帶入其他活動的關卡 id 回 400', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    const another = await seedEvent(s.env, { ownerId: s.owner.id });
    const body = await putBody(s, ev.id);
    body.stations.push({ id: another.stationIds[1], name: '偷渡', requireCheckin: false });
    const res = await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body });
    expect(res.status).toBe(400);
    expect((await detail(s, another.id)).stations[1].name).toBe('領取禮品');
  });

  it('其他承辦人的活動與不存在的活動回 404', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    const body = await putBody(s, ev.id, { name: '被改了' });
    for (const id of [ev.id, 'no-such-event']) {
      const res = await call(s.env, 'PUT', `/api/events/${id}`, { cookie: s.other.cookie, body });
      expect(res.status).toBe(404);
    }
    expect((await detail(s, ev.id)).name).not.toBe('被改了');
  });
});

describe('POST /api/events/:id/members', () => {
  it('取代名單、去除重複，回傳不在員工資料中與已停用的工號；已經通過的人不在新名單上也照樣計入', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: { type: 'list' }, members: ['001', '002', '003'] });
    for (const empNo of ['001', '002']) await seedScan(s.env, { eventId: ev.id, stationId: ev.stationIds[0], empNo });
    expect(await passed(s, ev.id)).toEqual([2, 0]);

    const res = await call<MembersResult>(s.env, 'POST', `/api/events/${ev.id}/members`, {
      cookie: s.owner.cookie,
      body: { empNos: ['002', ' 004 ', '002', '999', '', '888'] },
    });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ count: 4, unknown: ['888', '999'], inactive: ['004'], active: 1 });
    expect((await detail(s, ev.id)).memberCount).toBe(4);
    expect(await passed(s, ev.id)).toEqual([2, 0]);
  });

  it.each([
    ['不是陣列', { empNos: '001' }],
    ['工號不是字串', { empNos: [1] }],
    ['超過上限', { empNos: Array.from({ length: 5001 }, (_, i) => String(i)) }],
  ])('%s回 400', async (_, body) => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: { type: 'list' }, members: ['001'] });
    const res = await call(s.env, 'POST', `/api/events/${ev.id}/members`, { cookie: s.owner.cookie, body });
    expect(res.status).toBe(400);
    expect((await detail(s, ev.id)).memberCount).toBe(1);
  });

  it('其他承辦人的活動回 404', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: { type: 'list' }, members: ['001'] });
    const res = await call(s.env, 'POST', `/api/events/${ev.id}/members`, { cookie: s.other.cookie, body: { empNos: [] } });
    expect(res.status).toBe(404);
    expect((await detail(s, ev.id)).memberCount).toBe(1);
  });
});

describe('POST /api/events/:id/members/preview', () => {
  const LIST: Scope = { type: 'list' };
  const preview = (s: Setup, id: string, empNos: unknown, cookie = s.owner.cookie) =>
    call<MembersPreview>(s.env, 'POST', `/api/events/${id}/members/preview`, { cookie, body: { empNos } });
  const replace = (s: Setup, id: string, body: unknown) =>
    call(s.env, 'POST', `/api/events/${id}/members`, { cookie: s.owner.cookie, body });
  const members = async (s: Setup, id: string) =>
    (await s.env.DB.prepare('SELECT emp_no FROM event_members WHERE event_id = ? ORDER BY emp_no').bind(id).raw()).flat();

  it('去除重複後算出新增、移除、不變人數與兩種有問題的工號，不寫入也不留操作紀錄', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: LIST, members: ['001', '002', '003'] });
    await seedEvent(s.env, { ownerId: s.owner.id, scope: LIST, members: ['004', '005'] });
    await seedScan(s.env, { eventId: ev.id, stationId: ev.stationIds[0], empNo: '001' });

    const res = await preview(s, ev.id, ['002', ' 004 ', '002', '999', '', '888']);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ total: 4, added: 3, removed: 2, same: 1, unknown: ['888', '999'], inactive: ['004'] });
    expect(await members(s, ev.id)).toEqual(['001', '002', '003']);
    expect(await passed(s, ev.id)).toEqual([1, 0]);
    expect(await auditLogs(s)).toEqual([]);
  });

  it('第一次匯入時全部算新增；檔案沒有工號時全部算移除', async () => {
    const s = await setup();
    const first = await seedEvent(s.env, { ownerId: s.owner.id });
    expect((await preview(s, first.id, ['001', '002'])).json).toMatchObject({ total: 2, added: 2, removed: 0, same: 0, unknown: [], inactive: [] });
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: LIST, members: ['001', '002'] });
    expect((await preview(s, ev.id, [])).json).toMatchObject({ total: 0, added: 0, removed: 2, same: 0, unknown: [], inactive: [] });
  });

  it('有問題的工號超過 50 個時全部回傳，讓畫面顯示總數', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: LIST });
    const empNos = Array.from({ length: 60 }, (_, i) => `X${String(i).padStart(2, '0')}`);
    expect((await preview(s, ev.id, empNos)).json.unknown).toEqual(empNos);
  });

  it.each([
    ['原本有名單', ['001', '002']],
    ['第一次匯入', []],
  ])('預覽之後名單沒變，確認時就取代，連按兩次也都成功（%s）', async (_, before) => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: LIST, members: before });
    const empNos = ['002', '003', '005'];
    const { snapshot } = (await preview(s, ev.id, empNos)).json;
    const { version } = await detail(s, ev.id);
    for (let i = 0; i < 2; i++) {
      expect(await replace(s, ev.id, { empNos, snapshot })).toMatchObject({ status: 200, json: { count: 3, active: 3 } });
      expect(await members(s, ev.id)).toEqual(empNos);
    }
    expect((await detail(s, ev.id)).version).toBe(version);
  });

  it.each([
    ['人數不同', ['001', '003', '005']],
    ['人數相同但換了人', ['001', '003']],
  ])('預覽之後名單被別人改過，確認時回 409，保留別人匯入的名單（%s）', async (_, theirs) => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: LIST, members: ['001', '002'] });
    const empNos = ['001', '005'];
    const { snapshot } = (await preview(s, ev.id, empNos)).json;
    expect((await replace(s, ev.id, { empNos: theirs })).status).toBe(200);

    const res = await replace(s, ev.id, { empNos, snapshot });
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe('stale');
    expect(await members(s, ev.id)).toEqual(theirs);
    expect(await auditLogs(s)).toHaveLength(1);
  });

  it('兩個人看過同一份名單後同時確認，只有一個人會成功', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: LIST, members: ['001', '002'] });
    const files = [['001', '003'], ['001', '005']];
    const { snapshot } = (await preview(s, ev.id, files[0])).json;
    const status = (await Promise.all(files.map(empNos => replace(s, ev.id, { empNos, snapshot })))).map(r => r.status);
    expect([...status].sort()).toEqual([200, 409]);
    expect(await members(s, ev.id)).toEqual(files[status.indexOf(200)]);
  });

  it.each([
    ['不是陣列', '001'],
    ['工號不是字串', [1]],
    ['超過上限', Array.from({ length: 5001 }, (_, i) => String(i))],
  ])('%s回 400', async (_, empNos) => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: LIST, members: ['001'] });
    expect((await preview(s, ev.id, empNos)).status).toBe(400);
  });

  it('其他承辦人的活動與不存在的活動回 404，系統管理員可以預覽', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: LIST, members: ['001'] });
    expect((await preview(s, ev.id, ['001'], s.other.cookie)).status).toBe(404);
    expect((await preview(s, 'no-such-event', ['001'])).status).toBe(404);
    expect((await preview(s, ev.id, ['001'], s.admin.cookie)).json).toMatchObject({ total: 1, same: 1 });
  });

  it('未登入回 401，報到人員回 403', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: LIST });
    const staff = await seedStaff(s.env, { eventId: ev.id, account: `${ev.code}-01` });
    expect((await call(s.env, 'POST', `/api/events/${ev.id}/members/preview`, { body: { empNos: [] } })).status).toBe(401);
    expect((await preview(s, ev.id, ['001'], staff.cookie)).status).toBe(403);
  });
});

describe('臨時加入人員', () => {
  const PLANTS: Scope = { type: 'plants', plants: ['台中廠'] };
  const E003 = { empNo: '003', name: '員工003', dept: '資訊室', plant: '高雄廠' };

  const add = (s: Setup, id: string, empNo: unknown, cookie = s.owner.cookie) =>
    call(s.env, 'POST', `/api/events/${id}/members/add`, { cookie, body: { empNo } });
  const lookup = (s: Setup, id: string, empNo: string, cookie = s.owner.cookie) =>
    call(s.env, 'GET', `/api/events/${id}/members/lookup?empNo=${encodeURIComponent(empNo)}`, { cookie });
  const remove = (s: Setup, id: string, empNo: string, cookie = s.owner.cookie) =>
    call(s.env, 'DELETE', `/api/events/${id}/members/${encodeURIComponent(empNo)}`, { cookie });
  const adhocRows = async (s: Setup, id: string) =>
    (await s.env.DB.prepare('SELECT emp_no FROM event_adhoc_members WHERE event_id = ? ORDER BY emp_no').bind(id).raw()).flat();
  const people = async (s: Setup, id: string) =>
    (await call<CheckinPerson[]>(s.env, 'GET', `/api/events/${id}/checkin/people`, { cookie: s.owner.cookie })).json.map(p => p.empNo).sort();
  const roster = async (s: Setup, id: string) =>
    (await call<EventRoster>(s.env, 'GET', `/api/events/${id}/roster`, { cookie: s.owner.cookie })).json.people.map(p => [p.empNo, p.adhoc]);
  const formers = async (s: Setup, id: string) =>
    (await call<EventRoster>(s.env, 'GET', `/api/events/${id}/roster`, { cookie: s.owner.cookie })).json.people.filter(p => p.former).map(p => [p.empNo, p.former]);

  async function withStaff(s: Setup, scope: Scope = PLANTS) {
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, name: '尾牙', code: 'ADD', scope });
    const staff = await seedStaff(s.env, { eventId: ev.id, account: 'ADD-01' });
    const scan = (code: string) =>
      call<ScanResponse>(s.env, 'POST', '/api/checkin/scan', { cookie: staff.cookie, body: { stationId: ev.stationIds[0], code } });
    return { ev, staff, scan };
  }

  it('查詢只回傳員工資料不寫入；加入後計入範圍，報到人員可以掃描通過，名單標示臨時加入', async () => {
    const s = await setup();
    const { ev, staff, scan } = await withStaff(s);
    expect((await scan('003')).json).toMatchObject({ status: 'error', reason: 'out_of_scope' });

    const found = await lookup(s, ev.id, ' 003 ');
    expect(found.status).toBe(200);
    expect(found.json).toEqual(E003);
    expect(await adhocRows(s, ev.id)).toEqual([]);

    const res = await add(s, ev.id, ' 003 ');
    expect(res.status).toBe(201);
    expect(res.json).toEqual(E003);
    expect(await adhocRows(s, ev.id)).toEqual(['003']);
    expect((await detail(s, ev.id)).adhocCount).toBe(1);
    expect(await people(s, ev.id)).toEqual(['001', '002', '003']);
    expect(await roster(s, ev.id)).toEqual([['002', false], ['001', false], ['003', true]]);
    const ctx = await call<CheckinContext>(s.env, 'GET', '/api/checkin/context', { cookie: staff.cookie });
    expect(ctx.json.scopeTotal).toBe(3);

    expect((await scan('003')).json).toMatchObject({ status: 'ok', employee: E003, passedCount: 1 });
    expect(await passed(s, ev.id)).toEqual([1, 0]);
    expect((await auditLogs(s)).map(l => [l.action, l.target])).toEqual([['event_member_add', '尾牙（ADD）：員工003（003）']]);
  });

  it('移除後不能再報到，已通過的紀錄照樣計入人數，名單標示不在目前名單；不是臨時加入的人回 404', async () => {
    const s = await setup();
    const { ev, scan } = await withStaff(s);
    await add(s, ev.id, '003');
    await scan('003');
    await scan('001');
    expect(await passed(s, ev.id)).toEqual([2, 0]);

    const res = await remove(s, ev.id, '003');
    expect(res.status).toBe(200);
    expect(await adhocRows(s, ev.id)).toEqual([]);
    expect(await passed(s, ev.id)).toEqual([2, 0]);
    expect(await people(s, ev.id)).toEqual(['001', '002']);
    expect(await formers(s, ev.id)).toEqual([['003', 'out_of_scope']]);
    expect((await scan('003')).json).toMatchObject({ status: 'error', reason: 'out_of_scope' });
    expect((await auditLogs(s)).map(l => [l.action, l.target])).toEqual([
      ['event_member_remove', '尾牙（ADD）：員工003（003）'],
      ['event_member_add', '尾牙（ADD）：員工003（003）'],
    ]);

    for (const empNo of ['003', '001', '999']) {
      const again = await remove(s, ev.id, empNo);
      expect(again.status).toBe(404);
      expect(again.json.error.message).toBe('這位人員不是臨時加入的');
    }
    expect(await passed(s, ev.id)).toEqual([2, 0]);
  });

  it('查無工號回 404、已停用回 400，並請承辦人找系統管理員；已在範圍內回 409；都不寫入', async () => {
    const s = await setup();
    const { ev } = await withStaff(s);
    for (const act of [add, lookup]) {
      const unknown = await act(s, ev.id, '999');
      expect(unknown.status).toBe(404);
      expect(unknown.json.error).toEqual({
        code: 'employee_not_found',
        message: '員工資料裡沒有工號 999。請先請系統管理員到「員工資料」新增這位員工，再回來加入',
      });
      const inactive = await act(s, ev.id, '004');
      expect(inactive.status).toBe(400);
      expect(inactive.json.error).toEqual({
        code: 'employee_inactive',
        message: '員工004（004）已停用。請先請系統管理員到「員工資料」啟用這位員工，再回來加入',
      });
      const inScope = await act(s, ev.id, '001');
      expect(inScope.status).toBe(409);
      expect(inScope.json.error.code).toBe('already_in_scope');
      const blank = await act(s, ev.id, '  ');
      expect(blank.status).toBe(400);
      expect(blank.json.error.code).toBe('bad_request');
    }
    expect((await add(s, ev.id, 3)).status).toBe(400);
    const asAdmin = await add(s, ev.id, '999', s.admin.cookie);
    expect(asAdmin.json.error.message).toBe('員工資料裡沒有工號 999。請先到「員工資料」新增這位員工，再回來加入');
    expect(await adhocRows(s, ev.id)).toEqual([]);
    expect(await auditLogs(s)).toEqual([]);
  });

  it('系統管理員加入已停用的人回 400，提示自己到員工資料啟用', async () => {
    const s = await setup();
    const { ev } = await withStaff(s);
    const res = await call(s.env, 'POST', `/api/events/${ev.id}/members/add`, { cookie: s.admin.cookie, body: { empNo: '004' } });
    expect(res.status).toBe(400);
    expect(res.json.error).toEqual({ code: 'employee_inactive', message: '員工004（004）已停用。請先到「員工資料」啟用這位員工，再回來加入' });
    expect(await adhocRows(s, ev.id)).toEqual([]);
  });

  it('已經臨時加入的人再加一次回 409，不會重複', async () => {
    const s = await setup();
    const { ev } = await withStaff(s);
    expect((await add(s, ev.id, '003')).status).toBe(201);
    expect((await add(s, ev.id, '003')).status).toBe(409);
    expect(await adhocRows(s, ev.id)).toEqual(['003']);
  });

  it('參加範圍是全公司時不需要也不能臨時加入', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    const res = await add(s, ev.id, '003');
    expect(res.status).toBe(400);
    expect(res.json.error.message).toBe('參加範圍是全公司在職員工，不需要臨時加入人員');
    expect(await adhocRows(s, ev.id)).toEqual([]);
  });

  it('其他承辦人的活動回 404，不寫入；系統管理員可以加入與移除別人的活動', async () => {
    const s = await setup();
    const { ev } = await withStaff(s);
    expect((await lookup(s, ev.id, '003', s.other.cookie)).status).toBe(404);
    expect((await add(s, ev.id, '003', s.other.cookie)).status).toBe(404);
    expect(await adhocRows(s, ev.id)).toEqual([]);

    expect((await add(s, ev.id, '003', s.admin.cookie)).status).toBe(201);
    expect((await remove(s, ev.id, '003', s.other.cookie)).status).toBe(404);
    expect(await adhocRows(s, ev.id)).toEqual(['003']);
    expect((await remove(s, ev.id, '003', s.admin.cookie)).status).toBe(200);
    expect(await adhocRows(s, ev.id)).toEqual([]);
  });

  it('未登入回 401，報到人員回 403', async () => {
    const s = await setup();
    const { ev, staff } = await withStaff(s);
    expect((await call(s.env, 'POST', `/api/events/${ev.id}/members/add`, { body: { empNo: '003' } })).status).toBe(401);
    expect((await add(s, ev.id, '003', staff.cookie)).status).toBe(403);
    expect((await remove(s, ev.id, '003', staff.cookie)).status).toBe(403);
    expect(await adhocRows(s, ev.id)).toEqual([]);
  });

  it('匯入名單範圍也可以臨時加入；重新匯入名單不會移除臨時加入的人，名單人數分開算', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: { type: 'list' }, members: ['001'] });
    expect((await add(s, ev.id, '002')).status).toBe(201);
    expect(await people(s, ev.id)).toEqual(['001', '002']);

    const res = await call<MembersResult>(s.env, 'POST', `/api/events/${ev.id}/members`, { cookie: s.owner.cookie, body: { empNos: ['003', '002'] } });
    expect(res.json).toEqual({ count: 2, unknown: [], inactive: [], active: 2 });
    expect(await people(s, ev.id)).toEqual(['002', '003']);
    expect(await roster(s, ev.id)).toEqual([['002', false], ['003', false]]);
    expect(await detail(s, ev.id)).toMatchObject({ memberCount: 2, adhocCount: 0 });

    await call(s.env, 'POST', `/api/events/${ev.id}/members`, { cookie: s.owner.cookie, body: { empNos: ['003'] } });
    expect(await roster(s, ev.id)).toEqual([['002', true], ['003', false]]);
    expect(await detail(s, ev.id)).toMatchObject({ memberCount: 1, adhocCount: 1 });
    const opts = await call<ScopeOptions>(s.env, 'GET', `/api/scope-options?eventId=${ev.id}`, { cookie: s.owner.cookie });
    expect(opts.json.listActive).toBe(1);
  });

  it('參加範圍的類型改變時清掉臨時加入的人，已通過的紀錄照樣計入；同類型只改內容時保留', async () => {
    const s = await setup();
    const { ev, scan } = await withStaff(s);
    await add(s, ev.id, '003');
    await scan('003');
    const put = async (scope: Scope) =>
      (await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body: await putBody(s, ev.id, { scope }) })).status;

    expect(await put({ type: 'plants', plants: ['台中廠', '台北廠'] })).toBe(200);
    expect(await adhocRows(s, ev.id)).toEqual(['003']);
    expect(await passed(s, ev.id)).toEqual([1, 0]);

    expect(await put({ type: 'depts', depts: [['台中廠', '資訊室']] })).toBe(200);
    expect(await adhocRows(s, ev.id)).toEqual([]);
    expect((await detail(s, ev.id)).adhocCount).toBe(0);
    expect(await passed(s, ev.id)).toEqual([1, 0]);
    expect(await formers(s, ev.id)).toEqual([['003', 'out_of_scope']]);
    expect(await people(s, ev.id)).toEqual(['001']);
  });

  it('留在資料庫裡的舊匯入名單，換成指定廠別後不算參加者，換回匯入名單才生效', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: { type: 'list' }, members: ['003', '005'] });
    await add(s, ev.id, '002');
    const put = async (scope: Scope) =>
      (await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body: await putBody(s, ev.id, { scope }) })).status;

    expect(await put(PLANTS)).toBe(200);
    expect(await people(s, ev.id)).toEqual(['001', '002']);
    expect(await roster(s, ev.id)).toEqual([['002', false], ['001', false]]);
    expect(await detail(s, ev.id)).toMatchObject({ memberCount: 2, adhocCount: 0 });

    expect(await put({ type: 'list' })).toBe(200);
    expect(await people(s, ev.id)).toEqual(['003', '005']);
  });

  it('臨時加入人數只算名單上標示臨時加入的人：後來符合範圍規則或被停用的不算', async () => {
    const s = await setup();
    const { ev } = await withStaff(s);
    await add(s, ev.id, '003');
    await add(s, ev.id, '005');
    expect((await detail(s, ev.id)).adhocCount).toBe(2);

    await call(s.env, 'PATCH', '/api/employees/005', { cookie: s.admin.cookie, body: { active: false } });
    expect((await detail(s, ev.id)).adhocCount).toBe(1);
    const body = await putBody(s, ev.id, { scope: { type: 'plants', plants: ['台中廠', '高雄廠'] } });
    expect((await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body })).status).toBe(200);
    expect(await adhocRows(s, ev.id)).toEqual(['003', '005']);
    expect(await roster(s, ev.id)).toEqual([['002', false], ['001', false], ['003', false]]);
    expect((await detail(s, ev.id)).adhocCount).toBe(0);
  });

  it('臨時加入與移除都讓活動版本前進：之前載入的設定頁改範圍類型會回 409，臨時加入的人還在', async () => {
    const s = await setup();
    const { ev } = await withStaff(s);
    const put = async (body: unknown) => (await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body })).status;

    const beforeAdd = await putBody(s, ev.id, { scope: { type: 'depts', depts: [['台中廠', '資訊室']] } });
    expect((await add(s, ev.id, '003')).status).toBe(201);
    expect((await detail(s, ev.id)).version).toBe(beforeAdd.version + 1);
    expect(await put(beforeAdd)).toBe(409);
    expect(await adhocRows(s, ev.id)).toEqual(['003']);
    expect((await detail(s, ev.id)).scope).toEqual(PLANTS);

    const beforeRemove = await putBody(s, ev.id, { name: '舊分頁' });
    expect((await remove(s, ev.id, '003')).status).toBe(200);
    expect(await put(beforeRemove)).toBe(409);
    expect((await detail(s, ev.id)).name).toBe('尾牙');
  });

  it('加入途中活動設定被別人改掉時回 409，不會留下跨過範圍類型變更的臨時加入紀錄', async () => {
    const s = await setup();
    const { ev } = await withStaff(s);
    const body = await putBody(s, ev.id, { scope: { type: 'depts', depts: [['台中廠', '資訊室']] } });
    const realBatch = s.env.DB.batch.bind(s.env.DB);
    vi.spyOn(s.env.DB, 'batch').mockImplementationOnce(async stmts => {
      expect((await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body })).status).toBe(200);
      return realBatch(stmts);
    });

    const res = await add(s, ev.id, '003');
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe('stale');
    expect(await adhocRows(s, ev.id)).toEqual([]);
    expect((await auditLogs(s)).map(l => l.action)).toEqual(['event_update']);

    expect((await add(s, ev.id, '003')).status).toBe(201);
    expect(await people(s, ev.id)).toEqual(['001', '003']);
  });

  it('帶舊版本儲存被拒絕時，臨時加入的人不會被清掉', async () => {
    const s = await setup();
    const { ev } = await withStaff(s);
    await add(s, ev.id, '003');
    const body = await putBody(s, ev.id, { scope: { type: 'all' }, version: 99 });
    expect((await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body })).status).toBe(409);
    expect(await adhocRows(s, ev.id)).toEqual(['003']);
    expect((await detail(s, ev.id)).scope).toEqual(PLANTS);
  });
});

describe('POST /api/events/:id/rehearsal', () => {
  it('尚未開始時可開啟與關閉', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, startAt: Date.now() + DAY, endAt: Date.now() + DAY + HOUR });
    for (const on of [true, false]) {
      const res = await call(s.env, 'POST', `/api/events/${ev.id}/rehearsal`, { cookie: s.owner.cookie, body: { on } });
      expect(res.status).toBe(200);
      expect((await detail(s, ev.id)).rehearsal).toBe(on);
    }
  });

  it('活動已開始或已結束時回 400', async () => {
    const s = await setup();
    const now = Date.now();
    const live = await seedEvent(s.env, { ownerId: s.owner.id });
    const ended = await seedEvent(s.env, { ownerId: s.owner.id, startAt: now - 2 * HOUR, endAt: now - HOUR });
    for (const [ev, message] of [[live, '活動已開始，不能切換演練模式'], [ended, '活動已結束，不能切換演練模式']] as const) {
      const res = await call(s.env, 'POST', `/api/events/${ev.id}/rehearsal`, { cookie: s.owner.cookie, body: { on: true } });
      expect(res.status).toBe(400);
      expect(res.json.error.message).toBe(message);
      expect((await detail(s, ev.id)).rehearsal).toBe(false);
    }
  });

  it('沒有指定 on 回 400，其他承辦人的活動回 404', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, startAt: Date.now() + DAY, endAt: Date.now() + DAY + HOUR });
    expect((await call(s.env, 'POST', `/api/events/${ev.id}/rehearsal`, { cookie: s.owner.cookie, body: { on: 'yes' } })).status).toBe(400);
    expect((await call(s.env, 'POST', `/api/events/${ev.id}/rehearsal`, { cookie: s.other.cookie, body: { on: true } })).status).toBe(404);
  });
});

describe('POST /api/events/:id/badge-login', () => {
  const toggle = (s: Setup, id: string, body: unknown, cookie = s.owner.cookie) => call(s.env, 'POST', `/api/events/${id}/badge-login`, { cookie, body });

  it('新活動預設開放；關閉與重新開放都遞增版本，並記在活動的操作紀錄', async () => {
    const s = await setup();
    const { id } = (await call(s.env, 'POST', '/api/events', {
      cookie: s.owner.cookie, body: { name: '春酒', code: 'SPRING', startAt: Date.now() + DAY, endAt: Date.now() + DAY + HOUR },
    })).json;
    expect(await detail(s, id)).toMatchObject({ badgeLogin: true, version: 0 });

    const off = await toggle(s, id, { on: false, version: 0 });
    expect(off.status).toBe(200);
    expect(off.json).toEqual({ badgeLogin: false });
    expect(await detail(s, id)).toMatchObject({ badgeLogin: false, version: 1 });

    expect((await toggle(s, id, { on: true, version: 1 }, s.admin.cookie)).status).toBe(200);
    expect(await detail(s, id)).toMatchObject({ badgeLogin: true, version: 2 });

    const logs = await call(s.env, 'GET', `/api/events/${id}/logs`, { cookie: s.owner.cookie });
    expect(logs.json.map((x: { action: string; target: string }) => [x.action, x.target])).toEqual([
      ['event_badge_login_on', '春酒（SPRING）'],
      ['event_badge_login_off', '春酒（SPRING）'],
      ['event_create', '春酒（SPRING）'],
    ]);
  });

  it('儲存活動設定不會動到這個開關', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    await toggle(s, ev.id, { on: false, version: 0 });
    const res = await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body: await putBody(s, ev.id, { name: '新名稱' }) });
    expect(res.status).toBe(200);
    expect(await detail(s, ev.id)).toMatchObject({ name: '新名稱', badgeLogin: false });
  });

  it('帶舊版本、沒帶版本，或寫入前一刻被別人搶先修改時回 409，不寫入也不留操作紀錄', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    await s.env.DB.prepare('UPDATE events SET version = 3 WHERE id = ?').bind(ev.id).run();
    for (const body of [{ on: false, version: 2 }, { on: false }]) {
      const res = await toggle(s, ev.id, body);
      expect(res.status).toBe(409);
      expect(res.json.error.code).toBe('stale');
    }

    const prepare = s.env.DB.prepare.bind(s.env.DB);
    let raced = false;
    s.env.DB.prepare = ((sql: string) => {
      if (!raced && sql.startsWith('UPDATE events SET badge_login')) {
        raced = true;
        void prepare('UPDATE events SET version = version + 1 WHERE id = ?').bind(ev.id).run();
      }
      return prepare(sql);
    }) as typeof s.env.DB.prepare;
    const res = await toggle(s, ev.id, { on: false, version: 3 });
    s.env.DB.prepare = prepare;
    expect(raced).toBe(true);
    expect(res.status).toBe(409);
    expect(await detail(s, ev.id)).toMatchObject({ badgeLogin: true, version: 4 });
    expect(await auditLogs(s)).toEqual([]);
  });

  it('沒有指定 on 回 400，其他承辦人的活動與不存在的活動回 404，報到人員回 403，未登入回 401，都不寫入', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    const staff = await seedStaff(s.env, { eventId: ev.id, account: `${ev.code}-01` });
    const off = { on: false, version: 0 };
    expect((await toggle(s, ev.id, { on: 'no', version: 0 })).status).toBe(400);
    expect((await toggle(s, ev.id, off, s.other.cookie)).status).toBe(404);
    expect((await toggle(s, 'no-such-event', off)).status).toBe(404);
    expect((await toggle(s, ev.id, off, staff.cookie)).status).toBe(403);
    expect((await call(s.env, 'POST', `/api/events/${ev.id}/badge-login`, { body: off })).status).toBe(401);
    expect(await detail(s, ev.id)).toMatchObject({ badgeLogin: true, version: 0 });
  });
});

describe('POST /api/events/:id/open-now', () => {
  it.each([
    ['尚未開始', false],
    ['演練中', true],
  ])('%s時提早開放：開始時間改成現在、關閉演練模式，之後的掃描是正式紀錄，並留下操作紀錄', async (_, rehearsal) => {
    const s = await setup();
    const endAt = Date.now() + DAY + HOUR;
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, name: '尾牙', code: 'OPEN', startAt: Date.now() + DAY, endAt, rehearsal });
    const before = Date.now();
    const res = await call<{ startAt: number }>(s.env, 'POST', `/api/events/${ev.id}/open-now`, { cookie: s.owner.cookie });
    expect(res.status).toBe(200);
    const d = await detail(s, ev.id);
    expect(d.startAt).toBe(res.json.startAt);
    expect(d.startAt).toBeGreaterThanOrEqual(before);
    expect(d.startAt).toBeLessThanOrEqual(Date.now());
    expect(d).toMatchObject({ endAt, rehearsal: false, version: 1 });

    const ctx = await call<CheckinContext>(s.env, 'GET', `/api/events/${ev.id}/checkin/context`, { cookie: s.owner.cookie });
    expect(ctx.json.phase).toBe('live');
    const scan = await call<ScanResponse>(s.env, 'POST', `/api/events/${ev.id}/checkin/scan`, {
      cookie: s.owner.cookie,
      body: { stationId: ev.stationIds[0], code: '001' },
    });
    expect(scan.json).toMatchObject({ status: 'ok', rehearsal: false, passedCount: 1 });
    expect(await auditLogs(s)).toMatchObject([{ action: 'event_open_now', target: '尾牙（OPEN）' }]);
  });

  it('提早開放後，舊分頁的設定存不回去，開始時間不會被改回去', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, startAt: Date.now() + DAY, endAt: Date.now() + DAY + HOUR });
    const body = await putBody(s, ev.id);
    expect((await call(s.env, 'POST', `/api/events/${ev.id}/open-now`, { cookie: s.owner.cookie })).status).toBe(200);
    const res = await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body });
    expect(res.status).toBe(409);
    expect((await detail(s, ev.id)).startAt).toBeLessThanOrEqual(Date.now());
  });

  it('活動已開始或已結束時回 400，其他承辦人的活動回 404，活動都不變', async () => {
    const s = await setup();
    const now = Date.now();
    const live = await seedEvent(s.env, { ownerId: s.owner.id });
    const ended = await seedEvent(s.env, { ownerId: s.owner.id, startAt: now - 2 * HOUR, endAt: now - HOUR });
    const future = await seedEvent(s.env, { ownerId: s.owner.id, startAt: now + DAY, endAt: now + DAY + HOUR, rehearsal: true });
    for (const [ev, cookie, status] of [[live, s.owner.cookie, 400], [ended, s.owner.cookie, 400], [future, s.other.cookie, 404]] as const) {
      const before = await detail(s, ev.id);
      expect((await call(s.env, 'POST', `/api/events/${ev.id}/open-now`, { cookie })).status).toBe(status);
      expect(await detail(s, ev.id)).toEqual(before);
    }
    expect(await auditLogs(s)).toEqual([]);
  });

  it('報到人員回 403，系統管理員可以提早開放別人的活動', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, startAt: Date.now() + DAY, endAt: Date.now() + DAY + HOUR });
    const staff = await seedStaff(s.env, { eventId: ev.id, account: `${ev.code}-01` });
    const before = await detail(s, ev.id);
    expect((await call(s.env, 'POST', `/api/events/${ev.id}/open-now`, { cookie: staff.cookie })).status).toBe(403);
    expect(await detail(s, ev.id)).toEqual(before);
    expect((await call(s.env, 'POST', `/api/events/${ev.id}/open-now`, { cookie: s.admin.cookie })).status).toBe(200);
    expect((await detail(s, ev.id)).startAt).toBeLessThanOrEqual(Date.now());
  });

  it('檢查之後、寫入之前活動被別人結束時回 409，開始時間不會晚於結束時間', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, startAt: Date.now() + DAY, endAt: Date.now() + DAY + HOUR });
    const prepare = s.env.DB.prepare.bind(s.env.DB);
    let raced = false;
    s.env.DB.prepare = ((sql: string) => {
      if (!raced && sql.startsWith('UPDATE events SET start_at')) {
        raced = true;
        void prepare('UPDATE events SET start_at = ?, end_at = ? WHERE id = ?').bind(Date.now() - 2, Date.now() - 1, ev.id).run();
      }
      return prepare(sql);
    }) as typeof s.env.DB.prepare;
    const res = await call(s.env, 'POST', `/api/events/${ev.id}/open-now`, { cookie: s.owner.cookie });
    s.env.DB.prepare = prepare;
    expect(raced).toBe(true);
    expect(res.status).toBe(409);
    const d = await detail(s, ev.id);
    expect(d.startAt).toBeLessThan(d.endAt);
    expect(await auditLogs(s)).toEqual([]);
  });
});

describe('POST /api/events/:id/close', () => {
  it('立即結束：結束時間設為現在，報到人員不能再刷新的紀錄，寬限時間內仍是登入狀態', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    const staff = await seedStaff(s.env, { eventId: ev.id, account: `${ev.code}-01` });
    expect((await call(s.env, 'GET', '/api/me', { cookie: staff.cookie })).status).toBe(200);

    const before = Date.now();
    const res = await call<{ endAt: number }>(s.env, 'POST', `/api/events/${ev.id}/close`, { cookie: s.owner.cookie });
    expect(res.status).toBe(200);
    const d = await detail(s, ev.id);
    expect(d.endAt).toBeGreaterThanOrEqual(before);
    expect(d.endAt).toBeLessThanOrEqual(Date.now());
    expect((await call(s.env, 'GET', '/api/me', { cookie: staff.cookie })).status).toBe(200);
    const scan = await call<ScanResponse>(s.env, 'POST', '/api/checkin/scan', { cookie: staff.cookie, body: { stationId: ev.stationIds[0], code: '001' } });
    expect(scan.json).toMatchObject({ status: 'error', reason: 'ended' });
  });

  it('立即結束會遞增版本，結束前開著的設定分頁存不回去', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    const body = await putBody(s, ev.id, { name: '舊分頁的名稱' });
    expect((await call(s.env, 'POST', `/api/events/${ev.id}/close`, { cookie: s.owner.cookie })).status).toBe(200);
    const closed = await detail(s, ev.id);
    expect(closed.version).toBe(body.version + 1);
    const res = await call(s.env, 'PUT', `/api/events/${ev.id}`, { cookie: s.owner.cookie, body });
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe('stale');
    expect(await detail(s, ev.id)).toEqual(closed);
  });

  it('尚未開始就結束時馬上變成已結束，開始時間保留原訂的時間', async () => {
    const s = await setup();
    const startAt = Date.now() + DAY;
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, startAt, endAt: startAt + HOUR });
    expect((await call(s.env, 'POST', `/api/events/${ev.id}/close`, { cookie: s.owner.cookie })).status).toBe(200);
    const d = await detail(s, ev.id);
    expect(d.startAt).toBe(startAt);
    expect(eventPhase(d, Date.now())).toBe('ended');
  });

  it('已結束回 400，其他承辦人的活動回 404', async () => {
    const s = await setup();
    const now = Date.now();
    const ended = await seedEvent(s.env, { ownerId: s.owner.id, startAt: now - 2 * HOUR, endAt: now - HOUR });
    expect((await call(s.env, 'POST', `/api/events/${ended.id}/close`, { cookie: s.owner.cookie })).status).toBe(400);
    const live = await seedEvent(s.env, { ownerId: s.owner.id });
    expect((await call(s.env, 'POST', `/api/events/${live.id}/close`, { cookie: s.other.cookie })).status).toBe(404);
    expect((await detail(s, live.id)).endAt).toBeGreaterThan(Date.now());
  });
});

describe('POST /api/events/:id/clear-rehearsal', () => {
  it('只刪除演練紀錄並關閉演練模式，正式紀錄保留', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, startAt: Date.now() + DAY, endAt: Date.now() + DAY + HOUR, rehearsal: true });
    await seedScan(s.env, { eventId: ev.id, stationId: ev.stationIds[0], empNo: '001', rehearsal: true });
    await seedScan(s.env, { eventId: ev.id, stationId: ev.stationIds[1], empNo: '001', rehearsal: true, voided: true });
    await seedScan(s.env, { eventId: ev.id, stationId: ev.stationIds[0], empNo: '002' });

    const res = await call<{ deleted: number }>(s.env, 'POST', `/api/events/${ev.id}/clear-rehearsal`, { cookie: s.owner.cookie });
    expect(res.status).toBe(200);
    expect(res.json.deleted).toBe(2);
    expect((await detail(s, ev.id)).rehearsal).toBe(false);
    const left = await s.env.DB.prepare('SELECT emp_no, rehearsal FROM scans WHERE event_id = ?').bind(ev.id).all();
    expect(left.results).toEqual([{ emp_no: '002', rehearsal: 0 }]);
  });

  it('其他承辦人的活動回 404，紀錄不動', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, startAt: Date.now() + DAY, endAt: Date.now() + DAY + HOUR, rehearsal: true });
    await seedScan(s.env, { eventId: ev.id, stationId: ev.stationIds[0], empNo: '001', rehearsal: true });
    expect((await call(s.env, 'POST', `/api/events/${ev.id}/clear-rehearsal`, { cookie: s.other.cookie })).status).toBe(404);
    expect((await detail(s, ev.id)).rehearsal).toBe(true);
  });
});

describe('POST /api/events/:id/promote-rehearsal', () => {
  const HOME: Scope = { type: 'plants', plants: ['台中廠'] };

  async function seedRehearsalScans(s: Setup, ev: { id: string; stationIds: string[] }) {
    const [checkin, gift] = ev.stationIds;
    const scan = (stationId: string, empNo: string, o: { rehearsal?: boolean; voided?: boolean } = {}) =>
      seedScan(s.env, { eventId: ev.id, stationId, empNo, ...o });
    await scan(checkin, '001', { rehearsal: true });
    await scan(gift, '001', { rehearsal: true });
    await scan(checkin, '002', { rehearsal: true });
    await scan(checkin, '002');
    await scan(gift, '002', { voided: true });
    await scan(gift, '002', { rehearsal: true });
    await scan(checkin, '003', { rehearsal: true });
    await scan(checkin, '005', { rehearsal: true, voided: true });
  }

  const rehearsalRows = async (s: Setup, eventId: string) => (await s.env.DB.prepare(
    `SELECT s.emp_no AS empNo, st.name AS station, s.voided_at IS NOT NULL AS voided
       FROM scans s JOIN stations st ON st.id = s.station_id
      WHERE s.event_id = ? AND s.rehearsal = 1 ORDER BY s.emp_no`,
  ).bind(eventId).all()).results;

  it('未撤銷的演練紀錄轉為正式並計入已通過人數，不在範圍內的人也算；同關卡同一人已有正式紀錄的保留為演練', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, name: '尾牙', code: 'PROMO', scope: HOME });
    const another = await seedEvent(s.env, { ownerId: s.owner.id });
    await seedRehearsalScans(s, ev);
    await seedRehearsalScans(s, another);
    expect(await detail(s, ev.id)).toMatchObject({ rehearsalScans: 5, stations: [{ passedCount: 1 }, { passedCount: 0 }] });

    const res = await call<PromoteResult>(s.env, 'POST', `/api/events/${ev.id}/promote-rehearsal`, { cookie: s.owner.cookie });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ promoted: 4, skipped: 1 });
    expect(await rehearsalRows(s, ev.id)).toEqual([
      { empNo: '002', station: '入場報到', voided: 0 },
      { empNo: '005', station: '入場報到', voided: 1 },
    ]);
    expect(await detail(s, ev.id)).toMatchObject({ rehearsalScans: 1, stations: [{ passedCount: 3 }, { passedCount: 2 }] });
    expect(await rehearsalRows(s, another.id)).toHaveLength(6);
    expect(await auditLogs(s)).toMatchObject([{ action: 'event_promote_rehearsal', target: '尾牙（PROMO）：轉正式 4 筆，略過 1 筆' }]);

    const again = await call<PromoteResult>(s.env, 'POST', `/api/events/${ev.id}/promote-rehearsal`, { cookie: s.owner.cookie });
    expect(again.json).toEqual({ promoted: 0, skipped: 1 });
    expect(await passed(s, ev.id)).toEqual([3, 2]);
  });

  it('需先入場的領取紀錄，只有同一人有正式入場紀錄時才轉正式', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: HOME });
    const [checkin, gift] = ev.stationIds;
    await seedScan(s.env, { eventId: ev.id, stationId: checkin, empNo: '001', rehearsal: true, voided: true });
    await seedScan(s.env, { eventId: ev.id, stationId: gift, empNo: '001', rehearsal: true });
    await seedScan(s.env, { eventId: ev.id, stationId: checkin, empNo: '002', rehearsal: true });
    await seedScan(s.env, { eventId: ev.id, stationId: gift, empNo: '002', rehearsal: true });
    const res = await call<PromoteResult>(s.env, 'POST', `/api/events/${ev.id}/promote-rehearsal`, { cookie: s.owner.cookie });
    expect(res.json).toEqual({ promoted: 2, skipped: 1 });
    expect(await rehearsalRows(s, ev.id)).toEqual(expect.arrayContaining([
      { empNo: '001', station: '入場報到', voided: 1 },
      { empNo: '001', station: '領取禮品', voided: 0 },
    ]));
    expect(await rehearsalRows(s, ev.id)).toHaveLength(2);
    expect(await passed(s, ev.id)).toEqual([1, 1]);
  });

  it('尚未開始、演練中或已結束時回 400，其他承辦人的活動回 404，紀錄都不變', async () => {
    const s = await setup();
    const now = Date.now();
    const future = { startAt: now + DAY, endAt: now + DAY + HOUR };
    const cases = [
      [await seedEvent(s.env, { ownerId: s.owner.id, ...future }), s.owner.cookie, 400],
      [await seedEvent(s.env, { ownerId: s.owner.id, ...future, rehearsal: true }), s.owner.cookie, 400],
      [await seedEvent(s.env, { ownerId: s.owner.id, startAt: now - 2 * HOUR, endAt: now - HOUR }), s.owner.cookie, 400],
      [await seedEvent(s.env, { ownerId: s.owner.id }), s.other.cookie, 404],
    ] as const;
    for (const [ev, cookie, status] of cases) {
      await seedRehearsalScans(s, ev);
      const before = await detail(s, ev.id);
      expect((await call(s.env, 'POST', `/api/events/${ev.id}/promote-rehearsal`, { cookie })).status).toBe(status);
      expect(await detail(s, ev.id)).toEqual(before);
      expect(await rehearsalRows(s, ev.id)).toHaveLength(6);
    }
    expect(await auditLogs(s)).toEqual([]);
  });

  it('報到人員回 403，系統管理員可以轉換別人活動的演練紀錄', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    await seedScan(s.env, { eventId: ev.id, stationId: ev.stationIds[0], empNo: '001', rehearsal: true });
    const staff = await seedStaff(s.env, { eventId: ev.id, account: `${ev.code}-01` });
    expect((await call(s.env, 'POST', `/api/events/${ev.id}/promote-rehearsal`, { cookie: staff.cookie })).status).toBe(403);
    expect(await passed(s, ev.id)).toEqual([0, 0]);
    const res = await call<PromoteResult>(s.env, 'POST', `/api/events/${ev.id}/promote-rehearsal`, { cookie: s.admin.cookie });
    expect(res.json).toEqual({ promoted: 1, skipped: 0 });
    expect(await passed(s, ev.id)).toEqual([1, 0]);
  });
});

describe('DELETE /api/events/:id', () => {
  const countRows = async (s: Setup, eventId: string) => {
    const out: Record<string, number> = {};
    for (const t of ['scans', 'staff_accounts', 'event_members', 'event_adhoc_members', 'stations', 'board_images']) {
      out[t] = (await s.env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE event_id = ?`).bind(eventId).first<{ n: number }>())!.n;
    }
    return out;
  };

  it('連同名單、帳號、關卡、紀錄與看板圖片一起刪除，其他活動不受影響', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: { type: 'list' }, members: ['001'], adhoc: ['002'] });
    const keep = await seedEvent(s.env, { ownerId: s.owner.id, scope: { type: 'list' }, members: ['001'], adhoc: ['002'] });
    for (const e of [ev, keep]) {
      await seedStaff(s.env, { eventId: e.id, account: `${e.code}-01` });
      await seedScan(s.env, { eventId: e.id, stationId: e.stationIds[0], empNo: '001' });
      await s.env.DB.prepare("INSERT INTO board_images (id, event_id, mime, data, created_at) VALUES (?, ?, 'image/png', 'AA==', 0)").bind(`${e.code}-image-000000`.slice(0, 16), e.id).run();
    }
    const res = await call(s.env, 'DELETE', `/api/events/${ev.id}`, { cookie: s.owner.cookie });
    expect(res.status).toBe(200);
    expect((await call(s.env, 'GET', `/api/events/${ev.id}`, { cookie: s.owner.cookie })).status).toBe(404);
    expect(await countRows(s, ev.id)).toEqual({ scans: 0, staff_accounts: 0, event_members: 0, event_adhoc_members: 0, stations: 0, board_images: 0 });
    expect(await countRows(s, keep.id)).toEqual({ scans: 1, staff_accounts: 1, event_members: 1, event_adhoc_members: 1, stations: 2, board_images: 1 });
  });

  it('其他承辦人的活動與不存在的活動回 404', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    for (const id of [ev.id, 'no-such-event']) {
      expect((await call(s.env, 'DELETE', `/api/events/${id}`, { cookie: s.other.cookie })).status).toBe(404);
    }
    expect((await call(s.env, 'GET', `/api/events/${ev.id}`, { cookie: s.owner.cookie })).status).toBe(200);
  });
});

describe('GET /api/scope-options', () => {
  it('回傳在職員工依廠別、部門分組的人數', async () => {
    const s = await setup();
    const res = await call<ScopeOptions>(s.env, 'GET', '/api/scope-options', { cookie: s.owner.cookie });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      groups: [
        { plant: '台中廠', dept: '人資室', count: 1 },
        { plant: '台中廠', dept: '資訊室', count: 1 },
        { plant: '台北廠', dept: '業務部', count: 1 },
        { plant: '高雄廠', dept: '資訊室', count: 1 },
      ],
    });
  });

  it('帶 eventId 時另回傳名單中的在職人數', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id, scope: { type: 'list' }, members: ['001', '003', '004', '999'] });
    const res = await call<ScopeOptions>(s.env, 'GET', `/api/scope-options?eventId=${ev.id}`, { cookie: s.owner.cookie });
    expect(res.json.listActive).toBe(2);
  });

  it('eventId 是其他承辦人的活動回 404，未登入回 401', async () => {
    const s = await setup();
    const ev = await seedEvent(s.env, { ownerId: s.owner.id });
    expect((await call(s.env, 'GET', `/api/scope-options?eventId=${ev.id}`, { cookie: s.other.cookie })).status).toBe(404);
    expect((await call(s.env, 'GET', '/api/scope-options')).status).toBe(401);
  });
});

describe('scopeCount', () => {
  const groups = [
    { plant: '台中廠', dept: '資訊室', count: 10 },
    { plant: '台中廠', dept: '人資室', count: 3 },
    { plant: '高雄廠', dept: '資訊室', count: 7 },
  ];

  it('依範圍加總分組人數，不同廠的同名部門分開算', () => {
    expect(scopeCount({ type: 'all' }, groups, 0)).toBe(20);
    expect(scopeCount({ type: 'plants', plants: ['台中廠'] }, groups, 0)).toBe(13);
    expect(scopeCount({ type: 'depts', depts: [['高雄廠', '資訊室']] }, groups, 0)).toBe(7);
    expect(scopeCount({ type: 'list' }, groups, 42)).toBe(42);
  });
});
