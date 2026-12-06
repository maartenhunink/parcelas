// Plot details: Catastro (buildings, crops), SIGPAC (land use, irrigation,
// slope), flood zones and burnt areas.
//
// Results are kept in IndexedDB per cadastral reference, so a plot you have
// opened once, or that is in a downloaded area, shows its details offline.

import type { Position } from 'geojson';
import { CATASTRO_DNPRC_URL, FIRE_LAYERS, FIRE_WMS, FLOOD_WMS, SIGPAC_URL } from './config';
import { getInfo, putInfo, type ParcelFeature } from './db';
import { PLANNING, type PlanningAnswer } from './planning';

export type LonLat = [number, number];
type Maybe<T> = T | { error: string };

export interface Building { use: string; area: number; year?: string }
export interface Crop { label: string; area: number }
export interface CatastroInfo {
  place: string; // "Polígono 9 Parcela 70 TORCA ARRIBA. JALANCE (VALENCIA)"
  link?: string;
  landArea?: number;
  buildings: Building[];
  crops: Crop[];
}
export interface SigpacField { recinto: number; ha: number; use: string; slope: number | null; irrigated: number | null; altitude: number | null }
export interface FloodInfo { t10: number | null; t100: number | null; t500: number | null } // water depth in m, null = dry
export interface PlotInfo {
  ref: string;
  point?: LonLat; // spot used for the flood and fire checks
  catastro?: Maybe<CatastroInfo>;
  sigpac?: Maybe<SigpacField[]>;
  flood?: Maybe<FloodInfo>;
  fires?: Maybe<number[]>; // years with a mapped burnt area
  checked?: number;
}

const isError = <T>(v: Maybe<T> | undefined): v is { error: string } => !!v && typeof v === 'object' && 'error' in v;
const errorOf = (err: unknown) => ({ error: err instanceof Error ? err.message : String(err) });

