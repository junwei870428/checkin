import type { Device, ScanResponse } from '../../../shared/checkin';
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

export type UploadResult = { ok: true } | { ok: false; error: unknown; name: string | null };

export interface UploadStep {
  store: OfflineStore;
  next: 'continue' | 'stop';
  failed: FailedItem | null;
}

export function settleUpload(store: OfflineStore, item: QueueItem, r: UploadResult): UploadStep {
  const queue = store.queue.filter(q => q.clientId !== item.clientId);
  if (r.ok) return { store: { ...store, queue }, next: 'continue', failed: null };
  const e = classifyUploadError(r.error);
  if (e.kind !== 'permanent') return { store, next: 'stop', failed: null };
  const failed: FailedItem = { ...item, message: e.message, name: r.name };
  return { store: { queue, failed: [...store.failed, failed] }, next: 'continue', failed };
}

export type ReplayOutcome = { item: QueueItem; res: ScanResponse } | { item: QueueItem; error: string };

export function replaySummary(outcomes: ReplayOutcome[]): { message: string; severity: 'success' | 'warning' } {
  let dup = 0;
  let rejected = 0;
  let failed = 0;
  for (const o of outcomes) {
    if ('error' in o) failed++;
    else if (o.res.status === 'dup') dup++;
    else if (o.res.status === 'error') rejected++;
  }
  const sent = outcomes.length - failed;
  const notes = [dup && `其中 ${dup} 筆別台已刷過`, rejected && `${rejected} 筆被拒絕`].filter(Boolean).join('，');
  const message = [
    sent && `已補送 ${sent} 筆離線紀錄${notes ? `，${notes}，請看最近紀錄` : ''}`,
    failed && `${failed} 筆上傳失敗，請看「上傳失敗的紀錄」`,
  ].filter(Boolean).join('；');
  return { message, severity: notes || failed ? 'warning' : 'success' };
}
