import { useCallback, useEffect, useRef, useState } from 'react';
import type { PassedSnapshot, ScanRequest, ScanResponse } from '../../../shared/checkin';
import { api, ApiError } from '../../api';
import { loadPeople } from './data';
import type { OfflineData } from './offlineDecide';
import { settleUpload, type FailedItem, type OfflineStore, type QueueItem, type ReplayOutcome, type UploadResult } from './offlineQueue';
import type { CheckinSession } from './session';

const PROBE_MS = 10_000;
const POLL_MS = 30_000;
const REPLAY_TIMEOUT_MS = 8_000;

export const offlineKey = (cacheKey: string, name: 'queue' | 'failed' | 'people' | 'passed') => `ck.off.${cacheKey}.${name}`;

export function readStored<T>(key: string): T | null {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}

export function writeStored(key: string, v: unknown) {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(v));
  } catch {
  }
}

const storedLength = (key: string) => readStored<unknown[]>(key)?.length ?? 0;

export const pendingCount = (cacheKey: string) => storedLength(offlineKey(cacheKey, 'queue')) + storedLength(offlineKey(cacheKey, 'failed'));

export function queuedOnDevice(): number {
  try {
    return Object.keys(localStorage).filter(k => /^ck\.off\..+\.queue$/.test(k)).reduce((n, k) => n + storedLength(k), 0);
  } catch {
    return 0;
  }
}

export const isNetworkError = (e: unknown) => e instanceof ApiError && e.status === 0;

export function newClientId(): string {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return `c-${Array.from(b, x => x.toString(16).padStart(2, '0')).join('')}`;
}

interface StoredPassed {
  cursor: number;
  rehearsal: boolean;
  items: Array<[string, string]>;
}

function toPassed(items: Array<[string, string]>): Map<string, Set<string>> {
  const m = new Map<string, Set<string>>();
  for (const [s, e] of items) {
    if (!m.has(s)) m.set(s, new Set());
    m.get(s)!.add(e);
  }
  return m;
}

