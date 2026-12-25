import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditLog } from '../src/shared/audit';
import type { CheckinContext, PassedSnapshot, ScanResponse } from '../src/shared/checkin';
import type { EventDetail } from '../src/shared/event';
import { call, makeEnv, seedEmployees, seedEvent, seedScan, seedStaff, seedUser } from './helpers/d1';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const GRACE = 2 * HOUR;

afterEach(() => {
  vi.restoreAllMocks();
});

async function setup(o: { startAt?: number; endAt?: number; rehearsal?: boolean } = {}) {
  const env = makeEnv();
  await seedEmployees(env, [{ empNo: '001' }, { empNo: '002' }]);
  const owner = await seedUser(env);
  const now = Date.now();
  const ev = await seedEvent(env, { ownerId: owner.id, name: '春酒', code: 'SPRING', startAt: o.startAt ?? now - 5 * HOUR, endAt: o.endAt ?? now - HOUR, rehearsal: o.rehearsal });
  const staff = await seedStaff(env, { eventId: ev.id, account: 'SPRING-01' });
  const detail = async () => (await call<EventDetail>(env, 'GET', `/api/events/${ev.id}`, { cookie: owner.cookie })).json;
  const before = await detail();
  const put = (patch: Record<string, unknown>, cookie: string | undefined = owner.cookie, id = ev.id) =>
    call(env, 'PUT', `/api/events/${id}`, {
      cookie,
      body: {
        name: before.name, startAt: before.startAt, endAt: before.endAt, scope: before.scope, version: before.version,
        stations: before.stations.map(x => ({ id: x.id, name: x.name, requireCheckin: x.requireCheckin })),
        ...patch,
      },
    });
  const scan = (code: string, cookie = staff.cookie) =>
    call<ScanResponse>(env, 'POST', '/api/checkin/scan', { cookie, body: { stationId: ev.stationIds[0], code } });
  const logs = async () => {
    const admin = await seedUser(env, { role: 'admin' });
    return (await call<AuditLog[]>(env, 'GET', '/api/audit-logs', { cookie: admin.cookie })).json;
  };
  return { env, owner, ev, staff, before, detail, put, scan, logs };
}

