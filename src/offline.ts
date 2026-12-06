// Offline areas: download everything the map needs for a rectangle, so it
// works without signal later.
//
// Map tiles go into a Cache Storage cache per area ("area-<id>"); the service
// worker looks in every cache before it goes to the network. Plot shapes go
// into IndexedDB, shared by all areas.

import { OFM_STYLE_URL, OFM_TILEJSON_URL, PARCEL_TILE_ZOOM, PNOA_TILE_URL } from './config';
import { deleteArea, deleteParcelTile, getAreas, getParcelTile, hasParcelTile, putArea, type OfflineArea, type ParcelFeature } from './db';
import { BUILDINGS_KEY_PREFIX, fetchBuildingTile } from './buildings';
import { prefetchInfo } from './info';
import type { TileSet } from './layers';
import { fetchParcelTile } from './parcels';
import { bboxIntersects, countTiles, fillTemplate, tileBbox, tileKey, tilesIn, type Bbox } from './tiles';

const SAT_MIN_ZOOM = 10;
const STREET_MAX_ZOOM = 14; // vector tiles stop here; the map overzooms them
const FONTS = ['Noto Sans Regular', 'Noto Sans Bold', 'Noto Sans Italic'];
const GLYPH_RANGES = ['0-255', '256-511', '8192-8447'];
const CONCURRENCY = 6;
// Plot details come from two small government services, one request each per plot.
const INFO_CONCURRENCY = 4;
const MAX_INFO_PLOTS = 2500;

// Street tiles up to this zoom cover most of Spain each, so every area needs
// the same ones. They go in the shared "base" cache, stored once.
const SHARED_STREET_MAX_ZOOM = 9;

// Average sizes measured in a rural test area (La Rioja), used only for the estimate.
const AVG_SAT_TILE = 14_000;
const AVG_STREET_TILE = 40_000;
const AVG_PARCEL_TILE = 60_000;
const AVG_BUILDING_TILE = 30_000;
// Fonts, map symbols and low-zoom street tiles: about 6 MB, downloaded once.
const BASE_BYTES = 6_000_000;
let baseSaved = false;

/** Checks whether the shared files are already on the phone, for the estimate. */
export async function checkBaseSaved(): Promise<void> {
  baseSaved = (await getAreas()).some((a) => a.complete);
}

/** Same key the service worker uses, so vector tiles survive OpenFreeMap's version changes. */
export const ofmCacheKey = (z: number, x: number, y: number) => `https://ofm.local/${z}/${x}/${y}.pbf`;

export interface Estimate {
  satTiles: number;
  streetTiles: number;
  parcelTiles: number;
  extraTiles: number;
  bytes: number;
}

const extraZooms = (set: TileSet, maxZoom: number) => Math.min(set.maxZoom, maxZoom);

export function estimate(bbox: Bbox, maxZoom: number, extra: TileSet[] = [], buildings = false): Estimate {
  let satTiles = 0;
  for (let z = SAT_MIN_ZOOM; z <= maxZoom; z++) satTiles += countTiles(bbox, z);
  let streetTiles = 0;
  for (let z = SHARED_STREET_MAX_ZOOM + 1; z <= STREET_MAX_ZOOM; z++) streetTiles += countTiles(bbox, z);
  const parcelTiles = countTiles(bbox, PARCEL_TILE_ZOOM);
  let extraTiles = 0;
  let extraBytes = 0;
  for (const set of extra) {
    for (let z = SAT_MIN_ZOOM; z <= extraZooms(set, maxZoom); z++) {
      const n = countTiles(bbox, z);
      extraTiles += n;
      extraBytes += n * set.avgBytes;
    }
  }
  const bytes =
    (baseSaved ? 0 : BASE_BYTES) +
    satTiles * AVG_SAT_TILE +
    streetTiles * AVG_STREET_TILE +
    parcelTiles * (AVG_PARCEL_TILE + (buildings ? AVG_BUILDING_TILE : 0)) +
    extraBytes;
  return { satTiles, streetTiles, parcelTiles, extraTiles, bytes };
}

