// Place search: type a name, press Enter, pick one of the results and the
// map goes there. Uses OpenStreetMap's Nominatim, limited to Spain.

import type { Map as MlMap } from 'maplibre-gl';
import { NOMINATIM_URL } from './config';

interface Place {
  name: string;
  display_name: string;
  addresstype: string;
  boundingbox: [string, string, string, string]; // south, north, west, east
  lat: string;
  lon: string;
}

const KIND: Record<string, string> = {
  city: 'City',
  town: 'Town',
  village: 'Village',
  hamlet: 'Hamlet',
  municipality: 'Municipality',
  county: 'District',
  province: 'Province',
  state: 'Region',
  suburb: 'Neighbourhood',
  neighbourhood: 'Neighbourhood',
  road: 'Street',
  peak: 'Peak',
};

/** How close to zoom in on a settlement. */
const TOWN_ZOOM: Record<string, number> = { city: 13, town: 14, municipality: 14, village: 15, hamlet: 16 };

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

export function initSearch(map: MlMap) {
  const box = $('#search-box');
  const form = $<HTMLFormElement>('#search-form');
  const input = $<HTMLInputElement>('#search-input');
  const list = $<HTMLUListElement>('#search-results');
  const note = $('#search-note');
  let ctrl: AbortController | null = null;

  const close = () => {
    ctrl?.abort();
    box.hidden = true;
    input.blur();
  };
  const open = () => {
    box.hidden = false;
    input.focus();
    input.select();
  };

  const show = (places: Place[]) => {
    list.replaceChildren(
      ...places.map((p) => {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        const title = document.createElement('strong');
        title.textContent = p.name || p.display_name.split(',')[0];
        const sub = document.createElement('span');
        const rest = p.display_name
          .split(', ')
          .slice(1)
          .filter((s) => !/^(España|\d+)$/.test(s))
          .join(', ');
        sub.textContent = [KIND[p.addresstype] ?? '', rest].filter(Boolean).join(' · ');
        btn.append(title, sub);
        btn.addEventListener('click', () => go(p));
        li.append(btn);
        return li;
      }),
    );
  };

  const go = (p: Place) => {
    const [s, n, w, e] = p.boundingbox.map(Number);
    close();
    // A town's outline covers its whole municipality, often 20 km or more
    // across. Go to the town itself instead.
    const zoom = TOWN_ZOOM[p.addresstype];
    if (zoom) {
      map.flyTo({ center: [Number(p.lon), Number(p.lat)], zoom, duration: 800 });
      return;
    }
    map.fitBounds(
      [
        [w, s],
        [e, n],
      ],
      { padding: 40, maxZoom: 17, duration: 800 },
    );
  };

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const q = input.value.trim();
    if (!q) return;
    if (!navigator.onLine) {
      list.replaceChildren();
      note.textContent = 'Search needs an internet connection.';
      return;
    }
    ctrl?.abort();
    ctrl = new AbortController();
    note.textContent = 'Searching…';
    list.replaceChildren();
    try {
      // Names in Spanish, as on road signs and in Catastro. Otherwise the
      // browser's language list decides (a French one gave "Carthagène").
      const url = `${NOMINATIM_URL}?format=jsonv2&countrycodes=es&limit=8&accept-language=es&q=${encodeURIComponent(q)}`;
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const places = (await res.json()) as Place[];
      note.textContent = places.length ? '' : `Nothing found in Spain for "${q}".`;
      show(places);
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      note.textContent = 'Search failed. Try again in a moment.';
    }
  });

  $('#search-cancel').addEventListener('click', close);
  input.addEventListener('keydown', (e) => e.key === 'Escape' && close());

  return { open, close, toggle: () => (box.hidden ? open() : close()) };
}

/** The search button, shown above the Layers button. */
export class SearchControl {
  private el?: HTMLElement;
  constructor(private onClick: () => void) {}
  onAdd() {
    this.el = document.createElement('div');
    this.el.className = 'maplibregl-ctrl maplibregl-ctrl-group';
    const btn = document.createElement('button');
    btn.id = 'search-btn';
    btn.type = 'button';
    btn.title = 'Search for a place';
    btn.setAttribute('aria-label', 'Search for a place');
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">' +
      '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg>';
    btn.addEventListener('click', this.onClick);
    this.el.append(btn);
    return this.el;
  }
  onRemove() {
    this.el?.remove();
  }
}
