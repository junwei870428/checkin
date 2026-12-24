import { Hono, type MiddlewareHandler } from 'hono';
import { GIFT_ONLINE_ONLY, type CheckinContext, type CheckinPerson, type Device, type PassedSnapshot, type PrizeRef, type ScanResponse, type VoidResponse } from '../../shared/checkin';
import { eventPhase, type GiftMode, type StationKind } from '../../shared/event';
import { EVENT_COLUMNS, loadEventFor, toEventRecord, type EventRow } from '../access';
import { requireAuth } from '../auth';
import { notifyBoard } from '../boardHub';
import { boardRevStmt, recalcStatements } from '../counts';
import { newId } from '../crypto';
import { apiError, type AppEnv } from '../env';
import { decideScan, giftModeSql, isPrizeStation, quotaOf, type ScanDecision } from '../scan';
import { PRIZE_NO_MAX } from '../../shared/events-admin';
import { expectedSql, scopeSql } from '../scope';

const MAX_CODE = 64;
const CLIENT_ID = /^[A-Za-z0-9-]{8,64}$/;
const MAX_AHEAD_MS = 60_000;
const MAX_BEHIND_MS = 86_400_000;
const BAD_TIME = '掃描時間不正確，請確認裝置的日期與時間';
const BAD_PRIZE_NO = `獎項編號要是 1 到 ${PRIZE_NO_MAX} 的整數`;
const isPrizeNo = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= PRIZE_NO_MAX;
const SEEN_EVERY_MS = 60_000;

const first = <T>(r: D1Result) => r.results[0] as T | undefined;

/** 查一筆掃描紀錄與它領到的獎項名稱 */
const SCAN_PRIZE_COLUMNS = `s.scanned_at, s.rehearsal, s.by_account, s.by_holder, s.prize_no, p.name AS prize_name
  FROM scans s LEFT JOIN prizes p ON p.station_id = s.station_id AND p.no = s.prize_no`;
interface ScanPrizeRow { scanned_at: number; rehearsal: number; by_account: string; by_holder: string; prize_no: number | null; prize_name: string | null }
const prizeOf = (r: ScanPrizeRow): PrizeRef | null => (r.prize_no === null ? null : { no: r.prize_no, name: r.prize_name ?? '' });

const staffScanner: MiddlewareHandler<AppEnv> = async (c, next) => {
  const a = c.get('auth');
  if (a.t !== 's') return apiError(c, 403, 'forbidden', '沒有權限');
  c.set('scanner', { eventId: a.eventId, account: a.account, holder: a.holder, userId: null, allowEnded: false });
  await next();
};

const userScanner: MiddlewareHandler<AppEnv, '/events/:id/checkin/*'> = async (c, next) => {
  const a = c.get('auth');
  if (a.t !== 'u') return apiError(c, 403, 'forbidden', '沒有權限');
  const r = await loadEventFor(c, c.req.param('id'));
  if (!r.ok) return r.response;
  c.set('scanner', { eventId: r.event.id, account: a.name, holder: '', userId: a.id, allowEnded: true });
  await next();
};

const eventStmt = (db: D1Database, eventId: string) => db.prepare(`SELECT ${EVENT_COLUMNS} FROM events WHERE id = ?`).bind(eventId);

function countStmt(db: D1Database, stationId: string, rehearsal: boolean) {
  return rehearsal
    ? db.prepare('SELECT COUNT(*) AS n FROM scans WHERE station_id = ? AND rehearsal = 1 AND voided_at IS NULL').bind(stationId)
    : db.prepare('SELECT passed_count AS n FROM stations WHERE id = ?').bind(stationId);
}

const claimedStmt = (db: D1Database, stationId: string, prizeNo: number) =>
  db.prepare('SELECT rehearsal FROM scans WHERE station_id = ? AND prize_no = ? AND voided_at IS NULL').bind(stationId, prizeNo);

interface ScanInput {
  stationId: string;
  code: string;
  manual: boolean;
  device: Device;
  clientId: string | null;
  scannedAt: number | null;
  prizeNo: number | null;
}