export function useOffline(session: CheckinSession, initialEvent: PassedSnapshot['event'], onReplay: (outcomes: ReplayOutcome[]) => void) {
  const { apiBase, cacheKey } = session;
  const [online, setOnline] = useState(true);
  const [event, setEvent] = useState(initialEvent);
  const [store, setStoreState] = useState<OfflineStore>(() => ({
    queue: readStored<QueueItem[]>(offlineKey(cacheKey, 'queue')) ?? [],
    failed: readStored<FailedItem[]>(offlineKey(cacheKey, 'failed')) ?? [],
  }));
  const storeRef = useRef(store);
  const onlineRef = useRef(online);
  const offsetRef = useRef(0);
  const flushing = useRef(false);
  const lastPoll = useRef(0);
  const onReplayRef = useRef(onReplay);
  onReplayRef.current = onReplay;

  const [stored] = useState(() => readStored<StoredPassed>(offlineKey(cacheKey, 'passed')));
  const cursor = useRef(stored?.cursor ?? 0);
  const passedItems = useRef<Array<[string, string]>>(stored?.items ?? []);
  const data = useRef<OfflineData>({ people: new Map(), passed: toPassed(passedItems.current), rehearsal: stored?.rehearsal ?? false });

  const setStore = useCallback((next: OfflineStore) => {
    const prev = storeRef.current;
    storeRef.current = next;
    setStoreState(next);
    if (next.failed !== prev.failed) writeStored(offlineKey(cacheKey, 'failed'), next.failed);
    if (next.queue !== prev.queue) writeStored(offlineKey(cacheKey, 'queue'), next.queue);
  }, [cacheKey]);

  const setOn = useCallback((v: boolean) => {
    onlineRef.current = v;
    setOnline(v);
  }, []);

  const savePassed = useCallback(() => {
    writeStored(offlineKey(cacheKey, 'passed'), { cursor: cursor.current, rehearsal: data.current.rehearsal, items: passedItems.current });
  }, [cacheKey]);

  const addPassed = useCallback((stationId: string, empNo: string) => {
    const set = data.current.passed.get(stationId) ?? new Set<string>();
    if (set.has(empNo)) return;
    set.add(empNo);
    data.current.passed.set(stationId, set);
    passedItems.current.push([stationId, empNo]);
    savePassed();
  }, [savePassed]);

  const removePassed = useCallback((stationId: string, empNo: string) => {
    data.current.passed.get(stationId)?.delete(empNo);
    passedItems.current = passedItems.current.filter(([s, e]) => !(s === stationId && e === empNo));
    savePassed();
  }, [savePassed]);

  const refresh = useCallback(async (full = false) => {
    const s = await api.get<PassedSnapshot>(`${apiBase}/passed?after=${full ? 0 : cursor.current}`);
    offsetRef.current = s.serverNow - Date.now();
    if (!full && s.rehearsal !== data.current.rehearsal) return refresh(true);
    setEvent(e => (e.startAt === s.event.startAt && e.endAt === s.event.endAt && e.rehearsal === s.event.rehearsal ? e : s.event));
    if (full) passedItems.current = [];
    passedItems.current.push(...s.items);
    data.current.passed = toPassed(passedItems.current);
    data.current.rehearsal = s.rehearsal;
    cursor.current = s.cursor;
    lastPoll.current = Date.now();
    savePassed();
  }, [apiBase, savePassed]);

  const flush = useCallback(async () => {
    if (flushing.current || !storeRef.current.queue.length) return;
    flushing.current = true;
    const outcomes: ReplayOutcome[] = [];
    try {
      for (const item of [...storeRef.current.queue]) {
        const body: ScanRequest = { stationId: item.stationId, code: item.code, manual: item.manual, device: item.device, clientId: item.clientId, scannedAt: item.scannedAt };
        let result: UploadResult;
        try {
          result = { ok: true, res: await api.post<ScanResponse>(`${apiBase}/scan`, body, { timeoutMs: REPLAY_TIMEOUT_MS }) };
        } catch (error) {
          result = { ok: false, error };
        }
        const step = settleUpload(storeRef.current, item, result, data.current.people.get(item.code)?.name ?? null);
        setStore(step.store);
        if (step.outcome) {
          outcomes.push(step.outcome);
          if ('error' in step.outcome) removePassed(item.stationId, item.code);
        }
        if (step.next === 'stop') {
          if (!result.ok && isNetworkError(result.error)) setOn(false);
          break;
        }
      }
      if (!storeRef.current.queue.length) {
        setOn(true);
        await refresh().catch(() => {});
      }
    } finally {
      flushing.current = false;
      if (outcomes.length) onReplayRef.current(outcomes);
    }
  }, [apiBase, refresh, removePassed, setOn, setStore]);

  useEffect(() => {
    loadPeople(session).then(list => { data.current.people = new Map(list.map(p => [p.empNo, p])); }).catch(() => {});
    refresh(true).catch(e => { if (isNetworkError(e)) setOn(false); });
  }, [session, refresh, setOn]);

  useEffect(() => {
    const tick = () => {
      if (storeRef.current.queue.length) void flush();
      else if (!onlineRef.current) refresh().then(() => setOn(true)).catch(() => {});
      else if (Date.now() - lastPoll.current >= POLL_MS) refresh().catch(e => { if (isNetworkError(e)) setOn(false); });
    };
    const t = setInterval(tick, PROBE_MS);
    window.addEventListener('online', tick);
    return () => {
      clearInterval(t);
      window.removeEventListener('online', tick);
    };
  }, [flush, refresh, setOn]);

  const enqueue = useCallback((item: QueueItem, empNo: string) => {
    setStore({ ...storeRef.current, queue: [...storeRef.current.queue, item] });
    addPassed(item.stationId, empNo);
  }, [addPassed, setStore]);

  const dequeue = useCallback((clientId: string, empNo: string | null) => {
    const item = storeRef.current.queue.find(q => q.clientId === clientId);
    if (!item) return false;
    setStore({ ...storeRef.current, queue: storeRef.current.queue.filter(q => q.clientId !== clientId) });
    if (empNo) removePassed(item.stationId, empNo);
    return true;
  }, [removePassed, setStore]);

  const resolveFailed = useCallback((clientId: string) => {
    setStore({ ...storeRef.current, failed: storeRef.current.failed.filter(f => f.clientId !== clientId) });
  }, [setStore]);

  return {
    online,
    queue: store.queue,
    failed: store.failed,
    event,
    data: data.current,
    now: () => Date.now() + offsetRef.current,
    markOffline: () => setOn(false),
    notePassed: (stationId: string, empNo: string, rehearsal: boolean) => {
      if (rehearsal === data.current.rehearsal) addPassed(stationId, empNo);
    },
    removePassed: (stationId: string, empNo: string, rehearsal: boolean) => {
      if (rehearsal === data.current.rehearsal) removePassed(stationId, empNo);
    },
    enqueue,
    dequeue,
    resolveFailed,
  };
}
