import type { Context } from 'hono';
import type { AuditAction } from '../shared/audit';
import type { AppEnv } from './env';

export const writeAudit = (db: D1Database, actorId: string, action: AuditAction, target = '') =>
  db.prepare('INSERT INTO audit_logs (created_at, actor_id, action, target) VALUES (?, ?, ?, ?)')
    .bind(Date.now(), actorId, action, target).run();

export const audit = (c: Context<AppEnv>, action: AuditAction, target = '') => writeAudit(c.env.DB, c.get('auth').id, action, target);

export const eventLabel = (ev: { name: string; code: string }) => `${ev.name}（${ev.code}）`;

export const employeeLabel = (e: { name: string; empNo: string }) => `${e.name}（${e.empNo}）`;
