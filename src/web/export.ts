import { utils, type WorkBook } from 'xlsx';
import type { PrizeRow } from '../shared/events-admin';
import { ROSTER_FORMER_TEXT, type EventRoster, type RosterPerson } from '../shared/reports';
import { downloadWorkbook } from './excel';
import { fmtDateTime } from './format';

export function sheetName(name: string, used: Set<string>): string {
  const base = [...(name.replace(/[[\]:*?/\\]/g, '').replace(/^'+|'+$/g, '').trim() || '工作表')];
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? '' : `(${i})`;
    const n = base.slice(0, 31 - suffix.length).join('') + suffix;
    if (!used.has(n.toLowerCase())) {
      used.add(n.toLowerCase());
      return n;
    }
  }
}

const pct = (n: number, total: number) => (total ? `${Math.round((n / total) * 100)}%` : '');

function statsRows(r: EventRoster): Array<Array<string | number>> {
  const counts = (people: RosterPerson[]) => [
    people.length,
    ...r.stations.flatMap(s => {
      const n = people.filter(p => p.passes[s.id]).length;
      return [n, pct(n, people.length)];
    }),
  ];
  const plants = new Map<string, Map<string, RosterPerson[]>>();
  for (const p of r.people) {
    if (!plants.has(p.plant)) plants.set(p.plant, new Map());
    const depts = plants.get(p.plant)!;
    if (!depts.has(p.dept)) depts.set(p.dept, []);
    depts.get(p.dept)!.push(p);
  }
  const rows: Array<Array<string | number>> = [['廠別', '部門', '應到', ...r.stations.flatMap(s => [s.name, `${s.name}比例`])]];
  for (const [plant, depts] of plants) {
    for (const [dept, people] of depts) rows.push([plant, dept, ...counts(people)]);
    rows.push([`${plant} 小計`, '', ...counts([...depts.values()].flat())]);
  }
  rows.push(['合計', '', ...counts(r.people)]);
  return rows;
}

export const VOID_COLUMNS = ['廠別', '部門', '工號', '姓名', '關卡', '原刷卡時間', '原處理帳號', '原處理人員', '撤銷時間', '撤銷帳號', '撤銷人員'];

export function voidRows(r: EventRoster): string[][] {
  const stationName = new Map(r.stations.map(s => [s.id, s.name]));
  return r.voids.map(v => [
    v.plant, v.dept, v.empNo, v.name, stationName.get(v.stationId) ?? '',
    fmtDateTime(v.at), v.by, v.byHolder, fmtDateTime(v.voidedAt), v.voidedBy, v.voidedByHolder,
  ]);
}

export function buildRosterWorkbook(r: EventRoster): WorkBook {
  const wb = utils.book_new();
  const used = new Set<string>();
  const stats = utils.aoa_to_sheet(statsRows(r));
  stats['!cols'] = [{ wch: 14 }, { wch: 14 }, { wch: 8 }, ...r.stations.flatMap(() => [{ wch: 10 }, { wch: 8 }])];
  utils.book_append_sheet(wb, stats, sheetName('統計', used));
  const voids = utils.aoa_to_sheet([VOID_COLUMNS, ...voidRows(r)]);
  voids['!cols'] = [{ wch: 10 }, { wch: 14 }, { wch: 12 }, { wch: 10 }, { wch: 12 }, { wch: 17 }, { wch: 12 }, { wch: 10 }, { wch: 17 }, { wch: 12 }, { wch: 10 }];
  utils.book_append_sheet(wb, voids, sheetName('撤銷紀錄', used));
  for (const s of r.stations) {
    const rows = r.people.map(p => {
      const x = p.passes[s.id];
      return [p.plant, p.dept, p.empNo, p.name, x ? (x.prize ? `已領第 ${x.prize} 項` : '已通過') : '未通過', x ? fmtDateTime(x.at) : '', x?.by ?? '', x?.byHolder ?? '', x?.manual ? '是' : '', p.adhoc ? '是' : '', p.former ? ROSTER_FORMER_TEXT[p.former] : ''];
    });
    const ws = utils.aoa_to_sheet([['廠別', '部門', '工號', '姓名', '狀態', '時間', '處理帳號', '處理人員', '手動處理', '臨時加入', '人員狀態'], ...rows]);
    ws['!cols'] = [{ wch: 10 }, { wch: 14 }, { wch: 12 }, { wch: 10 }, { wch: 8 }, { wch: 17 }, { wch: 12 }, { wch: 10 }, { wch: 8 }, { wch: 8 }, { wch: 14 }];
    utils.book_append_sheet(wb, ws, sheetName(s.name, used));
  }
  return wb;
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
};

export function downloadRoster(eventName: string, r: EventRoster): void {
  downloadWorkbook(`${eventName}_報到紀錄_${today()}.xlsx`, buildRosterWorkbook(r));
}

export interface StationPrizes {
  station: string;
  prizes: PrizeRow[];
}

/** 通知領獎用的名單，同一個獎項的人排在一起。unclaimedOnly：只列還沒領的人 */
export function winnerRows(stations: StationPrizes[], unclaimedOnly: boolean): Array<Array<string | number>> {
  return stations.flatMap(({ station, prizes }) => {
    const names = [...new Set(prizes.map(p => p.name))];
    return prizes
      .filter(p => p.winner && !(unclaimedOnly && p.claimedAt !== null))
      .sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name))
      .map(p => [station, p.name, p.no, p.winner!, p.winnerName ?? '', p.winnerDept ?? '', p.claimedAt === null ? '未領' : '已領', p.claimedAt === null ? '' : fmtDateTime(p.claimedAt)]);
  });
}

export function winnersWorkbook(rows: Array<Array<string | number>>): WorkBook {
  const ws = utils.aoa_to_sheet([['關卡', '獎項', '編號', '工號', '姓名', '部門', '領取狀態', '領取時間'], ...rows]);
  ws['!cols'] = [{ wch: 14 }, { wch: 24 }, { wch: 8 }, { wch: 12 }, { wch: 12 }, { wch: 16 }, { wch: 10 }, { wch: 17 }];
  const wb = utils.book_new();
  utils.book_append_sheet(wb, ws, '得獎名單');
  return wb;
}

export function downloadWinners(eventName: string, rows: Array<Array<string | number>>, unclaimedOnly: boolean): void {
  downloadWorkbook(`${eventName}_${unclaimedOnly ? '未領取名單' : '得獎名單'}_${today()}.xlsx`, winnersWorkbook(rows));
}
