import { describe, expect, it } from 'vitest';
import type { Scope } from '../src/shared/event';
import { adhocOnlySql, expectedSql, matchesScope, parseScope, scopeSql, serializeScope } from '../src/worker/scope';
import { makeEnv, seedEmployees, seedEvent, seedScan, seedUser } from './helpers/d1';

describe('parseScope / serializeScope', () => {
  const scopes: Scope[] = [
    { type: 'all' },
    { type: 'list' },
    { type: 'plants', plants: ['台中廠', '高雄廠'] },
    { type: 'depts', depts: [['台中廠', '資訊室'], ['高雄廠', '資訊室']] },
  ];

  it.each(scopes)('序列化後可原樣解析回來：$type', scope => {
    const { scope_type, scope_values } = serializeScope(scope);
    expect(parseScope(scope_type, scope_values)).toEqual(scope);
  });

  it('不合格的資料丟出錯誤', () => {
    expect(() => parseScope('company', '[]')).toThrow();
    expect(() => parseScope('plants', '{"a":1}')).toThrow();
    expect(() => parseScope('plants', '[1]')).toThrow();
    expect(() => parseScope('plants', 'not json')).toThrow();
    expect(() => parseScope('depts', '["資訊室"]')).toThrow();
    expect(() => parseScope('depts', '[["台中廠"]]')).toThrow();
  });
});

describe('matchesScope', () => {
  const emp = { plant: '台中廠', dept: '資訊室', active: 1 };

  it('停用的員工不在任何範圍內，臨時加入的也一樣', () => {
    expect(matchesScope({ type: 'all' }, { ...emp, active: 0 }, true, false)).toBe(false);
    expect(matchesScope({ type: 'list' }, { ...emp, active: 0 }, true, false)).toBe(false);
    expect(matchesScope({ type: 'plants', plants: ['高雄廠'] }, { ...emp, active: 0 }, false, true)).toBe(false);
  });

  it('指定部門要廠別與部門都相符，不同廠的同名部門不算', () => {
    expect(matchesScope({ type: 'depts', depts: [['台中廠', '資訊室']] }, emp, false, false)).toBe(true);
    expect(matchesScope({ type: 'depts', depts: [['高雄廠', '資訊室']] }, emp, false, false)).toBe(false);
  });

  it('指定廠別與名單', () => {
    expect(matchesScope({ type: 'plants', plants: ['台中廠'] }, emp, false, false)).toBe(true);
    expect(matchesScope({ type: 'plants', plants: ['高雄廠'] }, emp, false, false)).toBe(false);
    expect(matchesScope({ type: 'list' }, emp, true, false)).toBe(true);
    expect(matchesScope({ type: 'list' }, emp, false, false)).toBe(false);
  });

  it('不符合規則的人臨時加入後算在範圍內', () => {
    expect(matchesScope({ type: 'plants', plants: ['高雄廠'] }, emp, false, true)).toBe(true);
    expect(matchesScope({ type: 'depts', depts: [['高雄廠', '資訊室']] }, emp, false, true)).toBe(true);
    expect(matchesScope({ type: 'list' }, emp, false, true)).toBe(true);
  });

  it('匯入的名單只在名單範圍生效，換成指定廠別或部門後不算', () => {
    expect(matchesScope({ type: 'plants', plants: ['高雄廠'] }, emp, true, false)).toBe(false);
    expect(matchesScope({ type: 'depts', depts: [['高雄廠', '資訊室']] }, emp, true, false)).toBe(false);
  });
});

