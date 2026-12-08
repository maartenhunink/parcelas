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
import { loadInfo, renderInfo, type LonLat, type PlotInfo } from './info';
import { activeTileSets, addLayers, applyLayers, DEFAULT_LAYERS, initLayersPanel, LayersControl, type Base, type LayerState } from './layers';
import { initOfflinePanel } from './panel';
import { initSearch, SearchControl } from './search';
import { initHeading } from './heading';
import { BUILDING_AGES, BUILDING_POOR_COLOR, BUILDING_UNKNOWN_COLOR, buildingsOptions } from './buildings';
import { PLOTS, WfsTileLayer } from './parcels';
import { addPlanningLayers, PLANNING, planningAt, showPlanning, type PlanningAnswer } from './planning';
import { closeSheet, isOpen, onSheet, openSheet } from './sheets';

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

const fmtArea = (m2: number) =>
  m2 >= 10_000 ? `${(m2 / 10_000).toLocaleString('en-GB', { maximumFractionDigits: 2 })} ha` : `${Math.round(m2).toLocaleString('en-GB')} m²`;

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

// Before layers existed, only the base map choice was stored, under "base".
let layers: LayerState = { ...DEFAULT_LAYERS, base: load<Base>('base', 'street'), ...load<Partial<LayerState>>('layers', {}) };
// Selected plots and their areas, for the total in the bottom bar.
const selected = new Map<string, number>(
  Object.entries(load<Record<string, number>>('selectedAreas', {})).length
    ? Object.entries(load<Record<string, number>>('selectedAreas', {}))
    : load<string[]>('selected', []).map((r) => [r, 0]),
);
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

const search = initSearch(map);
map.addControl(new SearchControl(() => search.toggle()), 'top-right');
map.addControl(new LayersControl(), 'top-right');
map.addControl(new NavigationControl({ visualizePitch: false }), 'top-right');
const geolocate = new GeolocateControl({
  positionOptions: { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
  trackUserLocation: true,
  showAccuracyCircle: true,
  fitBoundsOptions: { maxZoom: 17 },
});
map.addControl(geolocate, 'top-right');
initHeading(map, geolocate);
map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left');

map.on('moveend', () => {
  const c = map.getCenter();
  save('view', { center: [c.lng, c.lat], zoom: map.getZoom() });
});

const SEL_COLOR = '#ff7a00';
const ACTIVE_COLOR = '#1a5fd6';

/** Highlights the plot whose details are open (null clears it). */
function setActive(ref: string | null) {
  const filter: ExpressionSpecification = ['==', ['get', 'ref'], ref ?? ''];
  map.setFilter('parcels-active-fill', filter);
  map.setFilter('parcels-active-line', filter);
}
const LINE_COLORS: Record<Base, string> = { street: '#b3261e', sat: '#ffe14d', topo: '#c2185b' };

function selectedExpr(): ExpressionSpecification {
  return ['in', ['get', 'ref'], ['literal', [...selected.keys()]]];
}

function setLayers(next: LayerState) {
  layers = next;
  save('layers', layers);
  applyLayers(map, layers);
  map.setPaintProperty('parcels-line', 'line-color', LINE_COLORS[layers.base]);
  map.setPaintProperty('catastro-wms', 'raster-opacity', layers.base === 'street' ? 0.7 : 0.9);
  const vis = layers.plots ? 'visible' : 'none';
  for (const id of ['catastro-wms', 'parcels-line', 'parcels-label']) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
  }
  showPlanning(map, layers.planning);
  for (const id of ['buildings-fill', 'buildings-line', 'buildings-poor', 'buildings-year']) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', layers.buildings ? 'visible' : 'none');
  }
  $('#buildings-legend').hidden = !layers.buildings;
  buildingsLayer?.update();
  applySelection();
  layersUi?.();
}

/** Keeps the photo year stepper in step with the layers (set once the panel is ready). */
let layersUi: (() => void) | null = null;
let buildingsLayer: WfsTileLayer | null = null;

/** Fills the colour legends in the Layers panel from the same lists the map uses. */
function fillLegends() {
  const item = (color: string, text: string, cls = 'swatch') => {
    const li = document.createElement('li');
    const sw = document.createElement('span');
    sw.className = cls;
    sw.style.background = color;
    li.append(sw, text);
    return li;
  };
  $('#planning-legend').replaceChildren(...Object.values(PLANNING).map((c) => item(c.color, c.label)));
  $('#buildings-legend').replaceChildren(
    ...BUILDING_AGES.map((a) => item(a.color, a.label)),
    item(BUILDING_UNKNOWN_COLOR, 'Year unknown'),
    item('', 'Declined or ruin (red dashed outline)', 'swatch outline'),
  );
}

