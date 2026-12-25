import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CheckinContext, ScanResponse } from '../src/shared/checkin';
import { ApiError } from '../src/web/apiError';
import { decideOffline } from '../src/web/components/checkin/offlineDecide';
import { clearOfflineCache, offlineKey, pendingCount, queuedOnDevice, readStored, updateStoredEvent } from '../src/web/components/checkin/offlineStorage';
import {
  classifyUploadError, judgeUpload, replaySummary, settleUpload, uploadQueue,
  type FailedItem, type OfflineStore, type QueueItem, type ReplayOutcome, type StoredResponse, type UploadResult,
} from '../src/web/components/checkin/offlineQueue';

const WANG = { empNo: '001023', name: '王小明', dept: '資訊室', plant: '台中廠' };
const item = (clientId: string, code = '001023'): QueueItem => ({ clientId, stationId: 'ck', code, manual: false, device: 'mobile', scannedAt: 1_800_000_000_000 });
const http = (status: number, message = `HTTP ${status}`) => new ApiError(status, 'x', message);
const fail = (error: unknown): UploadResult => ({ ok: false, error });
const base = { rehearsal: false, passedCount: 1, prize: null };
const OK: StoredResponse = { ...base, status: 'ok', reason: null, employee: WANG, scan: { id: 'x', scannedAt: 1, byAccount: 'XMAS-01', byHolder: '' }, previous: null };
const DUP: StoredResponse = { ...base, status: 'dup', reason: null, employee: WANG, scan: null, previous: { scannedAt: 1, byAccount: 'XMAS-02', byHolder: '' } };
const ENDED: ScanResponse = { ...base, status: 'error', reason: 'ended', employee: null, scan: null, previous: null };
const NEED_CHECKIN: ScanResponse = { ...base, status: 'error', reason: 'need_checkin', employee: WANG, scan: null, previous: null };
const sent = (res: ScanResponse): UploadResult => ({ ok: true, res });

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

describe('judgeUpload', () => {
  it('伺服器存下來或別台已刷過：算是送達', () => {
    expect(judgeUpload(sent(OK))).toEqual({ kind: 'stored', res: OK });
    expect(judgeUpload(sent(DUP))).toEqual({ kind: 'stored', res: DUP });
  });

  it('伺服器回 200 但判定不成立：和永久錯誤一樣，帶著原因', () => {
    expect(judgeUpload(sent(ENDED))).toEqual({ kind: 'permanent', message: '活動已結束' });
    expect(judgeUpload(sent(NEED_CHECKIN))).toEqual({ kind: 'permanent', message: '尚未完成入場報到' });
  });

  it('HTTP 錯誤照 classifyUploadError 分類', () => {
    expect(judgeUpload(fail(http(503)))).toEqual({ kind: 'transient' });
    expect(judgeUpload(fail(http(401)))).toEqual({ kind: 'auth' });
    expect(judgeUpload(fail(http(400, '掃描時間不正確')))).toEqual({ kind: 'permanent', message: '掃描時間不正確' });
  });
});

describe('settleUpload', () => {
  const a = item('c-a');
  const b = item('c-b', '002001');
  const old: FailedItem = { ...item('c-old', '003001'), message: '這個關卡不屬於本活動', name: null };
  const store: OfflineStore = { queue: [a, b], failed: [old] };

  it('上傳成功或別台已刷過：從待上傳移除，繼續下一筆', () => {
    expect(settleUpload(store, a, sent(OK), '王小明')).toEqual({ store: { queue: [b], failed: [old] }, next: 'continue', outcome: { item: a, res: OK } });
    expect(settleUpload(store, a, sent(DUP), '王小明')).toEqual({ store: { queue: [b], failed: [old] }, next: 'continue', outcome: { item: a, res: DUP } });
  });

  it.each([
    ['網路錯誤', http(0)],
    ['伺服器 503', http(503)],
    ['被限流 429', http(429)],
    ['登入失效 401', http(401)],
  ])('%s：紀錄原封不動留在待上傳，這一輪停下來', (_, error) => {
    const step = settleUpload(store, a, fail(error), null);
    expect(step.store).toBe(store);
    expect(step).toMatchObject({ next: 'stop', outcome: null });
  });

  it('永久錯誤：移到上傳失敗清單，保留原本的內容並加上原因與姓名，繼續下一筆', () => {
    const message = '掃描時間不正確，請確認裝置的日期與時間';
    const step = settleUpload(store, a, fail(http(400, message)), '王小明');
    expect(step).toEqual({ store: { queue: [b], failed: [old, { ...a, message, name: '王小明' }] }, next: 'continue', outcome: { item: a, error: message } });
  });

  it('伺服器判定不成立（例如活動已結束）：一樣移到上傳失敗清單，不會只剩一則通知', () => {
    const step = settleUpload(store, a, sent(ENDED), '王小明');
    expect(step).toEqual({
      store: { queue: [b], failed: [old, { ...a, message: '活動已結束', name: '王小明' }] }, next: 'continue', outcome: { item: a, error: '活動已結束' },
    });
  });

  it('不認得工號時姓名是 null', () => {
    expect(settleUpload(store, b, fail(http(404, '找不到這個活動')), null).store.failed[1]).toMatchObject({ code: '002001', name: null, message: '找不到這個活動' });
  });

  it('上傳途中被使用者撤銷的那一筆被伺服器拒收：已經不在待上傳，不放進上傳失敗清單', () => {
    const voided: OfflineStore = { queue: [b], failed: [old] };
    const step = settleUpload(voided, a, fail(http(400, '這個關卡不屬於本活動')), '王小明');
    expect(step.store).toBe(voided);
    expect(step).toMatchObject({ next: 'continue', outcome: null });
  });
});

