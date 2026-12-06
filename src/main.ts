import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import {
  GeolocateControl,
  Map as MlMap,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
  type ExpressionSpecification,
  type GeoJSONSource,
  type StyleSpecification,
} from 'maplibre-gl';
// MapLibre looks for its worker next to its own file, which a bundler moves.
// Let Vite bundle the worker and tell MapLibre where it ended up.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import {
  ATTRIBUTION_CATASTRO,
  ATTRIBUTION_PNOA,
  CATASTRO_WMS_URL,
  OFM_STYLE_URL,
  PARCEL_MIN_ZOOM,
  PNOA_MAX_ZOOM,
  PNOA_TILE_URL,
} from './config';
import { ParcelLayer } from './parcels';
import { initOfflinePanel } from './panel';

setWorkerUrl(workerUrl);

// ---------- small helpers ----------

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: not worth bothering the user */
  }
}

// ---------- map style ----------

const FALLBACK_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#e9e6df' } }],
};

async function loadBaseStyle(): Promise<StyleSpecification> {
  try {
    const res = await fetch(OFM_STYLE_URL);
    if (!res.ok) throw new Error(String(res.status));
    return (await res.json()) as StyleSpecification;
  } catch {
    // First launch without signal: no street map until one load has worked.
    return FALLBACK_STYLE;
  }
}

// ---------- state ----------

type Base = 'street' | 'sat';
let base: Base = load<Base>('base', 'street');
const selected = new Set<string>(load<string[]>('selected', []));
const view = load<{ center: [number, number]; zoom: number }>('view', { center: [-3.7, 40.2], zoom: 5.5 });

// ---------- start ----------

const map = new MlMap({
  container: 'map',
  style: await loadBaseStyle(),
  center: view.center,
  zoom: view.zoom,
  maxZoom: 21,
  attributionControl: { compact: true },
  fadeDuration: 100,
});

// Handy for debugging from the browser console.
Object.assign(window, { map });

// Offline, every tile outside a saved area fails. That's expected, so log it
// quietly instead of as an error (MapLibre's default).
map.on('error', (e) => {
  if (!navigator.onLine) return;
  console.warn('map:', e.error?.message ?? e.error);
});

map.addControl(new NavigationControl({ visualizePitch: false }), 'top-right');
const geolocate = new GeolocateControl({
  positionOptions: { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
  trackUserLocation: true,
  showAccuracyCircle: true,
  fitBoundsOptions: { maxZoom: 17 },
});
map.addControl(geolocate, 'top-right');
map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left');

map.on('moveend', () => {
  const c = map.getCenter();
  save('view', { center: [c.lng, c.lat], zoom: map.getZoom() });
});

const SEL_COLOR = '#ff7a00';

function selectedExpr(): ExpressionSpecification {
  return ['in', ['get', 'ref'], ['literal', [...selected]]];
}

function applyStyle() {
  map.setLayoutProperty('pnoa', 'visibility', base === 'sat' ? 'visible' : 'none');
  map.setPaintProperty('parcels-line', 'line-color', base === 'sat' ? '#ffe14d' : '#b3261e');
  map.setPaintProperty('catastro-wms', 'raster-opacity', base === 'sat' ? 0.9 : 0.7);
  document.querySelectorAll<HTMLButtonElement>('#basemap button').forEach((b) => {
    b.classList.toggle('on', b.dataset.base === base);
  });
}

function applySelection() {
  map.setPaintProperty('parcels-fill', 'fill-color', ['case', selectedExpr(), SEL_COLOR, '#000000']);
  map.setPaintProperty('parcels-fill', 'fill-opacity', ['case', selectedExpr(), 0.55, 0.01]);
  map.setFilter('parcels-selected', selectedExpr());
  $('#count').textContent = selected.size ? `${selected.size} selected` : '';
  $('#clear').hidden = selected.size === 0;
  save('selected', [...selected]);
}

map.on('load', () => {
  map.addSource('pnoa', {
    type: 'raster',
    tiles: [PNOA_TILE_URL],
    tileSize: 256,
    maxzoom: PNOA_MAX_ZOOM,
    attribution: ATTRIBUTION_PNOA,
  });
  map.addLayer({ id: 'pnoa', type: 'raster', source: 'pnoa', layout: { visibility: 'none' } });

  map.addSource('catastro-wms', {
    type: 'raster',
    tiles: [CATASTRO_WMS_URL],
    tileSize: 256,
    minzoom: 12,
    attribution: ATTRIBUTION_CATASTRO,
  });
  map.addLayer({
    id: 'catastro-wms',
    type: 'raster',
    source: 'catastro-wms',
    minzoom: 13,
    maxzoom: PARCEL_MIN_ZOOM,
    paint: { 'raster-opacity': 0.7 },
  });

  map.addSource('parcels', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
    attribution: ATTRIBUTION_CATASTRO,
  });
  map.addLayer({
    id: 'parcels-fill',
    type: 'fill',
    source: 'parcels',
    minzoom: PARCEL_MIN_ZOOM,
    paint: { 'fill-color': '#000000', 'fill-opacity': 0.01 },
  });
  map.addLayer({
    id: 'parcels-line',
    type: 'line',
    source: 'parcels',
    minzoom: PARCEL_MIN_ZOOM,
    paint: { 'line-color': '#b3261e', 'line-width': ['interpolate', ['linear'], ['zoom'], 15, 0.6, 19, 1.6] },
  });
  map.addLayer({
    id: 'parcels-selected',
    type: 'line',
    source: 'parcels',
    minzoom: PARCEL_MIN_ZOOM,
    filter: selectedExpr(),
    paint: { 'line-color': SEL_COLOR, 'line-width': ['interpolate', ['linear'], ['zoom'], 15, 1.5, 19, 3.5] },
  });
  // The fallback style has no fonts, and text layers need them.
  if (map.getStyle().glyphs) map.addLayer({
    id: 'parcels-label',
    type: 'symbol',
    source: 'parcels',
    minzoom: 18,
    layout: {
      'text-field': ['get', 'label'],
      'text-size': 11,
      'text-font': ['Noto Sans Regular'],
      'text-allow-overlap': false,
    },
    paint: { 'text-color': '#222', 'text-halo-color': '#fff', 'text-halo-width': 1.2 },
  });

  // Outlines of downloaded offline areas, shown while the panel is open.
  map.addSource('areas', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'areas-line',
    type: 'line',
    source: 'areas',
    layout: { visibility: 'none' },
    paint: { 'line-color': '#1a73e8', 'line-width': 2, 'line-dasharray': [2, 1.5] },
  });

  applyStyle();
  applySelection();
  // Start with the credits folded behind the (i) button; they take half the screen width otherwise.
  document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');

  const parcels = new ParcelLayer(map, 'parcels', updateStatus);
  parcels.update();

  initOfflinePanel(map, {
    areasSource: () => map.getSource('areas') as GeoJSONSource,
    onAreasChanged: () => parcels.reset(),
  });
});

