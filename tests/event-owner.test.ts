import { describe, expect, it } from 'vitest';
import type { AuditLog, EventLogEntry } from '../src/shared/audit';
import type { EventDetail } from '../src/shared/event';
import type { EventListItem } from '../src/shared/events-admin';
import { call, makeEnv, seedEvent, seedStaff, seedUser } from './helpers/d1';

async function setup() {
  const env = makeEnv();
  const admin = await seedUser(env, { username: 'boss', name: '管理員', role: 'admin' });
  const amy = await seedUser(env, { username: 'amy', name: '林承辦' });
  const bob = await seedUser(env, { username: 'bob', name: '王承辦' });
  const now = Date.now();
  const ev = await seedEvent(env, { ownerId: amy.id, name: '春酒', code: 'SPRING', startAt: now + 7200_000, endAt: now + 10_800_000 });
  const list = async (cookie: string) =>
    (await call<EventListItem[]>(env, 'GET', '/api/events', { cookie })).json.map(e => [e.code, e.ownerName]);
  const transfer = (cookie: string | undefined, body: unknown, id = ev.id) => call(env, 'PUT', `/api/events/${id}/owner`, { cookie, body });
  const audits = async () => (await call<AuditLog[]>(env, 'GET', '/api/audit-logs', { cookie: admin.cookie })).json.map(l => [l.actor, l.action, l.target]);
  return { env, admin, amy, bob, ev, list, transfer, audits };
}

describe('活動列表的承辦人名稱', () => {
  it('系統管理員看到每場活動各自的承辦人，承辦人看到自己的名稱；改名後跟著變', async () => {
    const { env, admin, amy, bob, list } = await setup();
    await seedEvent(env, { ownerId: bob.id, name: '尾牙', code: 'XMAS' });
    expect(await list(admin.cookie)).toEqual([['SPRING', '林承辦'], ['XMAS', '王承辦']]);
    expect(await list(amy.cookie)).toEqual([['SPRING', '林承辦']]);
    await call(env, 'PATCH', `/api/users/${bob.id}`, { cookie: admin.cookie, body: { name: '王小華', username: 'bob' } });
    expect(await list(admin.cookie)).toEqual([['SPRING', '林承辦'], ['XMAS', '王小華']]);
  });
});

