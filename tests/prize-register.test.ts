import { describe, expect, it } from 'vitest';
import type { ScanResponse } from '../src/shared/checkin';
import type { PrizeRow, RegisterWinnerResult } from '../src/shared/events-admin';
import type { EventRoster } from '../src/shared/reports';
import type { ApiErrorBody } from '../src/shared/types';
import { call, makeEnv, seedEmployees, seedEvent, seedUser } from './helpers/d1';

type Reply = RegisterWinnerResult & Partial<ApiErrorBody>;

/** 頭獎 1 名、三獎 2 名 */
async function setup(o: { scope?: { type: 'list' }; members?: string[] } = {}) {
  const env = makeEnv();
  const owner = await seedUser(env, { username: 'amy', name: '林承辦' });
  const ev = await seedEvent(env, {
    ownerId: owner.id, name: '春酒', code: 'SPRING', ...o,
    stations: [{ name: '春酒摸彩', kind: 'gift' }, { name: '廠商加碼', kind: 'gift' }, { name: '扭蛋', kind: 'gift' }],
  });
  await seedEmployees(env, [
    ...['A1', 'A2', 'A3', 'A4'].map(empNo => ({ empNo, name: `員工${empNo}`, dept: '資訊室', plant: '台中廠' })),
    { empNo: 'X1', name: '林停用', active: false },
  ]);
  const [main, extra, draw] = ev.stationIds as [string, string, string];
  await env.DB.prepare("UPDATE stations SET gift_mode = 'prize' WHERE event_id = ?").bind(ev.id).run();
  await env.DB.prepare('UPDATE stations SET prize_draw = 1 WHERE id = ?').bind(draw).run();
  const base = `/api/events/${ev.id}`;
  const put = (sid: string, names: string[]) => call(env, 'PUT', `${base}/stations/${sid}/prizes`, {
    cookie: owner.cookie, body: { prizes: names.map((name, i) => ({ no: i + 1, name, winner: null })) },
  });
  await put(main, ['頭獎', '三獎', '三獎']);
  await put(extra, ['加碼獎']);
  await put(draw, ['扭蛋獎']);
  const register = (name: unknown, code: unknown, sid = main) =>
    call<Reply>(env, 'POST', `${base}/stations/${sid}/winners`, { cookie: owner.cookie, body: { name, code } });
  const undo = (empNo: string, sid = main) => call<Partial<ApiErrorBody>>(env, 'DELETE', `${base}/stations/${sid}/winners/${empNo}`, { cookie: owner.cookie });
  const winners = async () =>
    (await call<PrizeRow[]>(env, 'GET', `${base}/stations/${main}/prizes`, { cookie: owner.cookie })).json.map(p => p.winner);
  const scan = (stationId: string, code: string, prizeNo?: number) =>
    call<ScanResponse>(env, 'POST', `${base}/checkin/scan`, { cookie: owner.cookie, body: { stationId, code, prizeNo } });
  const rev = () => env.DB.prepare('SELECT board_rev FROM events WHERE id = ?').bind(ev.id).first<number>('board_rev');
  return { env, ev, base, main, extra, draw, register, undo, winners, scan, rev };
}

