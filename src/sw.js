// Service worker. vite.config.ts fills in the build id and file list.
//
// Caches:
//   shell-<build>   the app itself
//   base            map style, sprites, fonts
//   runtime-tiles   tiles seen while browsing (trimmed to a fixed size)
//   area-<id>       tiles of one downloaded offline area (see offline.ts)

const BUILD_ID = '__BUILD_ID__';
const PRECACHE = __PRECACHE__;
const SHELL = `shell-${BUILD_ID}`;
const RUNTIME = 'runtime-tiles';
const RUNTIME_MAX = 4000;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('shell-') && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const OFM_TILE = /^https:\/\/tiles\.openfreemap\.org\/planet\/[^/]+\/(\d+)\/(\d+)\/(\d+)\.pbf/;

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  // Offline downloads fetch with no-store and cache the result themselves.
  if (req.cache === 'no-store') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate') {
      event.respondWith(networkFirst(req, SHELL, './'));
    } else {
      event.respondWith(cacheFirst(req, req, SHELL));
    }
    return;
  }

  if (url.host === 'tiles.openfreemap.org') {
    const m = OFM_TILE.exec(req.url);
    if (m) {
      // OpenFreeMap puts a data version in tile URLs. Store tiles by z/x/y only,
      // so downloaded areas keep working after a new version comes out.
      const key = `https://ofm.local/${m[1]}/${m[2]}/${m[3]}.pbf`;
      event.respondWith(cacheFirst(req, key, RUNTIME));
    } else if (url.pathname === '/planet' || url.pathname.startsWith('/styles/')) {
      event.respondWith(networkFirst(req, 'base'));
    } else {
      event.respondWith(cacheFirst(req, req, url.pathname.startsWith('/natural_earth') ? RUNTIME : 'base'));
    }
    return;
  }

  // Point queries ("what's here?") for plot details: the app stores the answers itself.
  if (/request=getfeatureinfo/i.test(url.search)) return;

  const MAP_IMAGE_HOSTS = ['www.ign.es', 'servicios.idee.es', 'maps.effis.emergency.copernicus.eu', 'wmts-mapa-lidar.idee.es'];
  if (MAP_IMAGE_HOSTS.includes(url.host) || (url.host === 'ovc.catastro.meh.es' && url.pathname.includes('ServidorWMS'))) {
    event.respondWith(cacheFirst(req, req, RUNTIME));
  }
  // Everything else (the plot WFS, Catastro and SIGPAC lookups) goes straight
  // to the network; the app stores those results in IndexedDB itself.
});

async function cacheFirst(req, key, cacheName) {
  // ignoreVary: servers often send "Vary: Origin", which would make every lookup miss.
  const hit = await caches.match(key, { ignoreVary: true });
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res.ok) {
      const copy = res.clone();
      caches.open(cacheName).then(async (c) => {
        await c.put(key, copy);
        if (cacheName === RUNTIME) trim(c);
      });
    }
    return res;
  } catch {
    return new Response('', { status: 504, statusText: 'Offline' });
  }
}

async function networkFirst(req, cacheName, fallbackKey) {
  try {
    const res = await fetchWithTimeout(req, 5000);
    if (res.ok) {
      const copy = res.clone();
      caches.open(cacheName).then((c) => c.put(fallbackKey ?? req, copy));
    }
    return res;
  } catch {
    const hit = (await caches.match(fallbackKey ?? req, { ignoreSearch: true, ignoreVary: true })) ?? (await caches.match(req, { ignoreVary: true }));
    return hit ?? new Response('Offline', { status: 504, statusText: 'Offline' });
  }
}

function fetchWithTimeout(req, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    fetch(req).then(
      (r) => { clearTimeout(timer); resolve(r); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

let trimming = false;
let putsSinceTrim = 0;
async function trim(cache) {
  if (trimming || ++putsSinceTrim < 100) return;
  trimming = true;
  putsSinceTrim = 0;
  try {
    const keys = await cache.keys();
    const excess = keys.length - RUNTIME_MAX;
    for (let i = 0; i < excess; i++) await cache.delete(keys[i]);
  } finally {
    trimming = false;
  }
}
