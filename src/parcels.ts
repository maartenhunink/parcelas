// Plot shapes from the Catastro INSPIRE WFS.
//
// Plots are fetched per zoom-16 tile and kept in IndexedDB, so every tile
// you have looked at once, or downloaded as part of an offline area, works
// without signal afterwards.

import type { GeoJSONSource, Map as MlMap } from 'maplibre-gl';
import type { FeatureCollection, MultiPolygon, Position } from 'geojson';
import { CATASTRO_WFS_URL, PARCEL_MIN_ZOOM, PARCEL_TILE_ZOOM } from './config';
import { getParcelTile, putParcelTile, type ParcelFeature, type ParcelTile } from './db';
import { tileBbox, tileKey, tilesIn, type Bbox, type Tile } from './tiles';

// ---------- WFS request and GML parsing ----------

export function wfsUrl(t: Tile, base = CATASTRO_WFS_URL, typeNames = 'CP:CadastralParcel'): string {
  const [w, s, e, n] = tileBbox(t);
  // EPSG:4326 in WFS 2.0 uses latitude, longitude axis order.
  const bbox = [s, w, n, e].map((v) => v.toFixed(6)).join(',');
  return (
    `${base}?service=wfs&version=2.0.0&request=GetFeature` +
    `&typeNames=${typeNames}&srsName=EPSG:4326&bbox=${bbox}`
  );
}

export function parsePosList(text: string): Position[] {
  const nums = text.trim().split(/\s+/).map(Number);
  const ring: Position[] = [];
  // posList is "lat lon lat lon ..."; GeoJSON wants [lon, lat].
  for (let i = 0; i + 1 < nums.length; i += 2) ring.push([nums[i + 1], nums[i]]);
  return ring;
}

const RE_MEMBER = /<cp:CadastralParcel\b[\s\S]*?<\/cp:CadastralParcel>/g;
const RE_PATCH = /<gml:PolygonPatch>([\s\S]*?)<\/gml:PolygonPatch>/g;
const RE_EXTERIOR = /<gml:exterior>[\s\S]*?<gml:posList[^>]*>([^<]*)<\/gml:posList>/;
const RE_INTERIOR = /<gml:interior>[\s\S]*?<gml:posList[^>]*>([^<]*)<\/gml:posList>/g;

