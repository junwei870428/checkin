import type { StationKind } from './event';

export interface ReportStation {
  id: string;
  name: string;
  kind: StationKind;
}

export interface EventSummary {
  stations: Array<ReportStation & { passed: number }>;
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
  at: number;
  by: string;
  byHolder: string;
  manual: boolean;
}

export interface RosterPerson {
  empNo: string;
  name: string;
  dept: string;
  plant: string;
  adhoc: boolean;
  passes: Record<string, RosterPass>;
}

export interface EventRoster {
  stations: ReportStation[];
  people: RosterPerson[];
}
