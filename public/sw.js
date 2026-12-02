const CACHE = 'ck-shell-v1';
const SHELL = '/';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.add(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('message', e => {
  const urls = e.data?.type === 'cache-assets' && Array.isArray(e.data.urls) ? e.data.urls : [];
  const mine = urls.filter(u => typeof u === 'string' && new URL(u, self.location.origin).origin === self.location.origin
    && new URL(u, self.location.origin).pathname.startsWith('/assets/'));
  if (mine.length) e.waitUntil(caches.open(CACHE).then(c => Promise.all(mine.map(u => c.match(u).then(hit => hit || c.add(u)))).catch(() => {})));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const res = await fetch(req);
        if (res.ok) await cache.put(SHELL, res.clone());
        return res;
      } catch {
        return (await cache.match(SHELL)) ?? Response.error();
      }
    })());
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) {
        await cache.put(req, res.clone());
        await prune(cache);
      }
      return res;
    })());
  }
});

const MAX_ASSETS = 120;
async function prune(cache) {
  const assets = (await cache.keys()).filter(r => new URL(r.url).pathname.startsWith('/assets/'));
  for (const r of assets.slice(0, Math.max(0, assets.length - MAX_ASSETS))) await cache.delete(r);
}