// ---------- Catastro ----------

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function fetchCatastro(ref: string, signal?: AbortSignal): Promise<CatastroInfo> {
  const res = await fetch(CATASTRO_DNPRC_URL + encodeURIComponent(ref), { signal });
  if (!res.ok) throw new Error(`Catastro HTTP ${res.status}`);
  const d: any = (await res.json()).consulta_dnprcResult;
  if (Number(d?.control?.cuerr) > 0) throw new Error(d?.lerr?.err?.[0]?.des ?? 'Catastro error');

  // One unit: full record in "bico". Several units (e.g. land + house): list in "lrcdnp".
  const units: any[] = d.bico ? [d.bico.bi] : (d.lrcdnp?.rcdnp ?? []);
  const first = units[0] ?? {};
  const dt = first.dt ?? {};
  const buildings: Building[] = units
    .map((u) => u.debi ?? {})
    .filter((b) => Number(b.sfc) > 0)
    .map((b) => ({ use: b.luso ?? '', area: Number(b.sfc), year: b.ant }));
  const crops: Crop[] = (d.bico?.lspr ?? []).map((s: any) => ({ label: s.dspr?.dcc ?? s.dspr?.ccc ?? '', area: Number(s.dspr?.ssp ?? 0) }));
  const cpo = dt.locs?.lors?.lorus?.cpp;
  const place =
    d.bico?.bi?.ldt ??
    [cpo ? `Polígono ${cpo.cpo} Parcela ${cpo.cpa}` : '', dt.locs?.lors?.lorus?.npa, dt.nm ? `${dt.nm} (${dt.np})` : '']
      .filter(Boolean)
      .join(' · ');
  const link =
    d.bico?.finca?.infgraf?.igraf ??
    (dt.loine?.cp && dt.cmc
      ? `https://www1.sedecatastro.gob.es/Cartografia/mapa.aspx?del=${dt.loine.cp}&mun=${dt.cmc}&refcat=${ref}`
      : undefined);
  const landArea = d.bico?.finca?.dff?.ss ? Number(d.bico.finca.dff.ss) : undefined;
  return { place, link, landArea, buildings, crops };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// ---------- SIGPAC ----------

// Rural references: 2 digits province, 3 municipality, sector letter,
// 3 polygon, 5 parcel. SIGPAC numbers its plots the same way, with
// Catastro's municipality codes.
const RURAL_REF = /^(\d{2})(\d{3})[A-Z](\d{3})(\d{5})/;

interface SigpacRaw {
  recinto: number; superficie: number; uso_sigpac: string; pendiente_media: number | null;
  coef_regadio: number | null; altitud: number | null;
}

function toFields(rows: SigpacRaw[]): SigpacField[] {
  return rows
    .map((r) => ({
      recinto: r.recinto,
      ha: r.superficie,
      use: r.uso_sigpac,
      slope: r.pendiente_media,
      irrigated: r.coef_regadio,
      altitude: r.altitud,
    }))
    .sort((a, b) => b.ha - a.ha);
}

export async function fetchSigpac(ref: string, point?: LonLat, signal?: AbortSignal): Promise<SigpacField[]> {
  const m = RURAL_REF.exec(ref);
  if (m) {
    const [, prov, mun, pol, par] = m;
    const url = `${SIGPAC_URL}/recinfoparc/${+prov}/${+mun}/0/0/${+pol}/${+par}.json`;
    const res = await fetch(url, { signal });
    if (res.ok) {
      const rows = (await res.json()) as SigpacRaw[];
      if (rows.length) return toFields(rows);
    }
  }
  // Town plots, or rural ones SIGPAC files under another zone: ask by location.
  if (!point) return [];
  const res = await fetch(`${SIGPAC_URL}/recinfobypoint/4258/${point[0].toFixed(6)}/${point[1].toFixed(6)}.json`, { signal });
  if (!res.ok) throw new Error(`SIGPAC HTTP ${res.status}`);
  return toFields((await res.json()) as SigpacRaw[]);
}

export const SIGPAC_USES: Record<string, string> = {
  TA: 'Arable land', TH: 'Market garden', VI: 'Vineyard', OV: 'Olive grove', FY: 'Fruit trees',
  FS: 'Nut trees', FL: 'Nuts and olives', FV: 'Nuts and vines', VO: 'Vines and olives',
  OF: 'Olives and fruit', VF: 'Vines and fruit', CI: 'Citrus', CF: 'Citrus and fruit',
  CS: 'Citrus and nuts', CV: 'Citrus and vines', OC: 'Olives and citrus', FF: 'Fruit and nuts',
  PS: 'Grassland', PR: 'Shrub pasture', PA: 'Wooded pasture', FO: 'Forest', MT: 'Scrub',
  IM: 'Unproductive', IV: 'Greenhouses', ED: 'Buildings', ZU: 'Urban area', ZC: 'Consolidated area',
  ZV: 'Restricted area', CA: 'Roads and tracks', AG: 'Water', EP: 'Landscape feature',
};

// ---------- flood zones and burnt areas (point queries) ----------

function featureInfoUrl(base: string, layers: string, p: LonLat, extra = ''): string {
  const R = 20037508.34;
  const x = (p[0] * R) / 180;
  const y = (Math.log(Math.tan(((90 + p[1]) * Math.PI) / 360)) * R) / Math.PI;
  const d = 50; // 100 m box, 101 px: the centre pixel is about 1 m
  return (
    `${base}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetFeatureInfo&LAYERS=${layers}&QUERY_LAYERS=${layers}` +
    `&STYLES=&SRS=EPSG:3857&BBOX=${x - d},${y - d},${x + d},${y + d}&WIDTH=101&HEIGHT=101&X=50&Y=50` +
    `&INFO_FORMAT=text/plain${extra}`
  );
}

export async function fetchFlood(p: LonLat, signal?: AbortSignal): Promise<FloodInfo> {
  const layers = 'NZ.Flood.FluvialT10,NZ.Flood.FluvialT100,NZ.Flood.FluvialT500';
  const res = await fetch(featureInfoUrl(FLOOD_WMS, layers, p, '&FEATURE_COUNT=3'), { signal });
  if (!res.ok) throw new Error(`Flood map HTTP ${res.status}`);
  const text = await res.text();
  // Each layer answers "...FluvialT100_IM': ... GRAY_INDEX = <depth in m>".
  // No data comes back as 3.4E38, 999 or a negative number; 0 means dry.
  const depth = (name: string) => {
    const m = new RegExp(`Fluvial${name}_IM[\\s\\S]*?GRAY_INDEX = (-?[\\d.]+(?:E[-+]?\\d+)?)`, 'i').exec(text);
    const v = m ? Number(m[1]) : NaN;
    return v > 0 && v < 100 ? v : null;
  };
  return { t10: depth('T010'), t100: depth('T100'), t500: depth('T500') };
}

export async function fetchFires(p: LonLat, signal?: AbortSignal): Promise<number[]> {
  const res = await fetch(featureInfoUrl(FIRE_WMS, FIRE_LAYERS, p), { signal });
  if (!res.ok) throw new Error(`EFFIS HTTP ${res.status}`);
  const text = await res.text();
  // "Layer 'modis.ba.poly.2022'\n  Feature 203513:" for each hit.
  const years = [...text.matchAll(/Layer 'modis\.ba\.poly\.(\d{4})'\s*\n\s*Feature/g)].map((m) => Number(m[1]));
  return [...new Set(years)].sort();
}

// ---------- interior point (for downloads, where nobody tapped) ----------

function inRing(p: Position, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** A point inside the plot's largest polygon: its centroid if that's inside, else the middle of a horizontal cut. */
export function interiorPoint(f: ParcelFeature): LonLat {
  const polys = f.geometry.coordinates;
  const ring = polys.reduce((best, p) => (p[0].length > best.length ? p[0] : best), polys[0][0]);
  const cx = ring.reduce((s, q) => s + q[0], 0) / ring.length;
  const cy = ring.reduce((s, q) => s + q[1], 0) / ring.length;
  if (inRing([cx, cy], ring)) return [cx, cy];
  const xs: number[] = [];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > cy !== yj > cy) xs.push(((xj - xi) * (cy - yi)) / (yj - yi) + xi);
  }
  xs.sort((a, b) => a - b);
  return xs.length >= 2 ? [(xs[0] + xs[1]) / 2, cy] : [ring[0][0], ring[0][1]];
}

