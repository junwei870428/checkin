import type { EventPhase, GiftMode } from './event';
import type { StaffMe, StationInfo } from './types';

export type ScanReason =
  | 'ended' | 'not_started' | 'not_found' | 'inactive' | 'out_of_scope' | 'need_checkin' | 'not_winner' | 'sold_out'
  | 'no_such_prize' | 'prize_taken' | 'already_won';

export const SCAN_REASON_TEXT: Record<ScanReason, string> = {
  ended: '活動已結束',
  not_started: '活動尚未開始',
  not_found: '查無此工號',
  inactive: '此工號已停用',
  out_of_scope: '不在本活動名單',
  need_checkin: '尚未完成入場報到',
  not_winner: '不在得獎名單',
  sold_out: '禮品已發完',
  no_such_prize: '沒有這個獎項編號',
  prize_taken: '這個獎項已經發出',
  already_won: '此人已經得過獎',
};

export const GIFT_ONLINE_ONLY = '禮品關卡需要連線才能登記，請恢復連線後重新刷卡';

export interface PrizeRef {
  no: number;
  name: string;
}

export const prizeLabel = (p: PrizeRef) => `第 ${p.no} 項：${p.name}`;

/** 結果畫面的大字：「二獎 氣炸鍋」拆成「二獎」「氣炸鍋」兩行，最後一行是編號，例如「(02)」 */
export function prizeLines(p: PrizeRef): string[] {
  const m = /^(\S*獎)\s+(.+)$/.exec(p.name.trim());
  return [...(m ? [m[1], m[2]] : [p.name.trim()]), `(${String(p.no).padStart(2, '0')})`];
}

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
  /** 現場抽的獎項關卡：扭蛋上的編號 */
  prizeNo?: number;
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

export type ScanResponse = { rehearsal: boolean; passedCount: number; prize: PrizeRef | null } & (
  | { status: 'ok'; reason: null; employee: CheckinPerson; scan: ScanRef; previous: null }
  | { status: 'dup'; reason: null; employee: CheckinPerson; scan: null; previous: PreviousScan }
  | { status: 'error'; reason: 'ended' | 'not_started' | 'not_found'; employee: null; scan: null; previous: null }
  | { status: 'error'; reason: Exclude<ScanReason, 'ended' | 'not_started' | 'not_found'>; employee: CheckinPerson; scan: null; previous: null }
);

export interface VoidRequest {
  scanId: string;
}

export interface VoidResponse {
  passedCount: number;
}

export interface CheckinStation extends StationInfo {
  passedCount: number;
  giftMode: GiftMode;
  giftQuantity: number | null;
  prizeCount: number;
}

export interface CheckinContext {
  event: StaffMe['event'];
  phase: EventPhase;
  stations: CheckinStation[];
  scopeTotal: number;
}
