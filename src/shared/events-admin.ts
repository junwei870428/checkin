import type { CheckinPerson, PrizeRef } from './checkin';
import type { GiftMode, Scope, StationKind } from './event';

export const CODE_RE = /^[A-Z0-9]{2,8}$/;
export const NAME_MAX = 60;
export const STATION_NAME_MAX = 30;
export const MAX_STATIONS = 10;
export const GIFT_QUANTITY_MAX = 100_000;
export const MAX_PRIZES = 500;
export const PRIZE_NO_MAX = 9999;
export const PRIZE_NAME_MAX = 100;
export const MAX_MEMBERS = 5000;
export const STAFF_BATCH_MAX = 50;
export const startHint = (lottery: boolean) => (lottery ? '這個時間之前不能正式刷卡領獎，請填活動開始的時間' : '這個時間之前不能正式報到，請填開放入場的時間');
export const END_IN_PAST ='結束時間必須晚於現在。要提早結束請用「立即結束活動」';
export const EXTEND_IN_PAST = '新的結束時間必須晚於現在';

export interface EventListItem {
  id: string;
  name: string;
  code: string;
  ownerId: string;
  ownerName: string;
  startAt: number;
  endAt: number;
  rehearsal: boolean;
  deleteAt: number;
  total: number;
  stations: Array<{ id: string; name: string; kind: StationKind; passedCount: number }>;
}

export interface CreateEventBody {
  name: string;
  code: string;
  startAt: number;
  endAt: number;
  /** 摸彩活動：只有領獎關卡，沒有入場報到 */
  lottery?: boolean;
}

export interface StationInput {
  id?: string;
  name: string;
  requireCheckin: boolean;
  /** 沒給時沿用原本的設定（新關卡為紀念品、不限數量） */
  giftMode?: GiftMode;
  giftQuantity?: number | null;
}

export interface PrizeInput {
  no: number;
  name: string;
  winner: string | null;
}

export interface PrizeRow extends PrizeInput {
  winnerName: string | null;
  winnerDept: string | null;
  claimedAt: number | null;
}

export interface PutPrizesBody {
  prizes: PrizeInput[];
  /** 畫面載入時的清單（依編號排序，現場抽的關卡 winner 給 null）。跟資料庫現況不同就回 409，不會寫入；沒給就不比對 */
  base?: PrizeInput[];
}

/** 先選獎項再登記得獎人。同一關卡裡同名的列是同一個獎項，列數就是名額 */
export interface RegisterWinnerBody {
  name: string;
  /** 工號 */
  code: string;
}

export interface RegisterWinnerResult {
  prize: PrizeRef;
  employee: CheckinPerson;
  /** 這個人原本就登記在這個獎項，這次沒有寫入 */
  already: boolean;
  assigned: number;
  quota: number;
}

export interface UpdateEventBody {
  name: string;
  startAt: number;
  endAt: number;
  scope: Scope;
  stations: StationInput[];
  version: number;
}

/** 名單裡目前不能報到的工號 */
export interface MemberIssues {
  unknown: string[];
  inactive: string[];
}

export interface MembersPreview extends MemberIssues {
  total: number;
  added: number;
  removed: number;
  same: number;
  /** 預覽當下的名單內容，確認取代時原樣帶回 */
  snapshot: string;
}

export interface ReplaceMembersBody {
  empNos: string[];
  /** 預覽回傳的 snapshot，寫入當下的名單跟它不同就不取代 */
  snapshot?: string;
}

export interface MembersResult extends MemberIssues {
  count: number;
  active: number;
}

export interface PromoteResult {
  promoted: number;
  skipped: number;
}

export interface ScopeGroup {
  plant: string;
  dept: string;
  count: number;
}

export interface ScopeOptions {
  groups: ScopeGroup[];
  listActive?: number;
}

export function scopeCount(scope: Scope, groups: ScopeGroup[], listActive: number): number {
  const sum = (keep: (g: ScopeGroup) => boolean) => groups.reduce((n, g) => (keep(g) ? n + g.count : n), 0);
  switch (scope.type) {
    case 'all':
      return sum(() => true);
    case 'plants':
      return sum(g => scope.plants.includes(g.plant));
    case 'depts':
      return sum(g => scope.depts.some(([p, d]) => p === g.plant && d === g.dept));
    case 'list':
      return listActive;
  }
}

export interface StaffAccount {
  id: string;
  account: string;
  holder: string;
  empNo: string | null;
  disabled: boolean;
  lockUntil: number;
  /** 從來沒登入過是 null */
  lastSeen: StaffLastSeen | null;
}

export interface StaffLastSeen {
  /** 距離最後連線多久。由伺服器計算，承辦人電腦的時間不準也不會誤判斷線 */
  agoMs: number;
  /** 登入後還沒選關卡時是 null */
  station: string | null;
  /** 那台裝置還沒上傳的離線紀錄，包含上傳失敗還沒處理的 */
  pending: number;
}

export interface StaffSecret {
  id: string;
  account: string;
  holder: string;
  pin: string;
}

export const HOLDER_MAX = 20;

export interface CreateStaffBody {
  holders: string[];
}

export type StaffAction = 'disable' | 'enable' | 'unlock';

export function parseHolder(v: unknown): string | { error: string } {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return { error: '請填寫使用人姓名' };
  if (s.length > HOLDER_MAX) return { error: `使用人姓名最多 ${HOLDER_MAX} 字` };
  return s;
}
