// Bump CACHE_VERSION whenever a file listed in SHELL_ASSETS changes name or query string.
const CACHE_VERSION = 'v22';
const CACHE_NAME = `onde-circular-ufrpe-${CACHE_VERSION}`;
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/privacidade.html',
  '/css/app.css?v=15',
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

self.addEventListener('install', event => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(cache => Promise.all(SHELL_ASSETS.map(url => cache.add(new Request(url, { cache: 'no-cache' })))))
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

async function trimTiles() {
  const cache = await caches.open(TILE_CACHE);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await cache.delete(keys[i]);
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
        const resp = await fetch(event.request);
        if (resp.ok || resp.type === 'opaque') {
          cache.put(event.request, resp.clone());
          trimTiles();
        }
        return resp;
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  // App shell: network-first (always fresh when online), cache fallback offline.
  event.respondWith(
    fetch(new Request(event.request, { cache: 'no-cache' }))
      .then(resp => {
        if (resp.ok) {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then(c => c.put(event.request, clone));
        }
        return resp;
      })
      .catch(() => caches.match(event.request).then(hit => hit || caches.match('/index.html')))
  );
});
