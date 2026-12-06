// Base maps (street, satellite, topographic), historic photos and the
// overlays in the Layers panel: flood zones, contour lines, land cover and
// burnt areas.

import type { Map as MlMap, RasterTileSource } from 'maplibre-gl';
import {
  ATTRIBUTION_EFFIS,
  ATTRIBUTION_FLOOD,
  ATTRIBUTION_IGN,
  ATTRIBUTION_SIOSE,
  CONTOUR_TILE_URL,
  FIRE_TILE_URL,
  FLOOD_TILE_URL,
  HISTORIC_PHOTO_URL,
  LANDCOVER_TILE_URL,
  LIDAR_TILE_URL,
  PNOA_TILE_URL,
  TOPO_TILE_URL,
} from './config';
import { checkCoverage, knownCoverage } from './photos';
import { isOpen, onSheet } from './sheets';

export type Base = 'street' | 'sat' | 'topo';
export type FloodLevel = '' | 'T10' | 'T100' | 'T500';

export interface LayerState {
  base: Base;
  plots: boolean; // Catastro plot outlines and numbers
  photo: string; // '' = latest PNOA, otherwise a pnoa-historico layer name
  flood: FloodLevel;
  contours: boolean;
  landcover: boolean;
  fires: boolean;
  relief: boolean; // LiDAR surface model
  buildings: boolean; // Catastro buildings by age
  planning: boolean; // planning categories (La Vera)
}

export const DEFAULT_LAYERS: LayerState = {
  base: 'street',
  plots: true,
  photo: '',
  flood: '',
  contours: false,
  landcover: false,
  fires: false,
  relief: false,
  buildings: false,
  planning: false,
};

export const PHOTO_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: 'Latest photos' },
  ...Array.from({ length: 21 }, (_, i) => 2024 - i).map((y) => ({ value: `PNOA${y}`, label: String(y) })),
  { value: 'Nacional_1981-1986', label: '1981–86' },
  { value: 'Interministerial_1973-1986', label: '1973–86' },
  { value: 'AMS_1956-1957', label: '1956–57' },
];

export const FLOOD_OPTIONS: { value: FloodLevel; label: string }[] = [
  { value: '', label: 'Off' },
  { value: 'T10', label: 'Frequent flood (every ~10 years)' },
  { value: 'T100', label: 'Big flood (every ~100 years)' },
  { value: 'T500', label: 'Extreme flood (every ~500 years)' },
];

const photoLabel = (value: string) => PHOTO_OPTIONS.find((o) => o.value === value)?.label ?? value;
const floodUrl = (level: FloodLevel) => `${FLOOD_TILE_URL}NZ.Flood.Fluvial${level || 'T100'}`;
const photoUrl = (photo: string) => (photo ? HISTORIC_PHOTO_URL + photo : PNOA_TILE_URL);

// Zoom levels where each layer stops getting sharper. The map enlarges the
// last level beyond this, online and offline alike, so downloads stop here.
const TOPO_MAX_ZOOM = 17;
const HISTORIC_MAX_ZOOM = 18;
const OVERLAY_MAX_ZOOM = 16;
// The LiDAR model is about 2 m per pixel: real detail stops at zoom 16 and the
// server only enlarges pixels beyond that (blocky). The map enlarges zoom 16
// smoothly itself instead.
const RELIEF_MAX_ZOOM = 16;

/** A set of tiles an offline download should save, given the current layers. */
export interface TileSet {
  name: string;
  template: string;
  maxZoom: number;
  avgBytes: number;
}

