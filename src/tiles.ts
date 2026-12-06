// Web mercator tile math.

export type Bbox = [west: number, south: number, east: number, north: number];
export interface Tile { z: number; x: number; y: number }

const clampLat = (lat: number) => Math.max(-85.0511, Math.min(85.0511, lat));

export function lonToX(lon: number, z: number): number {
  return Math.floor(((lon + 180) / 360) * 2 ** z);
}

export function latToY(lat: number, z: number): number {
  const r = (clampLat(lat) * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
}

export function xToLon(x: number, z: number): number {
  return (x / 2 ** z) * 360 - 180;
}

export function yToLat(y: number, z: number): number {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (180 / Math.PI) * Math.atan(Math.sinh(n));
}

export function tileBbox({ z, x, y }: Tile): Bbox {
  return [xToLon(x, z), yToLat(y + 1, z), xToLon(x + 1, z), yToLat(y, z)];
}

export function tileRange(bbox: Bbox, z: number) {
  const max = 2 ** z - 1;
  return {
    minX: Math.max(0, lonToX(bbox[0], z)),
    maxX: Math.min(max, lonToX(bbox[2], z)),
    minY: Math.max(0, latToY(bbox[3], z)),
    maxY: Math.min(max, latToY(bbox[1], z)),
  };
}

export function countTiles(bbox: Bbox, z: number): number {
  const r = tileRange(bbox, z);
  return (r.maxX - r.minX + 1) * (r.maxY - r.minY + 1);
}

export function* tilesIn(bbox: Bbox, z: number): Generator<Tile> {
  const r = tileRange(bbox, z);
  for (let x = r.minX; x <= r.maxX; x++) {
    for (let y = r.minY; y <= r.maxY; y++) yield { z, x, y };
  }
}

export const tileKey = (t: Tile) => `${t.z}/${t.x}/${t.y}`;

// Same arithmetic and formatting as MapLibre's {bbox-epsg-3857}, so a tile
// saved for offline use has exactly the address MapLibre asks for later.
const EARTH_R = 6378137;
const EXTENT = 2 * Math.PI * EARTH_R;
const ORIGIN_X = -Math.PI * EARTH_R;
const ORIGIN_Y = Math.PI * EARTH_R;
export function bbox3857({ z, x, y }: Tile): string {
  const n = 2 ** z;
  const a = EXTENT / n;
  const c = ORIGIN_Y - EXTENT;
  const l = n - y - 1;
  return `${ORIGIN_X + x * a},${c + l * a},${ORIGIN_X + (x + 1) * a},${c + (l + 1) * a}`;
}

export function fillTemplate(template: string, t: Tile): string {
  return template
    .replace('{z}', String(t.z))
    .replace('{x}', String(t.x))
    .replace('{y}', String(t.y))
    .replace('{bbox-epsg-3857}', () => bbox3857(t));
}

export function bboxContains(outer: Bbox, inner: Bbox): boolean {
  return inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
}

export function bboxIntersects(a: Bbox, b: Bbox): boolean {
  return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}
