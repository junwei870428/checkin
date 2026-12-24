import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CheckinContext, CheckinPerson, PassedSnapshot, ScanRequest, ScanResponse } from '../src/shared/checkin';
import type { EventDetail, Scope } from '../src/shared/event';
import type { ApiErrorBody } from '../src/shared/types';
import type { Bindings } from '../src/worker/env';
import { call, makeEnv, seedEmployees, seedEvent, seedScan, seedStaff, seedUser } from './helpers/d1';

const HOUR = 3600_000;
const WANG = { empNo: '001023', name: '王小明', dept: '資訊室', plant: '台中廠' };
const LEE = { empNo: '002001', name: '李小華', dept: '業務部', plant: '高雄廠' };
const ENDED_401 = { error: { code: 'unauthorized', message: '活動已結束，報到帳號已失效' } };

afterEach(() => {
  vi.restoreAllMocks();
});

async function setup(o: { startAt?: number; endAt?: number; rehearsal?: boolean; scope?: Scope; members?: string[] } = {}) {
  const env = makeEnv();
  const owner = await seedUser(env, { username: 'amy', name: '林承辦' });
  const ev = await seedEvent(env, { ownerId: owner.id, name: '聖誕晚會', code: 'XMAS', ...o });
  await seedEmployees(env, [WANG, LEE, { empNo: '003001', name: '陳停用', active: false }]);
  const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01', holder: '王小明' });
  const [checkin, gift] = ev.stationIds as [string, string];
  const scan = (body: Partial<ScanRequest> | Record<string, unknown>, cookie = staff.cookie) =>
    call<ScanResponse & Partial<ApiErrorBody>>(env, 'POST', '/api/checkin/scan', { body, cookie });
  const voidScan = (scanId: unknown, cookie = staff.cookie) => call(env, 'POST', '/api/checkin/void', { body: { scanId }, cookie });
  return { env, owner, ev, staff, checkin, gift, scan, voidScan };
}

async function scanRows(env: Bindings) {
  const r = await env.DB.prepare('SELECT * FROM scans ORDER BY scanned_at, rowid').all<Record<string, unknown>>();
  return r.results;
}

async function passedCount(env: Bindings, stationId: string) {
  return env.DB.prepare('SELECT passed_count FROM stations WHERE id = ?').bind(stationId).first<number>('passed_count');
}

