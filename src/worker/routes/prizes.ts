import { Hono, type Context } from 'hono';
import type { GiftMode } from '../../shared/event';
import { MAX_PRIZES, PRIZE_NAME_MAX, PRIZE_NO_MAX, type PrizeInput, type PrizeRow, type RegisterWinnerResult } from '../../shared/events-admin';
import { loadEventFor } from '../access';
import { audit, eventLabel } from '../audit';
import { requireAuth, requireUser } from '../auth';
import { notifyBoard } from '../boardHub';
import { boardRevStmt } from '../counts';
import { apiError, type AppEnv } from '../env';
import { giftModeSql } from '../scan';
import { scopeSql } from '../scope';

const WINNER_MAX = 64;

const bad = (c: Context, message: string) => apiError(c, 400, 'bad_request', message);
const stale = (c: Context) =>
  apiError(c, 409, 'stale', '獎項清單剛被別人改過，這次沒有存進去。請再按一次「儲存」，還是不行就重新整理這一頁');
const isStale = (e: unknown) => String((e as Error).message).includes('NOT NULL constraint failed: prizes.no');
const list = (xs: Array<string | number>) => (xs.length > 5 ? `${xs.slice(0, 5).join('、')} 等 ${xs.length} 筆` : xs.join('、'));

export function parsePrizes(v: unknown): PrizeInput[] | string {
  const raw = (v as { prizes?: unknown } | null)?.prizes;
  if (!Array.isArray(raw)) return '獎項格式錯誤';
  if (raw.length > MAX_PRIZES) return `獎項最多 ${MAX_PRIZES} 項`;
  const out: PrizeInput[] = [];
  const nos = new Set<number>();
  const winners = new Map<string, number>();
  for (const x of raw as Array<Record<string, unknown> | null>) {
    const no = x?.no;
    if (!Number.isSafeInteger(no) || (no as number) < 1 || (no as number) > PRIZE_NO_MAX) return `獎項編號要是 1 到 ${PRIZE_NO_MAX} 的整數`;
    const n = no as number;
    if (nos.has(n)) return `第 ${n} 項重複了`;
    nos.add(n);
    const name = typeof x?.name === 'string' ? x.name.trim() : '';
    if (!name) return `第 ${n} 項的獎項名稱沒有填`;
    if (name.length > PRIZE_NAME_MAX) return `第 ${n} 項的獎項名稱太長（${name.length} 個字，最多 ${PRIZE_NAME_MAX} 個字）`;
    const w = x?.winner;
    if (w !== null && w !== undefined && typeof w !== 'string') return `第 ${n} 項的得獎工號格式錯誤`;
    const winner = typeof w === 'string' && w.trim() ? w.trim() : null;
    if (winner && winner.length > WINNER_MAX) return `第 ${n} 項的得獎工號格式錯誤`;
    if (winner) {
      const dup = winners.get(winner);
      if (dup !== undefined) return `工號 ${winner} 同時填在第 ${dup} 項和第 ${n} 項，一人最多得一項`;
      winners.set(winner, n);
    }
    out.push({ no: n, name, winner });
  }
  return out.sort((a, b) => a.no - b.no);
}

const loadStation = (db: D1Database, eventId: string, stationId: string) =>
  db.prepare(`SELECT s.name, ${giftModeSql('s')} AS gift_mode FROM stations s WHERE s.id = ? AND s.event_id = ? AND s.kind = 'gift'`)
    .bind(stationId, eventId).first<{ name: string; gift_mode: GiftMode }>();

const samePrizes = (base: unknown, now: PrizeInput[]) =>
  Array.isArray(base) && base.length === now.length
  && now.every((p, i) => base[i]?.no === p.no && base[i].name === p.name && (base[i].winner ?? null) === p.winner);

/** 放在 batch 第一句：這個關卡的獎項已經不是 expected 時，故意寫入 NULL 編號，讓整批取消 */
const unchangedStmt = (db: D1Database, stationId: string, expected: PrizeInput[]) => {
  const json = JSON.stringify(expected);
  return db.prepare(
    `INSERT INTO prizes (station_id, event_id, no, name)
     SELECT '', '', NULL, ''
      WHERE (SELECT COUNT(*) FROM prizes WHERE station_id = ?) <> json_array_length(?)
         OR EXISTS (SELECT no, name, winner FROM prizes WHERE station_id = ?
                    EXCEPT SELECT json_extract(value, '$.no'), json_extract(value, '$.name'), json_extract(value, '$.winner') FROM json_each(?))`,
  ).bind(stationId, json, stationId, json);
};