// ---------- loading with cache ----------

const MAX_AGE = 30 * 24 * 3600 * 1000;

/** Details for a download: Catastro and SIGPAC only, to keep the load on the services low. */
export async function prefetchInfo(f: ParcelFeature, signal: AbortSignal): Promise<number> {
  const ref = f.properties.ref;
  const cached = await getInfo<PlotInfo>(ref);
  if (cached?.catastro && !isError(cached.catastro) && cached.sigpac && !isError(cached.sigpac)) return 0;
  const point = cached?.point ?? interiorPoint(f);
  const [catastro, sigpac] = await Promise.all([
    fetchCatastro(ref, signal).catch(errorOf),
    fetchSigpac(ref, point, signal).catch(errorOf),
  ]);
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  const info: PlotInfo = { ...cached, ref, point, catastro, sigpac, checked: Date.now() };
  await putInfo(ref, info);
  return JSON.stringify(info).length;
}

/**
 * Loads details for a plot: the cached copy first (shown at once through
 * `onUpdate`), then anything missing or old from the network.
 */
export async function loadInfo(ref: string, point: LonLat, onUpdate: (i: PlotInfo) => void, refresh = false): Promise<void> {
  const cached = await getInfo<PlotInfo>(ref).catch(() => undefined);
  // A new tap moves the flood and fire check to where you tapped.
  const samePoint = cached?.point && Math.abs(cached.point[0] - point[0]) < 1e-5 && Math.abs(cached.point[1] - point[1]) < 1e-5;
  let info: PlotInfo = { ...(cached ?? { ref }), point };
  if (!samePoint) {
    delete info.flood;
    delete info.fires;
  }
  onUpdate(info);
  if (!navigator.onLine) return;

  const old = refresh || !cached?.checked || Date.now() - cached.checked > MAX_AGE;
  const need = <K extends keyof PlotInfo>(k: K) => old || !info[k] || isError(info[k] as Maybe<unknown>);
  const jobs: Promise<void>[] = [];
  const set = <K extends keyof PlotInfo>(k: K, p: Promise<PlotInfo[K]>) =>
    jobs.push(
      p.catch(errorOf).then((v) => {
        info = { ...info, [k]: v };
        onUpdate(info);
      }),
    );
  if (need('catastro')) set('catastro', fetchCatastro(ref));
  if (need('sigpac')) set('sigpac', fetchSigpac(ref, point));
  if (need('flood')) set('flood', fetchFlood(point));
  if (need('fires')) set('fires', fetchFires(point));
  await Promise.all(jobs);
  info = { ...info, checked: Date.now() };
  onUpdate(info);
  await putInfo(ref, info).catch(() => {});
}