describe('POST /api/checkin/scan', () => {
  it('通過時寫入紀錄並回傳員工、紀錄與本關卡人數；工號去除前後空白並保留前導零', async () => {
    const { env, checkin, scan } = await setup();
    const res = await scan({ stationId: checkin, code: ' 001023\r\n' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      status: 'ok',
      reason: null,
      rehearsal: false,
      employee: WANG,
      scan: { id: expect.any(String), scannedAt: expect.any(Number), byAccount: 'XMAS-01', byHolder: '王小明' },
      previous: null,
      passedCount: 1,
      prize: null,
    });
    const rows = await scanRows(env);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: res.json.scan!.id, emp_no: '001023', station_id: checkin, rehearsal: 0, by_account: 'XMAS-01', by_holder: '王小明', by_user_id: null, device: 'desktop', manual: 0, voided_at: null });
    expect(await passedCount(env, checkin)).toBe(1);
  });

  it('手動處理與裝置類型照實記錄', async () => {
    const { env, checkin, scan } = await setup();
    expect((await scan({ stationId: checkin, code: '001023', manual: true, device: 'mobile' })).json.status).toBe('ok');
    expect((await scanRows(env))[0]).toMatchObject({ manual: 1, device: 'mobile' });
  });

  it('同一關卡再掃一次回傳重複，附第一次通過的時間與帳號，且不新增紀錄', async () => {
    const { env, ev, checkin, scan } = await setup();
    const first = await scan({ stationId: checkin, code: '001023' });
    const other = await seedStaff(env, { eventId: ev.id, account: 'XMAS-02' });
    const res = await scan({ stationId: checkin, code: '001023' }, other.cookie);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      status: 'dup',
      reason: null,
      rehearsal: false,
      employee: WANG,
      scan: null,
      previous: { scannedAt: first.json.scan!.scannedAt, byAccount: 'XMAS-01', byHolder: '王小明' },
      passedCount: 1,
      prize: null,
    });
    expect(await scanRows(env)).toHaveLength(1);
  });

  it('另一台裝置在檢核後、寫入前搶先寫入時，由唯一索引擋下並回傳對方的紀錄', async () => {
    const { env, ev, checkin, scan } = await setup();
    const realBatch = env.DB.batch.bind(env.DB);
    vi.spyOn(env.DB, 'batch').mockImplementationOnce(async stmts => {
      const out = await realBatch(stmts);
      await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '001023', byAccount: 'XMAS-02', scannedAt: 111 });
      return out;
    });
    const res = await scan({ stationId: checkin, code: '001023' });
    expect(res.json).toMatchObject({ status: 'dup', previous: { scannedAt: 111, byAccount: 'XMAS-02' }, passedCount: 1 });
    expect(await scanRows(env)).toHaveLength(1);
    expect(await passedCount(env, checkin)).toBe(1);
  });

  it('D1 的 meta.changes 含 trigger 改到的列時，結果仍正確', async () => {
    const { env, checkin, scan, voidScan } = await setup();
    const realBatch = env.DB.batch.bind(env.DB);
    vi.spyOn(env.DB, 'batch').mockImplementation(async stmts => {
      const out = await realBatch(stmts);
      for (const r of out) r.meta.changes = r.meta.rows_written;
      return out;
    });
    const first = await scan({ stationId: checkin, code: '001023' });
    expect(first.json).toMatchObject({ status: 'ok', passedCount: 1 });
    expect((await scan({ stationId: checkin, code: '001023' })).json).toMatchObject({ status: 'dup', passedCount: 1 });
    expect((await voidScan(first.json.scan!.id)).json).toEqual({ passedCount: 0 });
    expect((await scan({ stationId: checkin, code: '001023' })).json).toMatchObject({ status: 'ok', passedCount: 1 });
  });

  describe('無法通過的原因', () => {
    const rejected = (reason: string, employee: CheckinPerson | null, o: { rehearsal?: boolean; passedCount?: number } = {}) => ({
      status: 'error', reason, rehearsal: o.rehearsal ?? false, employee, scan: null, previous: null, prize: null, passedCount: o.passedCount ?? 0,
    });

    it('查無此工號', async () => {
      const { env, checkin, scan } = await setup();
      expect((await scan({ stationId: checkin, code: '999999' })).json).toEqual(rejected('not_found', null));
      expect(await scanRows(env)).toHaveLength(0);
    });

    it('此工號已停用', async () => {
      const { checkin, scan } = await setup();
      const res = await scan({ stationId: checkin, code: '003001' });
      expect(res.json).toEqual(rejected('inactive', { empNo: '003001', name: '陳停用', dept: '資訊室', plant: '台中廠' }));
    });

    it('不在指定廠別', async () => {
      const { checkin, scan } = await setup({ scope: { type: 'plants', plants: ['台中廠'] } });
      expect((await scan({ stationId: checkin, code: '002001' })).json).toEqual(rejected('out_of_scope', LEE));
      expect((await scan({ stationId: checkin, code: '001023' })).json.status).toBe('ok');
    });

    it('不在匯入名單', async () => {
      const { checkin, scan } = await setup({ scope: { type: 'list' }, members: ['001023'] });
      expect((await scan({ stationId: checkin, code: '002001' })).json).toEqual(rejected('out_of_scope', LEE));
      expect((await scan({ stationId: checkin, code: '001023' })).json.status).toBe('ok');
    });

    it('尚未完成入場報到不能領取，報到後可以', async () => {
      const { checkin, gift, scan } = await setup();
      expect((await scan({ stationId: gift, code: '001023' })).json).toEqual(rejected('need_checkin', WANG));
      await scan({ stationId: checkin, code: '001023' });
      expect((await scan({ stationId: gift, code: '001023' })).json).toMatchObject({ status: 'ok', passedCount: 1 });
    });

    it('活動尚未開始且沒開演練模式', async () => {
      const { env, checkin, scan } = await setup({ startAt: Date.now() + HOUR, endAt: Date.now() + 2 * HOUR });
      expect((await scan({ stationId: checkin, code: '001023' })).json).toEqual(rejected('not_started', null));
      expect(await scanRows(env)).toHaveLength(0);
    });

    it('請求剛好跨過結束時間時回傳活動已結束', async () => {
      const end = Date.now() + 60_000;
      const { env, checkin, scan } = await setup({ endAt: end });
      vi.spyOn(Date, 'now').mockReturnValueOnce(end - 1).mockReturnValue(end + 1);
      const res = await scan({ stationId: checkin, code: '001023' });
      expect(res.status).toBe(200);
      expect(res.json).toEqual(rejected('ended', null));
      expect(await scanRows(env)).toHaveLength(0);
    });
  });

  it('演練模式：紀錄標示為演練、人數只算演練，開始後同一人可正式報到', async () => {
    const { env, ev, checkin, scan } = await setup({ startAt: Date.now() + HOUR, endAt: Date.now() + 2 * HOUR, rehearsal: true });
    const first = await scan({ stationId: checkin, code: '001023' });
    expect(first.json).toMatchObject({ status: 'ok', rehearsal: true, passedCount: 1 });
    expect(await passedCount(env, checkin)).toBe(0);

    const again = await scan({ stationId: checkin, code: '001023' });
    expect(again.json).toMatchObject({ status: 'dup', rehearsal: true, passedCount: 1, previous: { byAccount: 'XMAS-01' } });
    expect((await scan({ stationId: checkin, code: '999999' })).json).toMatchObject({ status: 'error', reason: 'not_found', rehearsal: true, passedCount: 1 });

    await env.DB.prepare('UPDATE events SET start_at = ? WHERE id = ?').bind(Date.now() - 1000, ev.id).run();
    const formal = await scan({ stationId: checkin, code: '001023' });
    expect(formal.json).toMatchObject({ status: 'ok', rehearsal: false, passedCount: 1 });
    expect((await scanRows(env)).map(r => r.rehearsal)).toEqual([1, 0]);
  });

  it('其他活動的關卡回 400，不寫入', async () => {
    const { env, owner, scan } = await setup();
    const other = await seedEvent(env, { ownerId: owner.id, code: 'GALA' });
    const res = await scan({ stationId: other.stationIds[0], code: '001023' });
    expect(res.status).toBe(400);
    expect(res.json.error?.code).toBe('bad_station');
    expect(await scanRows(env)).toHaveLength(0);
  });

  it.each([
    ['缺少關卡', () => ({ code: '001023' })],
    ['空白工號', (stationId: string) => ({ stationId, code: ' \r\n' })],
    ['工號超過 64 字', (stationId: string) => ({ stationId, code: 'x'.repeat(65) })],
    ['manual 不是布林', (stationId: string) => ({ stationId, code: '001023', manual: 'yes' })],
    ['device 不合法', (stationId: string) => ({ stationId, code: '001023', device: 'tablet' })],
  ])('參數錯誤回 400：%s', async (_, body) => {
    const { env, checkin, scan } = await setup();
    const res = await scan(body(checkin));
    expect(res.status).toBe(400);
    expect(res.json.error?.code).toBe('bad_request');
    expect(await scanRows(env)).toHaveLength(0);
  });

  it('64 字以內的內容可送出，查無時照常回傳', async () => {
    const { checkin, scan } = await setup();
    expect((await scan({ stationId: checkin, code: 'x'.repeat(64) })).json).toMatchObject({ status: 'error', reason: 'not_found' });
  });
});

