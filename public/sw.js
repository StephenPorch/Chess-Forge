const CACHE_NAME = 'chessforge-v1.2.3';
const CORE_ASSETS = ['./', './index.html', './manifest.webmanifest'];
const PRECACHE_MANIFEST_URL = './precache-manifest.json';

function isCacheableResponse(res) {
  return Boolean(res && res.ok && res.status === 200 && res.type === 'basic');
}

function offlineErrorResponse() {
  return new Response('Offline', {
    status: 503,
    statusText: 'Service Unavailable',
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

async function precacheAppShell() {
  const cache = await caches.open(CACHE_NAME);
  await cache.addAll(CORE_ASSETS);

  // Precache all build-time JS/CSS chunks (including React.lazy routes)
  try {
    const manifestRes = await fetch(PRECACHE_MANIFEST_URL, { cache: 'no-cache' });
    if (isCacheableResponse(manifestRes)) {
      await cache.put(PRECACHE_MANIFEST_URL, manifestRes.clone());
      const manifest = await manifestRes.json();
      if (manifest && Array.isArray(manifest.assets)) {
        const safeAssets = manifest.assets.filter(
          (u) => typeof u === 'string' && u.startsWith('./') && !u.includes('..')
        );
        await Promise.all(
          safeAssets.map(async (assetUrl) => {
            try {
              const existing = await cache.match(assetUrl);
              if (existing) return;
              const res = await fetch(assetUrl);
              if (isCacheableResponse(res)) {
                await cache.put(assetUrl, res);
              }
            } catch {
              // Keep install resilient if an individual optional asset fails
            }
          })
        );
      }
    }
  } catch {
    // Dev server or missing manifest: CORE_ASSETS are already cached
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheAppShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (url.origin !== self.location.origin) return;

  const isStaticAsset =
    url.pathname.includes('/assets/') ||
    url.pathname.includes('/data/') ||
    url.pathname.includes('/stockfish/');

  if (isStaticAsset) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req)
          .then((res) => {
            if (isCacheableResponse(res)) {
              const copy = res.clone();
              event.waitUntil(
                caches
                  .open(CACHE_NAME)
                  .then((c) => c.put(req, copy))
                  .catch(() => {})
              );
            }
            return res;
          })
          .catch(() => offlineErrorResponse());
      })
    );
    return;
  }

  const isNavigation =
    req.mode === 'navigate' ||
    (req.headers.get('accept') || '').includes('text/html');

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (isCacheableResponse(res)) {
          const copy = res.clone();
          event.waitUntil(
            caches
              .open(CACHE_NAME)
              .then((c) => c.put(req, copy))
              .catch(() => {})
          );
        }
        return res;
      })
      .catch(async () => {
        const exact = await caches.match(req);
        if (exact) return exact;
        if (isNavigation) {
          const shell =
            (await caches.match('./index.html', { ignoreSearch: true })) ||
            (await caches.match('./', { ignoreSearch: true }));
          if (shell) return shell;
        }
        return offlineErrorResponse();
      })
  );
});
