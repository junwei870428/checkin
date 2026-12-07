import { describe, expect, it } from 'vitest';
import type { ScanResponse } from '../src/shared/checkin';
import { phaseAfterScan } from '../src/web/components/checkin/scanRecord';

const WANG = { empNo: '001023', name: '王小明', dept: '資訊室', plant: '台中廠' };
const ok = (rehearsal: boolean): ScanResponse => ({
  status: 'ok', reason: null, rehearsal, passedCount: 1, employee: WANG, previous: null,
  scan: { id: 'x', scannedAt: 1, byAccount: 'XMAS-01', byHolder: '' },
});
const rejected = (reason: 'ended' | 'not_started'): ScanResponse => ({ status: 'error', reason, rehearsal: false, passedCount: 0, employee: null, scan: null, previous: null });

describe('phaseAfterScan', () => {
  it('伺服器說尚未開始或已結束時照著改', () => {
    expect(phaseAfterScan(rejected('not_started'), 'rehearsal')).toBe('not_started');
    expect(phaseAfterScan(rejected('ended'), 'live')).toBe('ended');
  });

  it('演練紀錄代表演練中，正式紀錄代表進行中', () => {
    expect(phaseAfterScan(ok(true), 'not_started')).toBe('rehearsal');
    expect(phaseAfterScan(ok(false), 'rehearsal')).toBe('live');
  });

  it('活動結束後補登成功的正式紀錄不會把畫面改回進行中', () => {
    expect(phaseAfterScan(ok(false), 'ended')).toBe('ended');
  });
});
