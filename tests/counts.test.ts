import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Bindings } from '../src/worker/env';
import { recalcStatements } from '../src/worker/counts';
import { makeEnv, seedEmployees, seedEvent, seedScan, seedUser } from './helpers/d1';

const counts = async (env: Bindings, eventId: string) =>
  (await env.DB.prepare('SELECT passed_count FROM stations WHERE event_id = ? ORDER BY sort_order').bind(eventId).raw()).flat();

async function setup() {
  const env = makeEnv();
  await seedEmployees(env, [
    { empNo: '001', plant: '台中廠' },
    { empNo: '002', plant: '台中廠' },
    { empNo: '003', plant: '高雄廠' },
    { empNo: '004', plant: '台中廠', active: false },
  ]);
  const owner = await seedUser(env);
  const ev = await seedEvent(env, { ownerId: owner.id, scope: { type: 'plants', plants: ['台中廠'] } });
  const [checkin, gift] = ev.stationIds;
  const scan = (stationId: string, empNo: string, o: { voided?: boolean; rehearsal?: boolean } = {}) =>
    seedScan(env, { eventId: ev.id, stationId, empNo, ...o });
  await scan(checkin, '001');
  await scan(checkin, '002', { voided: true });
  await scan(checkin, '003');
  await scan(checkin, '004');
  await scan(checkin, '002', { rehearsal: true });
  await scan(gift, '001');
  const other = await seedEvent(env, { ownerId: owner.id });
  await seedScan(env, { eventId: other.id, stationId: other.stationIds[0], empNo: '003' });
  await env.DB.prepare('UPDATE stations SET passed_count = 99').run();
  return { env, ev, other };
}

describe('recalcStatements', () => {
  it('計入每一筆未撤銷的正式紀錄，已停用或不在範圍內的人也算；只更新指定活動的關卡', async () => {
    const { env, ev, other } = await setup();
    await env.DB.batch(recalcStatements(env.DB, ev.id));
    expect(await counts(env, ev.id)).toEqual([3, 1]);
    expect(await counts(env, other.id)).toEqual([99, 99]);
  });
});

describe('0020_recount_passed.sql', () => {
  it('上線時把每場活動用舊規則算出來的人數校正成新規則', async () => {
    const { env, ev, other } = await setup();
    await env.DB.exec(readFileSync('migrations/0020_recount_passed.sql', 'utf8'));
    expect(await counts(env, ev.id)).toEqual([3, 1]);
    expect(await counts(env, other.id)).toEqual([1, 0]);
  });
});