function applySelection() {
  map.setPaintProperty('parcels-fill', 'fill-color', ['case', selectedExpr(), SEL_COLOR, '#000000']);
  map.setPaintProperty('parcels-fill', 'fill-opacity', ['case', selectedExpr(), 0.3, 0.01]);
  // With plot outlines off, only selected plots stay visible (and tappable).
  map.setFilter('parcels-fill', layers.plots ? null : selectedExpr());
  map.setFilter('parcels-selected', selectedExpr());
  const total = [...selected.values()].reduce((a, b) => a + b, 0);
  $('#count').textContent = selected.size ? `${selected.size} selected${total ? ` · ${fmtArea(total)}` : ''}` : '';
  $('#clear').hidden = selected.size === 0;
  save('selectedAreas', Object.fromEntries(selected));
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

  // Topo base and the overlays from the Layers panel sit between the base
  // maps and the plot layers.
  addLayers(map);
  addPlanningLayers(map);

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

  // Catastro buildings, coloured by construction year (switched on in Layers).
  map.addSource('buildings', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, attribution: ATTRIBUTION_CATASTRO });
  const ageColor: ExpressionSpecification = [
    'case',
    ['==', ['get', 'year'], 0],
    BUILDING_UNKNOWN_COLOR,
    ['step', ['get', 'year'], BUILDING_AGES[0].color, ...BUILDING_AGES.slice(0, -1).flatMap((a, i) => [a.until, BUILDING_AGES[i + 1].color])],
  ];
  const hidden = { visibility: 'none' as const };
  map.addLayer({ id: 'buildings-fill', type: 'fill', source: 'buildings', minzoom: PARCEL_MIN_ZOOM, layout: hidden, paint: { 'fill-color': ageColor, 'fill-opacity': 0.9 } });
  map.addLayer({ id: 'buildings-line', type: 'line', source: 'buildings', minzoom: PARCEL_MIN_ZOOM, layout: hidden, paint: { 'line-color': '#3e2723', 'line-width': 0.6 } });
  map.addLayer({
    id: 'buildings-poor',
    type: 'line',
    source: 'buildings',
    minzoom: PARCEL_MIN_ZOOM,
    filter: ['in', ['get', 'cond'], ['literal', ['declined', 'ruin']]],
    layout: hidden,
    paint: { 'line-color': BUILDING_POOR_COLOR, 'line-width': 2.5, 'line-dasharray': [2, 1] },
  });
  if (map.getStyle().glyphs) map.addLayer({
    id: 'buildings-year',
    type: 'symbol',
    source: 'buildings',
    minzoom: 18,
    filter: ['>', ['get', 'year'], 0],
    layout: { ...hidden, 'text-field': ['to-string', ['get', 'year']], 'text-size': 10, 'text-font': ['Noto Sans Bold'] },
    paint: { 'text-color': '#fff', 'text-halo-color': '#3e2723', 'text-halo-width': 1.2 },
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
  // The plot whose details are open: blue, so it stands out from orange selections.
  map.addLayer({
    id: 'parcels-active-fill',
    type: 'fill',
    source: 'parcels',
    filter: ['==', ['get', 'ref'], ''],
    paint: { 'fill-color': ACTIVE_COLOR, 'fill-opacity': 0.3 },
  });
  map.addLayer({
    id: 'parcels-active-line',
    type: 'line',
    source: 'parcels',
    filter: ['==', ['get', 'ref'], ''],
    paint: { 'line-color': ACTIVE_COLOR, 'line-width': ['interpolate', ['linear'], ['zoom'], 15, 2.5, 19, 5] },
  });
  // The fallback style has no fonts, and text layers need them.
  if (map.getStyle().glyphs) map.addLayer({
    id: 'parcels-label',
    type: 'symbol',
    source: 'parcels',
    minzoom: PARCEL_MIN_ZOOM,
    layout: {
      'text-field': ['get', 'label'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 15, 10, 18, 12],
      'text-font': ['Noto Sans Regular'],
      'text-allow-overlap': false,
    },
    paint: { 'text-color': '#222', 'text-halo-color': '#fff', 'text-halo-width': 1.2 },
  });

  // Outlines of downloaded offline areas, shown while the Offline panel is open.
  map.addSource('areas', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'areas-line',
    type: 'line',
    source: 'areas',
    layout: { visibility: 'none' },
    paint: { 'line-color': '#1a73e8', 'line-width': 2, 'line-dasharray': [2, 1.5] },
  });

  fillLegends();
  buildingsLayer = new WfsTileLayer(map, 'buildings', buildingsOptions(() => layers.buildings), (st) => {
    buildingsLoading = st.loading;
    updateStatus();
  });
  setLayers(layers);
  // Start with the credits folded behind the (i) button; they take half the screen width otherwise.
  document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');

  const parcels = new WfsTileLayer(map, 'parcels', PLOTS, updateStatus);
  parcels.update();

  layersUi = initLayersPanel(map, () => layers, setLayers);
  initOfflinePanel(map, {
    areasSource: () => map.getSource('areas') as GeoJSONSource,
    onAreasChanged: () => parcels.reset(),
    extraLayers: () => activeTileSets(layers),
    withBuildings: () => layers.buildings,
  });
});

// ---------- plots: tap to select, details panel ----------

interface Tapped { ref: string; area: number; point: LonLat }
let tapped: Tapped | null = null;
let infoRun = 0;

function toggleSelected(t: Tapped) {
  if (selected.has(t.ref)) selected.delete(t.ref);
  else selected.set(t.ref, t.area);
  applySelection();
}

