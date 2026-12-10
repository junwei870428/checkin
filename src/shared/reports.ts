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

export interface RosterPerson {
  empNo: string;
  name: string;
  dept: string;
  plant: string;
  adhoc: boolean;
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
