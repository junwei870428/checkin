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

export function clearOfflineCache() {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith('ck.off.') && !/\.(queue|failed)$/.test(k)) localStorage.removeItem(k);
  } catch {
  }
}