// ---------- rendering ----------

const fmtArea = (m2: number) =>
  m2 >= 10_000 ? `${(m2 / 10_000).toLocaleString('en-GB', { maximumFractionDigits: 2 })} ha` : `${Math.round(m2).toLocaleString('en-GB')} m²`;
const titleCase = (s: string) => s.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

const URBAN_USES = new Set(['ZU', 'ZC', 'ED', 'CA']);

/** One line per building; for blocks with many units, one line per use. */
function buildingList(buildings: Building[]): HTMLElement {
  const ul = el('ul');
  if (buildings.length <= 6) {
    for (const b of buildings) ul.append(el('li', `${b.use || 'Building'} · ${fmtArea(b.area)}${b.year ? ` · built ${b.year}` : ''}`));
    return ul;
  }
  const groups = new Map<string, { n: number; area: number; years: number[] }>();
  for (const b of buildings) {
    const g = groups.get(b.use) ?? { n: 0, area: 0, years: [] };
    g.n++;
    g.area += b.area;
    if (b.year) g.years.push(Number(b.year));
    groups.set(b.use, g);
  }
  for (const [use, g] of [...groups].sort((a, b) => b[1].area - a[1].area)) {
    const lo = Math.min(...g.years);
    const hi = Math.max(...g.years);
    const years = g.years.length ? ` · built ${lo === hi ? lo : `${lo}–${hi}`}` : '';
    ul.append(el('li', `${use || 'Building'} · ${g.n} units · ${fmtArea(g.area)}${years}`));
  }
  return ul;
}

function section(title: string, ...children: Node[]): HTMLElement {
  const s = el('section', undefined, 'info-section');
  s.append(el('h3', title), ...children);
  return s;
}

function pending(v: unknown, what: string): Node | null {
  if (v === undefined) return el('p', navigator.onLine ? 'Loading…' : `Not saved offline. ${what}`, 'muted');
  if (isError(v as Maybe<unknown>)) return el('p', `Couldn't load: ${(v as { error: string }).error}`, 'muted warn');
  return null;
}

/**
 * `planning`: undefined while loading, null if the planning file couldn't be
 * read. It's worked out on the phone, so it isn't part of the saved details.
 */
