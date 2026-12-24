import type { Scope } from '../shared/event';

const isStr = (v: unknown): v is string => typeof v === 'string';
const isPair = (v: unknown): v is [string, string] => Array.isArray(v) && v.length === 2 && isStr(v[0]) && isStr(v[1]);

export function parseScope(scopeType: string, scopeValues: string): Scope {
  switch (scopeType) {
    case 'all':
      return { type: 'all' };
    case 'list':
      return { type: 'list' };
    case 'plants': {
      const v: unknown = JSON.parse(scopeValues);
      if (Array.isArray(v) && v.every(isStr)) return { type: 'plants', plants: v };
      break;
    }
    case 'depts': {
      const v: unknown = JSON.parse(scopeValues);
      if (Array.isArray(v) && v.every(isPair)) return { type: 'depts', depts: v };
      break;
    }
  }
  throw new Error(`參加範圍資料錯誤：${scopeType} ${scopeValues}`);
}

export function serializeScope(scope: Scope): { scope_type: Scope['type']; scope_values: string } {
  switch (scope.type) {
    case 'plants':
      return { scope_type: 'plants', scope_values: JSON.stringify(scope.plants) };
    case 'depts':
      return { scope_type: 'depts', scope_values: JSON.stringify(scope.depts) };
    default:
      return { scope_type: scope.type, scope_values: '[]' };
  }
}

interface SqlPart {
  sql: string;
  binds: unknown[];
}

const ADHOC_SQL = 'EXISTS (SELECT 1 FROM event_adhoc_members a WHERE a.event_id = ? AND a.emp_no = e.emp_no)';

function ruleSql(scope: Exclude<Scope, { type: 'all' }>, eventId: string): SqlPart {
  switch (scope.type) {
    case 'plants':
      return { sql: 'e.plant IN (SELECT value FROM json_each(?))', binds: [JSON.stringify(scope.plants)] };
    case 'depts':
      return {
        sql: "EXISTS (SELECT 1 FROM json_each(?) d WHERE json_extract(d.value, '$[0]') = e.plant AND json_extract(d.value, '$[1]') = e.dept)",
        binds: [JSON.stringify(scope.depts)],
      };
    case 'list':
      return { sql: 'EXISTS (SELECT 1 FROM event_members m WHERE m.event_id = ? AND m.emp_no = e.emp_no)', binds: [eventId] };
  }
}

export function scopeSql(scope: Scope, eventId: string): SqlPart {
  if (scope.type === 'all') return { sql: '(e.active = 1)', binds: [] };
  const rule = ruleSql(scope, eventId);
  return { sql: `(e.active = 1 AND (${rule.sql} OR ${ADHOC_SQL}))`, binds: [...rule.binds, eventId] };
}

export const FORMAL = 's.rehearsal = 0 AND s.voided_at IS NULL';

/** 應到的人：範圍內的在職員工，加上有未撤銷正式紀錄的人（之後停用或移出範圍也算） */
export function expectedSql(scope: Scope, eventId: string): SqlPart {
  const sc = scopeSql(scope, eventId);
  return {
    sql: `(${sc.sql} OR e.emp_no IN (SELECT s.emp_no FROM scans s WHERE s.event_id = ? AND ${FORMAL}))`,
    binds: [...sc.binds, eventId],
  };
}

export function adhocOnlySql(scope: Scope, eventId: string): SqlPart {
  if (scope.type === 'all') return { sql: '0', binds: [] };
  const rule = ruleSql(scope, eventId);
  return { sql: `(${ADHOC_SQL} AND NOT ${rule.sql})`, binds: [eventId, ...rule.binds] };
}

export function matchesScope(
  scope: Scope,
  emp: { plant: string; dept: string; active: number },
  isMember: boolean,
  isAdhoc: boolean,
): boolean {
  if (emp.active !== 1) return false;
  switch (scope.type) {
    case 'all':
      return true;
    case 'plants':
      return isAdhoc || scope.plants.includes(emp.plant);
    case 'depts':
      return isAdhoc || scope.depts.some(([plant, dept]) => plant === emp.plant && dept === emp.dept);
    case 'list':
      return isAdhoc || isMember;
  }
}