// ---------- interaction ----------

map.on('click', 'parcels-fill', (e) => {
  const f = e.features?.[0];
  if (!f) return;
  const { ref, area } = f.properties as { ref: string; area: number };
  if (selected.has(ref)) selected.delete(ref);
  else selected.add(ref);
  applySelection();
  const ha = area >= 10_000 ? ` (${(area / 10_000).toFixed(2)} ha)` : '';
  $('#info').textContent = `${ref} · ${area.toLocaleString('es-ES')} m²${ha}`;
});
map.on('mouseenter', 'parcels-fill', () => (map.getCanvas().style.cursor = 'pointer'));
map.on('mouseleave', 'parcels-fill', () => (map.getCanvas().style.cursor = ''));

$('#clear').addEventListener('click', () => {
  if (!confirm(`Clear all ${selected.size} selected plots?`)) return;
  selected.clear();
  applySelection();
  $('#info').textContent = 'Tap a plot to select it';
});

document.querySelectorAll<HTMLButtonElement>('#basemap button').forEach((b) =>
  b.addEventListener('click', () => {
    base = b.dataset.base as Base;
    save('base', base);
    applyStyle();
  }),
);

// ---------- status chip ----------

let parcelStatus = { loading: 0, missing: 0 };
function updateStatus(s = parcelStatus) {
  parcelStatus = s;
  const chip = $('#status');
  const z = map.getZoom();
  let text = '';
  if (!navigator.onLine && z >= PARCEL_MIN_ZOOM && s.missing) text = 'Offline · no plots saved here';
  else if (s.loading) text = 'Loading plots…';
  else if (z >= 11 && z < PARCEL_MIN_ZOOM) text = 'Zoom in to see plots';
  else if (!navigator.onLine) text = 'Offline';
  chip.textContent = text;
  chip.hidden = !text;
  chip.classList.toggle('warn', !navigator.onLine);
}
map.on('zoomend', () => updateStatus());
window.addEventListener('online', () => updateStatus());
window.addEventListener('offline', () => updateStatus());

geolocate.on('error', (e) => {
  const msg =
    e.code === 1
      ? 'Location is blocked. Allow it for this app in your phone settings.'
      : 'Could not get your location yet. Try again outside.';
  $('#info').textContent = msg;
});

// ---------- service worker ----------

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('service worker failed', err));
}