export const prizeRoutes = new Hono<AppEnv>()
  .get('/events/:id/stations/:sid/prizes', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const db = c.env.DB;
    const sid = c.req.param('sid');
    if (!await loadStation(db, r.event.id, sid)) return apiError(c, 404, 'not_found', '找不到這個關卡');
    const { results } = await db.prepare(
      // 現場抽的關卡沒有事先指定得獎人，得獎人就是領取紀錄上的人
      `SELECT p.no, p.name, COALESCE(p.winner, s.emp_no) AS winner, e.name AS winnerName, e.dept AS winnerDept, s.scanned_at AS claimedAt
         FROM prizes p
         LEFT JOIN scans s ON s.event_id = p.event_id AND s.station_id = p.station_id AND s.prize_no = p.no AND s.rehearsal = 0 AND s.voided_at IS NULL
         LEFT JOIN employees e ON e.emp_no = COALESCE(p.winner, s.emp_no)
        WHERE p.station_id = ? ORDER BY p.no`,
    ).bind(sid).all<PrizeRow>();
    return c.json(results);
  })

  .put('/events/:id/stations/:sid/prizes', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const ev = r.event;
    const db = c.env.DB;
    const sid = c.req.param('sid');
    const body: { base?: unknown } | null = await c.req.json().catch(() => null);
    const prizes = parsePrizes(body);
    if (typeof prizes === 'string') return bad(c, prizes);
    const station = await loadStation(db, ev.id, sid);
    if (!station) return apiError(c, 404, 'not_found', '找不到這個關卡');
    if (station.gift_mode === 'souvenir') return bad(c, `「${station.name}」不是獎項關卡，請先到活動設定把禮品類型改成「獎項」`);

    const winners = prizes.flatMap(p => (p.winner ? [p.winner] : []));
    if (station.gift_mode === 'draw' && winners.length) {
      return bad(c, `「${station.name}」是現場抽的關卡，得獎人在刷卡時輸入扭蛋編號決定，不用填得獎工號`);
    }
    const sc = scopeSql(ev.scope, ev.id);
    const [known, taken, drawn, current] = await db.batch([
      db.prepare(`SELECT e.emp_no, e.name, e.active, ${sc.sql} AS inScope FROM employees e WHERE e.emp_no IN (SELECT value FROM json_each(?))`)
        .bind(...sc.binds, JSON.stringify(winners)),
      db.prepare(
        `SELECT p.winner, p.no, s.name AS station FROM prizes p JOIN stations s ON s.id = p.station_id
          WHERE p.event_id = ? AND p.station_id <> ? AND p.winner IN (SELECT value FROM json_each(?))`,
      ).bind(ev.id, sid, JSON.stringify(winners)),
      db.prepare(
        `SELECT s.emp_no AS winner, s.prize_no AS no, st.name AS station FROM scans s JOIN stations st ON st.id = s.station_id
          WHERE s.event_id = ? AND s.station_id <> ? AND s.prize_no IS NOT NULL AND s.rehearsal = 0 AND s.voided_at IS NULL
            AND s.emp_no IN (SELECT value FROM json_each(?))`,
      ).bind(ev.id, sid, JSON.stringify(winners)),
      db.prepare(
        `SELECT p.no, p.name, p.winner, s.emp_no AS claimedBy FROM prizes p LEFT JOIN scans s
            ON s.event_id = p.event_id AND s.station_id = p.station_id AND s.prize_no = p.no AND s.rehearsal = 0 AND s.voided_at IS NULL
          WHERE p.station_id = ? ORDER BY p.no`,
      ).bind(sid),
    ]);
    const now = current.results as Array<PrizeInput & { claimedBy: string | null }>;
    const checkBase = body?.base !== undefined;
    // 跟 GET 給畫面的內容比：指定得獎人的關卡，得獎人空白但有領取紀錄時，畫面顯示的是領取的人
    const shown = station.gift_mode === 'draw' ? now : now.map(p => ({ ...p, winner: p.winner ?? p.claimedBy }));
    if (checkBase && !samePrizes(body.base, shown)) return stale(c);
    const emps = new Map((known.results as Array<{ emp_no: string; name: string; active: number; inScope: number }>).map(x => [x.emp_no, x]));
    const unknown = winners.filter(w => !emps.has(w));
    if (unknown.length) return bad(c, `員工資料裡沒有這些工號：${list(unknown)}`);
    const label = (w: string) => `${emps.get(w)!.name}（${w}）`;
    const inactive = winners.filter(w => emps.get(w)!.active !== 1);
    if (inactive.length) return bad(c, `這些員工已停用，不能當得獎人：${list(inactive.map(label))}`);
    const outside = winners.filter(w => !emps.get(w)!.inScope);
    if (outside.length) return bad(c, `這些員工不在這場活動的參加名單，刷卡時會被擋下：${list(outside.map(label))}。請先到「名單與報表」臨時加入`);
    const other = [...taken.results, ...drawn.results] as Array<{ winner: string; no: number; station: string }>;
    if (other.length) {
      const o = other[0];
      return bad(c, `工號 ${o.winner} 已經是「${o.station}」第 ${o.no} 項的得獎人，一人最多得一項`);
    }
    const next = new Map(prizes.map(p => [p.no, p.winner]));
    const locked = now.filter(x => x.claimedBy !== null && next.get(x.no) !== x.winner);
    if (locked.length) {
      return bad(c, `第 ${list(locked.map(x => x.no))} 項已經領取，不能刪除或更換得獎人。要更換請先到名單撤銷領獎紀錄`);
    }

    try {
      await db.batch([
        ...(checkBase ? [unchangedStmt(db, sid, now)] : []),
        db.prepare('DELETE FROM prizes WHERE station_id = ?').bind(sid),
        db.prepare(
          `INSERT INTO prizes (station_id, event_id, no, name, winner)
           SELECT ?, ?, json_extract(j.value, '$.no'), json_extract(j.value, '$.name'), json_extract(j.value, '$.winner') FROM json_each(?) j`,
        ).bind(sid, ev.id, JSON.stringify(prizes)),
        boardRevStmt(db, ev.id),
      ]);
    } catch (e) {
      if (isStale(e)) return stale(c);
      if (String((e as Error).message).includes('UNIQUE constraint failed')) return bad(c, '得獎人和其他關卡重複了，請重新整理後再試');
      throw e;
    }
    notifyBoard(c, ev.id);
    await audit(c, 'prize_update', `${eventLabel(ev)}／${station.name}：${prizes.length} 項，已填得獎人 ${winners.length} 項`, ev.id);
    return c.json({ ok: true });
  })

  // 登記得獎：填進這個獎項編號最小的空位。檢查與寫入在同一句，同時登記也不會超過名額
  .post('/events/:id/stations/:sid/winners', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const ev = r.event;
    const db = c.env.DB;
    const sid = c.req.param('sid');
    const b: { name?: unknown; code?: unknown } | null = await c.req.json().catch(() => null);
    const name = typeof b?.name === 'string' ? b.name.trim() : '';
    const code = typeof b?.code === 'string' ? b.code.trim() : '';
    if (!name) return bad(c, '請先選擇獎項');
    if (!code) return bad(c, '沒有讀到工號');
    if (code.length > WINNER_MAX) return bad(c, `掃描內容超過 ${WINNER_MAX} 個字元，不是識別證的 QR code`);
    const station = await loadStation(db, ev.id, sid);
    if (!station) return apiError(c, 404, 'not_found', '找不到這個關卡');
    if (station.gift_mode !== 'prize') return bad(c, `「${station.name}」不是指定得獎人的獎項關卡，不能登記得獎人`);

    const sc = scopeSql(ev.scope, ev.id);
    const [reg, empRes, wonRes, groupRes] = await db.batch([
      db.prepare(
        `UPDATE prizes SET winner = ?
          WHERE station_id = ? AND no = (SELECT MIN(no) FROM prizes WHERE station_id = ? AND name = ? AND winner IS NULL)
            AND EXISTS (SELECT 1 FROM employees e WHERE e.emp_no = ? AND ${sc.sql})
            AND NOT EXISTS (SELECT 1 FROM prizes p WHERE p.event_id = ? AND p.winner = ?)
            AND NOT EXISTS (SELECT 1 FROM scans s WHERE s.event_id = ? AND s.emp_no = ? AND s.prize_no IS NOT NULL AND s.rehearsal = 0 AND s.voided_at IS NULL)
          RETURNING no`,
      ).bind(code, sid, sid, name, code, ...sc.binds, ev.id, code, ev.id, code),
      db.prepare(`SELECT e.emp_no AS empNo, e.name, e.dept, e.plant, e.active, ${sc.sql} AS inScope FROM employees e WHERE e.emp_no = ?`)
        .bind(...sc.binds, code),
      // 這個人已經得到的獎：事先指定或登記的，以及現場抽領到的
      db.prepare(
        `SELECT w.no, p.name, w.stationId, st.name AS station
           FROM (SELECT station_id AS stationId, no FROM prizes WHERE event_id = ? AND winner = ?
                 UNION ALL
                 SELECT station_id, prize_no FROM scans WHERE event_id = ? AND emp_no = ? AND prize_no IS NOT NULL AND rehearsal = 0 AND voided_at IS NULL) w
           JOIN prizes p ON p.station_id = w.stationId AND p.no = w.no JOIN stations st ON st.id = w.stationId`,
      ).bind(ev.id, code, ev.id, code),
      db.prepare('SELECT COUNT(*) AS quota, COUNT(winner) AS assigned FROM prizes WHERE station_id = ? AND name = ?').bind(sid, name),
      db.prepare('UPDATE events SET board_rev = board_rev + 1 WHERE id = ? AND EXISTS (SELECT 1 FROM prizes WHERE event_id = ? AND winner = ?)')
        .bind(ev.id, ev.id, code),
    ]);
    const group = groupRes.results[0] as { quota: number; assigned: number };
    const emp = empRes.results[0] as { empNo: string; name: string; dept: string; plant: string; active: number; inScope: number } | undefined;
    const won = wonRes.results[0] as { no: number; name: string; stationId: string; station: string } | undefined;
    if (!group.quota) return apiError(c, 404, 'prize_not_found', `找不到獎項「${name}」，請重新整理後再選一次`);
    if (!emp) return apiError(c, 404, 'not_found', `員工資料裡沒有工號 ${code}`);
    const who = `${emp.name}（${code}）`;
    const { empNo, dept, plant } = emp;
    const result = (no: number, already: boolean): RegisterWinnerResult =>
      ({ prize: { no, name }, employee: { empNo, name: emp.name, dept, plant }, already, assigned: group.assigned, quota: group.quota });
    const no = (reg.results[0] as { no: number } | undefined)?.no;
    if (no !== undefined) {
      notifyBoard(c, ev.id);
      await audit(c, 'prize_winner_add', `${eventLabel(ev)}／${station.name}：第 ${no} 項「${name}」${who}`, ev.id);
      return c.json(result(no, false));
    }
    // 網路斷線後重送同一個人時當成成功
    if (won?.stationId === sid && won.name === name) return c.json(result(won.no, true));
    if (won) return apiError(c, 409, 'already_won', `${who}已經得到「${won.station}」第 ${won.no} 項「${won.name}」，一人最多得一項`);
    if (emp.active !== 1) return apiError(c, 409, 'inactive', `${who}已停用，不能當得獎人`);
    if (!emp.inScope) return apiError(c, 409, 'out_of_scope', `${who}不在這場活動的參加名單。請先到「名單與報表」臨時加入`);
    return apiError(c, 409, 'prize_full', `「${name}」的 ${group.quota} 個名額已滿`);
  })

  .delete('/events/:id/stations/:sid/winners/:empNo', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const ev = r.event;
    const db = c.env.DB;
    const sid = c.req.param('sid');
    const code = c.req.param('empNo');
    const [found, freed] = await db.batch([
      db.prepare(
        `SELECT p.no, p.name, st.name AS station, e.name AS winnerName FROM prizes p
           JOIN stations st ON st.id = p.station_id LEFT JOIN employees e ON e.emp_no = p.winner
          WHERE p.event_id = ? AND p.station_id = ? AND p.winner = ?`,
      ).bind(ev.id, sid, code),
      db.prepare(
        `UPDATE prizes SET winner = NULL
          WHERE event_id = ? AND station_id = ? AND winner = ?
            AND NOT EXISTS (SELECT 1 FROM scans s WHERE s.station_id = prizes.station_id AND s.prize_no = prizes.no AND s.rehearsal = 0 AND s.voided_at IS NULL)`,
      ).bind(ev.id, sid, code),
      boardRevStmt(db, ev.id),
    ]);
    const x = found.results[0] as { no: number; name: string; station: string; winnerName: string | null } | undefined;
    if (!x) return apiError(c, 404, 'not_found', `工號 ${code} 沒有登記在這個關卡`);
    const who = x.winnerName ? `${x.winnerName}（${code}）` : code;
    if (!freed.meta.changes) return apiError(c, 409, 'claimed', `${who}已經領走第 ${x.no} 項「${x.name}」，請先到「名單與報表」撤銷領獎紀錄`);
    notifyBoard(c, ev.id);
    await audit(c, 'prize_winner_remove', `${eventLabel(ev)}／${x.station}：第 ${x.no} 項「${x.name}」${who}`, ev.id);
    return c.json({ ok: true });
  });
