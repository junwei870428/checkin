import { FORMAL } from './scope';

/** 已通過人數只看紀錄，和目前的參加範圍、在職狀態無關，所以只有撤銷與演練轉正式需要重算 */
export function recalcStatements(db: D1Database, eventId: string): D1PreparedStatement[] {
  return [
    db.prepare(
      `UPDATE stations SET passed_count = (SELECT COUNT(*) FROM scans s WHERE s.station_id = stations.id AND ${FORMAL}) WHERE event_id = ?`,
    ).bind(eventId),
  ];
}

/** 得獎看板要重新查完整清單：領獎、撤銷、改獎項、清除或轉正式演練紀錄時一起執行 */
export const boardRevStmt = (db: D1Database, eventId: string) =>
  db.prepare('UPDATE events SET board_rev = board_rev + 1 WHERE id = ?').bind(eventId);