function showInfo(t: Tapped, refresh = false) {
  const run = ++infoRun;
  setActive(t.ref);
  const body = $('#info-body');
  const selBtn = $<HTMLButtonElement>('#info-select');
  selBtn.textContent = selected.has(t.ref) ? 'Unselect' : 'Select';
  let last: PlotInfo = { ref: t.ref, point: t.point };
  let planning: PlanningAnswer | null | undefined;
  const draw = (info: PlotInfo) => {
    last = info;
    if (run === infoRun) renderInfo(body, info, t.area, selected.has(t.ref), planning);
  };
  // Clear the previous plot at once; the saved copy and network results follow.
  draw(last);
  planningAt(t.point).then((a) => {
    planning = a;
    draw(last);
  });
  loadInfo(t.ref, t.point, draw, refresh).catch((err) => console.warn('plot details failed', err));
}

map.on('click', 'parcels-fill', (e) => {
  const f = e.features?.[0];
  if (!f) return;
  const { ref, area, label } = f.properties as { ref: string; area: number; label: string };
  tapped = { ref, area, point: [e.lngLat.lng, e.lngLat.lat] };
  $('#info-text').textContent = `${ref} · ${fmtArea(area)}`;
  const btn = $('#details-btn');
  btn.textContent = label ? `Details for plot ${label} ›` : 'Plot details ›';
  btn.hidden = false;
  document.body.classList.add('plot-tapped');
  if (isOpen('info-sheet')) {
    // With details open, a tap shows another plot instead of selecting it.
    showInfo(tapped);
    return;
  }
  toggleSelected(tapped);
});
map.on('mouseenter', 'parcels-fill', () => (map.getCanvas().style.cursor = 'pointer'));
map.on('mouseleave', 'parcels-fill', () => (map.getCanvas().style.cursor = ''));

/** Moves the map so a point sits in the middle of the part above the open panel. */
function keepInView(point: LonLat, sheetId: string) {
  const sheet = document.getElementById(sheetId)!.getBoundingClientRect();
  const canvas = map.getCanvas().getBoundingClientRect();
  const px = map.project(point);
  if (sheet.width < canvas.width * 0.9) {
    // Wide screen: the panel is a card at the side. Keep the point beside it.
    const left = sheet.left - canvas.left;
    const right = sheet.right - canvas.left;
    if (left > canvas.width / 2) {
      // Panel on the right
      if (px.x < left - 40) return;
      map.easeTo({ center: point, offset: [-(canvas.width - left) / 2, 0], duration: 400 });
    } else {
      if (px.x > right + 40) return;
      map.easeTo({ center: point, offset: [right / 2, 0], duration: 400 });
    }
    return;
  }
  const visibleMiddle = (sheet.top - canvas.top) / 2;
  if (px.y > visibleMiddle * 0.4 && px.y < sheet.top - canvas.top - 40) return; // already in view
  map.easeTo({ center: point, offset: [0, visibleMiddle - canvas.height / 2], duration: 400 });
}

const openDetails = () => {
  if (!tapped) return;
  openSheet('info-sheet');
  showInfo(tapped);
  keepInView(tapped.point, 'info-sheet');
};
$('#info').addEventListener('click', openDetails);
$('#details-btn').addEventListener('click', openDetails);
$('#info-select').addEventListener('click', () => {
  if (!tapped) return;
  toggleSelected(tapped);
  showInfo(tapped);
});
$('#info-refresh').addEventListener('click', () => tapped && showInfo(tapped, true));
onSheet('info-sheet', (open) => {
  if (open) return;
  infoRun++;
  setActive(null);
});

$('#clear').addEventListener('click', () => {
  if (!confirm(`Clear all ${selected.size} selected plots?`)) return;
  selected.clear();
  applySelection();
  // Back to the start: no plot in focus, so no "Details for plot" button.
  tapped = null;
  closeSheet('info-sheet');
  $('#details-btn').hidden = true;
  document.body.classList.remove('plot-tapped');
  $('#info-text').textContent = 'Tap a plot to select it and see its details';
});

document.querySelectorAll<HTMLButtonElement>('#basemap button').forEach((b) =>
  b.addEventListener('click', () => setLayers({ ...layers, base: b.dataset.base as Base })),
);

// ---------- status chip ----------

let parcelStatus = { loading: 0, missing: 0 };
let buildingsLoading = 0;
function updateStatus(s = parcelStatus) {
  parcelStatus = s;
  const chip = $('#status');
  const z = map.getZoom();
  let text = '';
  if (!navigator.onLine && z >= PARCEL_MIN_ZOOM && s.missing) text = 'Offline · no plots saved here';
  else if (s.loading) text = 'Loading plots…';
  else if (buildingsLoading && layers.buildings) text = 'Loading buildings…';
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
  $('#info-text').textContent =
    e.code === 1
      ? 'Location is blocked. Allow it for this app in your phone settings.'
      : 'Could not get your location yet. Try again outside.';
});

// ---------- service worker ----------

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('service worker failed', err));
}
