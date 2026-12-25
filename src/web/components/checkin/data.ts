import { useEffect, useState } from 'react';
import type { CheckinContext, PassedSnapshot } from '../../../shared/checkin';
import { eventPhase, type EventPhase } from '../../../shared/event';
import { api, ApiError } from '../../api';
import { offlineKey, updateStoredEvent } from './offlineStorage';
import type { CheckinSession } from './session';

const ctxKey = (cacheKey: string) => offlineKey(cacheKey, 'ctx');
function stored<T>(key: string): T | null {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}
function store(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
  }
}
const offlineFallback = <T>(key: string) => (e: unknown): T => {
  const v = e instanceof ApiError && e.status === 0 ? stored<T>(key) : null;
  if (v) return v;
  throw e;
};

export type Loaded<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: T };

export function errorMessage(e: unknown, fallback = '系統發生錯誤，請稍後再試'): string {
  return e instanceof ApiError ? e.message : fallback;
}

export function useLoad<T>(load: () => Promise<T>) {
  const [state, setState] = useState<Loaded<T>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    load().then(
      data => { if (alive) setState({ status: 'ready', data }); },
      (e: unknown) => { if (alive) setState({ status: 'error', message: errorMessage(e) }); },
    );
    return () => { alive = false; };
  }, [attempt]);
  const retry = () => {
    setState({ status: 'loading' });
    setAttempt(n => n + 1);
  };
  return { state, retry };
}

export function updateCachedCount(cacheKey: string, stationId: string, passedCount: number) {
  const c = stored<CheckinContext>(ctxKey(cacheKey));
  const s = c?.stations.find(x => x.id === stationId);
  if (!c || !s) return;
  s.passedCount = passedCount;
  store(ctxKey(cacheKey), c);
}

/** 網路卡住時不會自己失敗，等太久就放棄，改用這台裝置存的資料或顯示重試 */
const CONTEXT_TIMEOUT_MS = 10_000;

export const fetchCheckinContext = ({ apiBase, cacheKey }: CheckinSession) =>
  api.get<CheckinContext>(`${apiBase}/context`, { timeoutMs: CONTEXT_TIMEOUT_MS })
    .then(c => { store(ctxKey(cacheKey), c); return c; });

export const loadCheckinContext = (session: CheckinSession) =>
  fetchCheckinContext(session).catch(offlineFallback<CheckinContext>(ctxKey(session.cacheKey)));

const EVENT_POLL_MS = 30_000;

/** 選關卡頁定期問活動時間，承辦人延長或提早結束時不用重新整理。after 給最大值，不會帶回任何報到紀錄 */
export function useEventPoll({ apiBase, cacheKey }: CheckinSession) {
  const [live, setLive] = useState<{ event: PassedSnapshot['event']; phase: EventPhase; clockOffset: number } | null>(null);
  useEffect(() => {
    const t = setInterval(() => {
      api.get<PassedSnapshot>(`${apiBase}/passed?after=${Number.MAX_SAFE_INTEGER}`, { timeoutMs: CONTEXT_TIMEOUT_MS }).then(
        s => {
          const phase = eventPhase(s.event, s.serverNow);
          setLive({ event: s.event, phase, clockOffset: s.serverNow - Date.now() });
          updateStoredEvent(cacheKey, s.event, phase);
        },
        () => {},
      );
    }, EVENT_POLL_MS);
    return () => clearInterval(t);
  }, [apiBase, cacheKey]);
  return live;
}