export interface Progress { done: number; total: number; bytes: number; failed: number }

interface Job { key: string; url: string; cache: string }

async function runPool<T>(items: T[], worker: (item: T) => Promise<void>, signal: AbortSignal, size = CONCURRENCY) {
  let i = 0;
  const next = async (): Promise<void> => {
    while (i < items.length) {
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      await worker(items[i++]);
    }
  };
  await Promise.all(Array.from({ length: size }, next));
}

async function fetchWithRetry(url: string, signal: AbortSignal, tries = 3): Promise<Response> {
  let last: unknown;
  for (let n = 0; n < tries; n++) {
    try {
      const res = await fetch(url, { signal, cache: 'no-store' });
      if (res.ok) return res;
      last = new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (signal.aborted) throw err;
      last = err;
    }
    await new Promise((r) => setTimeout(r, 500 * (n + 1)));
  }
  throw last;
}

/** Style, sprites and fonts, shared by all areas. */
async function baseJobs(): Promise<Job[]> {
  const style = await (await fetch(OFM_STYLE_URL)).json();
  const jobs: Job[] = [
    { key: OFM_STYLE_URL, url: OFM_STYLE_URL, cache: 'base' },
    { key: OFM_TILEJSON_URL, url: OFM_TILEJSON_URL, cache: 'base' },
  ];
  const sprite: string | undefined = typeof style.sprite === 'string' ? style.sprite : undefined;
  if (sprite) {
    for (const suffix of ['.json', '.png', '@2x.json', '@2x.png']) {
      jobs.push({ key: sprite + suffix, url: sprite + suffix, cache: 'base' });
    }
  }
  if (typeof style.glyphs === 'string') {
    for (const font of FONTS) {
      for (const range of GLYPH_RANGES) {
        const url = style.glyphs.replace('{fontstack}', encodeURIComponent(font)).replace('{range}', range);
        jobs.push({ key: url, url, cache: 'base' });
      }
    }
  }
  return jobs;
}

