import { describe, expect, it } from 'vitest';
import type { ScanResponse } from '../src/shared/checkin';
import { ApiError } from '../src/web/apiError';
import {
  classifyUploadError, replaySummary, settleUpload,
  type FailedItem, type OfflineStore, type QueueItem, type ReplayOutcome, type UploadResult,
} from '../src/web/components/checkin/offlineQueue';

const WANG = { empNo: '001023', name: '王小明', dept: '資訊室', plant: '台中廠' };
const item = (clientId: string, code = '001023'): QueueItem => ({ clientId, stationId: 'ck', code, manual: false, device: 'mobile', scannedAt: 1_800_000_000_000 });
const http = (status: number, message = `HTTP ${status}`) => new ApiError(status, 'x', message);
const fail = (error: unknown, name: string | null = null): UploadResult => ({ ok: false, error, name });

describe('classifyUploadError', () => {
  it.each([
    ['連不上或逾時', 0],
    ['408', 408],
    ['429', 429],
    ['500', 500],
    ['502', 502],
    ['503', 503],
    ['599', 599],
  ])('%s 是暫時性錯誤，之後再試', (_, status) => {
    expect(classifyUploadError(http(status))).toEqual({ kind: 'transient' });
  });

  it('401 是登入失效', () => {
    expect(classifyUploadError(http(401))).toEqual({ kind: 'auth' });
  });

  it.each([400, 403, 404, 409, 413, 422])('%i 是永久錯誤，帶著伺服器的說明', status => {
    expect(classifyUploadError(http(status, '掃描時間不正確'))).toEqual({ kind: 'permanent', message: '掃描時間不正確' });
  });

  it('不是 API 回應的例外當成暫時性錯誤，紀錄不能因此被丟掉', () => {
    expect(classifyUploadError(new TypeError('boom'))).toEqual({ kind: 'transient' });
    expect(classifyUploadError(undefined)).toEqual({ kind: 'transient' });
  });
});

describe('settleUpload', () => {
  const a = item('c-a');
  const b = item('c-b', '002001');
  const old: FailedItem = { ...item('c-old', '003001'), message: '這個關卡不屬於本活動', name: null };
  const store: OfflineStore = { queue: [a, b], failed: [old] };

  it('上傳成功：從待上傳移除，繼續下一筆', () => {
    expect(settleUpload(store, a, { ok: true })).toEqual({ store: { queue: [b], failed: [old] }, next: 'continue', failed: null });
  });

  it.each([
    ['網路錯誤', http(0)],
    ['伺服器 503', http(503)],
    ['被限流 429', http(429)],
    ['登入失效 401', http(401)],
  ])('%s：紀錄原封不動留在待上傳，這一輪停下來', (_, error) => {
    const step = settleUpload(store, a, fail(error));
    expect(step.store).toBe(store);
    expect(step).toMatchObject({ next: 'stop', failed: null });
  });

  it('永久錯誤：移到上傳失敗清單，保留原本的內容並加上原因與姓名，繼續下一筆', () => {
    const step = settleUpload(store, a, fail(http(400, '掃描時間不正確，請確認裝置的日期與時間'), '王小明'));
    const failed = { ...a, message: '掃描時間不正確，請確認裝置的日期與時間', name: '王小明' };
    expect(step).toEqual({ store: { queue: [b], failed: [old, failed] }, next: 'continue', failed });
  });

  it('不認得工號時姓名是 null', () => {
    expect(settleUpload(store, b, fail(http(404, '找不到這個活動'))).failed).toMatchObject({ code: '002001', name: null, message: '找不到這個活動' });
  });

  it('一輪補送：成功的移除、永久錯誤的進失敗清單、遇到暫時性錯誤就停，沒有任何一筆消失', () => {
    const c = item('c-c', '003001');
    const d = item('c-d', '004001');
    const results: UploadResult[] = [{ ok: true }, fail(http(400, '這個關卡不屬於本活動'), '李小華'), fail(http(503)), { ok: true }];
    let s: OfflineStore = { queue: [a, b, c, d], failed: [] };
    for (const [i, q] of [a, b, c, d].entries()) {
      const step = settleUpload(s, q, results[i]);
      s = step.store;
      if (step.next === 'stop') break;
    }
    expect(s).toEqual({ queue: [c, d], failed: [{ ...b, message: '這個關卡不屬於本活動', name: '李小華' }] });
  });
});

describe('replaySummary', () => {
  const base = { rehearsal: false, passedCount: 1 };
  const ok: ScanResponse = { ...base, status: 'ok', reason: null, employee: WANG, scan: { id: 'x', scannedAt: 1, byAccount: 'XMAS-01', byHolder: '' }, previous: null };
  const dup: ScanResponse = { ...base, status: 'dup', reason: null, employee: WANG, scan: null, previous: { scannedAt: 1, byAccount: 'XMAS-02', byHolder: '' } };
  const rejected: ScanResponse = { ...base, status: 'error', reason: 'ended', employee: null, scan: null, previous: null };
  const sent = (res: ScanResponse): ReplayOutcome => ({ item: item('c-a'), res });
  const failed: ReplayOutcome = { item: item('c-b'), error: '掃描時間不正確' };

  it('全部成功', () => {
    expect(replaySummary([sent(ok), sent(ok)])).toEqual({ message: '已補送 2 筆離線紀錄', severity: 'success' });
  });

  it('別台已刷過與被拒絕的分開說明', () => {
    expect(replaySummary([sent(ok), sent(dup), sent(rejected)])).toEqual({
      message: '已補送 3 筆離線紀錄，其中 1 筆別台已刷過，1 筆被拒絕，請看最近紀錄', severity: 'warning',
    });
  });

  it('上傳失敗的另外計數，不算在已補送也不叫被拒絕', () => {
    expect(replaySummary([sent(ok), sent(dup), failed, failed])).toEqual({
      message: '已補送 2 筆離線紀錄，其中 1 筆別台已刷過，請看最近紀錄；2 筆上傳失敗，請看「上傳失敗的紀錄」', severity: 'warning',
    });
  });

  it('只有上傳失敗', () => {
    expect(replaySummary([failed])).toEqual({ message: '1 筆上傳失敗，請看「上傳失敗的紀錄」', severity: 'warning' });
  });
});
