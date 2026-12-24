import type { CheckinPerson, CheckinStation } from '../../../shared/checkin';
import { eventPhase } from '../../../shared/event';

export interface OfflineData {
  people: Map<string, CheckinPerson>;
  passed: Map<string, Set<string>>;
  rehearsal: boolean;
}

/** 應到人數：名單上的人，加上有正式紀錄但已停用或移出名單的人 */
export function expectedCount({ people, passed, rehearsal }: OfflineData): number {
  if (rehearsal) return people.size;
  const former = new Set([...passed.values()].flatMap(s => [...s]).filter(e => !people.has(e)));
  return people.size + former.size;
}

export type OfflineDecision =
  | { kind: 'queue'; employee: CheckinPerson; rehearsal: boolean }
  | { kind: 'dup'; employee: CheckinPerson; rehearsal: boolean }
  | { kind: 'error'; reason: 'ended' | 'not_started' | 'not_in_list' | 'need_online'; employee: CheckinPerson | null; rehearsal: boolean };

export function decideOffline(
  event: { startAt: number; endAt: number; rehearsal: boolean },
  station: CheckinStation,
  code: string,
  data: OfflineData,
  now: number,
  opts: { allowEnded?: boolean } = {},
): OfflineDecision {
  const phase = eventPhase(event, now);
  if (phase === 'ended' && !opts.allowEnded) return { kind: 'error', reason: 'ended', employee: null, rehearsal: false };
  if (phase === 'not_started') return { kind: 'error', reason: 'not_started', employee: null, rehearsal: false };
  const rehearsal = phase === 'rehearsal';
  const employee = data.people.get(code) ?? null;
  // 禮品關卡要即時檢查得獎名單與剩餘數量，離線時一律不記錄
  if (station.kind === 'gift') return { kind: 'error', reason: 'need_online', employee, rehearsal };
  if (!employee) return { kind: 'error', reason: 'not_in_list', employee: null, rehearsal };
  if (data.rehearsal === rehearsal && data.passed.get(station.id)?.has(code)) return { kind: 'dup', employee, rehearsal };
  return { kind: 'queue', employee, rehearsal };
}