export function parseParcels(gml: string): ParcelFeature[] {
  if (gml.includes('<ExceptionReport')) {
    const msg = /<ExceptionText><!\[CDATA\[([^\]]*)/.exec(gml)?.[1] ?? 'unknown error';
    throw new Error(`Catastro: ${msg}`);
  }
  const features: ParcelFeature[] = [];
  for (const member of gml.match(RE_MEMBER) ?? []) {
    const ref = /<cp:nationalCadastralReference>([^<]*)</.exec(member)?.[1];
    if (!ref) continue;
    const area = Number(/<cp:areaValue[^>]*>([^<]*)</.exec(member)?.[1] ?? 0);
    const label = /<cp:label>([^<]*)</.exec(member)?.[1] ?? '';
    const polygons: Position[][][] = [];
    for (const [, patch] of member.matchAll(RE_PATCH)) {
      const ext = RE_EXTERIOR.exec(patch);
      if (!ext) continue;
      const rings = [parsePosList(ext[1])];
      for (const [, inner] of patch.matchAll(RE_INTERIOR)) rings.push(parsePosList(inner));
      polygons.push(rings);
    }
    if (!polygons.length) continue;
    const geometry: MultiPolygon = { type: 'MultiPolygon', coordinates: polygons };
    features.push({ type: 'Feature', geometry, properties: { ref, area, label } });
  }
  return features;
}

export async function fetchParcelTile(t: Tile, signal?: AbortSignal): Promise<ParcelTile> {
  const res = await fetch(wfsUrl(t), { signal });
  if (!res.ok) throw new Error(`Catastro HTTP ${res.status}`);
  const tile: ParcelTile = { features: parseParcels(await res.text()), fetched: Date.now() };
  await putParcelTile(tileKey(t), tile);
  return tile;
}

// ---------- Layer manager ----------

const MEMORY_LIMIT = 300; // tiles kept in memory
const CONCURRENCY = 3;

/** A tile of features from a WFS, as stored in IndexedDB. */
export interface StoredTile {
  features: { properties: { ref: string } }[];
  fetched: number;
}

export interface TileLayerOptions {
  /** Prefix for IndexedDB keys ('' for plots, 'bu/' for buildings). */
  keyPrefix: string;
  /** Fetches one tile from the network and stores it. */
  fetch: (t: Tile) => Promise<StoredTile>;
  /** When false, nothing is loaded (the layer is switched off). */
  enabled?: () => boolean;
}

export const PLOTS: TileLayerOptions = { keyPrefix: '', fetch: fetchParcelTile };

/**
 * Keeps a GeoJSON source filled with the WFS features (plots or buildings)
 * for the zoom-16 tiles on screen, from IndexedDB first and the network second.
 */
export class WfsTileLayer {
  private memory = new Map<string, StoredTile>();
  private pending = new Set<string>();
  private failed = new Map<string, number>(); // key -> time of failure
  private queue: Tile[] = [];
  private active = 0;
  private visible: string[] = [];
  private redrawTimer = 0;
  private lastDrawn = '';

  constructor(
    private map: MlMap,
    private sourceId: string,
    private opts: TileLayerOptions,
    private onStatus: (s: { loading: number; missing: number }) => void = () => {},
  ) {
    map.on('moveend', () => this.update());
    window.addEventListener('online', () => {
      this.failed.clear();
      this.update();
    });
  }

  /** Forget memory copies, e.g. after an offline area was deleted. */
  reset() {
    this.memory.clear();
    this.lastDrawn = '';
    this.update();
  }

  update() {
    if (this.map.getZoom() < PARCEL_MIN_ZOOM || this.opts.enabled?.() === false) {
      this.visible = [];
      this.queue = [];
      this.report();
      return;
    }
    const b = this.map.getBounds();
    const bbox: Bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
    const tiles = [...tilesIn(bbox, PARCEL_TILE_ZOOM)];
    this.visible = tiles.map(tileKey);
    // Only fetch what is on screen now. Tiles from an earlier view that
    // never started are dropped.
    this.queue = tiles.filter((t) => {
      const k = tileKey(t);
      return !this.memory.has(k) && !this.pending.has(k);
    });
    this.pump();
    this.scheduleRedraw();
  }

  private pump() {
    while (this.active < CONCURRENCY && this.queue.length) {
      const t = this.queue.shift()!;
      const key = tileKey(t);
      if (this.memory.has(key) || this.pending.has(key)) continue;
      this.pending.add(key);
      this.active++;
      this.load(t, key).finally(() => {
        this.pending.delete(key);
        this.active--;
        this.pump();
        this.scheduleRedraw();
      });
    }
    this.report();
  }

  private async load(t: Tile, key: string) {
    let tile: StoredTile | undefined = await getParcelTile(this.opts.keyPrefix + key).catch(() => undefined);
    const failedAt = this.failed.get(key);
    const retryOk = !failedAt || Date.now() - failedAt > 30_000;
    if (!tile && navigator.onLine && retryOk) {
      try {
        tile = await this.opts.fetch(t);
        this.failed.delete(key);
      } catch (err) {
        console.warn('tile failed', this.opts.keyPrefix + key, err);
        this.failed.set(key, Date.now());
      }
    }
    if (tile) this.remember(key, tile);
  }

  private remember(key: string, tile: StoredTile) {
    this.memory.delete(key);
    this.memory.set(key, tile);
    while (this.memory.size > MEMORY_LIMIT) {
      const oldest = this.memory.keys().next().value!;
      if (this.visible.includes(oldest)) break;
      this.memory.delete(oldest);
    }
  }

  private scheduleRedraw() {
    clearTimeout(this.redrawTimer);
    this.redrawTimer = window.setTimeout(() => this.redraw(), 120);
  }

  private redraw() {
    const loaded = this.visible.filter((k) => this.memory.has(k));
    const signature = loaded.join('|');
    if (signature === this.lastDrawn) return this.report();
    this.lastDrawn = signature;
    // A plot that crosses tile edges comes back once per tile. Keep one.
    const seen = new Set<string>();
    const features: StoredTile['features'] = [];
    for (const k of loaded) {
      for (const f of this.memory.get(k)!.features) {
        if (seen.has(f.properties.ref)) continue;
        seen.add(f.properties.ref);
        features.push(f);
      }
    }
    const data = { type: 'FeatureCollection', features } as unknown as FeatureCollection;
    (this.map.getSource(this.sourceId) as GeoJSONSource | undefined)?.setData(data);
    this.report();
  }

  private report() {
    const loading = this.pending.size + this.queue.length;
    const missing = this.visible.filter((k) => !this.memory.has(k) && !this.pending.has(k)).length;
    this.onStatus({ loading, missing: loading ? 0 : missing });
  }
}