describe('uploadQueue', () => {
  const [a, b, c, d, e] = ['001023', '002001', '003001', '004001', '005001'].map((code, i) => item(`c-${i}`, code));
  const NAMES: Record<string, string> = { '002001': '李小華' };

  function device(queue: QueueItem[], reply: (q: QueueItem, dev: { store: OfflineStore }) => ScanResponse | Error) {
    const dev: { store: OfflineStore } = { store: { queue, failed: [] } };
    const sentCodes: string[] = [];
    const run = () => uploadQueue({
      store: () => dev.store,
      save: next => { dev.store = next; },
      send: async q => {
        sentCodes.push(q.code);
        const r = reply(q, dev);
        if (r instanceof Error) throw r;
        return r;
      },
      nameOf: code => NAMES[code] ?? null,
    });
    return { dev, sentCodes, run };
  }

  it('一輪補送：成功的移除、沒被收下的進失敗清單、遇到暫時性錯誤就停，後面的不送，沒有任何一筆消失', async () => {
    const busy = http(503);
    const replies: Record<string, ScanResponse | Error> = { [a.code]: OK, [b.code]: http(400, '這個關卡不屬於本活動'), [c.code]: NEED_CHECKIN, [d.code]: busy };
    const { dev, sentCodes, run } = device([a, b, c, d, e], q => replies[q.code]);
    const round = await run();
    expect(sentCodes).toEqual([a.code, b.code, c.code, d.code]);
    expect(dev.store).toEqual({
      queue: [d, e],
      failed: [{ ...b, message: '這個關卡不屬於本活動', name: '李小華' }, { ...c, message: '尚未完成入場報到', name: null }],
    });
    expect(round.outcomes).toEqual([{ item: a, res: OK }, { item: b, error: '這個關卡不屬於本活動' }, { item: c, error: '尚未完成入場報到' }]);
    expect(round.stoppedBy).toBe(busy);
  });

  it('全部送達時待上傳清空，沒有被中斷', async () => {
    const { dev, run } = device([a, b], () => OK);
    expect(await run()).toEqual({ outcomes: [{ item: a, res: OK }, { item: b, res: OK }], stoppedBy: null });
    expect(dev.store).toEqual({ queue: [], failed: [] });
  });

  it.each([
    ['連不上', http(0)],
    ['登入失效', http(401)],
    ['程式例外', new TypeError('boom')],
  ])('第一筆就遇到%s：整個待上傳原封不動，回報是什麼錯誤讓這一輪停下來', async (_, error) => {
    const { dev, sentCodes, run } = device([a, b], () => error);
    const before = dev.store;
    const round = await run();
    expect(round.outcomes).toEqual([]);
    expect(round.stoppedBy).toBe(error);
    expect(dev.store).toBe(before);
    expect(sentCodes).toEqual([a.code]);
  });

  it('前面幾筆上傳時被使用者撤銷的紀錄不會送出，也不會出現在結果裡', async () => {
    const { dev, sentCodes, run } = device([a, b, c], (q, x) => {
      if (q === a) x.store = { ...x.store, queue: x.store.queue.filter(i => i !== c) };
      return OK;
    });
    const round = await run();
    expect(sentCodes).toEqual([a.code, b.code]);
    expect(round.outcomes.map(o => o.item)).toEqual([a, b]);
    expect(dev.store).toEqual({ queue: [], failed: [] });
  });

  it('上傳途中新刷進來的紀錄留到下一輪', async () => {
    const { dev, sentCodes, run } = device([a], (_, x) => {
      x.store = { ...x.store, queue: [...x.store.queue, e] };
      return OK;
    });
    await run();
    expect(sentCodes).toEqual([a.code]);
    expect(dev.store.queue).toEqual([e]);
  });
});

