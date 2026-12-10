export const RETAIN_MS = 10 * 86_400_000;
export const STAFF_GRACE_HOURS = 2;
export const STAFF_GRACE_MS = STAFF_GRACE_HOURS * 3600_000;

export type Scope =
  | { type: 'all' }
  | { type: 'plants'; plants: string[] }
  | { type: 'depts'; depts: Array<[plant: string, dept: string]> }
  | { type: 'list' };

export type EventPhase = 'not_started' | 'rehearsal' | 'live' | 'ended';

export function eventPhase(e: { startAt: number; endAt: number; rehearsal: boolean }, now: number): EventPhase {
  if (now >= e.endAt) return 'ended';
  if (now < e.startAt) return e.rehearsal ? 'rehearsal' : 'not_started';
  return 'live';
}

export type StationKind = 'checkin' | 'gift';

/** souvenir：紀念品；prize：獎項，事先指定得獎人；draw：獎項，現場抽（扭蛋），刷卡時輸入抽到的編號 */
export type GiftMode = 'souvenir' | 'prize' | 'draw';

export const isPrizeMode = (m: GiftMode) => m === 'prize' || m === 'draw';

export interface StationDetail {
  id: string;
  name: string;
  kind: StationKind;
  requireCheckin: boolean;
  giftMode: GiftMode;
  giftQuantity: number | null;
  prizeCount: number;
  sortOrder: number;
  passedCount: number;
}

export interface EventDetail {
  id: string;
  name: string;
  code: string;
  ownerId: string;
  startAt: number;
  endAt: number;
  rehearsal: boolean;
  scope: Scope;
  version: number;
  memberCount: number;
  adhocCount: number;
  stations: StationDetail[];
  deleteAt: number;
  rehearsalScans: number;
}
