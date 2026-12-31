// Bump CACHE_VERSION whenever a file listed in SHELL_ASSETS changes name or query string.
const CACHE_VERSION = 'v24';
const CACHE_NAME = `onde-circular-ufrpe-${CACHE_VERSION}`;
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/privacidade.html',
  '/css/app.css?v=16',
  '/js/splash.js',
  '/js/app.js?v=15',
  '/js/sync.js',
  '/js/a11y.js',
  '/js/ui/state.js',
  '/js/ui/dom.js',
  '/js/ui/context.js',
  '/js/ui/helpers.js',
  '/js/ui/map.js',
  '/js/ui/route-editor.js',
  '/js/ui/render.js',
  '/js/ui/account.js',
  '/js/ui/tour.js',
  '/js/ui/beacon.js',
  '/js/ui/actions.js',
  '/js/ui/events.js',
  '/js/ui/install.js',
  '/js/native.js',
  '/shared/ufrpe-route.js',
  '/shared/ufrpe-campus-roads.js',
  '/shared/internal-router.js',
  '/shared/geo-engine.js',
  '/shared/pid.js',
  '/vendor/leaflet/leaflet.js',
  '/vendor/leaflet/leaflet.css',
  '/vendor/leaflet/images/marker-icon.png',
  '/vendor/leaflet/images/marker-icon-2x.png',
  '/vendor/leaflet/images/marker-shadow.png',
  '/vendor/leaflet/images/layers.png',
  '/vendor/leaflet/images/layers-2x.png',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/img/onde-hero-ufrpe.webp',
  '/img/onde-hero-ufrpe.jpg'
];
const TILE_CACHE = 'onde-osm-tiles-v1';
const MAX_TILES = 400;
const NAV_TIMEOUT_MS = 3500;
let trimScheduled = false;

self.addEventListener('install', event => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(cache => Promise.allSettled(SHELL_ASSETS.map(url => cache.add(new Request(url, { cache: 'no-cache' })))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME && k !== TILE_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function scheduleTrimTiles() {
  if (trimScheduled) return;
  trimScheduled = true;
  setTimeout(async () => {
    try {
      const cache = await caches.open(TILE_CACHE);
      const keys = await cache.keys();
      for (let i = 0; i < keys.length - MAX_TILES; i++) await cache.delete(keys[i]);
    } catch {
      /* ignore */
    } finally {
      trimScheduled = false;
    }
  }, 1500);
}

async function fetchWithTimeout(request, timeoutMs = NAV_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(request, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  if (url.pathname.startsWith('/api/')) return;

  // Campus map tiles: cache-first so the map still renders with weak signal / offline.
  if (url.hostname.endsWith('tile.openstreetmap.org')) {
    event.respondWith(
      caches.open(TILE_CACHE).then(async cache => {
        const hit = await cache.match(event.request);
        if (hit) return hit;
        try {
          const resp = await fetch(event.request);
          if (resp.ok || resp.type === 'opaque') {
            cache.put(event.request, resp.clone());
            scheduleTrimTiles();
          }
          return resp;
        } catch {
          return new Response('', { status: 504, statusText: 'Offline tile unavailable' });
        }
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  // HTML navigations: network-first with short timeout so slow 4G/captive portals fall back fast.
  if (event.request.mode === 'navigate') {
    const isBackofficePage = url.pathname === '/admin.html' || url.pathname === '/parceiro.html';
    event.respondWith(
      fetchWithTimeout(new Request(event.request, { cache: 'no-cache' }), NAV_TIMEOUT_MS)
        .then(resp => {
          if (resp.ok && !isBackofficePage) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then(c => c.put(event.request, clone));
          }
          return resp;
        })
        .catch(async () => {
          const hit = await caches.match(event.request);
          if (hit) return hit;
          if (isBackofficePage) {
            return new Response(
              '<!DOCTYPE html><html lang="pt-BR"><meta charset="utf-8"><title>Offline</title><body style="font-family:sans-serif;padding:2rem"><h1>Sem conexão</h1><p>Esta página requer acesso ao servidor. Verifique sua internet e tente novamente.</p></body></html>',
              { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
            );
          }
          return (await caches.match('/index.html')) || new Response('Offline', { status: 503 });
        })
    );
    return;
  }

  // Static assets (JS, CSS, icons, vendor): stale-while-revalidate; never return HTML for non-navigation assets.
  event.respondWith(
    caches.open(CACHE_NAME).then(async cache => {
      const hit = await cache.match(event.request);
      const networkPromise = fetch(event.request)
        .then(resp => {
          if (resp.ok) cache.put(event.request, resp.clone());
          return resp;
        })
        .catch(() => null);
      if (hit) {
        event.waitUntil(networkPromise);
        return hit;
      }
      const resp = await networkPromise;
      return resp || new Response('', { status: 504, statusText: 'Offline asset unavailable' });
    })
  );
});