describe('POST /api/checkin/void', () => {
  it('撤銷後人數重算、留下撤銷的帳號、使用人與時間，同一人可重新通過', async () => {
    const { env, checkin, scan, voidScan } = await setup();
    const first = await scan({ stationId: checkin, code: '001023' });
    const res = await voidScan(first.json.scan!.id);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ passedCount: 0 });
    expect(await passedCount(env, checkin)).toBe(0);
    expect((await scanRows(env))[0]).toMatchObject({ voided_at: expect.any(Number), voided_by: 'XMAS-01', voided_by_holder: '王小明', voided_by_user_id: null });

    const again = await scan({ stationId: checkin, code: '001023' });
    expect(again.json).toMatchObject({ status: 'ok', passedCount: 1 });
    expect((await scanRows(env)).map(r => r.voided_at === null)).toEqual([false, true]);
  });

  it('已撤銷的紀錄再撤銷回 400', async () => {
    const { checkin, scan, voidScan } = await setup();
    const id = (await scan({ stationId: checkin, code: '001023' })).json.scan!.id;
    await voidScan(id);
    const res = await voidScan(id);
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: { code: 'already_voided', message: '此紀錄已撤銷' } });
  });

  it('可撤銷同一活動其他帳號的紀錄', async () => {
    const { env, ev, checkin, scan, voidScan } = await setup();
    const other = await seedStaff(env, { eventId: ev.id, account: 'XMAS-02', holder: '李小華' });
    const id = (await scan({ stationId: checkin, code: '001023' }, other.cookie)).json.scan!.id;
    expect((await voidScan(id)).status).toBe(200);
    expect((await scanRows(env))[0]).toMatchObject({ by_account: 'XMAS-02', by_holder: '李小華', voided_by: 'XMAS-01', voided_by_holder: '王小明' });
  });

  it('撤銷入場報到不連動撤銷領取紀錄', async () => {
    const { env, checkin, gift, scan, voidScan } = await setup();
    const ck = (await scan({ stationId: checkin, code: '001023' })).json.scan!.id;
    await scan({ stationId: gift, code: '001023' });
    expect((await voidScan(ck)).json).toEqual({ passedCount: 0 });
    expect(await passedCount(env, gift)).toBe(1);
  });

  it('撤銷演練紀錄回傳演練人數，不動正式人數', async () => {
    const { env, ev, checkin, voidScan } = await setup({ startAt: Date.now() + HOUR, endAt: Date.now() + 2 * HOUR, rehearsal: true });
    const id = await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '001023', rehearsal: true });
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '002001', rehearsal: true });
    expect((await voidScan(id)).json).toEqual({ passedCount: 1 });
    expect(await passedCount(env, checkin)).toBe(0);
  });

  it('其他活動或不存在的紀錄回 404，缺少 scanId 回 400', async () => {
    const { env, owner, voidScan } = await setup();
    const other = await seedEvent(env, { ownerId: owner.id, code: 'GALA' });
    const foreign = await seedScan(env, { eventId: other.id, stationId: other.stationIds[0], empNo: '001023' });
    for (const id of [foreign, 'no-such-scan']) {
      const res = await voidScan(id);
      expect(res.status).toBe(404);
      expect(res.json.error.code).toBe('not_found');
    }
    expect((await scanRows(env))[0]!.voided_at).toBeNull();
    expect((await voidScan(undefined)).status).toBe(400);
  });
});

