// Which historic photo years have imagery at a place.
//
// Each PNOA year only covers part of Spain (a region is flown about every
// three years), and the service returns a blank white image where a year has
// no photos. So we ask for one tiny image per year around the map centre and
// look at the pixels.

import { HISTORIC_PHOTO_URL } from './config';

const CELL = 0.05; // results are kept per ~5 km square
const RADIUS_M = 400; // size of the sample around the centre
// At 32 px the server answers from a coarser overview that can show photos a
// year doesn't have up close. From 64 px on, the answer matches the map.
const SAMPLE_PX = 64;
const CONCURRENCY = 2; // the IGN server drops parallel requests beyond this
const STORE_KEY = 'photoCoverage';
const MAX_AGE = 180 * 24 * 3600 * 1000; // new flights appear about once a year

type Store = Record<string, { has: string[]; checked: number }>;

const cellKey = (lon: number, lat: number) => `${Math.floor(lon / CELL)},${Math.floor(lat / CELL)}`;

function readStore(): Store {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as Store;
  } catch {
    return {};
  }
}

function writeStore(store: Store) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {
    /* not worth bothering the user */
  }
}

/** Years known to have photos here from an earlier check, or null if not checked yet. */
export function knownCoverage(lon: number, lat: number): Set<string> | null {
  const hit = readStore()[cellKey(lon, lat)];
  return hit && Date.now() - hit.checked < MAX_AGE ? new Set(hit.has) : null;
}

function sampleUrl(layer: string, lon: number, lat: number): string {
  const R = 20037508.34;
  const x = (lon * R) / 180;
  const y = (Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) * R) / Math.PI;
  const bbox = [x - RADIUS_M, y - RADIUS_M, x + RADIUS_M, y + RADIUS_M].join(',');
  return HISTORIC_PHOTO_URL.replace('{bbox-epsg-3857}', bbox).replace(/WIDTH=\d+&HEIGHT=\d+/, `WIDTH=${SAMPLE_PX}&HEIGHT=${SAMPLE_PX}`) + layer;
}

/** true = photos, false = blank, null = couldn't tell (treated as photos). */
async function hasPhotos(layer: string, lon: number, lat: number, signal: AbortSignal): Promise<boolean | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // no-store: skip the service worker cache, this isn't a map tile.
      const res = await fetch(sampleUrl(layer, lon, lat), { signal, cache: 'no-store' });
      const blob = res.ok ? await res.blob() : null;
      if (blob && blob.size && blob.type.startsWith('image/')) {
        const bitmap = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = SAMPLE_PX;
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(bitmap, 0, 0, SAMPLE_PX, SAMPLE_PX);
        const px = ctx.getImageData(0, 0, SAMPLE_PX, SAMPLE_PX).data;
        let white = 0;
        for (let i = 0; i < px.length; i += 4) if (px[i] >= 250 && px[i + 1] >= 250 && px[i + 2] >= 250) white++;
        return white / (px.length / 4) < 0.98;
      }
    } catch (err) {
      if (signal.aborted) throw err;
    }
    await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
  }
  return null;
}

/** Checks every year at a place and remembers the result. */
export async function checkCoverage(
  layers: string[],
  lon: number,
  lat: number,
  signal: AbortSignal,
  onProgress: (done: number) => void,
): Promise<Set<string>> {
  const has = new Set<string>();
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < layers.length) {
      const layer = layers[next++];
      if ((await hasPhotos(layer, lon, lat, signal)) !== false) has.add(layer);
      onProgress(++done);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const store = readStore();
  store[cellKey(lon, lat)] = { has: [...has], checked: Date.now() };
  writeStore(store);
  return has;
}
