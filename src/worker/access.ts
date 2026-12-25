import type { Context } from 'hono';
import type { EventDetail } from '../shared/event';
import { apiError, type AppEnv } from './env';
import { parseScope } from './scope';

export type EventRecord = Omit<EventDetail, 'ownerName' | 'memberCount' | 'adhocCount' | 'stations' | 'deleteAt' | 'rehearsalScans'>;

export interface EventRow {
  id: string;
  name: string;
  code: string;
  owner_id: string;
  start_at: number;
  end_at: number;
  rehearsal: number;
  badge_login: number;
  scope_type: string;
  scope_values: string;
  version: number;
  retention_extended: number;
}

export const EVENT_COLUMNS = 'id, name, code, owner_id, start_at, end_at, rehearsal, badge_login, scope_type, scope_values, version, retention_extended';

export function toEventRecord(r: EventRow): EventRecord {
  return {
    id: r.id,
    name: r.name,
    code: r.code,
    ownerId: r.owner_id,
    startAt: r.start_at,
    endAt: r.end_at,
    rehearsal: r.rehearsal === 1,
    badgeLogin: r.badge_login === 1,
    scope: parseScope(r.scope_type, r.scope_values),
    version: r.version,
    retentionExtended: r.retention_extended === 1,
  };
}

export async function loadEventFor(
  c: Context<AppEnv>,
  eventId: string,
): Promise<{ ok: true; event: EventRecord } | { ok: false; response: Response }> {
  const a = c.get('auth');
  const row = a.t === 'u'
    ? await c.env.DB.prepare(`SELECT ${EVENT_COLUMNS} FROM events WHERE id = ?`).bind(eventId).first<EventRow>()
    : null;
  if (!row || a.t !== 'u' || (a.role !== 'admin' && row.owner_id !== a.id)) {
    return { ok: false, response: apiError(c, 404, 'not_found', '找不到這個活動') };
  }
  return { ok: true, event: toEventRecord(row) };
}