describe('GET /api/checkin/context', () => {
  it('進行中：回傳活動、各關卡正式人數與應到人數（範圍內在職的人加上已有正式紀錄的人）', async () => {
    const { env, ev, checkin, gift, staff } = await setup({ scope: { type: 'plants', plants: ['台中廠'] } });
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '001023' });
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '003001' });
    const res = await call<CheckinContext>(env, 'GET', '/api/checkin/context', { cookie: staff.cookie });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      event: { id: ev.id, name: '聖誕晚會', startAt: expect.any(Number), endAt: expect.any(Number), rehearsal: false },
      phase: 'live',
      stations: [
        { id: checkin, name: '入場報到', kind: 'checkin', requireCheckin: false, giftMode: 'souvenir', giftQuantity: null, prizeCount: 0, passedCount: 2 },
        { id: gift, name: '領取禮品', kind: 'gift', requireCheckin: true, giftMode: 'souvenir', giftQuantity: null, prizeCount: 0, passedCount: 0 },
      ],
      scopeTotal: 2,
    });
  });

  it('演練模式：關卡人數改為未撤銷的演練紀錄數', async () => {
    const { env, ev, checkin, gift, staff } = await setup({ startAt: Date.now() + HOUR, endAt: Date.now() + 2 * HOUR, rehearsal: true });
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '001023', rehearsal: true });
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '002001', rehearsal: true, voided: true });
    await seedScan(env, { eventId: ev.id, stationId: gift, empNo: '001023' });
    const res = await call<CheckinContext>(env, 'GET', '/api/checkin/context', { cookie: staff.cookie });
    expect(res.json.phase).toBe('rehearsal');
    expect(res.json.stations.map(s => s.passedCount)).toEqual([1, 0]);
    expect(res.json.scopeTotal).toBe(2);
  });

  it('尚未開始', async () => {
    const { env, staff } = await setup({ startAt: Date.now() + HOUR, endAt: Date.now() + 2 * HOUR });
    const res = await call<CheckinContext>(env, 'GET', '/api/checkin/context', { cookie: staff.cookie });
    expect(res.json).toMatchObject({ phase: 'not_started', event: { rehearsal: false } });
  });
});

describe('GET /api/checkin/people', () => {
  it('只回傳範圍內在職人員的工號、姓名、部門、廠別', async () => {
    const { env, staff } = await setup();
    const res = await call<CheckinPerson[]>(env, 'GET', '/api/checkin/people', { cookie: staff.cookie });
    expect(res.status).toBe(200);
    expect(res.json).toEqual([WANG, LEE]);
  });

  it('匯入名單範圍只含名單上的在職人員', async () => {
    const { env, staff } = await setup({ scope: { type: 'list' }, members: ['002001', '003001', '404404'] });
    const res = await call<CheckinPerson[]>(env, 'GET', '/api/checkin/people', { cookie: staff.cookie });
    expect(res.json).toEqual([LEE]);
  });
});

describe('登入與權限', () => {
  const requests = (stationId: string) => [
    ['GET', '/api/checkin/context', undefined],
    ['GET', '/api/checkin/people', undefined],
    ['POST', '/api/checkin/scan', { stationId, code: '001023' }],
    ['POST', '/api/checkin/void', { scanId: 'x' }],
  ] as const;

  it('活動結束超過補送寬限時間後，所有報到 API 回 401', async () => {
    const { env, checkin, staff } = await setup({ startAt: Date.now() - 5 * HOUR, endAt: Date.now() - 2 * HOUR - 1000 });
    for (const [method, path, body] of requests(checkin)) {
      const res = await call(env, method, path, { body, cookie: staff.cookie });
      expect(res.status, path).toBe(401);
      expect(res.json).toEqual(ENDED_401);
    }
  });

  it('活動剛結束的寬限時間內報到人員仍是登入狀態：可以讀資料、上傳活動期間的離線紀錄，新的掃描與撤銷被拒絕', async () => {
    const endAt = Date.now() - 1000;
    const { env, ev, owner, checkin, staff, scan, voidScan } = await setup({ startAt: endAt - 2 * HOUR, endAt });
    const ctx = await call<CheckinContext>(env, 'GET', '/api/checkin/context', { cookie: staff.cookie });
    expect(ctx.status).toBe(200);
    expect(ctx.json.phase).toBe('ended');
    expect((await call(env, 'GET', '/api/checkin/people', { cookie: staff.cookie })).status).toBe(200);
    expect((await call(env, 'GET', '/api/checkin/passed', { cookie: staff.cookie })).status).toBe(200);

    const fresh = await scan({ stationId: checkin, code: '001023' });
    expect(fresh.status).toBe(200);
    expect(fresh.json).toMatchObject({ status: 'error', reason: 'ended' });
    expect(await scanRows(env)).toHaveLength(0);

    const replay = await scan({ stationId: checkin, code: '001023', clientId: 'offline-0001-abcd', scannedAt: endAt - 60_000 });
    expect(replay.json).toMatchObject({ status: 'ok', rehearsal: false, scan: { scannedAt: endAt - 60_000 }, passedCount: 1 });

    const voided = await voidScan('offline-0001-abcd');
    expect(voided.status).toBe(400);
    expect(voided.json).toEqual({ error: { code: 'ended', message: '活動已結束，不能再撤銷紀錄' } });
    expect((await scanRows(env))[0]!.voided_at).toBeNull();
    expect(await passedCount(env, checkin)).toBe(1);

    const byOwner = await call(env, 'POST', `/api/events/${ev.id}/checkin/void`, { body: { scanId: 'offline-0001-abcd' }, cookie: owner.cookie });
    expect(byOwner.status).toBe(200);
    expect(byOwner.json).toEqual({ passedCount: 0 });
  });

  it('未登入回 401，後台帳號回 403', async () => {
    const { env, checkin, owner } = await setup();
    for (const [method, path, body] of requests(checkin)) {
      expect((await call(env, method, path, { body })).status, path).toBe(401);
      expect((await call(env, method, path, { body, cookie: owner.cookie })).status, path).toBe(403);
    }
  });
});