describe('這台裝置上留著的離線資料', () => {
  function fakeStorage(init: Record<string, unknown>) {
    const data: Record<string, string> = Object.fromEntries(Object.entries(init).map(([k, v]) => [k, JSON.stringify(v)]));
    Object.defineProperties(data, {
      getItem: { value: (k: string) => (Object.hasOwn(data, k) ? data[k] : null) },
      setItem: { value: (k: string, v: string) => { data[k] = v; } },
      removeItem: { value: (k: string) => { delete data[k]; } },
    });
    vi.stubGlobal('localStorage', data);
    return data;
  }
  const failedItem: FailedItem = { ...item('c-f'), message: '查無此工號', name: null };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('登出時清掉名單與已通過快取，待上傳與上傳失敗的紀錄留著', () => {
    const data = fakeStorage({
      'ck.off.me': { type: 'staff' },
      [offlineKey('s1', 'queue')]: [item('c-a')],
      [offlineKey('s1', 'failed')]: [failedItem],
      [offlineKey('s1', 'people')]: [WANG],
      [offlineKey('s1', 'passed')]: { cursor: 3, rehearsal: false, items: [] },
      'ck.off.s1.ctx': {},
      'other.setting': 1,
    });
    clearOfflineCache();
    expect(Object.keys(data).sort()).toEqual(['ck.off.s1.failed', 'ck.off.s1.queue', 'other.setting']);
  });

  it('查到活動延長後存檔換成新的時間：之後斷線再進掃描頁，照樣能離線登記', () => {
    const now = 1_800_000_000_000;
    const ctx: CheckinContext = {
      event: { id: 'ev1', name: '春酒', startAt: now - 3600_000, endAt: now - 60_000, rehearsal: false },
      phase: 'ended',
      stations: [{ id: 'ck', name: '入場報到', kind: 'checkin', requireCheckin: false, giftMode: 'souvenir', giftQuantity: null, prizeCount: 0, passedCount: 5 }],
      scopeTotal: 40,
    };
    const people = { people: new Map([[WANG.empNo, WANG]]), passed: new Map(), rehearsal: false };
    const scanOffline = () => {
      const c = readStored<CheckinContext>('ck.off.s1.ctx')!;
      return decideOffline(c.event, c.stations[0]!, WANG.empNo, people, now);
    };
    fakeStorage({ 'ck.off.s1.ctx': ctx });
    expect(scanOffline()).toMatchObject({ kind: 'error', reason: 'ended' });

    updateStoredEvent('s1', { startAt: ctx.event.startAt, endAt: now + 3600_000, rehearsal: false }, 'live');
    expect(scanOffline()).toMatchObject({ kind: 'queue', employee: WANG });
    expect(readStored('ck.off.s1.ctx')).toEqual({ ...ctx, event: { ...ctx.event, endAt: now + 3600_000 }, phase: 'live' });
  });

  it('登出後才回來的查詢結果不會再存進這台裝置', () => {
    const data = fakeStorage({});
    updateStoredEvent('s1', { startAt: 1, endAt: 2, rehearsal: false }, 'ended');
    expect(Object.keys(data)).toEqual([]);
  });

  it('pendingCount 是這個帳號待上傳加上上傳失敗的筆數，沒有資料時是 0', () => {
    fakeStorage({
      [offlineKey('u.amy.ev1', 'queue')]: [item('c-a'), item('c-b')],
      [offlineKey('u.amy.ev1', 'failed')]: [failedItem],
      [offlineKey('u.amy.ev2', 'queue')]: [item('c-c')],
    });
    expect(pendingCount('u.amy.ev1')).toBe(3);
    expect(pendingCount('u.amy.ev2')).toBe(1);
    expect(pendingCount('u.bob.ev1')).toBe(0);
  });

  it('queuedOnDevice 加總這台裝置所有帳號的待上傳筆數，不算上傳失敗與其他快取', () => {
    fakeStorage({
      [offlineKey('s1', 'queue')]: [item('c-a'), item('c-b')],
      [offlineKey('u.amy.ev1', 'queue')]: [item('c-c')],
      [offlineKey('s1', 'failed')]: [failedItem],
      [offlineKey('s1', 'people')]: [WANG, WANG],
      [offlineKey('s2', 'queue')]: [],
    });
    expect(queuedOnDevice()).toBe(3);
  });
});

describe('replaySummary', () => {
  const stored = (res: StoredResponse): ReplayOutcome => ({ item: item('c-a'), res });
  const failed: ReplayOutcome = { item: item('c-b'), error: '掃描時間不正確' };

  it('全部成功', () => {
    expect(replaySummary([stored(OK), stored(OK)])).toEqual({ message: '已補送 2 筆離線紀錄', severity: 'success' });
  });

  it('別台已刷過的另外說明', () => {
    expect(replaySummary([stored(OK), stored(DUP)])).toEqual({ message: '已補送 2 筆離線紀錄，其中 1 筆別台已刷過，請看最近紀錄', severity: 'warning' });
  });

  it('上傳失敗的另外計數，不算在已補送也不叫被拒絕', () => {
    expect(replaySummary([stored(OK), stored(DUP), failed, failed])).toEqual({
      message: '已補送 2 筆離線紀錄，其中 1 筆別台已刷過，請看最近紀錄；2 筆上傳失敗，請看「上傳失敗的紀錄」', severity: 'warning',
    });
  });

  it('只有上傳失敗', () => {
    expect(replaySummary([failed])).toEqual({ message: '1 筆上傳失敗，請看「上傳失敗的紀錄」', severity: 'warning' });
  });
});
