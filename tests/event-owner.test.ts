import { describe, expect, it } from 'vitest';
import type { EventListItem } from '../src/shared/events-admin';
import { call, makeEnv, seedEvent, seedUser } from './helpers/d1';

async function setup() {
  const env = makeEnv();
  const admin = await seedUser(env, { username: 'boss', name: '管理員', role: 'admin' });
  const amy = await seedUser(env, { username: 'amy', name: '林承辦' });
  const bob = await seedUser(env, { username: 'bob', name: '王承辦' });
  const now = Date.now();
  const ev = await seedEvent(env, { ownerId: amy.id, name: '春酒', code: 'SPRING', startAt: now + 7200_000, endAt: now + 10_800_000 });
  const list = async (cookie: string) =>
    (await call<EventListItem[]>(env, 'GET', '/api/events', { cookie })).json.map(e => [e.code, e.ownerName]);
  return { env, admin, amy, bob, ev, list };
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