describe('離線補送', () => {
  const CID = 'offline-0001-abcd';
  const rows = async (env: Bindings) =>
    (await env.DB.prepare('SELECT id, scanned_at FROM scans ORDER BY rowid').all<{ id: string; scanned_at: number }>()).results;

  it('裝置帶的 clientId 就是紀錄編號；同一筆重送回傳同一筆通過，不會重複寫入', async () => {
    const { env, checkin, scan } = await setup();
    const first = await scan({ stationId: checkin, code: '001023', clientId: CID });
    expect(first.json).toMatchObject({ status: 'ok', scan: { id: CID } });
    const again = await scan({ stationId: checkin, code: '001023', clientId: CID });
    expect(again.json).toMatchObject({ status: 'ok', scan: { id: CID, scannedAt: first.json.scan!.scannedAt }, passedCount: 1 });
    expect(await rows(env)).toHaveLength(1);
  });

  it('補送時用刷卡當下的時間寫入與判斷；活動剛結束時，結束前刷的仍可補送，結束後刷的不行', async () => {
    const endAt = Date.now() - 60_000;
    const { env, checkin, scan } = await setup({ startAt: endAt - 2 * HOUR, endAt });
    const before = await scan({ stationId: checkin, code: '001023', clientId: CID, scannedAt: endAt - 5000 });
    expect(before.json).toMatchObject({ status: 'ok', scan: { scannedAt: endAt - 5000 } });
    expect((await rows(env))[0]).toEqual({ id: CID, scanned_at: endAt - 5000 });
    const after = await scan({ stationId: checkin, code: '002001', clientId: 'offline-0002-abcd', scannedAt: endAt + 1000 });
    expect(after.json).toMatchObject({ status: 'error', reason: 'ended' });
  });

  it('演練中離線刷的紀錄在提早開放報到之後補送：存成演練紀錄，之後可以轉為正式', async () => {
    const { env, owner, ev, checkin, scan } = await setup({ startAt: Date.now() + HOUR, endAt: Date.now() + 3 * HOUR, rehearsal: true });
    const scannedAt = Date.now() - 60_000;
    expect((await call(env, 'POST', `/api/events/${ev.id}/open-now`, { cookie: owner.cookie })).status).toBe(200);
    const res = await scan({ stationId: checkin, code: '001023', clientId: CID, scannedAt });
    expect(res.json).toMatchObject({ status: 'ok', rehearsal: true, scan: { id: CID, scannedAt }, passedCount: 1 });
    expect(await passedCount(env, checkin)).toBe(0);
    const promoted = await call(env, 'POST', `/api/events/${ev.id}/promote-rehearsal`, { cookie: owner.cookie });
    expect(promoted.json).toEqual({ promoted: 1, skipped: 0 });
    expect(await passedCount(env, checkin)).toBe(1);
  });

  it('補送時發現別台已刷過，回傳重複', async () => {
    const { env, ev, checkin, scan } = await setup();
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '001023', byAccount: 'XMAS-02', scannedAt: Date.now() - 1000 });
    const res = await scan({ stationId: checkin, code: '001023', clientId: CID, scannedAt: Date.now() - 500 });
    expect(res.json).toMatchObject({ status: 'dup', previous: { byAccount: 'XMAS-02' } });
  });

  it.each([
    ['刷卡時間比伺服器快超過 1 分鐘', { scannedAt: Date.now() + 5 * 60_000 }],
    ['刷卡時間超過 1 天前，也早於活動開始', { scannedAt: Date.now() - 2 * 86_400_000 }],
    ['刷卡時間不是數字', { scannedAt: '123' }],
    ['clientId 格式不對', { clientId: 'bad id!' }],
  ])('%s 回 400', async (_, extra) => {
    const { env, checkin, scan } = await setup();
    expect((await scan({ stationId: checkin, code: '001023', ...extra })).status).toBe(400);
    expect(await rows(env)).toHaveLength(0);
  });

  it('活動開始之後刷的紀錄，超過 1 天才上傳也收下，保留刷卡當下的時間', async () => {
    const startAt = Date.now() - 30 * HOUR;
    const { env, checkin, scan } = await setup({ startAt, endAt: Date.now() + HOUR });
    const res = await scan({ stationId: checkin, code: '001023', clientId: CID, scannedAt: startAt + HOUR });
    expect(res.json).toMatchObject({ status: 'ok', rehearsal: false, scan: { id: CID, scannedAt: startAt + HOUR } });
    const early = await scan({ stationId: checkin, code: '002001', clientId: 'offline-0002-abcd', scannedAt: startAt - HOUR });
    expect(early.status).toBe(400);
    expect(await rows(env)).toEqual([{ id: CID, scanned_at: startAt + HOUR }]);
  });
});

