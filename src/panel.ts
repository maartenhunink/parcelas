// The "Offline areas" panel: download what's on screen, list and delete areas.

import type { GeoJSONSource, Map as MlMap } from 'maplibre-gl';
import type { Feature, Polygon } from 'geojson';
import { getAreas, type OfflineArea } from './db';
import { checkBaseSaved, downloadArea, estimate, formatBytes, removeArea, storageInfo } from './offline';
import type { Bbox } from './tiles';

const MAX_TILES = 30_000; // about 500 MB; beyond this, ask for a smaller area

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

interface Hooks {
  areasSource: () => GeoJSONSource;
  onAreasChanged: () => void;
}

export function initOfflinePanel(map: MlMap, hooks: Hooks) {
  const sheet = $('#sheet');
  const detail = $<HTMLSelectElement>('#detail');
  const nameInput = $<HTMLInputElement>('#area-name');
  const startBtn = $<HTMLButtonElement>('#download');
  const cancelBtn = $<HTMLButtonElement>('#cancel');
  const progressBox = $('#progress');
  const bar = $<HTMLProgressElement>('#progress-bar');
  const progressText = $('#progress-text');
  let controller: AbortController | null = null;

  /** The part of the map above the panel, which is what gets downloaded. */
  function visibleBbox(): Bbox {
    const canvas = map.getCanvas().getBoundingClientRect();
    const sheetTop = sheet.hidden ? canvas.bottom : sheet.getBoundingClientRect().top;
    const h = Math.max(50, Math.min(canvas.height, sheetTop - canvas.top));
    const pts = [map.unproject([0, 0]), map.unproject([canvas.width, h])];
    return [
      Math.min(pts[0].lng, pts[1].lng),
      Math.min(pts[0].lat, pts[1].lat),
      Math.max(pts[0].lng, pts[1].lng),
      Math.max(pts[0].lat, pts[1].lat),
    ];
  }

  function refreshEstimate() {
    if (controller) return;
    const e = estimate(visibleBbox(), Number(detail.value));
    const total = e.satTiles + e.streetTiles + e.parcelTiles;
    const tooBig = total > MAX_TILES;
    const offline = !navigator.onLine;
    $('#estimate').textContent = tooBig
      ? `Too big (${total.toLocaleString()} tiles). Zoom in or pick less detail.`
      : `About ${formatBytes(e.bytes)} · ${e.parcelTiles} plot tiles · ${e.satTiles.toLocaleString()} satellite tiles`;
    $('#estimate').classList.toggle('warn', tooBig);
    startBtn.disabled = tooBig || offline || map.getZoom() < 10;
    startBtn.textContent = offline ? 'Needs internet' : map.getZoom() < 10 ? 'Zoom in first' : 'Download';
  }

  async function refreshList() {
    const areas = (await getAreas()).sort((a, b) => b.created - a.created);
    const list = $('#areas');
    list.replaceChildren();
    if (!areas.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'No areas saved yet.';
      list.append(p);
    }
    for (const a of areas) list.append(areaRow(a));
    const features: Feature<Polygon>[] = areas.map((a) => {
      const [w, s, e, n] = a.bbox;
      return {
        type: 'Feature',
        properties: { name: a.name },
        geometry: { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] },
      };
    });
    hooks.areasSource().setData({ type: 'FeatureCollection', features });

    const info = await storageInfo();
    $('#storage').textContent =
      `Using ${formatBytes(info.used)}` +
      (info.quota ? ` of ${formatBytes(info.quota)}` : '') +
      (info.persisted ? ' · kept permanently' : ' · the phone may clear this if it runs out of space');
  }

  function areaRow(a: OfflineArea): HTMLElement {
    const row = document.createElement('div');
    row.className = 'area';
    const text = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = a.name;
    const meta = document.createElement('small');
    const date = new Date(a.created).toLocaleDateString();
    meta.textContent = `${formatBytes(a.bytes)} · ${date}${a.complete ? '' : ' · incomplete'}`;
    text.append(title, meta);

    const show = button('Show', () => {
      map.fitBounds(a.bbox, { padding: 20, duration: 600 });
    });
    const actions = [show];
    if (!a.complete) actions.push(button('Resume', () => start(a)));
    actions.push(
      button('Delete', async () => {
        if (!confirm(`Delete "${a.name}" from this phone?`)) return;
        await removeArea(a);
        hooks.onAreasChanged();
        refreshList();
      }, 'danger'),
    );
    const btns = document.createElement('div');
    btns.className = 'actions';
    btns.append(...actions);
    row.append(text, btns);
    return row;
  }

  function button(label: string, onClick: () => void, cls = ''): HTMLButtonElement {
    const b = document.createElement('button');
    b.textContent = label;
    if (cls) b.className = cls;
    b.addEventListener('click', onClick);
    return b;
  }

  async function start(existing?: OfflineArea) {
    if (controller) return;
    const area: OfflineArea = existing ?? {
      id: crypto.randomUUID(),
      name: nameInput.value.trim() || `Area ${new Date().toLocaleDateString()}`,
      bbox: visibleBbox(),
      maxZoom: Number(detail.value),
      created: Date.now(),
      bytes: 0,
      complete: false,
    };
    controller = new AbortController();
    progressBox.hidden = false;
    startBtn.hidden = true;
    cancelBtn.hidden = false;
    bar.value = 0;
    progressText.textContent = 'Starting…';
    try {
      const done = await downloadArea(
        area,
        (p) => {
          bar.max = p.total;
          bar.value = p.done;
          const pct = Math.floor((p.done / p.total) * 100);
          progressText.textContent = `${pct}% · ${formatBytes(p.bytes)}${p.failed ? ` · ${p.failed} failed` : ''}`;
        },
        controller.signal,
      );
      progressText.textContent = done.complete
        ? `Saved "${done.name}" (${formatBytes(done.bytes)}).`
        : `Saved with some tiles missing. Tap Resume when the signal is better.`;
      nameInput.value = '';
    } catch (err) {
      progressText.textContent =
        (err as Error).name === 'AbortError' ? 'Cancelled. Tap Resume to continue later.' : `Failed: ${(err as Error).message}`;
    } finally {
      controller = null;
      startBtn.hidden = false;
      cancelBtn.hidden = true;
      hooks.onAreasChanged();
      refreshList();
      checkBaseSaved().then(refreshEstimate, refreshEstimate);
    }
  }

  function setOpen(open: boolean) {
    sheet.hidden = !open;
    document.body.classList.toggle('sheet-open', open);
    map.setLayoutProperty('areas-line', 'visibility', open ? 'visible' : 'none');
    if (open) {
      refreshList();
      refreshEstimate();
      checkBaseSaved().then(refreshEstimate, () => {});
    }
  }

  $('#offline-btn').addEventListener('click', () => setOpen(sheet.hidden === true));
  $('#sheet-close').addEventListener('click', () => setOpen(false));
  startBtn.addEventListener('click', () => start());
  cancelBtn.addEventListener('click', () => controller?.abort());
  detail.addEventListener('change', refreshEstimate);
  map.on('moveend', () => !sheet.hidden && refreshEstimate());
  window.addEventListener('online', refreshEstimate);
  window.addEventListener('offline', refreshEstimate);
}