describe('登記得獎人', () => {
  it('填進這個獎項的空位，額滿就擋下，名單不變', async () => {
    const { register, winners } = await setup();
    const first = await register('三獎', ' A1 ');
    expect(first.status).toBe(200);
    expect(first.json).toEqual({
      prize: { no: 2, name: '三獎' }, employee: { empNo: 'A1', name: '員工A1', dept: '資訊室', plant: '台中廠' }, already: false, assigned: 1, quota: 2,
    });
    expect((await register('三獎', 'A2')).json).toMatchObject({ prize: { no: 3 }, assigned: 2, quota: 2 });
    const full = await register('三獎', 'A3');
    expect(full.status).toBe(409);
    expect(full.json.error).toEqual({ code: 'prize_full', message: '「三獎」的 2 個名額已滿' });
    expect(await winners()).toEqual([null, 'A1', 'A2']);
  });

  it('同時搶最後一個名額，只有一個人成功', async () => {
    const { register, winners } = await setup();
    const res = await Promise.all(['A1', 'A2', 'A3'].map(code => register('頭獎', code)));
    expect(res.map(r => r.status).sort()).toEqual([200, 409, 409]);
    expect((await winners()).filter(Boolean)).toHaveLength(1);
  });

  it('重送同一個人算成功，不會再佔一個名額', async () => {
    const { register, winners } = await setup();
    await register('三獎', 'A1');
    const again = await register('三獎', 'A1');
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ already: true, prize: { no: 2 }, assigned: 1 });
    expect(await winners()).toEqual([null, 'A1', null]);
  });

  it('一人最多得一項：同關卡的其他獎項、其他關卡、現場抽領到的都算', async () => {
    const { register, scan, extra, draw } = await setup();
    await register('三獎', 'A1');
    const other = await register('頭獎', 'A1');
    expect(other.status).toBe(409);
    expect(other.json.error).toEqual({ code: 'already_won', message: '員工A1（A1）已經得到「春酒摸彩」第 2 項「三獎」，一人最多得一項' });
    expect((await register('加碼獎', 'A1', extra)).json.error!.code).toBe('already_won');
    expect((await scan(draw, 'A2', 1)).json.status).toBe('ok');
    expect((await register('三獎', 'A2')).json.error).toEqual({ code: 'already_won', message: '員工A2（A2）已經得到「扭蛋」第 1 項「扭蛋獎」，一人最多得一項' });
  });

  it('查無工號、已停用、不在名單、沒有這個獎項、不是指定得獎人的關卡都擋下', async () => {
    const { register, winners, draw } = await setup({ scope: { type: 'list' }, members: ['A1'] });
    for (const [name, code, status, err] of [
      ['三獎', 'ZZ', 404, 'not_found'], ['三獎', 'X1', 409, 'inactive'], ['三獎', 'A2', 409, 'out_of_scope'],
      ['五獎', 'A1', 404, 'prize_not_found'], ['', 'A1', 400, 'bad_request'], ['三獎', ' ', 400, 'bad_request'], ['三獎', 'A'.repeat(65), 400, 'bad_request'],
    ] as const) {
      const res = await register(name, code);
      expect([res.status, res.json.error!.code]).toEqual([status, err]);
    }
    expect((await register('扭蛋獎', 'A1', draw)).json.error!.message).toBe('「扭蛋」不是指定得獎人的獎項關卡，不能登記得獎人');
    expect((await register('三獎', 'A1', 'nope')).status).toBe(404);
    expect(await winners()).toEqual([null, null, null]);
  });

  it('別的承辦人不能登記或撤銷', async () => {
    const { env, base, main } = await setup();
    const bob = await seedUser(env, { username: 'bob' });
    expect((await call(env, 'POST', `${base}/stations/${main}/winners`, { cookie: bob.cookie, body: { name: '三獎', code: 'A1' } })).status).toBe(404);
    expect((await call(env, 'DELETE', `${base}/stations/${main}/winners/A1`, { cookie: bob.cookie })).status).toBe(404);
  });

  it('成功才更新看板並寫入操作紀錄', async () => {
    const { env, register, undo, rev } = await setup();
    const before = (await rev())!;
    await register('三獎', 'ZZ');
    expect(await rev()).toBe(before);
    await register('三獎', 'A1');
    expect(await rev()).toBe(before + 1);
    await undo('A1');
    expect(await rev()).toBe(before + 2);
    const { results } = await env.DB.prepare("SELECT action, target FROM audit_logs WHERE action LIKE 'prize_winner%' ORDER BY id").all();
    expect(results).toEqual([
      { action: 'prize_winner_add', target: expect.stringContaining('春酒摸彩：第 2 項「三獎」員工A1（A1）') },
      { action: 'prize_winner_remove', target: expect.stringContaining('春酒摸彩：第 2 項「三獎」員工A1（A1）') },
    ]);
  });
});

describe('撤銷得獎登記', () => {
  it('撤銷後空位可以再登記別人，本人也可以改登記其他獎項', async () => {
    const { register, undo, winners } = await setup();
    await register('三獎', 'A1');
    await register('三獎', 'A2');
    expect((await undo('A1')).status).toBe(200);
    expect((await register('三獎', 'A3')).json).toMatchObject({ prize: { no: 2 }, assigned: 2 });
    expect((await register('頭獎', 'A1')).status).toBe(200);
    expect(await winners()).toEqual(['A1', 'A3', 'A2']);
  });

  it('已領獎的不能撤銷；沒登記的回 404', async () => {
    const { register, undo, scan, main, winners } = await setup();
    await register('三獎', 'A1');
    await register('三獎', 'A2');
    // 同一個獎項的兩位得獎人各自領獎
    expect((await scan(main, 'A1')).json).toMatchObject({ status: 'ok', prize: { no: 2, name: '三獎' } });
    expect((await scan(main, 'A2')).json).toMatchObject({ status: 'ok', prize: { no: 3, name: '三獎' } });
    const res = await undo('A1');
    expect(res.status).toBe(409);
    expect(res.json.error).toEqual({ code: 'claimed', message: '員工A1（A1）已經領走第 2 項「三獎」，請先到「名單與報表」撤銷領獎紀錄' });
    expect((await undo('A4')).status).toBe(404);
    expect(await winners()).toEqual([null, 'A1', 'A2']);
  });

  it('當場發獎掃錯人：先撤銷領獎再撤銷登記，名額可以給別人並領獎', async () => {
    const { env, ev, base, register, undo, scan, main, winners } = await setup();
    const { cookie } = await seedUser(env, { username: 'root', role: 'admin' });
    await register('頭獎', 'A1');
    await scan(main, 'A1');
    const roster = (await call<EventRoster>(env, 'GET', `${base}/roster`, { cookie })).json;
    const pass = roster.people.find(p => p.empNo === 'A1')!.passes[main]!;
    expect(pass.prize).toBe(1);
    expect((await call(env, 'POST', `/api/events/${ev.id}/checkin/void`, { cookie, body: { scanId: pass.id } })).status).toBe(200);
    expect((await undo('A1')).status).toBe(200);
    expect((await register('頭獎', 'A2')).status).toBe(200);
    expect((await scan(main, 'A2')).json).toMatchObject({ status: 'ok', prize: { no: 1 } });
    expect(await winners()).toEqual(['A2', null, null]);
  });
});