describe('GET /api/checkin/passed', () => {
  it('回傳各關卡的有效紀錄；帶 cursor 只回傳之後的新紀錄，撤銷的不算', async () => {
    const { env, ev, checkin, gift, staff } = await setup();
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '001023' });
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '002001', voided: true });
    await seedScan(env, { eventId: ev.id, stationId: gift, empNo: '001023' });
    const all = await call<PassedSnapshot>(env, 'GET', '/api/checkin/passed', { cookie: staff.cookie });
    expect(all.status).toBe(200);
    expect(all.json.rehearsal).toBe(false);
    expect(all.json.items.sort()).toEqual([[checkin, '001023'], [gift, '001023']].sort());
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '002001' });
    const next = await call<PassedSnapshot>(env, 'GET', `/api/checkin/passed?after=${all.json.cursor}`, { cookie: staff.cookie });
    expect(next.json.items).toEqual([[checkin, '002001']]);
    expect(next.json.cursor).toBeGreaterThan(all.json.cursor);
  });

  it('演練期間只回傳演練紀錄', async () => {
    const { env, ev, checkin, staff } = await setup({ startAt: Date.now() + HOUR, endAt: Date.now() + 3 * HOUR, rehearsal: true });
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '001023', rehearsal: true });
    const res = await call<PassedSnapshot>(env, 'GET', '/api/checkin/passed', { cookie: staff.cookie });
    expect(res.json).toMatchObject({ rehearsal: true, items: [[checkin, '001023']] });
  });

  it('回傳活動目前的開始、結束時間與演練模式，提早開放報到後跟著更新', async () => {
    const startAt = Date.now() + HOUR;
    const endAt = startAt + 2 * HOUR;
    const { env, owner, ev, staff } = await setup({ startAt, endAt, rehearsal: true });
    const before = await call<PassedSnapshot>(env, 'GET', '/api/checkin/passed', { cookie: staff.cookie });
    expect(before.json.event).toEqual({ startAt, endAt, rehearsal: true });
    const opened = await call<{ startAt: number }>(env, 'POST', `/api/events/${ev.id}/open-now`, { cookie: owner.cookie });
    const after = await call<PassedSnapshot>(env, 'GET', '/api/checkin/passed', { cookie: staff.cookie });
    expect(after.json).toMatchObject({ rehearsal: false, event: { startAt: opened.json.startAt, endAt, rehearsal: false } });
  });
});

describe('GET /api/checkin/passed 的 roster：報到畫面用它判斷要不要重新下載名單', () => {
  async function rosterSetup() {
    const s = await setup({ scope: { type: 'plants', plants: ['台中廠'] } });
    const admin = await seedUser(s.env, { role: 'admin' });
    const roster = async () => (await call<PassedSnapshot>(s.env, 'GET', '/api/checkin/passed', { cookie: s.staff.cookie })).json.roster;
    const people = async () => (await call<CheckinPerson[]>(s.env, 'GET', '/api/checkin/people', { cookie: s.staff.cookie })).json.map(p => p.empNo);
    const changed = async (act: () => Promise<{ status: number }>) => {
      await s.env.DB.prepare('UPDATE employees SET updated_at = updated_at - 1000').run();
      const before = await roster();
      expect((await act()).status).toBeLessThan(300);
      return (await roster()) !== before;
    };
    return { ...s, admin, people, changed };
  }

  it('掃描與撤銷不會改變', async () => {
    const { checkin, scan, voidScan, changed } = await rosterSetup();
    let id = '';
    expect(await changed(async () => {
      const res = await scan({ stationId: checkin, code: '001023' });
      id = res.json.scan!.id;
      return res;
    })).toBe(false);
    expect(await changed(() => voidScan(id))).toBe(false);
  });

  it('臨時加入、移除、修改參加範圍後改變，重新下載的名單跟著更新', async () => {
    const { env, owner, ev, people, changed } = await rosterSetup();
    const url = `/api/events/${ev.id}`;
    expect(await people()).toEqual(['001023']);
    expect(await changed(() => call(env, 'POST', `${url}/members/add`, { cookie: owner.cookie, body: { empNo: '002001' } }))).toBe(true);
    expect(await people()).toEqual(['001023', '002001']);
    expect(await changed(() => call(env, 'DELETE', `${url}/members/002001`, { cookie: owner.cookie }))).toBe(true);
    expect(await people()).toEqual(['001023']);

    const d = (await call<EventDetail>(env, 'GET', url, { cookie: owner.cookie })).json;
    const body = { name: d.name, startAt: d.startAt, endAt: d.endAt, scope: { type: 'all' }, stations: d.stations, version: d.version };
    expect(await changed(() => call(env, 'PUT', url, { cookie: owner.cookie, body }))).toBe(true);
    expect(await people()).toEqual(['001023', '002001']);
  });

  it('系統管理員新增、修改、停用員工或匯入員工資料後改變', async () => {
    const { env, admin, people, changed } = await rosterSetup();
    const cookie = admin.cookie;
    const added = { empNo: '009', name: '新同事', dept: '資訊室', plant: '台中廠' };
    expect(await changed(() => call(env, 'POST', '/api/employees', { cookie, body: added }))).toBe(true);
    expect(await people()).toEqual(['001023', '009']);
    expect(await changed(() => call(env, 'PATCH', '/api/employees/002001', { cookie, body: { plant: '台中廠' } }))).toBe(true);
    expect(await people()).toEqual(['002001', '001023', '009']);
    expect(await changed(() => call(env, 'PATCH', '/api/employees/009', { cookie, body: { active: false } }))).toBe(true);
    expect(await people()).toEqual(['002001', '001023']);
    expect(await changed(() => call(env, 'POST', '/api/employees/import/commit', { cookie, body: { fileName: 'a.xlsx', rows: [{ r: 2, ...WANG }] } }))).toBe(true);
    expect(await people()).toEqual(['001023']);
  });
});

