import type { CheckinPerson, CheckinStation } from '../../../shared/checkin';
import { eventPhase } from '../../../shared/event';

export interface OfflineData {
  people: Map<string, CheckinPerson>;
  passed: Map<string, Set<string>>;
  rehearsal: boolean;
}

export type OfflineDecision =
  | { kind: 'queue'; employee: CheckinPerson; rehearsal: boolean }
  | { kind: 'dup'; employee: CheckinPerson; rehearsal: boolean }
  | { kind: 'error'; reason: 'ended' | 'not_started' | 'not_in_list' | 'need_checkin'; employee: CheckinPerson | null; rehearsal: boolean };

export function decideOffline(
  event: { startAt: number; endAt: number; rehearsal: boolean },
  station: CheckinStation,
  stations: CheckinStation[],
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
  if (!employee) return { kind: 'error', reason: 'not_in_list', employee: null, rehearsal };
  const passed = (stationId: string) => data.rehearsal === rehearsal && !!data.passed.get(stationId)?.has(code);
  if (passed(station.id)) return { kind: 'dup', employee, rehearsal };
  if (station.kind === 'gift' && station.requireCheckin) {
    const checkin = stations.find(s => s.kind === 'checkin');
    if (checkin && !passed(checkin.id)) return { kind: 'error', reason: 'need_checkin', employee, rehearsal };
  }
  return { kind: 'queue', employee, rehearsal };
}