function parseScan(b: unknown, userAgent: string | undefined, now: number): { ok: true; value: ScanInput } | { ok: false; message: string } {
  if (typeof b !== 'object' || b === null) return { ok: false, message: '掃描資料格式錯誤' };
  const { stationId, code, manual = false, device, clientId, scannedAt, prizeNo } = b as Record<string, unknown>;
  if (typeof stationId !== 'string' || !stationId) return { ok: false, message: '請選擇關卡' };
  const empNo = typeof code === 'string' ? code.trim() : '';
  if (!empNo) return { ok: false, message: '沒有讀到工號' };
  if (empNo.length > MAX_CODE) return { ok: false, message: `掃描內容超過 ${MAX_CODE} 個字元，不是識別證的 QR code` };
  if (typeof manual !== 'boolean') return { ok: false, message: '掃描資料格式錯誤' };
  if (device !== undefined && device !== 'mobile' && device !== 'desktop') return { ok: false, message: '掃描資料格式錯誤' };
  if (clientId !== undefined && (typeof clientId !== 'string' || !CLIENT_ID.test(clientId))) return { ok: false, message: '掃描資料格式錯誤' };
  if (scannedAt !== undefined && (typeof scannedAt !== 'number' || !Number.isFinite(scannedAt) || scannedAt > now + MAX_AHEAD_MS)) {
    return { ok: false, message: BAD_TIME };
  }
  if (prizeNo !== undefined && !isPrizeNo(prizeNo)) return { ok: false, message: BAD_PRIZE_NO };
  const fromUA: Device = /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent ?? '') ? 'mobile' : 'desktop';
  return {
    ok: true,
    value: { stationId, code: empNo, manual, device: device ?? fromUA, clientId: clientId ?? null, scannedAt: scannedAt === undefined ? null : Math.min(scannedAt, now), prizeNo: prizeNo ?? null },
  };
}

function toResponse(d: Exclude<ScanDecision, { kind: 'insert' }>, passedCount: number): ScanResponse {
  const base = { rehearsal: d.rehearsal, passedCount, scan: null, prize: null };
  if (d.kind === 'dup') return { ...base, status: 'dup', reason: null, employee: d.employee, previous: d.previous, prize: d.prize };
  return 'employee' in d
    ? { ...base, status: 'error', reason: d.reason, employee: d.employee, previous: null, prize: d.prize ?? null }
    : { ...base, status: 'error', reason: d.reason, employee: null, previous: null };
}

/**
 * 記下報到帳號最後連線的時間、關卡與沒上傳的筆數，每個帳號最多每分鐘寫一次。
 * 沒上傳的筆數變少時不用等：補送完常會馬上關掉手機，晚一步後台就會一直顯示還有紀錄沒上傳。
 */
const seenStmt = (db: D1Database, staffId: string, stationId: string, pending: number, now: number) =>
  db.prepare(
    `UPDATE staff_accounts SET last_seen_at = ?, last_seen_station_id = ?, last_seen_pending = ?
      WHERE id = ? AND (last_seen_station_id IS NULL OR last_seen_at <= ? OR last_seen_pending > ?)`,
  ).bind(now, stationId, pending, staffId, now - SEEN_EVERY_MS, pending);

