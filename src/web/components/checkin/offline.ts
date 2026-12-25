import { useCallback, useEffect, useRef, useState } from 'react';
import type { CheckinPerson, PassedSnapshot, ScanRequest, ScanResponse } from '../../../shared/checkin';
import { eventPhase, type EventPhase } from '../../../shared/event';
import { api, ApiError } from '../../api';
import type { OfflineData } from './offlineDecide';
import { uploadQueue, type FailedItem, type OfflineStore, type QueueItem, type ReplayOutcome } from './offlineQueue';
import { offlineKey, readStored, writeStored } from './offlineStorage';
import type { CheckinSession } from './session';

const PROBE_MS = 10_000;
const POLL_MS = 30_000;
const REPLAY_TIMEOUT_MS = 8_000;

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

export function useOffline(
  session: CheckinSession,
  stationId: string,
  initialEvent: PassedSnapshot['event'],
  onReplay: (outcomes: ReplayOutcome[]) => void,
  setPhase: (phase: EventPhase) => void,
) {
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
  const [people, setPeopleState] = useState<CheckinPerson[] | null>(null);
  const roster = useRef('');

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

  const setPeople = useCallback((list: CheckinPerson[]) => {
    data.current.people = new Map(list.map(p => [p.empNo, p]));
    setPeopleState(list);
  }, []);

  const loadPeople = useCallback(async (version: string) => {
    const list = await api.get<CheckinPerson[]>(`${apiBase}/people`);
    writeStored(offlineKey(cacheKey, 'people'), list);
    setPeople(list);
    roster.current = version;
  }, [apiBase, cacheKey, setPeople]);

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
    // 順便回報這台裝置在哪個關卡、還有幾筆沒上傳，後台的「報到人員帳號」會顯示
    const pending = storeRef.current.queue.length + storeRef.current.failed.length;
    const s = await api.get<PassedSnapshot>(`${apiBase}/passed?after=${full ? 0 : cursor.current}&station=${encodeURIComponent(stationId)}&pending=${pending}`);
    offsetRef.current = s.serverNow - Date.now();
    if (!full && s.rehearsal !== data.current.rehearsal) return refresh(true);
    setEvent(e => (e.startAt === s.event.startAt && e.endAt === s.event.endAt && e.rehearsal === s.event.rehearsal ? e : s.event));
    setPhase(eventPhase(s.event, s.serverNow));
    if (full) passedItems.current = [];
    passedItems.current.push(...s.items);
    data.current.passed = toPassed(passedItems.current);
    data.current.rehearsal = s.rehearsal;
    cursor.current = s.cursor;
    lastPoll.current = Date.now();
    savePassed();
    if (s.roster !== roster.current) await loadPeople(s.roster).catch(() => {});
  }, [apiBase, stationId, savePassed, loadPeople, setPhase]);

  const flush = useCallback(async () => {
    if (flushing.current || !storeRef.current.queue.length) return;
    flushing.current = true;
    let outcomes: ReplayOutcome[] = [];
    try {
      const round = await uploadQueue({
        store: () => storeRef.current,
        save: setStore,
        send: item => {
          const body: ScanRequest = { stationId: item.stationId, code: item.code, manual: item.manual, device: item.device, clientId: item.clientId, scannedAt: item.scannedAt };
          return api.post<ScanResponse>(`${apiBase}/scan`, body, { timeoutMs: REPLAY_TIMEOUT_MS });
        },
        nameOf: code => data.current.people.get(code)?.name ?? null,
      });
      outcomes = round.outcomes;
      for (const o of outcomes) if ('error' in o) removePassed(o.item.stationId, o.item.code);
      if (isNetworkError(round.stoppedBy)) setOn(false);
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
    const cached = readStored<CheckinPerson[]>(offlineKey(cacheKey, 'people'));
    if (cached) setPeople(cached);
    refresh(true).catch(e => { if (isNetworkError(e)) setOn(false); });
  }, [cacheKey, refresh, setOn, setPeople]);

  useEffect(() => {
    const tick = () => {
      const queued = storeRef.current.queue.length > 0;
      if (queued) void flush();
      if (!onlineRef.current && !queued) refresh().then(() => setOn(true)).catch(() => {});
      // 判定連不上、紀錄也一直傳不上去時照樣回報，後台才看得到這台還有幾筆沒上傳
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

  /** 紀錄處理完常會接著登出或關掉手機，等下一次定期回報就來不及，後台會一直顯示還有紀錄沒上傳 */
  const reportNow = useCallback(() => { refresh().catch(() => {}); }, [refresh]);

  const dequeue = useCallback((clientId: string, empNo: string | null) => {
    const item = storeRef.current.queue.find(q => q.clientId === clientId);
    if (!item) return false;
    setStore({ ...storeRef.current, queue: storeRef.current.queue.filter(q => q.clientId !== clientId) });
    if (empNo) removePassed(item.stationId, empNo);
    reportNow();
    return true;
  }, [removePassed, reportNow, setStore]);

  const resolveFailed = useCallback((clientId: string) => {
    setStore({ ...storeRef.current, failed: storeRef.current.failed.filter(f => f.clientId !== clientId) });
    reportNow();
  }, [reportNow, setStore]);

  return {
    online,
    queue: store.queue,
    failed: store.failed,
    event,
    people,
    data: data.current,
    now: () => Date.now() + offsetRef.current,
    markOffline: () => setOn(false),
    markOnline: () => { if (!onlineRef.current) setOn(true); },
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
