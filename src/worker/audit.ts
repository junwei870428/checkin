import type { Context } from 'hono';
import type { AuditAction } from '../shared/audit';
import type { AppEnv } from './env';

/** eventId：跟某場活動有關的操作，活動的「紀錄」分頁會列出來 */
export const writeAudit = (db: D1Database, actorId: string, action: AuditAction, target = '', eventId: string | null = null) =>
  db.prepare('INSERT INTO audit_logs (created_at, actor_id, action, target, event_id) VALUES (?, ?, ?, ?, ?)')
    .bind(Date.now(), actorId, action, target, eventId).run();

export const audit = (c: Context<AppEnv>, action: AuditAction, target = '', eventId: string | null = null) =>
  writeAudit(c.env.DB, c.get('auth').id, action, target, eventId);

export const eventLabel = (ev: { name: string; code: string }) => `${ev.name}（${ev.code}）`;

export const userLabel = (u: { name: string; username: string }) => `${u.name}（${u.username}）`;

export const employeeLabel = (e: { name: string; empNo: string }) => `${e.name}（${e.empNo}）`;
