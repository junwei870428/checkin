import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventLogEntry } from '../src/shared/audit';
import type { EventDetail } from '../src/shared/event';
import type { EventListItem } from '../src/shared/events-admin';
import type { EventRoster } from '../src/shared/reports';
import { runRetention } from '../src/worker/retention';
import { call, makeEnv, seedEmployees, seedEvent, seedScan, seedStaff, seedUser } from './helpers/d1';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

async function setup(endAt = Date.now() - DAY) {
  const env = makeEnv();
  await seedEmployees(env, [{ empNo: '001' }]);
  const owner = await seedUser(env);
  const ev = await seedEvent(env, { ownerId: owner.id, name: '春酒', code: 'SPRING', startAt: endAt - 3 * HOUR, endAt });
  await seedScan(env, { eventId: ev.id, stationId: ev.stationIds[0]!, empNo: '001', scannedAt: endAt - HOUR });
  const extend = (cookie?: string, id = ev.id) => call<{ deleteAt: number }>(env, 'POST', `/api/events/${id}/extend-retention`, { cookie });
  const detail = () => call<EventDetail>(env, 'GET', `/api/events/${ev.id}`, { cookie: owner.cookie });
  const listed = async () => (await call<EventListItem[]>(env, 'GET', '/api/events', { cookie: owner.cookie })).json.find(e => e.id === ev.id)!;
  const logs = async () => (await call<EventLogEntry[]>(env, 'GET', `/api/events/${ev.id}/logs`, { cookie: owner.cookie })).json.filter(l => l.kind === 'op');
  return { env, owner, ev, endAt, extend, detail, listed, logs };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /api/events/:id/extend-retention', () => {
  it('活動頁與活動列表的刪除日期都改成結束後 30 天，並留下操作紀錄', async () => {
    const s = await setup();
    expect((await s.detail()).json).toMatchObject({ deleteAt: s.endAt + 10 * DAY, retentionExtended: false });

    const res = await s.extend(s.owner.cookie);

    expect(res.status).toBe(200);
    expect(res.json).toEqual({ deleteAt: s.endAt + 30 * DAY });
    expect((await s.detail()).json).toMatchObject({ deleteAt: s.endAt + 30 * DAY, retentionExtended: true });
    expect((await s.listed()).deleteAt).toBe(s.endAt + 30 * DAY);
    expect(await s.logs()).toMatchObject([{ action: 'event_extend_retention', target: '春酒（SPRING）' }]);
  });

  it('延長後滿 10 天的排程不會刪，報表還查得到人；滿 30 天才刪除', async () => {
    const s = await setup();
    await s.extend(s.owner.cookie);

    await runRetention(s.env, s.endAt + 10 * DAY);
    await runRetention(s.env, s.endAt + 30 * DAY - 1);
    const roster = await call<EventRoster>(s.env, 'GET', `/api/events/${s.ev.id}/roster`, { cookie: s.owner.cookie });
    expect(roster.json.people).toMatchObject([{ empNo: '001', passes: { [s.ev.stationIds[0]!]: { at: s.endAt - HOUR } } }]);

    await runRetention(s.env, s.endAt + 30 * DAY);
    expect((await s.detail()).status).toBe(404);
  });

  it('只能延長一次：第二次回 400，刪除日期不會再往後', async () => {
    const s = await setup();
    await s.extend(s.owner.cookie);
    expect((await s.extend(s.owner.cookie)).status).toBe(400);
    expect((await s.detail()).json.deleteAt).toBe(s.endAt + 30 * DAY);
    expect(await s.logs()).toHaveLength(1);
  });

  it('檢查之後、寫入之前被另一台裝置搶先延長時回 409，不會多記一筆操作紀錄', async () => {
    const s = await setup();
    const prepare = s.env.DB.prepare.bind(s.env.DB);
    let raced = false;
    s.env.DB.prepare = ((sql: string) => {
      if (!raced && sql.startsWith('UPDATE events SET retention_extended')) {
        raced = true;
        void prepare('UPDATE events SET retention_extended = 1 WHERE id = ?').bind(s.ev.id).run();
      }
      return prepare(sql);
    }) as typeof s.env.DB.prepare;
    const res = await s.extend(s.owner.cookie);
    s.env.DB.prepare = prepare;
    expect(raced).toBe(true);
    expect(res.status).toBe(409);
    expect((await s.detail()).json.deleteAt).toBe(s.endAt + 30 * DAY);
    expect(await s.logs()).toEqual([]);
  });

  it('剛結束就可以延長，結束前一毫秒還不行', async () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const live = await setup(now + 1);
    expect((await live.extend(live.owner.cookie)).status).toBe(400);
    expect((await live.detail()).json).toMatchObject({ deleteAt: live.endAt + 10 * DAY, retentionExtended: false });
    expect(await live.logs()).toEqual([]);

    const ended = await setup(now);
    expect((await ended.extend(ended.owner.cookie)).status).toBe(200);
  });

  it('刪除時間前一毫秒還可以延長；時間一到，就算排程還沒刪也不能延長', async () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const last = await setup(now - 10 * DAY + 1);
    expect((await last.extend(last.owner.cookie)).status).toBe(200);
    await runRetention(last.env, now + HOUR);
    expect((await last.detail()).status).toBe(200);

    const late = await setup(now - 10 * DAY);
    expect((await late.extend(late.owner.cookie)).status).toBe(400);
    expect((await late.detail()).json).toMatchObject({ deleteAt: now, retentionExtended: false });
    expect(await late.logs()).toEqual([]);
    await runRetention(late.env, now);
    expect((await late.detail()).status).toBe(404);
  });

  it('其他承辦人的活動與不存在的活動回 404，未登入回 401，報到人員回 403，都不會延長', async () => {
    const s = await setup(Date.now() - HOUR);
    const other = await seedUser(s.env);
    const staff = await seedStaff(s.env, { eventId: s.ev.id, account: 'SPRING-01' });
    expect((await s.extend(other.cookie)).status).toBe(404);
    expect((await s.extend(s.owner.cookie, 'no-such-event')).status).toBe(404);
    expect((await s.extend()).status).toBe(401);
    expect((await s.extend(staff.cookie)).status).toBe(403);
    expect((await s.detail()).json).toMatchObject({ deleteAt: s.endAt + 10 * DAY, retentionExtended: false });
    expect(await s.logs()).toEqual([]);
  });

  it('系統管理員可以延長別人的活動', async () => {
    const s = await setup();
    const admin = await seedUser(s.env, { role: 'admin' });
    expect((await s.extend(admin.cookie)).status).toBe(200);
    expect((await s.detail()).json.retentionExtended).toBe(true);
  });
});
