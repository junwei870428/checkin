import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StaffAccount } from '../src/shared/events-admin';
import type { FailedItem, QueueItem } from '../src/web/components/checkin/offlineQueue';
import { offlineKey, writeStored } from '../src/web/components/checkin/offlineStorage';
import { call, makeEnv, seedEvent, seedStaff, seedUser } from './helpers/d1';

interface Offline {
  dequeue: (clientId: string, empNo: string | null) => boolean;
  resolveFailed: (clientId: string) => void;
}
// 測試用的 tsconfig 沒有瀏覽器的型別，直接 import 會讓 typecheck 失敗
const { useOffline } = await vi.importActual<{ useOffline: (...args: unknown[]) => Offline }>('../src/web/components/checkin/offline');

afterEach(() => vi.unstubAllGlobals());

const item = (clientId: string, stationId: string): QueueItem => ({ clientId, stationId, code: '001023', manual: false, device: 'mobile', scannedAt: Date.now() });

/** 手機上已有這些紀錄，而且剛剛回報過；手機的請求直接送進真正的 API */
async function openPhone(stored: { queue?: string[]; failed?: string[] }) {
  const env = makeEnv();
  const owner = await seedUser(env);
  const ev = await seedEvent(env, { ownerId: owner.id });
  const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01' });
  const station = ev.stationIds[0];
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
  vi.stubGlobal('fetch', async (url: string, init: { method: string }) => {
    const r = await call(env, init.method, url, { cookie: staff.cookie });
    return Response.json(r.json, { status: r.status });
  });
  const failed: FailedItem[] = (stored.failed ?? []).map(id => ({ ...item(id, station), message: '不在本活動名單', name: null }));
  writeStored(offlineKey(staff.id, 'queue'), (stored.queue ?? []).map(id => item(id, station)));
  writeStored(offlineKey(staff.id, 'failed'), failed);
  const pending = async () => (await call<StaffAccount[]>(env, 'GET', `/api/events/${ev.id}/staff`, { cookie: owner.cookie })).json[0].lastSeen!.pending;
  await call(env, 'GET', `/api/checkin/passed?station=${station}&pending=${failed.length + (stored.queue ?? []).length}`, { cookie: staff.cookie });

  let phone!: Offline;
  // 伺服器端渲染不會執行 useEffect，所以沒有定期回報，只看得到操作當下送出的回報
  renderToString(createElement(() => {
    phone = useOffline({ apiBase: '/checkin', cacheKey: staff.id }, station, { startAt: 0, endAt: 0, rehearsal: false }, () => {});
    return null;
  }));
  return { phone, pending };
}

describe('沒上傳的紀錄處理完，後台馬上看得到', () => {
  it('上傳失敗的紀錄逐筆按「已處理」，不用等下一次定期回報', async () => {
    const { phone, pending } = await openPhone({ failed: ['c-1', 'c-2'] });
    expect(await pending()).toBe(2);
    phone.resolveFailed('c-1');
    await vi.waitFor(async () => expect(await pending()).toBe(1));
    phone.resolveFailed('c-2');
    await vi.waitFor(async () => expect(await pending()).toBe(0));
  });

  it('撤銷還沒上傳的紀錄，不用等下一次定期回報', async () => {
    const { phone, pending } = await openPhone({ queue: ['c-1'] });
    expect(await pending()).toBe(1);
    phone.dequeue('c-1', '001023');
    await vi.waitFor(async () => expect(await pending()).toBe(0));
  });
});