describe('scopeSql', () => {
  const employees = [
    { empNo: '001', plant: '台中廠', dept: '資訊室' },
    { empNo: '002', plant: '台中廠', dept: '人資室' },
    { empNo: '003', plant: '高雄廠', dept: '資訊室' },
    { empNo: '004', plant: '台中廠', dept: '資訊室', active: false },
    { empNo: '005', plant: '台北廠', dept: '業務部' },
    { empNo: '006', plant: '台北廠', dept: '業務部', active: false },
  ];
  const members = ['001', '004', '999'];
  const adhoc = ['002', '005', '006', '888'];
  const cases: Array<[Scope, string[], string[], string[]]> = [
    [{ type: 'all' }, ['001', '002', '003', '005'], ['001', '002', '003', '005'], []],
    [{ type: 'plants', plants: ['台中廠'] }, ['001', '002'], ['001', '002', '005'], ['005']],
    [{ type: 'plants', plants: [] }, [], ['002', '005'], ['002', '005']],
    [{ type: 'depts', depts: [['高雄廠', '資訊室'], ['台中廠', '人資室']] }, ['002', '003'], ['002', '003', '005'], ['005']],
    [{ type: 'list' }, ['001'], ['001', '002', '005'], ['002', '005']],
  ];

  async function inScope(scope: Scope, seed: { members?: string[]; adhoc?: string[] }) {
    const env = makeEnv();
    await seedEmployees(env, employees);
    const owner = await seedUser(env);
    const ev = await seedEvent(env, { ownerId: owner.id, scope, ...seed });
    const s = scopeSql(scope, ev.id);
    const a = adhocOnlySql(scope, ev.id);
    const rows = await env.DB.prepare(`SELECT emp_no FROM employees e WHERE ${s.sql} ORDER BY emp_no`).bind(...s.binds).raw();
    const marked = await env.DB.prepare(`SELECT emp_no FROM employees e WHERE ${s.sql} AND ${a.sql} ORDER BY emp_no`).bind(...s.binds, ...a.binds).raw();
    return { rows: rows.flat(), marked: marked.flat() };
  }

  const pure = (scope: Scope, seed: { members?: string[]; adhoc?: string[] }) =>
    employees
      .filter(e => matchesScope(scope, { ...e, active: e.active === false ? 0 : 1 }, !!seed.members?.includes(e.empNo), !!seed.adhoc?.includes(e.empNo)))
      .map(e => e.empNo);

  it.each(cases)('篩出範圍內的在職員工，且與 matchesScope 一致：%j', async (scope, expected) => {
    expect((await inScope(scope, { members })).rows).toEqual(expected);
    expect(pure(scope, { members })).toEqual(expected);
  });

  it.each(cases)('臨時加入的在職員工也算在範圍內，且與 matchesScope 一致：%j', async (scope, _, expected, onlyAdhoc) => {
    const got = await inScope(scope, { members, adhoc });
    expect(got.rows).toEqual(expected);
    expect(got.marked).toEqual(onlyAdhoc);
    expect(pure(scope, { members, adhoc })).toEqual(expected);
  });

  it.each(cases)('應到的人是範圍內的在職員工，加上這場活動有未撤銷正式紀錄的人：%j', async (scope, _, inList) => {
    const env = makeEnv();
    await seedEmployees(env, [...employees, { empNo: '007', active: false }, { empNo: '008', active: false }, { empNo: '009', active: false }]);
    const owner = await seedUser(env);
    const ev = await seedEvent(env, { ownerId: owner.id, scope, members, adhoc });
    const other = await seedEvent(env, { ownerId: owner.id });
    const [checkin, gift] = ev.stationIds;
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '003' });
    await seedScan(env, { eventId: ev.id, stationId: gift, empNo: '003' });
    await seedScan(env, { eventId: ev.id, stationId: gift, empNo: '004' });
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '007', voided: true });
    await seedScan(env, { eventId: ev.id, stationId: checkin, empNo: '008', rehearsal: true });
    await seedScan(env, { eventId: other.id, stationId: other.stationIds[0], empNo: '009' });
    const s = expectedSql(scope, ev.id);
    const rows = await env.DB.prepare(`SELECT emp_no FROM employees e WHERE ${s.sql} ORDER BY emp_no`).bind(...s.binds).raw();
    expect(rows.flat()).toEqual([...new Set([...inList, '003', '004'])].sort());
  });

  it('臨時加入的人只算在自己的活動', async () => {
    const env = makeEnv();
    await seedEmployees(env, employees);
    const owner = await seedUser(env);
    const scope: Scope = { type: 'plants', plants: ['台中廠'] };
    await seedEvent(env, { ownerId: owner.id, scope, adhoc: ['005'] });
    const other = await seedEvent(env, { ownerId: owner.id, scope });
    const s = scopeSql(scope, other.id);
    const rows = await env.DB.prepare(`SELECT emp_no FROM employees e WHERE ${s.sql} ORDER BY emp_no`).bind(...s.binds).raw();
    expect(rows.flat()).toEqual(['001', '002']);
  });
});
