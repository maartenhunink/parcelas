// Catastro buildings: footprint, construction year, condition (functional,
// declined, ruin), use and number of dwellings. Fetched per zoom-16 tile like
// the plots, and stored in the same IndexedDB store under "bu/" keys.

import type { MultiPolygon, Position } from 'geojson';
import type { Feature } from 'geojson';
import { CATASTRO_BUILDINGS_WFS_URL } from './config';
import { putParcelTile } from './db';
import { parsePosList, wfsUrl, type StoredTile, type TileLayerOptions } from './parcels';
import { tileKey, type Tile } from './tiles';

export interface BuildingProps {
  ref: string;
  year: number; // 0 = unknown
  cond: string; // functional | declined | ruin
  use: string;
  dwellings: number;
}
export type BuildingFeature = Feature<MultiPolygon, BuildingProps>;

export const BUILDINGS_KEY_PREFIX = 'bu/';

const RE_BUILDING = /<bu-ext2d:Building\b[\s\S]*?<\/bu-ext2d:Building>/g;
const RE_PATCH = /<gml:PolygonPatch>([\s\S]*?)<\/gml:PolygonPatch>/g;
const RE_EXTERIOR = /<gml:exterior>[\s\S]*?<gml:posList[^>]*>([^<]*)<\/gml:posList>/;
const RE_INTERIOR = /<gml:interior>[\s\S]*?<gml:posList[^>]*>([^<]*)<\/gml:posList>/g;

export function parseBuildings(gml: string): BuildingFeature[] {
  if (gml.includes('<ExceptionReport')) {
    const msg = /<ExceptionText><!\[CDATA\[([^\]]*)/.exec(gml)?.[1] ?? 'unknown error';
    throw new Error(`Catastro: ${msg}`);
  }
  const out: BuildingFeature[] = [];
  for (const b of gml.match(RE_BUILDING) ?? []) {
    const ref = /gml:id="ES\.SDGC\.BU\.([^"]+)"/.exec(b)?.[1];
    if (!ref) continue;
    const polygons: Position[][][] = [];
    for (const [, patch] of b.matchAll(RE_PATCH)) {
      const ext = RE_EXTERIOR.exec(patch);
      if (!ext) continue;
      const rings = [parsePosList(ext[1])];
      for (const [, inner] of patch.matchAll(RE_INTERIOR)) rings.push(parsePosList(inner));
      polygons.push(rings);
    }
    if (!polygons.length) continue;
    out.push({
      type: 'Feature',
      geometry: { type: 'MultiPolygon', coordinates: polygons },
      properties: {
        ref,
        year: Number(/<bu-core2d:beginning>(\d{4})/.exec(b)?.[1] ?? 0),
        cond: /<bu-core2d:conditionOfConstruction>([^<]*)/.exec(b)?.[1] ?? '',
        use: /<bu-ext2d:currentUse>([^<]*)/.exec(b)?.[1] ?? '',
        dwellings: Number(/<bu-ext2d:numberOfDwellings>(\d+)/.exec(b)?.[1] ?? 0),
      },
    });
  }
  return out;
}

export async function fetchBuildingTile(t: Tile, signal?: AbortSignal): Promise<StoredTile> {
  const res = await fetch(wfsUrl(t, CATASTRO_BUILDINGS_WFS_URL, 'BU:Building'), { signal });
  if (!res.ok) throw new Error(`Catastro HTTP ${res.status}`);
  const tile = { features: parseBuildings(await res.text()), fetched: Date.now() };
  await putParcelTile(BUILDINGS_KEY_PREFIX + tileKey(t), tile as never);
  return tile;
}

export const buildingsOptions = (enabled: () => boolean): TileLayerOptions => ({
  keyPrefix: BUILDINGS_KEY_PREFIX,
  fetch: (t) => fetchBuildingTile(t),
  enabled,
});

// Age classes for the map colours and the legend.
export const BUILDING_AGES: { label: string; color: string; until: number }[] = [
  { label: 'Before 1950', color: '#4e2a12', until: 1950 },
  { label: '1950–1979', color: '#8d4a24', until: 1980 },
  { label: '1980–1999', color: '#c98a4b', until: 2000 },
  { label: '2000 and later', color: '#f0cf9a', until: 9999 },
];
export const BUILDING_UNKNOWN_COLOR = '#9e9e9e';
export const BUILDING_POOR_COLOR = '#e53935'; // outline for declined and ruin