describe('後台帳號直接掃描：/api/events/:id/checkin', () => {
  const base = (eventId: string) => `/api/events/${eventId}/checkin`;
  const requests = (stationId: string) => [
    ['GET', 'context', undefined],
    ['GET', 'people', undefined],
    ['GET', 'passed', undefined],
    ['POST', 'scan', { stationId, code: '001023' }],
    ['POST', 'void', { scanId: 'x' }],
  ] as const;

  it('承辦人掃描自己的活動：畫面拿到的處理人只有名稱，紀錄另外存下掃描與撤銷的帳號編號', async () => {
    const { env, ev, owner, checkin, gift } = await setup();
    const ctx = await call<CheckinContext>(env, 'GET', `${base(ev.id)}/context`, { cookie: owner.cookie });
    expect(ctx.status).toBe(200);
    expect(ctx.json).toMatchObject({ event: { id: ev.id, name: '聖誕晚會' }, phase: 'live', stations: [{ id: checkin }, { id: gift }], scopeTotal: 2 });

    const res = await call<ScanResponse>(env, 'POST', `${base(ev.id)}/scan`, { body: { stationId: checkin, code: '001023' }, cookie: owner.cookie });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ status: 'ok', employee: WANG, scan: { byAccount: '林承辦', byHolder: '' }, passedCount: 1 });
    expect(res.json.scan).toEqual({ id: expect.any(String), scannedAt: expect.any(Number), byAccount: '林承辦', byHolder: '' });
    expect((await scanRows(env))[0]).toMatchObject({ event_id: ev.id, station_id: checkin, emp_no: '001023', by_account: '林承辦', by_holder: '', by_user_id: owner.id });

    const dup = await call<ScanResponse>(env, 'POST', `${base(ev.id)}/scan`, { body: { stationId: checkin, code: '001023' }, cookie: owner.cookie });
    expect(dup.json.previous).toEqual({ scannedAt: res.json.scan!.scannedAt, byAccount: '林承辦', byHolder: '' });

    const voided = await call(env, 'POST', `${base(ev.id)}/void`, { body: { scanId: res.json.scan!.id }, cookie: owner.cookie });
    expect(voided.status).toBe(200);
    expect(voided.json).toEqual({ passedCount: 0 });
    expect((await scanRows(env))[0]).toMatchObject({ voided_at: expect.any(Number), voided_by: '林承辦', voided_by_holder: '', voided_by_user_id: owner.id });
  });

  it('後台帳號撤銷報到人員刷的紀錄、報到人員撤銷後台帳號刷的紀錄：各自記下撤銷的人，原本的掃描人不變', async () => {
    const { env, ev, owner, checkin, gift, scan, voidScan } = await setup();
    const byStaff = (await scan({ stationId: checkin, code: '001023' })).json.scan!.id;
    const byUser = (await call<ScanResponse>(env, 'POST', `${base(ev.id)}/scan`, { body: { stationId: gift, code: '001023' }, cookie: owner.cookie })).json.scan!.id;
    expect((await call(env, 'POST', `${base(ev.id)}/void`, { body: { scanId: byStaff }, cookie: owner.cookie })).status).toBe(200);
    expect((await voidScan(byUser)).status).toBe(200);
    const rows = Object.fromEntries((await scanRows(env)).map(r => [r.id, r]));
    expect(rows[byStaff]).toMatchObject({ by_account: 'XMAS-01', by_holder: '王小明', by_user_id: null, voided_by: '林承辦', voided_by_holder: '', voided_by_user_id: owner.id });
    expect(rows[byUser]).toMatchObject({ by_account: '林承辦', by_holder: '', by_user_id: owner.id, voided_by: 'XMAS-01', voided_by_holder: '王小明', voided_by_user_id: null });
  });

  it('活動結束後是補登：後台帳號的掃描存成正式紀錄，時間是補登當下；報到人員帳號照樣被拒絕', async () => {
    const endAt = Date.now() - HOUR;
    const { env, ev, owner, checkin, gift, scan } = await setup({ startAt: endAt - 2 * HOUR, endAt });
    const ctx = await call<CheckinContext>(env, 'GET', `${base(ev.id)}/context`, { cookie: owner.cookie });
    expect(ctx.json.phase).toBe('ended');

    const before = Date.now();
    const res = await call<ScanResponse>(env, 'POST', `${base(ev.id)}/scan`, { body: { stationId: checkin, code: '001023', manual: true }, cookie: owner.cookie });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ status: 'ok', rehearsal: false, employee: WANG, scan: { byAccount: '林承辦' }, passedCount: 1 });
    expect(res.json.scan!.scannedAt).toBeGreaterThanOrEqual(before);
    expect(await scanRows(env)).toEqual([expect.objectContaining({ emp_no: '001023', station_id: checkin, rehearsal: 0, manual: 1, scanned_at: res.json.scan!.scannedAt })]);
    expect(await passedCount(env, checkin)).toBe(1);

    const again = await call<ScanResponse>(env, 'POST', `${base(ev.id)}/scan`, { body: { stationId: checkin, code: '001023' }, cookie: owner.cookie });
    expect(again.json).toMatchObject({ status: 'dup', rehearsal: false });
    const needCheckin = await call<ScanResponse>(env, 'POST', `${base(ev.id)}/scan`, { body: { stationId: gift, code: '002001' }, cookie: owner.cookie });
    expect(needCheckin.json).toMatchObject({ status: 'error', reason: 'need_checkin' });

    expect((await scan({ stationId: checkin, code: '002001' })).json).toMatchObject({ status: 'error', reason: 'ended' });
    expect(await scanRows(env)).toHaveLength(1);
  });

  it('活動結束後，後台帳號上傳活動期間離線刷的紀錄：保留刷卡當下的時間', async () => {
    const endAt = Date.now() - HOUR;
    const { env, ev, owner, checkin } = await setup({ startAt: endAt - 2 * HOUR, endAt });
    const res = await call<ScanResponse>(env, 'POST', `${base(ev.id)}/scan`, {
      body: { stationId: checkin, code: '001023', clientId: 'offline-0001-abcd', scannedAt: endAt - 60_000 }, cookie: owner.cookie,
    });
    expect(res.json).toMatchObject({ status: 'ok', rehearsal: false, scan: { id: 'offline-0001-abcd', scannedAt: endAt - 60_000 } });
  });

  it('活動結束 2 天後，後台帳號仍可上傳活動期間離線刷的紀錄，不會因為超過 1 天被拒收', async () => {
    const endAt = Date.now() - 48 * HOUR;
    const { env, ev, owner, checkin } = await setup({ startAt: endAt - 2 * HOUR, endAt });
    const res = await call<ScanResponse>(env, 'POST', `${base(ev.id)}/scan`, {
      body: { stationId: checkin, code: '001023', clientId: 'offline-0001-abcd', scannedAt: endAt - 60_000 }, cookie: owner.cookie,
    });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ status: 'ok', rehearsal: false, scan: { id: 'offline-0001-abcd', scannedAt: endAt - 60_000 }, passedCount: 1 });
    expect(await scanRows(env)).toEqual([expect.objectContaining({ emp_no: '001023', rehearsal: 0, scanned_at: endAt - 60_000 })]);
  });

  it('名單與已通過清單回傳該活動的資料', async () => {
    const { env, ev, owner, checkin } = await setup();
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '001023' });
    expect((await call<CheckinPerson[]>(env, 'GET', `${base(ev.id)}/people`, { cookie: owner.cookie })).json).toEqual([WANG, LEE]);
    expect((await call<PassedSnapshot>(env, 'GET', `${base(ev.id)}/passed`, { cookie: owner.cookie })).json.items).toEqual([[checkin, '001023']]);
  });

  it('管理員可以掃描別人的活動', async () => {
    const { env, ev, checkin } = await setup();
    const admin = await seedUser(env, { username: 'root', name: '系統管理員', role: 'admin' });
    const res = await call<ScanResponse>(env, 'POST', `${base(ev.id)}/scan`, { body: { stationId: checkin, code: '001023' }, cookie: admin.cookie });
    expect(res.json).toMatchObject({ status: 'ok', scan: { byAccount: '系統管理員', byHolder: '' } });
    expect((await scanRows(env))[0]).toMatchObject({ by_account: '系統管理員', by_holder: '', by_user_id: admin.id });
  });

  it('別人的活動或不存在的活動回 404，不寫入', async () => {
    const { env, ev, owner, checkin } = await setup();
    const stranger = await seedUser(env, { username: 'bob' });
    for (const [eventId, cookie] of [[ev.id, stranger.cookie], ['no-such-event', owner.cookie]]) {
      for (const [method, path, body] of requests(checkin)) {
        const res = await call(env, method, `${base(eventId)}/${path}`, { body, cookie });
        expect(res.status, path).toBe(404);
        expect(res.json).toEqual({ error: { code: 'not_found', message: '找不到這個活動' } });
      }
    }
    expect(await scanRows(env)).toHaveLength(0);
  });

  it('未登入回 401，報到人員帳號回 403', async () => {
    const { env, ev, checkin, staff } = await setup();
    for (const [method, path, body] of requests(checkin)) {
      expect((await call(env, method, `${base(ev.id)}/${path}`, { body })).status, path).toBe(401);
      expect((await call(env, method, `${base(ev.id)}/${path}`, { body, cookie: staff.cookie })).status, path).toBe(403);
    }
    expect(await scanRows(env)).toHaveLength(0);
  });
});
