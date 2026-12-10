import type { Scope } from '../shared/event';
import { scopeSql } from './scope';

export function recalcStatements(db: D1Database, eventId: string, scope: Scope): D1PreparedStatement[] {
  const s = scopeSql(scope, eventId);
  return [
    db.prepare(
      `UPDATE stations SET passed_count = (
         SELECT COUNT(*) FROM scans s JOIN employees e ON e.emp_no = s.emp_no
          WHERE s.station_id = stations.id AND s.rehearsal = 0 AND s.voided_at IS NULL AND ${s.sql}
       ) WHERE event_id = ?`,
    ).bind(...s.binds, eventId),
  ];
}

/** 得獎看板要重新查完整清單：領獎、撤銷、改獎項、清除或轉正式演練紀錄時一起執行 */
export const boardRevStmt = (db: D1Database, eventId: string) =>
  db.prepare('UPDATE events SET board_rev = board_rev + 1 WHERE id = ?').bind(eventId);