describe('活動結束後延長結束時間', () => {
  it('結束 2 小時內可以把結束時間改到現在之後，刪除日期跟著往後，操作紀錄寫下原本與新的結束時間', async () => {
    const endAt = Date.UTC(2027, 2, 5, 15, 30);
    vi.spyOn(Date, 'now').mockReturnValue(endAt + HOUR);
    const s = await setup({ startAt: endAt - 4 * HOUR, endAt });
    const next = endAt + 2 * HOUR;
    expect((await s.put({ endAt: next })).status).toBe(200);
    expect(await s.detail()).toMatchObject({ startAt: s.before.startAt, endAt: next, deleteAt: next + 10 * DAY });
    expect(await s.logs()).toMatchObject([{ action: 'event_extend', target: '春酒（SPRING）：結束時間從 3/5 23:30 延到 3/6 01:30' }]);
  });

  it('誤按立即結束也救得回來：已登入的報到手機用同一個登入狀態繼續刷', async () => {
    const s = await setup({ endAt: Date.now() + HOUR });
    expect((await call(s.env, 'POST', `/api/events/${s.ev.id}/close`, { cookie: s.owner.cookie })).status).toBe(200);
    expect((await s.scan('001')).json).toMatchObject({ status: 'error', reason: 'ended' });

    const closed = await s.detail();
    const endAt = Date.now() + 3 * HOUR;
    expect((await s.put({ startAt: closed.startAt, endAt, version: closed.version })).status).toBe(200);

    const poll = await call<PassedSnapshot>(s.env, 'GET', '/api/checkin/passed', { cookie: s.staff.cookie });
    expect(poll.json.event.endAt).toBe(endAt);
    const ctx = await call<CheckinContext>(s.env, 'GET', '/api/checkin/context', { cookie: s.staff.cookie });
    expect(ctx.json.phase).toBe('live');
    expect((await s.scan('001')).json).toMatchObject({ status: 'ok', rehearsal: false, passedCount: 1 });
  });

  it.each([
    ['演練中', true, { status: 'ok', rehearsal: true }],
    ['尚未開始', false, { status: 'error', reason: 'not_started' }],
  ])('%s誤按立即結束，延長後回到原本的狀態，不會直接變成正式報到', async (_, rehearsal, scanned) => {
    const startAt = Date.now() + DAY;
    const s = await setup({ startAt, endAt: startAt + 4 * HOUR, rehearsal });
    expect((await call(s.env, 'POST', `/api/events/${s.ev.id}/close`, { cookie: s.owner.cookie })).status).toBe(200);
    expect((await s.scan('001')).json).toMatchObject({ status: 'error', reason: 'ended' });

    const closed = await s.detail();
    const putClosed = (endAt: number) => s.put({ startAt: closed.startAt, endAt, version: closed.version });
    expect((await putClosed(Date.now() + HOUR)).json.error?.message).toBe('結束時間必須晚於開始時間');
    expect((await putClosed(startAt + 4 * HOUR)).status).toBe(200);

    expect(await s.detail()).toMatchObject({ startAt, endAt: startAt + 4 * HOUR, rehearsal });
    expect((await s.scan('001')).json).toMatchObject(scanned);
  });

  it('手機在延長前就收起來，過了原本的失效時間才拿出來用：不用重新登入；沒延長的話就是失效', async () => {
    const endAt = Date.now() + 30 * MIN;
    const s = await setup({ endAt });
    const login = await call(s.env, 'POST', '/api/auth/staff-login', { body: { account: s.staff.account, pin: s.staff.pin } });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const clock = vi.spyOn(Date, 'now');
    const wakeAt = endAt + GRACE + HOUR;

    clock.mockReturnValue(wakeAt);
    expect((await s.scan('001', cookie)).status).toBe(401);

    clock.mockReturnValue(endAt + MIN);
    expect((await s.put({ endAt: endAt + 6 * HOUR })).status).toBe(200);
    clock.mockReturnValue(wakeAt);
    expect((await s.scan('001', cookie)).json).toMatchObject({ status: 'ok' });
  });

  it('剛好滿 2 小時就不能延長，跟報到帳號失效是同一刻，失效的帳號不會復活', async () => {
    const endAt = Date.now() - HOUR;
    const s = await setup({ endAt });
    const clock = vi.spyOn(Date, 'now');
    const me = async () => (await call(s.env, 'GET', '/api/me', { cookie: s.staff.cookie })).status;

    clock.mockReturnValue(endAt + GRACE);
    expect(await me()).toBe(401);
    const late = await s.put({ endAt: endAt + 5 * HOUR });
    expect(late.status).toBe(400);
    expect(late.json.error.message).toBe('活動已結束超過 2 小時，開始與結束時間不能再修改');
    expect((await s.detail()).endAt).toBe(endAt);
    expect(await me()).toBe(401);

    clock.mockReturnValue(endAt + GRACE - 1);
    expect(await me()).toBe(200);
    expect((await s.put({ endAt: endAt + 5 * HOUR })).status).toBe(200);
  });

  it.each([
    ['新的結束時間剛好是現在', (now: number) => ({ endAt: now }), '新的結束時間必須晚於現在'],
    ['新的結束時間比原本晚，但已經過了', (now: number) => ({ endAt: now - 30 * MIN }), '新的結束時間必須晚於現在'],
    ['順便改開始時間', (now: number) => ({ startAt: now - 2 * HOUR, endAt: now + HOUR }), '活動已結束，開始時間不能再修改'],
    ['沒填結束時間', () => ({ endAt: null }), '請輸入開始與結束時間'],
  ])('%s：回 400，活動不變，也沒有操作紀錄', async (_, patch, message) => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const s = await setup();
    const res = await s.put(patch(now));
    expect(res.status).toBe(400);
    expect(res.json.error.message).toBe(message);
    expect(await s.detail()).toEqual(s.before);
    expect(await s.logs()).toEqual([]);
  });

  it('選關卡頁只問活動時間：不會帶回任何報到紀錄', async () => {
    const s = await setup({ endAt: Date.now() + HOUR });
    expect((await s.scan('001')).json).toMatchObject({ status: 'ok' });
    const all = await call<PassedSnapshot>(s.env, 'GET', '/api/checkin/passed', { cookie: s.staff.cookie });
    expect(all.json.items).toHaveLength(1);
    const res = await call<PassedSnapshot>(s.env, 'GET', `/api/checkin/passed?after=${Number.MAX_SAFE_INTEGER}`, { cookie: s.staff.cookie });
    expect(res.json).toMatchObject({ event: { endAt: s.before.endAt }, items: [] });
  });

  it('只改名稱時結束時間不變，不算延長', async () => {
    const s = await setup();
    expect((await s.put({ name: '春酒晚宴' })).status).toBe(200);
    expect(await s.detail()).toMatchObject({ name: '春酒晚宴', endAt: s.before.endAt });
    expect(await s.logs()).toMatchObject([{ action: 'event_update', target: '春酒晚宴（SPRING）' }]);
  });

  it('兩個人同時延長：後存的回 409，不會蓋掉先存的時間', async () => {
    const s = await setup();
    const first = Date.now() + HOUR;
    expect((await s.put({ endAt: first })).status).toBe(200);
    const second = await s.put({ endAt: Date.now() + 5 * HOUR });
    expect(second.status).toBe(409);
    expect(second.json.error.code).toBe('stale');
    expect((await s.detail()).endAt).toBe(first);
  });

  it('找不到活動、別人的活動回 404，報到人員回 403，沒登入回 401，結束時間都不變', async () => {
    const s = await setup();
    const other = await seedUser(s.env);
    const patch = { endAt: Date.now() + HOUR };
    expect((await s.put(patch, s.owner.cookie, 'no-such-event')).status).toBe(404);
    expect((await s.put(patch, other.cookie)).status).toBe(404);
    expect((await s.put(patch, s.staff.cookie)).status).toBe(403);
    expect((await s.put(patch, '')).status).toBe(401);
    expect(await s.detail()).toEqual(s.before);
  });

  it('結束期間停用的員工，延長後關卡人數不再算他', async () => {
    const s = await setup();
    const admin = await seedUser(s.env, { role: 'admin' });
    const [checkin] = s.ev.stationIds;
    for (const empNo of ['001', '002']) await seedScan(s.env, { eventId: s.ev.id, stationId: checkin!, empNo });
    await s.env.DB.prepare('UPDATE stations SET passed_count = 2 WHERE id = ?').bind(checkin!).run();
    expect((await call(s.env, 'PATCH', '/api/employees/002', { cookie: admin.cookie, body: { active: false } })).status).toBe(200);
    expect((await s.detail()).stations[0]!.passedCount).toBe(2);

    expect((await s.put({ endAt: Date.now() + HOUR })).status).toBe(200);
    expect((await s.detail()).stations[0]!.passedCount).toBe(1);
  });
});
