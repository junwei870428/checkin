import { SCAN_REASON_TEXT, type Device, type ScanResponse } from '../../../shared/checkin';
import { ApiError } from '../../apiError';

export interface QueueItem {
  clientId: string;
  stationId: string;
  code: string;
  manual: boolean;
  device: Device;
  scannedAt: number;
}

export interface FailedItem extends QueueItem {
  message: string;
  name: string | null;
}

export interface OfflineStore {
  queue: QueueItem[];
  failed: FailedItem[];
}

export type UploadError = { kind: 'transient' } | { kind: 'auth' } | { kind: 'permanent'; message: string };

export function classifyUploadError(e: unknown): UploadError {
  if (!(e instanceof ApiError)) return { kind: 'transient' };
  if (e.status === 401) return { kind: 'auth' };
  const retry = e.status < 400 || e.status >= 500 || e.status === 408 || e.status === 429;
  return retry ? { kind: 'transient' } : { kind: 'permanent', message: e.message };
}

export type StoredResponse = Exclude<ScanResponse, { status: 'error' }>;

export type UploadResult = { ok: true; res: ScanResponse } | { ok: false; error: unknown };

export type UploadVerdict = { kind: 'stored'; res: StoredResponse } | UploadError;

export function judgeUpload(r: UploadResult): UploadVerdict {
  if (!r.ok) return classifyUploadError(r.error);
  return r.res.status === 'error' ? { kind: 'permanent', message: SCAN_REASON_TEXT[r.res.reason] } : { kind: 'stored', res: r.res };
}

export type ReplayOutcome = { item: QueueItem; res: StoredResponse } | { item: QueueItem; error: string };

export interface UploadStep {
  store: OfflineStore;
  next: 'continue' | 'stop';
  outcome: ReplayOutcome | null;
}

export function settleUpload(store: OfflineStore, item: QueueItem, r: UploadResult, name: string | null): UploadStep {
  const v = judgeUpload(r);
  if (v.kind === 'transient' || v.kind === 'auth') return { store, next: 'stop', outcome: null };
  const queue = store.queue.filter(q => q.clientId !== item.clientId);
  if (v.kind === 'stored') return { store: { ...store, queue }, next: 'continue', outcome: { item, res: v.res } };
  if (queue.length === store.queue.length) return { store, next: 'continue', outcome: null };
  const failed: FailedItem = { ...item, message: v.message, name };
  return { store: { queue, failed: [...store.failed, failed] }, next: 'continue', outcome: { item, error: v.message } };
}

export interface UploadIO {
  store: () => OfflineStore;
  save: (next: OfflineStore) => void;
  send: (item: QueueItem) => Promise<ScanResponse>;
  nameOf: (code: string) => string | null;
}

export async function uploadQueue(io: UploadIO): Promise<{ outcomes: ReplayOutcome[]; stoppedBy: unknown }> {
  const outcomes: ReplayOutcome[] = [];
  for (const item of [...io.store().queue]) {
    if (!io.store().queue.some(q => q.clientId === item.clientId)) continue;
    let result: UploadResult;
    try {
      result = { ok: true, res: await io.send(item) };
    } catch (error) {
      result = { ok: false, error };
    }
    const step = settleUpload(io.store(), item, result, io.nameOf(item.code));
    io.save(step.store);
    if (step.outcome) outcomes.push(step.outcome);
    if (step.next === 'stop') return { outcomes, stoppedBy: result.ok ? null : result.error };
  }
  return { outcomes, stoppedBy: null };
}

export function replaySummary(outcomes: ReplayOutcome[]): { message: string; severity: 'success' | 'warning' } {
  const failed = outcomes.filter(o => 'error' in o).length;
  const dup = outcomes.filter(o => 'res' in o && o.res.status === 'dup').length;
  const sent = outcomes.length - failed;
  const message = [
    sent && `已補送 ${sent} 筆離線紀錄${dup ? `，其中 ${dup} 筆別台已刷過，請看最近紀錄` : ''}`,
    failed && `${failed} 筆上傳失敗，請看「上傳失敗的紀錄」`,
  ].filter(Boolean).join('；');
  return { message, severity: dup || failed ? 'warning' : 'success' };
}
