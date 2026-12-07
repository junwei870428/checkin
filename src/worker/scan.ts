import type { CheckinPerson, PreviousScan, ScanReason } from '../shared/checkin';
import { eventPhase, type Scope, type StationKind } from '../shared/event';
import { matchesScope } from './scope';

export interface SnapshotEmployee extends CheckinPerson {
  active: number;
}

export interface ActiveScan extends PreviousScan {
  stationId: string;
  stationKind: StationKind;
  rehearsal: boolean;
}

export interface ScanSnapshot {
  event: { startAt: number; endAt: number; rehearsal: boolean; scope: Scope };
  station: { id: string; kind: StationKind; requireCheckin: boolean };
  employee: SnapshotEmployee | null;
  isMember: boolean;
  isAdhoc: boolean;
  activeScans: ActiveScan[];
}

export type ScanDecision =
  | { kind: 'reject'; reason: Extract<ScanReason, 'ended' | 'not_started' | 'not_found'>; rehearsal: boolean }
  | { kind: 'reject'; reason: Extract<ScanReason, 'inactive' | 'out_of_scope' | 'need_checkin'>; rehearsal: boolean; employee: CheckinPerson }
  | { kind: 'dup'; rehearsal: boolean; employee: CheckinPerson; previous: PreviousScan }
  | { kind: 'insert'; rehearsal: boolean; employee: CheckinPerson };

export function decideScan(s: ScanSnapshot, now: number, receivedAt = now, opts: { allowEnded?: boolean } = {}): ScanDecision {
  const phase = eventPhase(s.event, now);
  if (phase === 'ended' && !opts.allowEnded) return { kind: 'reject', reason: 'ended', rehearsal: false };
  if (phase === 'not_started' && receivedAt < s.event.startAt) return { kind: 'reject', reason: 'not_started', rehearsal: false };
  const rehearsal = phase === 'not_started' || phase === 'rehearsal';

  const emp = s.employee;
  if (!emp) return { kind: 'reject', reason: 'not_found', rehearsal };
  const employee: CheckinPerson = { empNo: emp.empNo, name: emp.name, dept: emp.dept, plant: emp.plant };
  if (emp.active !== 1) return { kind: 'reject', reason: 'inactive', rehearsal, employee };
  if (!matchesScope(s.event.scope, emp, s.isMember, s.isAdhoc)) return { kind: 'reject', reason: 'out_of_scope', rehearsal, employee };

  const mine = s.activeScans.filter(x => x.rehearsal === rehearsal);
  const prev = mine.find(x => x.stationId === s.station.id);
  if (prev) return { kind: 'dup', rehearsal, employee, previous: { scannedAt: prev.scannedAt, byAccount: prev.byAccount, byHolder: prev.byHolder } };

  if (s.station.kind === 'gift' && s.station.requireCheckin && !mine.some(x => x.stationKind === 'checkin')) {
    return { kind: 'reject', reason: 'need_checkin', rehearsal, employee };
  }
  return { kind: 'insert', rehearsal, employee };
}
