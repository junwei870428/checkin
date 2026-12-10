import { describe, expect, it } from 'vitest';
import type { ScanResponse } from '../src/shared/checkin';
import { phaseAfterScan } from '../src/web/components/checkin/scanRecord';

const WANG = { empNo: '001023', name: '王小明', dept: '資訊室', plant: '台中廠' };
const END = 1_800_000_000_000;
const ok = (rehearsal: boolean, scannedAt = END - 60_000): ScanResponse => ({
  status: 'ok', reason: null, rehearsal, passedCount: 1, employee: WANG, previous: null, prize: null,
  scan: { id: 'x', scannedAt, byAccount: 'XMAS-01', byHolder: '' },
});
const rejected = (reason: 'ended' | 'not_started'): ScanResponse => ({ status: 'error', reason, rehearsal: false, passedCount: 0, employee: null, scan: null, previous: null, prize: null });

describe('phaseAfterScan', () => {
  it('伺服器說尚未開始或已結束時照著改', () => {
    expect(phaseAfterScan(rejected('not_started'), 'rehearsal', END)).toBe('not_started');
    expect(phaseAfterScan(rejected('ended'), 'live', END)).toBe('ended');
  });

  it('演練紀錄代表演練中，正式紀錄代表進行中', () => {
    expect(phaseAfterScan(ok(true), 'not_started', END)).toBe('rehearsal');
    expect(phaseAfterScan(ok(false), 'rehearsal', END)).toBe('live');
  });

  it('活動結束後補登成功的正式紀錄不會把畫面改回進行中', () => {
    expect(phaseAfterScan(ok(false), 'ended', END)).toBe('ended');
  });

  it('畫面還以為進行中，但伺服器存下的時間已經在結束之後：這筆是補登，畫面改成已結束', () => {
    expect(phaseAfterScan(ok(false, END), 'live', END)).toBe('ended');
    expect(phaseAfterScan(ok(false, END + 5000), 'live', END)).toBe('ended');
    expect(phaseAfterScan(ok(false, END - 1), 'live', END)).toBe('live');
  });
});
