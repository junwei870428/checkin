import { Hono } from 'hono';
import { AUDIT_LIMIT, EVENT_LOG_LIMIT, type AuditAction, type AuditLog, type EventLogEntry } from '../../shared/audit';
import { loadEventFor } from '../access';
import { requireAuth, requireUser } from '../auth';
import type { AppEnv } from '../env';

export const auditRoutes = new Hono<AppEnv>()
  .get('/audit-logs', requireAuth, requireUser(['admin']), async c => {
    const { results } = await c.env.DB.prepare(
      `SELECT a.id, a.created_at, COALESCE(u.name, s.holder) AS name, COALESCE(u.username, s.account) AS username, a.action, a.target
         FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id LEFT JOIN staff_accounts s ON s.id = a.actor_id
        ORDER BY a.id DESC LIMIT ?`,
    ).bind(AUDIT_LIMIT).all<{ id: number; created_at: number; name: string | null; username: string | null; action: AuditAction; target: string }>();
    const out: AuditLog[] = results.map(r => ({
      id: r.id,
      createdAt: r.created_at,
      actor: r.username ? `${r.name}（${r.username}）` : '（已不存在的帳號）',
      action: r.action,
      target: r.target,
    }));
    return c.json(out);
  })

  // 這場活動的刷卡、撤銷與後台操作；承辦人看自己的活動，系統管理員看全部
  .get('/events/:id/logs', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const db = c.env.DB;
    const id = r.event.id;
    const [scans, voids, ops] = await db.batch([
      db.prepare(
        `SELECT s.id, s.scanned_at AS at, s.voided_at IS NOT NULL AS voided, s.rehearsal, s.manual, s.emp_no, e.name, e.dept, st.name AS station, s.prize_no, p.name AS prize_name,
                ${actor('s.by_user_id', 'u', 's.by_account', 's.by_holder')} AS actor
           FROM scans s JOIN stations st ON st.id = s.station_id
           LEFT JOIN employees e ON e.emp_no = s.emp_no
           LEFT JOIN prizes p ON p.station_id = s.station_id AND p.no = s.prize_no
           LEFT JOIN users u ON u.id = s.by_user_id
          WHERE s.event_id = ? ORDER BY s.scanned_at DESC LIMIT ?`,
      ).bind(id, EVENT_LOG_LIMIT),
      db.prepare(
        `SELECT s.id, s.voided_at AS at, 1 AS voided, s.rehearsal, s.manual, s.emp_no, e.name, e.dept, st.name AS station, s.prize_no, p.name AS prize_name,
                ${actor('s.voided_by_user_id', 'u', 's.voided_by', 's.voided_by_holder')} AS actor
           FROM scans s JOIN stations st ON st.id = s.station_id
           LEFT JOIN employees e ON e.emp_no = s.emp_no
           LEFT JOIN prizes p ON p.station_id = s.station_id AND p.no = s.prize_no
           LEFT JOIN users u ON u.id = s.voided_by_user_id
          WHERE s.event_id = ? AND s.voided_at IS NOT NULL ORDER BY s.voided_at DESC LIMIT ?`,
      ).bind(id, EVENT_LOG_LIMIT),
      db.prepare(
        `SELECT a.id, a.created_at AS at, a.action, a.target,
                COALESCE(u.name || '（' || u.username || '）', s.account || iif(COALESCE(s.holder, '') <> '', '（' || s.holder || '）', ''), '（已不存在的帳號）') AS actor
           FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id LEFT JOIN staff_accounts s ON s.id = a.actor_id
          WHERE a.event_id = ? ORDER BY a.id DESC LIMIT ?`,
      ).bind(id, EVENT_LOG_LIMIT),
    ]);
    type ScanRow = {
      id: string; at: number; voided: number; rehearsal: number; manual: number; emp_no: string; name: string | null; dept: string | null;
      station: string; prize_no: number | null; prize_name: string | null; actor: string;
    };
    const scan = (kind: 'scan' | 'void') => (x: ScanRow): EventLogEntry => ({
      id: `${kind}:${x.id}`, at: x.at, kind, actor: x.actor, rehearsal: x.rehearsal === 1, voided: x.voided === 1,
      person: { empNo: x.emp_no, name: x.name ?? '', dept: x.dept ?? '' }, station: x.station,
      prize: x.prize_no === null ? null : { no: x.prize_no, name: x.prize_name }, manual: x.manual === 1, action: null, target: '',
    });
    const out: EventLogEntry[] = [
      ...(scans.results as ScanRow[]).map(scan('scan')),
      ...(voids.results as ScanRow[]).map(scan('void')),
      ...(ops.results as Array<{ id: number; at: number; action: AuditAction; target: string; actor: string }>).map(x => ({
        id: `op:${x.id}`, at: x.at, kind: 'op' as const, actor: x.actor, rehearsal: false, voided: false, person: null, station: null, prize: null,
        manual: false, action: x.action, target: x.target,
      })),
    ].sort((a, b) => b.at - a.at);
    return c.json(out);
  });

/** 刷卡或撤銷的人：後台帳號「名稱（帳號）」，報到帳號「帳號（使用人）」 */
function actor(userId: string, u: string, account: string, holder: string) {
  return `iif(${userId} IS NOT NULL, COALESCE(${u}.name || '（' || ${u}.username || '）', ${account}),
              ${account} || iif(COALESCE(${holder}, '') <> '', '（' || ${holder} || '）', ''))`;
}
