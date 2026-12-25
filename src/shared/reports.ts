import type { GiftMode, StationKind } from './event';

export interface ReportStation {
  id: string;
  name: string;
  kind: StationKind;
}

export interface EventSummary {
  stations: Array<ReportStation & { passed: number; giftMode: GiftMode; giftQuantity: number | null; prizeCount: number }>;
  total?: number;
  rehearsal?: Record<string, number>;
}

export interface BreakdownCounts {
  expected: number;
  passed: number[];
}

export interface BreakdownDept extends BreakdownCounts {
  dept: string;
}

export interface BreakdownPlant extends BreakdownCounts {
  plant: string;
  depts: BreakdownDept[];
}

export interface EventBreakdown {
  stations: ReportStation[];
  plants: BreakdownPlant[];
}

export interface RosterPass {
  id: string;
  at: number;
  by: string;
  byHolder: string;
  byUser: boolean;
  manual: boolean;
  prize: number | null;
}

export const rosterActor = (x: RosterPass) => (x.byUser ? x.byHolder : x.by);

/** 有正式紀錄、但目前不算參加者的原因 */
export type RosterFormer = 'inactive' | 'out_of_scope';
export const ROSTER_FORMER_TEXT: Record<RosterFormer, string> = { inactive: '已停用', out_of_scope: '不在目前名單' };

export interface RosterPerson {
  empNo: string;
  name: string;
  dept: string;
  plant: string;
  adhoc: boolean;
  former: RosterFormer | null;
  passes: Record<string, RosterPass>;
}

export interface RosterVoid {
  empNo: string;
  name: string;
  dept: string;
  plant: string;
  stationId: string;
  at: number;
  by: string;
  byHolder: string;
  voidedAt: number;
  voidedBy: string;
  voidedByHolder: string;
}

export interface EventRoster {
  stations: ReportStation[];
  people: RosterPerson[];
  voids: RosterVoid[];
}
