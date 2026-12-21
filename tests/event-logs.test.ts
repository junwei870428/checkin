import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { EventLogEntry } from '../src/shared/audit';
import { call, makeEnv, seedEmployees, seedEvent, seedStaff, seedUser } from './helpers/d1';

const WANG = { empNo: '001023', name: '王小明', dept: '資訊室', plant: '台中廠' };

async function setup() {
  const env = makeEnv();
  const admin = await seedUser(env, { username: 'boss', name: '管理員', role: 'admin' });
  const owner = await seedUser(env, { username: 'amy', name: '林承辦' });
  const ev = await seedEvent(env, { ownerId: owner.id, name: '尾牙', code: 'XMAS', stations: [{ name: '入場報到', kind: 'checkin' }, { name: '扭蛋', kind: 'gift' }] });
  await seedEmployees(env, [WANG]);
  const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01', holder: '陳小姐' });
  const [, gift] = ev.stationIds as [string, string];
  const logs = (cookie: string, id = ev.id) => call<EventLogEntry[]>(env, 'GET', `/api/events/${id}/logs`, { cookie });
  return { env, admin, owner, ev, staff, gift, logs };
}

describe('活動紀錄', () => {
  it('刷卡、撤銷與這場的後台操作依時間排在一起，新的在前；別場活動的操作不列', async () => {
    const { env, owner, ev, staff, gift, logs } = await setup();
    const d = (await call(env, 'GET', `/api/events/${ev.id}`, { cookie: owner.cookie })).json;
    await call(env, 'PUT', `/api/events/${ev.id}`, {
      cookie: owner.cookie,
      body: {
        name: d.name, startAt: d.startAt, endAt: d.endAt, scope: d.scope, version: d.version,
        stations: d.stations.map((s: { id: string; name: string }) => ({ id: s.id, name: s.name, requireCheckin: false, ...(s.id === gift ? { giftMode: 'draw' } : {}) })),
      },
    });
    const pz = await call(env, 'PUT', `/api/events/${ev.id}/stations/${gift}/prizes`, { cookie: owner.cookie, body: { prizes: [{ no: 1, name: '頭獎 iPad', winner: null }] } });
    expect(pz.status).toBe(200);
    const other = await seedEvent(env, { ownerId: owner.id, name: '春酒', code: 'SPRING' });
    await call(env, 'POST', `/api/events/${other.id}/board`, { cookie: owner.cookie });
    const won = await call(env, 'POST', '/api/checkin/scan', { cookie: staff.cookie, body: { stationId: gift, code: WANG.empNo, prizeNo: 1 } });
    expect(won.status).toBe(200);
    expect((await call(env, 'POST', `/api/events/${ev.id}/checkin/void`, { cookie: owner.cookie, body: { scanId: won.json.scan.id } })).status).toBe(200);

    const res = await logs(owner.cookie);
    expect(res.status).toBe(200);
    expect(res.json.map(x => x.kind)).toEqual(['void', 'scan', 'op', 'op']);
    const [voided, scan, op, update] = res.json;
    expect(update).toMatchObject({ action: 'event_update', target: '尾牙（XMAS）' });
    expect(scan).toMatchObject({
      actor: 'XMAS-01（陳小姐）', rehearsal: false, person: { empNo: WANG.empNo, name: WANG.name, dept: WANG.dept },
      station: '扭蛋', prize: { no: 1, name: '頭獎 iPad' }, manual: false, action: null,
    });
    expect(voided).toMatchObject({ actor: '林承辦（amy）', person: { empNo: WANG.empNo }, prize: { no: 1 }, voided: true });
    // 被撤銷的那筆刷卡也標示已撤銷，只看刷卡時不會誤以為還有效
    expect(scan!.voided).toBe(true);
    expect(op).toMatchObject({ actor: '林承辦（amy）', action: 'prize_update', person: null });
    expect(op!.target).toContain('尾牙（XMAS）／扭蛋');
    expect(res.json.every((x, i, a) => i === 0 || a[i - 1]!.at >= x.at)).toBe(true);
  });

  it('識別證登入記在這場活動', async () => {
    const env0 = await setup();
    const { env, owner, ev, logs } = env0;
    await seedEmployees(env, [{ empNo: '009001', name: '張工作', dept: '總務', plant: '台中廠' }]);
    await call(env, 'POST', `/api/events/${ev.id}/staff`, { cookie: owner.cookie, body: { holders: ['009001'] } });
    expect((await call(env, 'POST', '/api/auth/badge-login', { body: { empNo: '009001' } })).status).toBe(200);
    const ops = (await logs(owner.cookie)).json.filter(x => x.kind === 'op').map(x => x.action);
    expect(ops).toEqual(['badge_login', 'staff_create']);
  });

  it('承辦人只能看自己的活動，系統管理員都能看，報到帳號不能看', async () => {
    const { env, admin, staff, logs } = await setup();
    const stranger = await seedUser(env, { username: 'bob', name: '別人' });
    expect((await logs(stranger.cookie)).status).toBe(404);
    expect((await logs(admin.cookie)).status).toBe(200);
    expect((await logs(staff.cookie)).status).toBe(403);
    expect((await logs(admin.cookie, 'nope')).status).toBe(404);
  });

  it('升級前的舊操作紀錄用對象文字補上活動', async () => {
    const { env, owner, ev, staff, logs } = await setup();
    const old = (action: string, target: string) =>
      env.DB.prepare('INSERT INTO audit_logs (created_at, actor_id, action, target) VALUES (?, ?, ?, ?)').bind(1, owner.id, action, target).run();
    await old('event_update', '尾牙（XMAS）');
    await old('prize_update', '尾牙（XMAS）／扭蛋：3 項，已填得獎人 0 項');
    await old('staff_disable', 'XMAS-01');
    await old('staff_rename', 'XMAS-01：甲 → 乙');
    await old('user_update', '尾牙（XMAS）');
    await seedEvent(env, { ownerId: owner.id, name: '尾牙二', code: 'XMAS2' });
    await old('event_update', '尾牙二（XMAS2）');
    const sql = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../migrations/0016_audit_event.sql'), 'utf8');
    for (const stmt of sql.match(/UPDATE audit_logs[\s\S]*?;/g)!) await env.DB.prepare(stmt).run();
    void staff;
    expect((await logs(owner.cookie)).json.map(x => x.action)).toEqual(['staff_rename', 'staff_disable', 'prize_update', 'event_update']);
  });
});