export function renderInfo(root: HTMLElement, info: PlotInfo, area: number, selected: boolean, planning?: PlanningAnswer | null) {
  root.replaceChildren();

  // Header
  const head = el('div', undefined, 'info-head');
  head.append(el('strong', info.ref), el('span', `${fmtArea(area)}${selected ? ' · selected' : ''}`, 'muted'));
  root.append(head);

  // Catastro
  const c = info.catastro;
  const cNodes: Node[] = [];
  const cWait = pending(c, 'Open it once with signal, or download the area.');
  if (cWait) cNodes.push(cWait);
  else {
    const ci = c as CatastroInfo;
    cNodes.push(el('p', ci.place));
    if (ci.buildings.length) {
      cNodes.push(el('p', 'Registered buildings:', 'label'), buildingList(ci.buildings));
    } else cNodes.push(el('p', 'No buildings registered.'));
    if (ci.crops.length) {
      const ul = el('ul');
      for (const cr of ci.crops) ul.append(el('li', `${titleCase(cr.label)} · ${fmtArea(cr.area)}`));
      cNodes.push(el('p', 'Crops on record:', 'label'), ul);
    }
    if (ci.link && navigator.onLine) {
      const a = el('a', 'Open in Catastro ↗');
      a.href = ci.link;
      a.target = '_blank';
      a.rel = 'noopener';
      cNodes.push(el('p'), a);
    }
  }
  root.append(section('Catastro', ...cNodes));

  // Planning (La Vera)
  const pNodes: Node[] = [];
  if (planning === undefined) pNodes.push(el('p', 'Loading…', 'muted'));
  else if (planning === null) pNodes.push(el('p', "Couldn't load the planning data.", 'muted warn'));
  else if (!planning.covered) pNodes.push(el('p', 'Only La Vera (Extremadura) is included so far.', 'muted'));
  else if (!planning.category || !PLANNING[planning.category]) pNodes.push(el('p', 'No planning category at this spot.', 'muted'));
  else {
    const c = PLANNING[planning.category];
    const head = el('p', undefined, 'planning-cat');
    const sw = el('span', undefined, 'swatch');
    sw.style.background = c.color;
    head.append(sw, el('strong', c.label));
    pNodes.push(head, el('p', c.note), el('p', 'At the spot you tapped, from the Junta de Extremadura planning map. The town hall has the exact rules.', 'muted small'));
  }
  root.append(section('Planning', ...pNodes));

  // SIGPAC
  const s = info.sigpac;
  const sNodes: Node[] = [];
  const sWait = pending(s, 'Open it once with signal, or download the area.');
  if (sWait) sNodes.push(sWait);
  else if (!(s as SigpacField[]).length) sNodes.push(el('p', 'Not in SIGPAC.', 'muted'));
  else if (!RURAL_REF.test(info.ref) && (s as SigpacField[]).every((f) => URBAN_USES.has(f.use)))
    sNodes.push(el('p', 'Town plot: SIGPAC only marks the surroundings as urban area.', 'muted'));
  else {
    const fields = s as SigpacField[];
    const total = fields.reduce((t, f) => t + f.ha, 0);
    const irrigated = fields.filter((f) => (f.irrigated ?? 0) > 0).reduce((t, f) => t + f.ha * ((f.irrigated ?? 0) / 100), 0);
    const avgSlope = fields.reduce((t, f) => t + (f.slope ?? 0) * f.ha, 0) / (total || 1);
    sNodes.push(
      el(
        'p',
        `${fmtArea(total * 10_000)} · ${irrigated > 0 ? `${fmtArea(irrigated * 10_000)} irrigated` : 'not irrigated'} · average slope ${avgSlope.toFixed(1)}%`,
      ),
    );
    const table = el('table');
    const hr = el('tr');
    for (const h of ['Use', 'Area', 'Irrig.', 'Slope', 'Alt.']) hr.append(el('th', h));
    table.append(hr);
    for (const f of fields) {
      const tr = el('tr');
      tr.append(
        el('td', SIGPAC_USES[f.use] ?? f.use),
        el('td', fmtArea(f.ha * 10_000)),
        el('td', (f.irrigated ?? 0) > 0 ? `${f.irrigated}%` : '–'),
        el('td', f.slope != null ? `${f.slope}%` : '–'),
        el('td', f.altitude != null ? `${f.altitude} m` : '–'),
      );
      table.append(tr);
    }
    sNodes.push(table);
  }
  root.append(section('Land use (SIGPAC)', ...sNodes));

  // Flood
  const fl = info.flood;
  const fNodes: Node[] = [];
  const fWait = pending(fl, 'Needs signal. The Flood zones layer shows them on the map if it was on when you downloaded the area.');
  if (fWait) fNodes.push(fWait);
  else {
    const f = fl as FloodInfo;
    const lines: string[] = [];
    if (f.t10) lines.push(`Floods about once every 10 years (up to ${f.t10.toFixed(1)} m deep).`);
    if (f.t100) lines.push(`Floods in a 100-year flood (up to ${f.t100.toFixed(1)} m).`);
    if (f.t500) lines.push(`Floods in a 500-year flood (up to ${f.t500.toFixed(1)} m).`);
    if (!lines.length) lines.push('Not in a mapped flood zone.');
    for (const l of lines) fNodes.push(el('p', l, f.t10 || f.t100 ? 'warn' : undefined));
    fNodes.push(el('p', 'Checked at the spot you tapped. Only studied rivers are mapped.', 'muted small'));
  }
  root.append(section('Flood zones', ...fNodes));

  // Fires
  const fi = info.fires;
  const xNodes: Node[] = [];
  const xWait = pending(fi, 'Needs signal.');
  if (xWait) xNodes.push(xWait);
  else {
    const years = fi as number[];
    xNodes.push(
      el('p', years.length ? `Burnt in ${years.join(', ')}.` : 'No burnt area mapped since 2016.', years.length ? 'warn' : undefined),
      el('p', "EU satellite data (EFFIS), fires of roughly 30 ha and up, from 2016. Burnt forest land can't change use for 30 years.", 'muted small'),
    );
  }
  root.append(section('Fires', ...xNodes));

  if (info.checked) root.append(el('p', `Checked ${new Date(info.checked).toLocaleDateString()}`, 'muted small'));
}
