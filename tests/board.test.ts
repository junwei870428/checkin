import { describe, expect, it } from 'vitest';
import type { BoardData, BoardLink } from '../src/shared/board';
import type { EventDetail } from '../src/shared/event';
import { call, makeEnv, seedEmployees, seedEvent, seedStaff, seedUser } from './helpers/d1';

const WANG = { empNo: '001023', name: '王小明', dept: '資訊室', plant: '台中廠' };
const LEE = { empNo: '002001', name: '李小華', dept: '業務部', plant: '台中廠' };

async function setup(o: { startAt?: number; rehearsal?: boolean } = {}) {
  const env = makeEnv();
  const owner = await seedUser(env, { username: 'amy', name: '林承辦' });
  const ev = await seedEvent(env, { ownerId: owner.id, name: '尾牙', code: 'XMAS', ...o, stations: [{ name: '入場報到', kind: 'checkin' }, { name: '扭蛋', kind: 'gift' }] });
  await seedEmployees(env, [WANG, LEE]);
  const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01' });
  const [, gift] = ev.stationIds as [string, string];
  const d = (await call<EventDetail>(env, 'GET', `/api/events/${ev.id}`, { cookie: owner.cookie })).json;
  await call(env, 'PUT', `/api/events/${ev.id}`, {
    cookie: owner.cookie,
    body: {
      name: d.name, startAt: d.startAt, endAt: d.endAt, scope: d.scope, version: d.version,
      stations: [
        ...d.stations.map(s => ({ id: s.id, name: s.name, requireCheckin: false, ...(s.id === gift ? { giftMode: 'draw' } : {}) })),
        { name: '紀念品', requireCheckin: false, giftMode: 'souvenir' },
      ],
    },
  });
  await call(env, 'PUT', `/api/events/${ev.id}/stations/${gift}/prizes`, {
    cookie: owner.cookie, body: { prizes: [{ no: 1, name: '頭獎 iPad', winner: null }, { no: 2, name: '二獎 氣炸鍋', winner: null }] },
  });
  const scan = (code: string, prizeNo: number) => call(env, 'POST', '/api/checkin/scan', { cookie: staff.cookie, body: { stationId: gift, code, prizeNo } });
  const link = async () => (await call<BoardLink>(env, 'POST', `/api/events/${ev.id}/board`, { cookie: owner.cookie })).json.token!;
  const board = (token: string, etag?: string | null) =>
    call<BoardData>(env, 'GET', `/api/board/${token}`, etag ? { headers: { 'If-None-Match': etag } } : {});
  return { env, owner, ev, gift, staff, scan, link, board };
}

describe('得獎看板', () => {
  it('不用登入就能用連結看到獎項與得獎人的姓名、部門，不含工號；只列獎項關卡', async () => {
    const { scan, link, board, gift } = await setup();
    await scan(WANG.empNo, 2);
    const res = await board(await link());
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      event: { name: '尾牙' },
      rehearsal: false,
      stations: [{
        id: gift, name: '扭蛋',
        prizes: [
          { no: 1, name: '頭獎 iPad', winnerName: null, winnerDept: null, at: null },
          { no: 2, name: '二獎 氣炸鍋', winnerName: WANG.name, winnerDept: WANG.dept, at: expect.any(Number) },
        ],
      }],
    });
    expect(JSON.stringify(res.json)).not.toContain(WANG.empNo);
  });

  it('撤銷的紀錄不顯示；演練期間只顯示演練紀錄並標示演練', async () => {
    const { env, ev, gift, scan, link, board } = await setup({ startAt: Date.now() + 3600_000, rehearsal: true });
    await scan(LEE.empNo, 1);
    await env.DB.prepare(
      `INSERT INTO scans (id, event_id, station_id, emp_no, rehearsal, scanned_at, by_account, by_holder, device, manual, prize_no, voided_at)
       VALUES ('v1', ?, ?, ?, 1, 1, 'x', '', 'mobile', 0, 2, 5)`,
    ).bind(ev.id, gift, WANG.empNo).run();
    const res = (await board(await link())).json;
    expect(res.rehearsal).toBe(true);
    expect(res.stations[0].prizes.map(p => p.winnerName)).toEqual([LEE.name, null]);
  });

  it('重新產生後舊連結失效；格式不對或不存在的連結回 404', async () => {
    const { link, board } = await setup();
    const old = await link();
    const next = await link();
    expect(next).not.toBe(old);
    expect(next).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect((await board(old)).status).toBe(404);
    expect((await board(next)).status).toBe(200);
    expect(((await board('x')).json as unknown as { error: { message: string } }).error.message).toBe('看板連結無效，請向活動承辦人索取新的連結');
  });

  it('承辦人可以查詢連結，別人的活動回 404，並記錄操作', async () => {
    const { env, ev, owner, link } = await setup();
    expect((await call<BoardLink>(env, 'GET', `/api/events/${ev.id}/board`, { cookie: owner.cookie })).json).toEqual({ token: null });
    const token = await link();
    expect((await call<BoardLink>(env, 'GET', `/api/events/${ev.id}/board`, { cookie: owner.cookie })).json).toEqual({ token });
    const other = await seedUser(env, { username: 'bob' });
    expect((await call(env, 'POST', `/api/events/${ev.id}/board`, { cookie: other.cookie })).status).toBe(404);
    expect((await call(env, 'GET', `/api/events/${ev.id}/board`)).status).toBe(401);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'board_link_reset'").first('n')).toBe(1);
  });

  it('資料沒變時回 304 不重查清單；領獎、撤銷、改獎項、清除演練紀錄後回 200 與新的 ETag', async () => {
    const { env, ev, gift, owner, staff, scan, link, board } = await setup();
    const token = await link();
    const first = await board(token);
    let etag = first.headers.get('ETag')!;
    expect(etag).toMatch(/^"\d+-\d+-[01]"$/);
    const notModified = await board(token, etag);
    expect(notModified.status).toBe(304);
    expect(notModified.json).toBeNull();
    expect((await board(token, `W/${etag}`)).status).toBe(304);

    const changed = async () => {
      const res = await board(token, etag);
      expect(res.status).toBe(200);
      expect(res.headers.get('ETag')).not.toBe(etag);
      etag = res.headers.get('ETag')!;
      expect((await board(token, etag)).status).toBe(304);
      return res.json;
    };

    const won = await scan(WANG.empNo, 2);
    expect((await changed()).stations[0].prizes[1].winnerName).toBe(WANG.name);

    // 非獎項關卡的刷卡不影響看板
    const [checkin] = ev.stationIds as [string];
    await call(env, 'POST', '/api/checkin/scan', { cookie: staff.cookie, body: { stationId: checkin, code: LEE.empNo } });
    expect((await board(token, etag)).status).toBe(304);

    await call(env, 'POST', '/api/checkin/void', { cookie: staff.cookie, body: { scanId: won.json.scan.id } });
    expect((await changed()).stations[0].prizes[1].winnerName).toBeNull();

    await call(env, 'PUT', `/api/events/${ev.id}/stations/${gift}/prizes`, {
      cookie: owner.cookie, body: { prizes: [{ no: 1, name: '頭獎 MacBook', winner: null }, { no: 2, name: '二獎 氣炸鍋', winner: null }] },
    });
    expect((await changed()).stations[0].prizes[0].name).toBe('頭獎 MacBook');

    await call(env, 'POST', `/api/events/${ev.id}/clear-rehearsal`, { cookie: owner.cookie });
    await changed();
  });
});