export function activeTileSets(s: LayerState): TileSet[] {
  const sets: TileSet[] = [];
  if (s.base === 'topo') sets.push({ name: 'Topo map', template: TOPO_TILE_URL, maxZoom: TOPO_MAX_ZOOM, avgBytes: 20_000 });
  if (s.photo) {
    sets.push({ name: `Photos ${photoLabel(s.photo)}`, template: photoUrl(s.photo), maxZoom: HISTORIC_MAX_ZOOM, avgBytes: 20_000 });
  }
  if (s.flood) sets.push({ name: 'Flood zones', template: floodUrl(s.flood), maxZoom: OVERLAY_MAX_ZOOM, avgBytes: 4_000 });
  if (s.contours) sets.push({ name: 'Contour lines', template: CONTOUR_TILE_URL, maxZoom: OVERLAY_MAX_ZOOM, avgBytes: 5_000 });
  if (s.landcover) sets.push({ name: 'Land cover', template: LANDCOVER_TILE_URL, maxZoom: OVERLAY_MAX_ZOOM, avgBytes: 25_000 });
  if (s.fires) sets.push({ name: 'Burnt areas', template: FIRE_TILE_URL, maxZoom: OVERLAY_MAX_ZOOM, avgBytes: 1_000 });
  if (s.relief) sets.push({ name: 'Relief (LiDAR)', template: LIDAR_TILE_URL, maxZoom: RELIEF_MAX_ZOOM, avgBytes: 120_000 });
  return sets;
}

/** Adds the sources and layers. Call once the base style has loaded, before the plot layers. */
export function addLayers(map: MlMap, beforeId?: string) {
  map.addSource('topo', { type: 'raster', tiles: [TOPO_TILE_URL], tileSize: 256, maxzoom: TOPO_MAX_ZOOM, attribution: ATTRIBUTION_IGN });
  map.addLayer({ id: 'topo', type: 'raster', source: 'topo', layout: { visibility: 'none' } }, beforeId);

  const overlay = (id: string, url: string, attribution: string, opacity: number, minzoom = 0, maxzoom = OVERLAY_MAX_ZOOM) => {
    map.addSource(id, { type: 'raster', tiles: [url], tileSize: 256, maxzoom, attribution });
    map.addLayer(
      { id, type: 'raster', source: id, minzoom, layout: { visibility: 'none' }, paint: { 'raster-opacity': opacity } },
      beforeId,
    );
  };
  overlay('relief', LIDAR_TILE_URL, ATTRIBUTION_IGN, 0.9, 12, RELIEF_MAX_ZOOM);
  overlay('landcover', LANDCOVER_TILE_URL, ATTRIBUTION_SIOSE, 0.45, 10);
  overlay('flood', floodUrl('T100'), ATTRIBUTION_FLOOD, 0.7, 8);
  overlay('fires', FIRE_TILE_URL, ATTRIBUTION_EFFIS, 0.7, 6);
  overlay('contours', CONTOUR_TILE_URL, ATTRIBUTION_IGN, 0.9, 12);
}

let currentPhoto = '';
let currentFlood: FloodLevel = 'T100';

/** Shows and hides layers to match the state. The 'pnoa' layer is the satellite base. */
export function applyLayers(map: MlMap, s: LayerState) {
  const vis = (id: string, on: boolean) => map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  vis('pnoa', s.base === 'sat');
  vis('topo', s.base === 'topo');
  vis('flood', !!s.flood);
  vis('contours', s.contours);
  vis('landcover', s.landcover);
  vis('fires', s.fires);
  vis('relief', s.relief);

  if (s.photo !== currentPhoto) {
    currentPhoto = s.photo;
    (map.getSource('pnoa') as RasterTileSource).setTiles([photoUrl(s.photo)]);
  }
  if (s.flood && s.flood !== currentFlood) {
    currentFlood = s.flood;
    (map.getSource('flood') as RasterTileSource).setTiles([floodUrl(s.flood)]);
  }

  document.querySelectorAll<HTMLButtonElement>('#basemap button').forEach((b) => {
    b.classList.toggle('on', b.dataset.base === s.base);
    if (b.dataset.base === 'sat') b.textContent = s.photo ? photoLabel(s.photo) : 'Satellite';
  });
}

