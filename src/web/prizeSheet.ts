import { read, utils, type WorkBook } from 'xlsx';
import { PRIZE_NAME_MAX, type PrizeInput } from '../shared/events-admin';
import { FIELD_ALIASES, normHeader, sheetRows } from './excel';

const COLUMNS = {
  no: ['編號', '獎項編號', '項次', '序號', 'no'],
  name: ['獎項', '獎項名稱', '獎品', '獎品名稱', '品名', 'prize'],
  winner: [...FIELD_ALIASES.empNo, '得獎工號', '得獎人工號', '中獎工號'],
};

export type PrizeSheet = { ok: true; prizes: PrizeInput[] } | { ok: false; error: string };

/** 讀取獎項 Excel：編號、獎項、工號三欄，工號可以空白（還沒抽出） */
export function parsePrizeWorkbook(wb: WorkBook): PrizeSheet {
  const rows = sheetRows(wb.Sheets[wb.SheetNames[0]]).filter(x => x.cells.some(v => v !== ''));
  if (!rows.length) return { ok: false, error: '檔案裡沒有資料' };
  const [header, ...body] = rows;
  const col = (aliases: string[]) => header.cells.findIndex(h => aliases.some(a => normHeader(a) === normHeader(h)));
  const no = col(COLUMNS.no);
  const name = col(COLUMNS.name);
  const winner = col(COLUMNS.winner);
  const missing = [no < 0 && '編號', name < 0 && '獎項'].filter(Boolean);
  if (missing.length) return { ok: false, error: `找不到這些欄位：${missing.join('、')}。第一列要有「編號」「獎項」，得獎人放在「工號」欄` };
  const prizes: PrizeInput[] = [];
  for (const x of body) {
    const n = Number(x.cells[no]);
    if (!/^\d+$/.test(x.cells[no]) || n < 1) return { ok: false, error: `第 ${x.r} 列的編號「${x.cells[no]}」不是正整數` };
    const len = x.cells[name].trim().length;
    if (len > PRIZE_NAME_MAX) return { ok: false, error: `第 ${x.r} 列的獎項名稱太長（${len} 個字，最多 ${PRIZE_NAME_MAX} 個字）` };
    prizes.push({ no: n, name: x.cells[name], winner: winner < 0 ? null : x.cells[winner] || null });
  }
  return { ok: true, prizes };
}

export async function parsePrizeFile(file: File): Promise<PrizeSheet> {
  return parsePrizeWorkbook(read(await file.arrayBuffer(), { type: 'array' }));
}

export type PrizeSheetRow = PrizeInput & { winnerName?: string | null; winnerDept?: string | null };

/** draw：現場抽的關卡，工號欄是實際領取的人，標題寫清楚匯入時不會用到。姓名、部門只是給人看，匯入時不讀 */
export function prizeTemplate(prizes: PrizeSheetRow[], draw = false): WorkBook {
  const rows: PrizeSheetRow[] = prizes.length ? prizes : [1, 2, 3].map(n => ({ no: n, name: `獎項名稱 ${n}`, winner: null }));
  const ws = utils.aoa_to_sheet([
    ['編號', '獎項', draw ? '領獎工號（現場抽自動登記，匯入時不會用到）' : '工號', '姓名', '部門'],
    ...rows.map(p => [p.no, p.name, p.winner ?? '', p.winnerName ?? '', p.winnerDept ?? '']),
  ]);
  ws['!cols'] = [{ wch: 8 }, { wch: 30 }, { wch: 14 }, { wch: 12 }, { wch: 16 }];
  const wb = utils.book_new();
  utils.book_append_sheet(wb, ws, '獎項');
  return wb;
}