export async function downloadArea(
  area: OfflineArea,
  onProgress: (p: Progress) => void,
  signal: AbortSignal,
): Promise<OfflineArea> {
  await navigator.storage?.persist?.().catch(() => false);
  await putArea(area);

  const cacheName = `area-${area.id}`;
  const tilejson = await (await fetch(OFM_TILEJSON_URL)).json();
  const streetTemplate: string = tilejson.tiles[0];

  const jobs: Job[] = await baseJobs();
  for (let z = SAT_MIN_ZOOM; z <= area.maxZoom; z++) {
    for (const t of tilesIn(area.bbox, z)) {
      const url = fillTemplate(PNOA_TILE_URL, t);
      jobs.push({ key: url, url, cache: cacheName });
    }
  }
  for (let z = 0; z <= STREET_MAX_ZOOM; z++) {
    for (const t of tilesIn(area.bbox, z)) {
      const cache = z <= SHARED_STREET_MAX_ZOOM ? 'base' : cacheName;
      jobs.push({ key: ofmCacheKey(t.z, t.x, t.y), url: fillTemplate(streetTemplate, t), cache });
    }
  }
  // Layers that were switched on when the download started.
  for (const set of area.extra ?? []) {
    for (let z = SAT_MIN_ZOOM; z <= extraZooms(set, area.maxZoom); z++) {
      for (const t of tilesIn(area.bbox, z)) {
        const url = fillTemplate(set.template, t);
        jobs.push({ key: url, url, cache: cacheName });
      }
    }
  }
  const parcelTiles = [...tilesIn(area.bbox, PARCEL_TILE_ZOOM)];

  const progress: Progress = { done: 0, total: jobs.length + parcelTiles.length, bytes: 0, failed: 0 };
  const caches_ = new Map<string, Cache>();
  const openCache = async (name: string) => {
    if (!caches_.has(name)) caches_.set(name, await caches.open(name));
    return caches_.get(name)!;
  };
  let lastReport = 0;
  const tick = (bytes = 0, failed = false) => {
    progress.done++;
    progress.bytes += bytes;
    if (failed) progress.failed++;
    const now = performance.now();
    if (now - lastReport > 150 || progress.done === progress.total) {
      lastReport = now;
      onProgress({ ...progress });
    }
  };

  // Plot shapes first: they matter most and are the slowest server.
  await runPool(
    parcelTiles,
    async (t) => {
      try {
        if (await hasParcelTile(tileKey(t))) return tick();
        const tile = await fetchParcelTile(t, signal);
        tick(JSON.stringify(tile.features).length);
      } catch (err) {
        if (signal.aborted) throw err;
        tick(0, true);
      }
    },
    signal,
  );

  // Buildings, if that layer was on.
  if (area.buildings) {
    progress.total += parcelTiles.length;
    await runPool(
      parcelTiles,
      async (t) => {
        try {
          if (await hasParcelTile(BUILDINGS_KEY_PREFIX + tileKey(t))) return tick();
          const tile = await fetchBuildingTile(t, signal);
          tick(JSON.stringify(tile.features).length);
        } catch (err) {
          if (signal.aborted) throw err;
          tick(0, true);
        }
      },
      signal,
    );
  }

  // Plot details (Catastro buildings and crops, SIGPAC land use) for every plot in the area.
  const plots = new Map<string, ParcelFeature>();
  for (const t of parcelTiles) {
    for (const f of (await getParcelTile(tileKey(t)))?.features ?? []) plots.set(f.properties.ref, f);
  }
  const plotList = [...plots.values()].slice(0, MAX_INFO_PLOTS);
  progress.total += plotList.length;
  await runPool(
    plotList,
    async (f) => {
      try {
        tick(await prefetchInfo(f, signal));
      } catch (err) {
        if (signal.aborted) throw err;
        tick(0, true);
      }
    },
    signal,
    INFO_CONCURRENCY,
  );

  await runPool(
    jobs,
    async (job) => {
      const cache = await openCache(job.cache);
      try {
        const own = await cache.match(job.key, { ignoreVary: true });
        if (own) return tick(Number(own.headers.get('content-length')) || 0);
        // Copy from another area or the browsing cache before using the network.
        const elsewhere = await caches.match(job.key, { ignoreVary: true });
        const res = elsewhere ?? (await fetchWithRetry(job.url, signal));
        const blob = await res.blob();
        await cache.put(
          job.key,
          new Response(blob, {
            headers: { 'content-type': res.headers.get('content-type') ?? '', 'content-length': String(blob.size) },
          }),
        );
        tick(blob.size);
      } catch (err) {
        if (signal.aborted) throw err;
        tick(0, true);
      }
    },
    signal,
  );

  const done: OfflineArea = { ...area, bytes: progress.bytes, complete: progress.failed === 0 };
  await putArea(done);
  return done;
}

export async function removeArea(area: OfflineArea): Promise<void> {
  await caches.delete(`area-${area.id}`);
  await deleteArea(area.id);
  // Drop plot tiles that no other area still covers.
  const others = (await getAreas()).filter((a) => a.id !== area.id);
  for (const t of tilesIn(area.bbox, PARCEL_TILE_ZOOM)) {
    const tb = tileBbox(t);
    if (!others.some((a) => bboxIntersects(a.bbox, tb))) {
      await deleteParcelTile(tileKey(t));
      await deleteParcelTile(BUILDINGS_KEY_PREFIX + tileKey(t));
    }
  }
}

export async function storageInfo(): Promise<{ used: number; quota: number; persisted: boolean }> {
  const est = (await navigator.storage?.estimate?.()) ?? {};
  const persisted = (await navigator.storage?.persisted?.()) ?? false;
  return { used: est.usage ?? 0, quota: est.quota ?? 0, persisted };
}

export function formatBytes(n: number): string {
  if (n < 1e6) return `${Math.max(0, Math.round(n / 1e3))} KB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
  return `${(n / 1e9).toFixed(1)} GB`;
}
