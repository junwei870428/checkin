import type { EventPhase } from './event';
import type { StaffMe, StationInfo } from './types';

export type ScanReason = 'ended' | 'not_started' | 'not_found' | 'inactive' | 'out_of_scope' | 'need_checkin';

export const SCAN_REASON_TEXT: Record<ScanReason, string> = {
  ended: '活動已結束',
  not_started: '活動尚未開始',
  not_found: '查無此工號',
  inactive: '此工號已停用',
  out_of_scope: '不在本活動名單',
  need_checkin: '尚未完成入場報到',
};

export type Device = 'mobile' | 'desktop';

export interface CheckinPerson {
  empNo: string;
  name: string;
  dept: string;
  plant: string;
}

export interface ScanRequest {
  stationId: string;
  code: string;
  manual?: boolean;
  device?: Device;
  clientId?: string;
  scannedAt?: number;
}

export interface PassedSnapshot {
  cursor: number;
  rehearsal: boolean;
  event: { startAt: number; endAt: number; rehearsal: boolean };
  serverNow: number;
  roster: string;
  items: Array<[string, string]>;
}

export interface ScanRef {
  id: string;
  scannedAt: number;
  byAccount: string;
  byHolder: string;
}

export interface PreviousScan {
  scannedAt: number;
  byAccount: string;
  byHolder: string;
}

export const staffLabel = (account: string, holder: string) => (holder ? `${account}（${holder}）` : account);

export type ScanResponse = { rehearsal: boolean; passedCount: number } & (
  | { status: 'ok'; reason: null; employee: CheckinPerson; scan: ScanRef; previous: null }
  | { status: 'dup'; reason: null; employee: CheckinPerson; scan: null; previous: PreviousScan }
  | { status: 'error'; reason: 'ended' | 'not_started' | 'not_found'; employee: null; scan: null; previous: null }
  | { status: 'error'; reason: 'inactive' | 'out_of_scope' | 'need_checkin'; employee: CheckinPerson; scan: null; previous: null }
);

export interface VoidRequest {
  scanId: string;
}

export interface VoidResponse {
  passedCount: number;
}

export interface CheckinStation extends StationInfo {
  passedCount: number;
}

export interface CheckinContext {
  event: StaffMe['event'];
  phase: EventPhase;
  stations: CheckinStation[];
  scopeTotal: number;
}