/** Wires up the Layers panel. `change` receives the new state. */
export function initLayersPanel(map: MlMap, get: () => LayerState, change: (s: LayerState) => void) {
  const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
  const plots = $<HTMLInputElement>('#layer-plots');
  const photo = $<HTMLSelectElement>('#layer-photo');
  const photoStatus = $<HTMLElement>('#photo-status');
  const flood = $<HTMLSelectElement>('#layer-flood');
  const contours = $<HTMLInputElement>('#layer-contours');
  const landcover = $<HTMLInputElement>('#layer-landcover');
  const fires = $<HTMLInputElement>('#layer-fires');
  const relief = $<HTMLInputElement>('#layer-relief');
  const buildings = $<HTMLInputElement>('#layer-buildings');
  const planning = $<HTMLInputElement>('#layer-planning');

  flood.replaceChildren(...FLOOD_OPTIONS.map((o) => new Option(o.label, o.value)));

  // Photo years: list only those with photos at the map centre.
  const years = PHOTO_OPTIONS.filter((o) => o.value);
  let coverage: Set<string> | null = null;
  let checking: AbortController | null = null;

  const fillPhotos = () => {
    const current = get().photo;
    const shown = PHOTO_OPTIONS.filter((o) => !o.value || !coverage || coverage.has(o.value) || o.value === current);
    photo.replaceChildren(
      ...shown.map((o) => new Option(coverage && o.value && !coverage.has(o.value) ? `${o.label} (no photos here)` : o.label, o.value)),
    );
    photo.value = current;
  };

  const checkHere = () => {
    checking?.abort();
    checking = null;
    const { lng, lat } = map.getCenter();
    coverage = knownCoverage(lng, lat);
    if (coverage) {
      photoStatus.textContent = `${coverage.size} of ${years.length} photo sets cover this area.`;
    } else if (navigator.onLine && map.getZoom() >= 9) {
      const ctrl = (checking = new AbortController());
      photoStatus.textContent = 'Checking which years have photos here…';
      checkCoverage(years.map((o) => o.value), lng, lat, ctrl.signal, (n) => {
        if (!ctrl.signal.aborted) photoStatus.textContent = `Checking which years have photos here… ${n}/${years.length}`;
      })
        .then((has) => {
          if (ctrl.signal.aborted) return;
          coverage = has;
          photoStatus.textContent = `${has.size} of ${years.length} photo sets cover this area.`;
          fillPhotos();
        })
        .catch(() => {});
    } else {
      photoStatus.textContent = navigator.onLine ? 'Zoom in to see which years have photos here.' : '';
    }
    fillPhotos();
  };

  const sync = () => {
    const s = get();
    plots.checked = s.plots;
    flood.value = s.flood;
    contours.checked = s.contours;
    landcover.checked = s.landcover;
    fires.checked = s.fires;
    relief.checked = s.relief;
    buildings.checked = s.buildings;
    planning.checked = s.planning;
    checkHere();
  };
  onSheet('layers-sheet', (open) => {
    if (open) sync();
    else {
      checking?.abort();
      checking = null;
    }
  });
  map.on('moveend', () => isOpen('layers-sheet') && checkHere());

  plots.addEventListener('change', () => change({ ...get(), plots: plots.checked }));
  // Picking a photo year only makes sense on the satellite base.
  photo.addEventListener('change', () => change({ ...get(), photo: photo.value, base: 'sat' }));
  flood.addEventListener('change', () => change({ ...get(), flood: flood.value as FloodLevel }));
  contours.addEventListener('change', () => change({ ...get(), contours: contours.checked }));
  landcover.addEventListener('change', () => change({ ...get(), landcover: landcover.checked }));
  fires.addEventListener('change', () => change({ ...get(), fires: fires.checked }));
  relief.addEventListener('change', () => change({ ...get(), relief: relief.checked }));
  buildings.addEventListener('change', () => change({ ...get(), buildings: buildings.checked }));
  planning.addEventListener('change', () => change({ ...get(), planning: planning.checked }));
}
