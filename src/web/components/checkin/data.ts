import { useEffect, useState } from 'react';
import type { CheckinContext, CheckinPerson } from '../../../shared/checkin';
import { api, ApiError } from '../../api';
import type { CheckinSession } from './session';

const ctxKey = (cacheKey: string) => `ck.off.${cacheKey}.ctx`;
const peopleKey = (cacheKey: string) => `ck.off.${cacheKey}.people`;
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

export const loadCheckinContext = ({ apiBase, cacheKey }: CheckinSession) =>
  api.get<CheckinContext>(`${apiBase}/context`)
    .then(c => { store(ctxKey(cacheKey), c); return c; }, offlineFallback<CheckinContext>(ctxKey(cacheKey)));

const peopleCache = new Map<string, Promise<CheckinPerson[]>>();

export function loadPeople({ apiBase, cacheKey }: CheckinSession): Promise<CheckinPerson[]> {
  const cached = peopleCache.get(cacheKey);
  if (cached) return cached;
  const p = api.get<CheckinPerson[]>(`${apiBase}/people`)
    .then(list => { store(peopleKey(cacheKey), list); return list; }, offlineFallback<CheckinPerson[]>(peopleKey(cacheKey)));
  peopleCache.set(cacheKey, p);
  p.catch(() => { if (peopleCache.get(cacheKey) === p) peopleCache.delete(cacheKey); });
  return p;
}