const scanRoutes = new Hono<AppEnv>()
  .get('/context', async c => {
    const a = c.get('scanner');
    const db = c.env.DB;
    const [evRes, stRes] = await db.batch([
      eventStmt(db, a.eventId),
      db.prepare(
        `SELECT s.id, s.name, s.kind, s.require_checkin, s.passed_count, ${giftModeSql('s')} AS gift_mode, s.gift_quantity,
                (SELECT COUNT(*) FROM prizes p WHERE p.station_id = s.id) AS prize_count
           FROM stations s WHERE s.event_id = ? ORDER BY s.sort_order, s.rowid`,
      ).bind(a.eventId),
    ]);
    const ev = toEventRecord(first<EventRow>(evRes)!);
    const phase = eventPhase(ev, Date.now());
    const s = expectedSql(ev.scope, ev.id);
    const [totalRes, rehearsalRes] = await db.batch([
      db.prepare(`SELECT COUNT(*) AS n FROM employees e WHERE ${s.sql}`).bind(...s.binds),
      ...(phase === 'rehearsal'
        ? [db.prepare('SELECT station_id, COUNT(*) AS n FROM scans WHERE event_id = ? AND rehearsal = 1 AND voided_at IS NULL GROUP BY station_id').bind(ev.id)]
        : []),
    ]);
    const rehearsalCounts = new Map((rehearsalRes?.results as Array<{ station_id: string; n: number }> | undefined)?.map(r => [r.station_id, r.n]));
    const stations = stRes.results as Array<{
      id: string; name: string; kind: StationKind; require_checkin: number; passed_count: number;
      gift_mode: GiftMode; gift_quantity: number | null; prize_count: number;
    }>;
    const body: CheckinContext = {
      event: { id: ev.id, name: ev.name, startAt: ev.startAt, endAt: ev.endAt, rehearsal: ev.rehearsal },
      phase,
      stations: stations.map(x => ({
        id: x.id,
        name: x.name,
        kind: x.kind,
        requireCheckin: x.require_checkin === 1,
        giftMode: x.gift_mode,
        giftQuantity: x.gift_quantity,
        prizeCount: x.prize_count,
        passedCount: phase === 'rehearsal' ? rehearsalCounts.get(x.id) ?? 0 : x.passed_count,
      })),
      scopeTotal: first<{ n: number }>(totalRes)!.n,
    };
    return c.json(body);
  })
  .get('/people', async c => {
    const a = c.get('scanner');
    const db = c.env.DB;
    const ev = toEventRecord((await eventStmt(db, a.eventId).first<EventRow>())!);
    const s = scopeSql(ev.scope, ev.id);
    const { results } = await db.prepare(
      `SELECT e.emp_no AS empNo, e.name, e.dept, e.plant FROM employees e WHERE ${s.sql} ORDER BY e.plant, e.dept, e.emp_no`,
    ).bind(...s.binds).all<CheckinPerson>();
    return c.json(results);
  })
  .get('/passed', async c => {
    const a = c.get('scanner');
    const db = c.env.DB;
    const after = Math.max(0, Math.floor(Number(c.req.query('after') ?? 0)) || 0);
    const [evRes, stRes, empRes] = await db.batch([
      eventStmt(db, a.eventId),
      db.prepare('SELECT id FROM stations WHERE event_id = ?').bind(a.eventId),
      db.prepare('SELECT MAX(updated_at) AS at FROM employees'),
    ]);
    const ev = toEventRecord(first<EventRow>(evRes)!);
    const now = Date.now();
    const rehearsal = eventPhase(ev, now) === 'rehearsal' ? 1 : 0;
    const stations = (stRes.results as Array<{ id: string }>).map(s => s.id);
    const auth = c.get('auth');
    const station = stations.find(id => id === c.req.query('station'));
    const pending = c.req.query('pending') ?? '';
    if (auth.t === 's' && station && /^\d{1,6}$/.test(pending)) {
      // 回報寫不進去（例如當天的寫入額度用完）時，報到端照樣要拿得到離線資料
      c.executionCtx.waitUntil(seenStmt(db, auth.id, station, Number(pending), now).run().catch(e => console.error('staff seen', e)));
    }
    const res = stations.length
      ? await db.batch(stations.map(id =>
        db.prepare(
          `SELECT rowid AS r, station_id AS s, emp_no AS e FROM scans
            WHERE event_id = ? AND station_id = ? AND rehearsal = ? AND rowid > ? AND voided_at IS NULL`,
        ).bind(a.eventId, id, rehearsal, after)))
      : [];
    const rows = res.flatMap(x => x.results as Array<{ r: number; s: string; e: string }>);
    const body: PassedSnapshot = {
      cursor: rows.reduce((m, x) => Math.max(m, x.r), after),
      rehearsal: rehearsal === 1,
      event: { startAt: ev.startAt, endAt: ev.endAt, rehearsal: ev.rehearsal },
      serverNow: now,
      roster: `${ev.version}.${first<{ at: number | null }>(empRes)!.at ?? 0}`,
      items: rows.map(x => [x.s, x.e]),
    };
    return c.json(body);
  })
  // 現場抽：輸入扭蛋編號後先查是什麼獎項、發出去了沒，給報到人員核對。只查不寫，登記時 /scan 會再檢查一次
  .get('/stations/:sid/prizes/:no', async c => {
    const a = c.get('scanner');
    const sid = c.req.param('sid');
    const no = Number(c.req.param('no'));
    if (!isPrizeNo(no)) return apiError(c, 400, 'bad_request', BAD_PRIZE_NO);
    const db = c.env.DB;
    const [evRes, stRes, prizeRes, claimedRes] = await db.batch([
      eventStmt(db, a.eventId),
      db.prepare(`SELECT 1 FROM stations s WHERE s.id = ? AND s.event_id = ? AND ${giftModeSql('s')} = 'draw'`).bind(sid, a.eventId),
      db.prepare('SELECT no, name FROM prizes WHERE station_id = ? AND no = ?').bind(sid, no),
      claimedStmt(db, sid, no),
    ]);
    if (!stRes.results.length) return apiError(c, 404, 'not_found', '找不到這個關卡');
    const prize = first<PrizeRef>(prizeRes);
    if (!prize) return apiError(c, 404, 'no_such_prize', `沒有第 ${no} 項，請確認扭蛋編號`);
    const rehearsal = eventPhase(toEventRecord(first<EventRow>(evRes)!), Date.now()) === 'rehearsal' ? 1 : 0;
    if ((claimedRes.results as Array<{ rehearsal: number }>).some(x => x.rehearsal === rehearsal)) {
      return apiError(c, 409, 'prize_taken', `第 ${no} 項「${prize.name}」已經發出，請確認扭蛋編號；之前輸錯的紀錄請撤銷後重刷`);
    }
    return c.json(prize);
  })
  .post('/scan', async c => {
    const a = c.get('scanner');
    const now = Date.now();
    const p = parseScan(await c.req.json().catch(() => null), c.req.header('user-agent'), now);
    if (!p.ok) return apiError(c, 400, 'bad_request', p.message);
    const { stationId, code, manual, device, clientId, prizeNo } = p.value;
    const at = p.value.scannedAt ?? now;
    const db = c.env.DB;

    const [evRes, stRes, empRes, memRes, adhocRes, scansRes, mineRes, prizeRes, drawRes, claimedRes, presetRes] = await db.batch([
      eventStmt(db, a.eventId),
      db.prepare(`SELECT s.kind, s.require_checkin, s.passed_count, ${giftModeSql('s')} AS gift_mode, s.gift_quantity FROM stations s WHERE s.id = ? AND s.event_id = ?`)
        .bind(stationId, a.eventId),
      db.prepare('SELECT emp_no, name, dept, plant, active FROM employees WHERE emp_no = ?').bind(code),
      db.prepare('SELECT 1 FROM event_members WHERE event_id = ? AND emp_no = ?').bind(a.eventId, code),
      db.prepare('SELECT 1 FROM event_adhoc_members WHERE event_id = ? AND emp_no = ?').bind(a.eventId, code),
      db.prepare(
        `SELECT s.station_id, st.kind, s.rehearsal, s.scanned_at, s.by_account, s.by_holder, s.prize_no
           FROM stations st JOIN scans s ON s.station_id = st.id
          WHERE st.event_id = ? AND s.emp_no = ? AND s.voided_at IS NULL`,
      ).bind(a.eventId, code),
      db.prepare(`SELECT ${SCAN_PRIZE_COLUMNS} WHERE s.id = ? AND s.event_id = ? AND s.station_id = ?`).bind(clientId ?? '', a.eventId, stationId),
      db.prepare('SELECT no, name FROM prizes WHERE station_id = ? AND winner = ?').bind(stationId, code),
      // 以下給現場抽的關卡：輸入的編號與這個人已領到的獎項、這一項是否已發出、是否為其他關卡指定的得獎人
      db.prepare(
        `SELECT no, name FROM prizes WHERE station_id = ?
            AND (no = ? OR no IN (SELECT prize_no FROM scans WHERE station_id = ? AND emp_no = ? AND voided_at IS NULL))`,
      ).bind(stationId, prizeNo ?? 0, stationId, code),
      claimedStmt(db, stationId, prizeNo ?? 0),
      db.prepare('SELECT 1 FROM prizes WHERE event_id = ? AND winner = ?').bind(a.eventId, code),
    ]);
    const station = first<{ kind: StationKind; require_checkin: number; passed_count: number; gift_mode: GiftMode; gift_quantity: number | null }>(stRes);
    if (!station) return apiError(c, 400, 'bad_station', '這個關卡不屬於本活動');
    const st = { kind: station.kind, giftMode: station.gift_mode, giftQuantity: station.gift_quantity };
    const prize = st.kind === 'gift' && st.giftMode === 'prize' ? first<PrizeRef>(prizeRes) ?? null : null;
    const drawPrizes = drawRes.results as PrizeRef[];
    const draw = st.giftMode === 'draw' ? {
      // 沒帶編號時先用假的獎項跑完其他檢查，全部通過才請報到人員輸入編號（避免先拆了扭蛋才發現不能領）
      requested: prizeNo === null ? { no: 0, name: '' } : drawPrizes.find(x => x.no === prizeNo) ?? null,
      claimedIn: (claimedRes.results as Array<{ rehearsal: number }>).map(x => x.rehearsal === 1),
      presetWinner: presetRes.results.length > 0,
      names: new Map(drawPrizes.map(x => [x.no, x.name])),
    } : null;
    const ev = toEventRecord(first<EventRow>(evRes)!);
    const emp = first<{ emp_no: string; name: string; dept: string; plant: string; active: number }>(empRes);
    const scans = scansRes.results as Array<{
      station_id: string; kind: StationKind; rehearsal: number; scanned_at: number; by_account: string; by_holder: string; prize_no: number | null;
    }>;
    const mine = first<ScanPrizeRow>(mineRes);
    if (mine && emp) {
      const body: ScanResponse = {
        status: 'ok', reason: null, rehearsal: mine.rehearsal === 1, previous: null, prize: prizeOf(mine),
        employee: { empNo: emp.emp_no, name: emp.name, dept: emp.dept, plant: emp.plant },
        scan: { id: clientId!, scannedAt: mine.scanned_at, byAccount: mine.by_account, byHolder: mine.by_holder },
        passedCount: mine.rehearsal === 1 ? (await countStmt(db, stationId, true).first<number>('n'))! : station.passed_count,
      };
      return c.json(body);
    }
    if (station.kind === 'gift' && p.value.scannedAt !== null) return apiError(c, 400, 'gift_online_only', GIFT_ONLINE_ONLY);
    if (at < Math.min(now - MAX_BEHIND_MS, ev.startAt)) return apiError(c, 400, 'bad_request', BAD_TIME);
    const quota = quotaOf(st);
    const phaseAt = eventPhase(ev, at);
    const rehearsalIssued = quota !== null && (phaseAt === 'rehearsal' || phaseAt === 'not_started')
      ? (await countStmt(db, stationId, true).first<number>('n'))!
      : 0;
    const d = decideScan({
      event: { startAt: ev.startAt, endAt: ev.endAt, rehearsal: ev.rehearsal, scope: ev.scope },
      station: { id: stationId, ...st, requireCheckin: station.require_checkin === 1 },
      prize,
      draw,
      issued: { formal: station.passed_count, rehearsal: rehearsalIssued },
      employee: emp ? { empNo: emp.emp_no, name: emp.name, dept: emp.dept, plant: emp.plant, active: emp.active } : null,
      isMember: memRes.results.length > 0,
      isAdhoc: adhocRes.results.length > 0,
      activeScans: scans.map(x => ({
        stationId: x.station_id,
        stationKind: x.kind,
        rehearsal: x.rehearsal === 1,
        scannedAt: x.scanned_at,
        byAccount: x.by_account,
        byHolder: x.by_holder,
        prizeNo: x.prize_no,
      })),
    }, at, now, { allowEnded: a.allowEnded });

    if (d.kind === 'insert' && draw && prizeNo === null) return apiError(c, 400, 'need_prize_no', '請輸入扭蛋上的獎項編號');
    if (d.kind !== 'insert') {
      const passedCount = d.rehearsal ? (await countStmt(db, stationId, true).first<number>('n'))! : station.passed_count;
      return c.json(toResponse(d, passedCount));
    }

    const id = clientId ?? newId();
    const { account, holder } = a;
    const rehearsal = d.rehearsal ? 1 : 0;
    const issued = d.rehearsal
      ? { sql: 'SELECT COUNT(*) FROM scans WHERE event_id = ? AND station_id = ? AND rehearsal = 1 AND voided_at IS NULL', binds: [a.eventId, stationId] }
      : { sql: 'SELECT passed_count FROM stations WHERE id = ?', binds: [stationId] };
    const [ins, activeRes, countRes, takenRes] = await db.batch([
      db.prepare(
        `INSERT INTO scans (id, event_id, station_id, emp_no, rehearsal, scanned_at, by_account, by_holder, by_user_id, device, manual, prize_no)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ? IS NULL OR (${issued.sql}) < ?
         ON CONFLICT DO NOTHING`,
      ).bind(
        id, a.eventId, stationId, d.employee.empNo, rehearsal, at, account, holder, a.userId, device, manual ? 1 : 0, d.prize?.no ?? null,
        quota, ...issued.binds, quota,
      ),
      db.prepare(`SELECT ${SCAN_PRIZE_COLUMNS} WHERE s.station_id = ? AND s.emp_no = ? AND s.rehearsal = ? AND s.voided_at IS NULL`)
        .bind(stationId, d.employee.empNo, rehearsal),
      countStmt(db, stationId, d.rehearsal),
      db.prepare('SELECT 1 FROM scans WHERE station_id = ? AND prize_no = ? AND rehearsal = ? AND voided_at IS NULL AND emp_no <> ?')
        .bind(stationId, d.prize?.no ?? 0, rehearsal, d.employee.empNo),
      ...(d.prize ? [boardRevStmt(db, a.eventId)] : []),
    ]);
    const passedCount = first<{ n: number }>(countRes)!.n;
    if (ins.meta.changes === 0) {
      const prev = first<ScanPrizeRow>(activeRes);
      if (!prev) {
        // 同時有人刷：數量剛好用完、這一項剛被別人領走，或這個人剛在其他關卡領到獎
        const reason = quota !== null ? 'sold_out' : takenRes.results.length ? 'prize_taken' : 'already_won';
        return c.json(toResponse({ kind: 'reject', reason, rehearsal: d.rehearsal, employee: d.employee, prize: reason === 'prize_taken' ? d.prize : null }, passedCount));
      }
      const previous = { scannedAt: prev.scanned_at, byAccount: prev.by_account, byHolder: prev.by_holder };
      // 同一人同時在兩台裝置刷：回傳實際寫入的那一項，不是這台輸入的編號
      return c.json(toResponse({ kind: 'dup', rehearsal: d.rehearsal, employee: d.employee, previous, prize: prizeOf(prev) }, passedCount));
    }
    if (d.prize) notifyBoard(c, a.eventId);
    const body: ScanResponse = {
      status: 'ok', reason: null, rehearsal: d.rehearsal, employee: d.employee, prize: d.prize,
      scan: { id, scannedAt: at, byAccount: account, byHolder: holder }, previous: null, passedCount,
    };
    return c.json(body);
  })
  .post('/void', async c => {
    const a = c.get('scanner');
    const b: unknown = await c.req.json().catch(() => null);
    const scanId = typeof b === 'object' && b !== null ? (b as Record<string, unknown>).scanId : undefined;
    if (typeof scanId !== 'string' || !scanId) return apiError(c, 400, 'bad_request', '請指定要撤銷的紀錄');
    const db = c.env.DB;
    const [scanRes, evRes] = await db.batch([
      db.prepare('SELECT station_id, rehearsal, voided_at, prize_no FROM scans WHERE id = ? AND event_id = ?').bind(scanId, a.eventId),
      eventStmt(db, a.eventId),
    ]);
    const scan = first<{ station_id: string; rehearsal: number; voided_at: number | null; prize_no: number | null }>(scanRes);
    if (!scan) return apiError(c, 404, 'not_found', '找不到這筆紀錄');
    if (scan.voided_at !== null) return apiError(c, 400, 'already_voided', '此紀錄已撤銷');
    const ev = toEventRecord(first<EventRow>(evRes)!);
    if (!a.allowEnded && eventPhase(ev, Date.now()) === 'ended') return apiError(c, 400, 'ended', '活動已結束，不能再撤銷紀錄');
    const rehearsal = scan.rehearsal === 1;
    const results = await db.batch([
      db.prepare('UPDATE scans SET voided_at = ?, voided_by = ?, voided_by_holder = ?, voided_by_user_id = ? WHERE id = ? AND voided_at IS NULL')
        .bind(Date.now(), a.account, a.holder, a.userId, scanId),
      ...(scan.prize_no !== null ? [boardRevStmt(db, ev.id)] : []),
      ...(rehearsal ? [] : recalcStatements(db, ev.id)),
      countStmt(db, scan.station_id, rehearsal),
    ]);
    if (results[0].meta.changes === 0) return apiError(c, 400, 'already_voided', '此紀錄已撤銷');
    if (scan.prize_no !== null) notifyBoard(c, ev.id);
    const body: VoidResponse = { passedCount: first<{ n: number }>(results[results.length - 1])!.n };
    return c.json(body);
  });

export const checkinRoutes = new Hono<AppEnv>()
  .use('/checkin/*', requireAuth, staffScanner)
  .route('/checkin', scanRoutes)
  .use('/events/:id/checkin/*', requireAuth, userScanner)
  .route('/events/:id/checkin', scanRoutes);