describe('PUT /api/events/:id/owner', () => {
  it('更換後原承辦人看不到也改不了這場活動，新承辦人接手，系統管理員仍然看得到', async () => {
    const { env, admin, amy, bob, ev, list, transfer } = await setup();
    const staff = await seedStaff(env, { eventId: ev.id, account: 'SPRING-01' });
    const statuses = async (cookie: string) => [
      (await call(env, 'GET', `/api/events/${ev.id}`, { cookie })).status,
      (await call(env, 'GET', `/api/events/${ev.id}/logs`, { cookie })).status,
      (await call(env, 'POST', `/api/events/${ev.id}/rehearsal`, { cookie, body: { on: true } })).status,
      (await call(env, 'PATCH', `/api/staff/${staff.id}`, { cookie, body: { action: 'unlock' } })).status,
    ];
    expect(await statuses(amy.cookie)).toEqual([200, 200, 200, 200]);
    expect(await statuses(bob.cookie)).toEqual([404, 404, 404, 404]);

    expect((await transfer(admin.cookie, { ownerId: bob.id })).status).toBe(200);

    expect(await statuses(amy.cookie)).toEqual([404, 404, 404, 404]);
    expect(await statuses(bob.cookie)).toEqual([200, 200, 200, 200]);
    expect(await list(amy.cookie)).toEqual([]);
    expect(await list(bob.cookie)).toEqual([['SPRING', '王承辦']]);
    expect(await list(admin.cookie)).toEqual([['SPRING', '王承辦']]);
    // 已發出去的報到帳號不受影響
    expect((await call(env, 'GET', '/api/me', { cookie: staff.cookie })).status).toBe(200);
  });

  it('操作紀錄寫出原承辦人與新承辦人，新承辦人在活動的紀錄分頁也看得到', async () => {
    const { env, admin, bob, ev, transfer, audits } = await setup();
    await transfer(admin.cookie, { ownerId: bob.id });
    const target = '春酒（SPRING）：林承辦（amy） → 王承辦（bob）';
    expect(await audits()).toEqual([['管理員（boss）', 'event_owner_change', target]]);
    const logs = (await call<EventLogEntry[]>(env, 'GET', `/api/events/${ev.id}/logs`, { cookie: bob.cookie })).json;
    expect(logs).toMatchObject([{ kind: 'op', actor: '管理員（boss）', action: 'event_owner_change', target }]);
  });

  it('原承辦人的帳號已停用時也能更換；新承辦人可以是系統管理員', async () => {
    const { env, admin, amy, bob, list, transfer } = await setup();
    await call(env, 'PATCH', `/api/users/${amy.id}`, { cookie: admin.cookie, body: { disabled: true } });
    expect((await transfer(admin.cookie, { ownerId: admin.id })).status).toBe(200);
    expect(await list(admin.cookie)).toEqual([['SPRING', '管理員']]);
    expect((await transfer(admin.cookie, { ownerId: bob.id })).status).toBe(200);
    expect(await list(bob.cookie)).toEqual([['SPRING', '王承辦']]);
  });

  it('更換承辦人不會讓還沒儲存的活動設定存不回去', async () => {
    const { env, admin, bob, ev, transfer } = await setup();
    const d = (await call<EventDetail>(env, 'GET', `/api/events/${ev.id}`, { cookie: admin.cookie })).json;
    await transfer(admin.cookie, { ownerId: bob.id });
    const body = { name: '2027 春酒', startAt: d.startAt, endAt: d.endAt, scope: d.scope, stations: d.stations.map(s => ({ id: s.id, name: s.name, requireCheckin: s.requireCheckin })), version: d.version };
    expect((await call(env, 'PUT', `/api/events/${ev.id}`, { cookie: admin.cookie, body })).status).toBe(200);
    expect((await call<EventDetail>(env, 'GET', `/api/events/${ev.id}`, { cookie: bob.cookie })).json).toMatchObject({ name: '2027 春酒', ownerName: '王承辦' });
  });

  it('承辦人不能更換，連自己的活動也不行；報到人員回 403，未登入回 401', async () => {
    const { env, admin, amy, bob, ev, list, transfer, audits } = await setup();
    const staff = await seedStaff(env, { eventId: ev.id, account: 'SPRING-01' });
    expect((await transfer(amy.cookie, { ownerId: bob.id })).status).toBe(403);
    expect((await transfer(bob.cookie, { ownerId: bob.id })).status).toBe(403);
    expect((await transfer(staff.cookie, { ownerId: bob.id })).status).toBe(403);
    expect((await transfer(undefined, { ownerId: bob.id })).status).toBe(401);
    expect(await list(admin.cookie)).toEqual([['SPRING', '林承辦']]);
    expect(await audits()).toEqual([]);
  });

  it('沒選人、選到停用的帳號或原本的承辦人回 400，找不到帳號或活動回 404，都不更換也不留紀錄', async () => {
    const { env, admin, amy, bob, list, transfer, audits } = await setup();
    const off = await seedUser(env, { username: 'old', name: '離職承辦', disabled: true });
    for (const body of [{}, { ownerId: '' }, { ownerId: 1 }, { ownerId: off.id }, { ownerId: amy.id }]) {
      expect((await transfer(admin.cookie, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await transfer(admin.cookie, { ownerId: 'nope' })).status).toBe(404);
    expect((await transfer(admin.cookie, { ownerId: bob.id }, 'nope')).status).toBe(404);
    expect(await list(admin.cookie)).toEqual([['SPRING', '林承辦']]);
    expect(await audits()).toEqual([]);
  });

  it('兩位管理員同時更換時，後到的回 409，不更換也不留紀錄', async () => {
    const { env, admin, bob, ev, list, transfer, audits } = await setup();
    const carol = await seedUser(env, { username: 'carol', name: '陳承辦' });
    const prepare = env.DB.prepare.bind(env.DB);
    let raced = false;
    env.DB.prepare = ((sql: string) => {
      if (!raced && sql.startsWith('UPDATE events SET owner_id')) {
        raced = true;
        void prepare('UPDATE events SET owner_id = ? WHERE id = ?').bind(carol.id, ev.id).run();
      }
      return prepare(sql);
    }) as typeof env.DB.prepare;
    const late = await transfer(admin.cookie, { ownerId: bob.id });
    expect(raced).toBe(true);
    expect(late.status).toBe(409);
    expect(late.json.error.code).toBe('stale');
    expect(await list(admin.cookie)).toEqual([['SPRING', '陳承辦']]);
    expect(await audits()).toEqual([]);
  });
});
