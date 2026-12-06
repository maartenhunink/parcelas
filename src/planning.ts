// Planning categories for La Vera (Extremadura): which kind of land each spot
// is, from the Junta de Extremadura. The data ships with the app as a file
// (scripts/fetch-planning.mjs), so it also works offline.

import type { GeoJSONSource, Map as MlMap } from 'maplibre-gl';
import type { FeatureCollection, MultiPolygon, Position } from 'geojson';
import { ATTRIBUTION_JUNTAEX, PLANNING_DATA_URL } from './config';

export interface PlanningCategory { label: string; note: string; color: string }

export const PLANNING: Record<string, PlanningCategory> = {
  urban: { label: 'Urban land', note: 'Part of the village. Building follows the town plan.', color: '#6d6d6d' },
  'urban-new': { label: 'Urban land, still to be developed', note: 'Inside the village limits but still needs streets or services.', color: '#a1887f' },
  buildable: { label: 'Land zoned for building (urbanizable)', note: 'Planned for future building, usually through a development project.', color: '#ab47bc' },
  'rural-common': {
    label: 'Rural land, common',
    note: 'Rural land without a special protection: the fewest restrictions, though building a house still needs a large plot and a permit.',
    color: '#9ccc65',
  },
  'rural-structural': {
    label: 'Rural land, protected for farming value',
    note: 'Kept for farming. New building is limited, mostly to farm use.',
    color: '#e6c74c',
  },
  'rural-environmental': {
    label: 'Rural land, protected for nature and landscape',
    note: 'The strictest kind: new building is mostly not allowed.',
    color: '#2e7d32',
  },
  'rural-protected': { label: 'Rural land, protected', note: 'Protected rural land; check the town plan for what the protection covers.', color: '#00897b' },
  'rural-infrastructure': { label: 'Rural land for infrastructure', note: 'Reserved for roads, power lines, water or similar.', color: '#78909c' },
};

interface PlanningData extends FeatureCollection<MultiPolygon, { cat: string }> {
  bbox: [number, number, number, number];
  fetched: string;
}

let dataPromise: Promise<PlanningData | null> | null = null;
let boxes: [number, number, number, number][] = [];

/** Loads the file once (3 MB, so only when first needed). */
export function loadPlanning(): Promise<PlanningData | null> {
  dataPromise ??= fetch(PLANNING_DATA_URL)
    .then((r) => (r.ok ? (r.json() as Promise<PlanningData>) : null))
    .then((d) => {
      if (d) boxes = d.features.map((f) => bboxOf(f.geometry.coordinates));
      return d;
    })
    .catch(() => null);
  return dataPromise;
}

function bboxOf(polys: Position[][][]): [number, number, number, number] {
  let w = 180, s = 90, e = -180, n = -90;
  for (const poly of polys) for (const [x, y] of poly[0]) {
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  return [w, s, e, n];
}

function inRing(p: Position, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export type PlanningAnswer = { covered: false } | { covered: true; category: string | null };

/** The planning category at a point, or whether the point is outside the data. */
export async function planningAt(p: [number, number]): Promise<PlanningAnswer | null> {
  const d = await loadPlanning();
  if (!d) return null;
  const [w, s, e, n] = d.bbox;
  if (p[0] < w || p[0] > e || p[1] < s || p[1] > n) return { covered: false };
  for (let i = 0; i < d.features.length; i++) {
    const b = boxes[i];
    if (p[0] < b[0] || p[0] > b[2] || p[1] < b[1] || p[1] > b[3]) continue;
    for (const poly of d.features[i].geometry.coordinates) {
      if (inRing(p, poly[0]) && !poly.slice(1).some((h) => inRing(p, h))) {
        return { covered: true, category: d.features[i].properties.cat };
      }
    }
  }
  return { covered: true, category: null };
}

const colorExpr = () => ['match', ['get', 'cat'], ...Object.entries(PLANNING).flatMap(([k, v]) => [k, v.color]), '#999999'];

/** Adds the (empty) planning layers; the data is set when the layer is first switched on. */
export function addPlanningLayers(map: MlMap, beforeId?: string) {
  map.addSource('planning', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, attribution: ATTRIBUTION_JUNTAEX });
  map.addLayer(
    { id: 'planning-fill', type: 'fill', source: 'planning', layout: { visibility: 'none' }, paint: { 'fill-color': colorExpr() as never, 'fill-opacity': 0.35 } },
    beforeId,
  );
  map.addLayer(
    { id: 'planning-line', type: 'line', source: 'planning', minzoom: 11, layout: { visibility: 'none' }, paint: { 'line-color': colorExpr() as never, 'line-width': 1.2 } },
    beforeId,
  );
}

let filled = false;
export function showPlanning(map: MlMap, on: boolean) {
  map.setLayoutProperty('planning-fill', 'visibility', on ? 'visible' : 'none');
  map.setLayoutProperty('planning-line', 'visibility', on ? 'visible' : 'none');
  if (on && !filled) {
    filled = true;
    loadPlanning().then((d) => d && (map.getSource('planning') as GeoJSONSource).setData(d));
  }
}
