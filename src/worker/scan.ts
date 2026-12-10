import type { CheckinPerson, PreviousScan, PrizeRef, ScanReason } from '../shared/checkin';
import { eventPhase, isPrizeMode, type GiftMode, type Scope, type StationKind } from '../shared/event';
import { matchesScope } from './scope';

export interface SnapshotEmployee extends CheckinPerson {
  active: number;
}

export interface ActiveScan extends PreviousScan {
  stationId: string;
  stationKind: StationKind;
  rehearsal: boolean;
  /** 領到的獎項編號，不是領獎紀錄時為 null */
  prizeNo: number | null;
}

/** 現場抽的獎項關卡才有：刷卡時輸入的編號查到的資料 */
export interface DrawSnapshot {
  /** 輸入的編號對應的獎項，沒有這一項時為 null */
  requested: PrizeRef | null;
  /** 這一項目前的有效領取紀錄是不是演練（可能正式、演練各一筆） */
  claimedIn: boolean[];
  /** 這位員工是不是其他「事先指定」關卡的得獎人 */
  presetWinner: boolean;
  /** 這位員工在這個關卡已領到的獎項名稱，依編號查 */
  names: Map<number, string>;
}

export interface ScanSnapshot {
  event: { startAt: number; endAt: number; rehearsal: boolean; scope: Scope };
  station: { id: string; kind: StationKind; requireCheckin: boolean; giftMode: GiftMode; giftQuantity: number | null };
  /** 這位員工在這個「事先指定」獎項關卡得到的獎項 */
  prize: PrizeRef | null;
  draw: DrawSnapshot | null;
  /** 這個關卡目前的有效紀錄數（正式、演練分開算），用來檢查紀念品是否發完 */
  issued: { formal: number; rehearsal: number };
  employee: SnapshotEmployee | null;
  isMember: boolean;
  isAdhoc: boolean;
  activeScans: ActiveScan[];
}

export type ScanDecision =
  | { kind: 'reject'; reason: Extract<ScanReason, 'ended' | 'not_started' | 'not_found'>; rehearsal: boolean }
  | { kind: 'reject'; reason: Exclude<ScanReason, 'ended' | 'not_started' | 'not_found'>; rehearsal: boolean; employee: CheckinPerson; prize?: PrizeRef | null }
  | { kind: 'dup'; rehearsal: boolean; employee: CheckinPerson; previous: PreviousScan; prize: PrizeRef | null }
  | { kind: 'insert'; rehearsal: boolean; employee: CheckinPerson; prize: PrizeRef | null };

/** 資料庫的 gift_mode 只有 souvenir、prize，現場抽是 prize 加上 prize_draw = 1 */
export const giftModeSql = (t: string) => `CASE WHEN ${t}.gift_mode = 'prize' AND ${t}.prize_draw = 1 THEN 'draw' ELSE ${t}.gift_mode END`;
export const giftModeColumns = (m: GiftMode) => ({ gift_mode: m === 'souvenir' ? 'souvenir' : 'prize', prize_draw: m === 'draw' ? 1 : 0 });

export const isPrizeStation = (st: { kind: StationKind; giftMode: GiftMode }) => st.kind === 'gift' && isPrizeMode(st.giftMode);
export const quotaOf = (st: { kind: StationKind; giftMode: GiftMode; giftQuantity: number | null }) =>
  st.kind === 'gift' && st.giftMode === 'souvenir' ? st.giftQuantity : null;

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
  const draw = s.station.kind === 'gift' && s.station.giftMode === 'draw' ? s.draw : null;
  if (prev) {
    const no = prev.prizeNo;
    const prize = draw ? (no !== null ? { no, name: draw.names.get(no) ?? '' } : null) : isPrizeStation(s.station) ? s.prize : null;
    return { kind: 'dup', rehearsal, employee, previous: { scannedAt: prev.scannedAt, byAccount: prev.byAccount, byHolder: prev.byHolder }, prize };
  }

  if (s.station.kind === 'gift' && s.station.requireCheckin && !mine.some(x => x.stationKind === 'checkin')) {
    return { kind: 'reject', reason: 'need_checkin', rehearsal, employee };
  }
  if (draw) {
    const prize = draw.requested;
    if (!prize) return { kind: 'reject', reason: 'no_such_prize', rehearsal, employee };
    if (draw.presetWinner || mine.some(x => x.prizeNo !== null)) return { kind: 'reject', reason: 'already_won', rehearsal, employee };
    if (draw.claimedIn.includes(rehearsal)) return { kind: 'reject', reason: 'prize_taken', rehearsal, employee, prize };
    return { kind: 'insert', rehearsal, employee, prize };
  }
  const prize = isPrizeStation(s.station) ? s.prize : null;
  if (isPrizeStation(s.station) && !prize) return { kind: 'reject', reason: 'not_winner', rehearsal, employee };
  if (prize && mine.some(x => x.prizeNo !== null)) return { kind: 'reject', reason: 'already_won', rehearsal, employee };
  const quota = quotaOf(s.station);
  if (quota !== null && (rehearsal ? s.issued.rehearsal : s.issued.formal) >= quota) return { kind: 'reject', reason: 'sold_out', rehearsal, employee };
  return { kind: 'insert', rehearsal, employee, prize };
}
