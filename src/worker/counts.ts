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
