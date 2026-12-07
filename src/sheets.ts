// Panels ("sheets"). On a phone they slide up from the bottom, one at a time.
// On a wide screen each has its own spot (see style.css): panels on different
// sides (data-side) can be open together. "right" and "right-2" sit next to
// each other on the right, which needs a really wide window; below that they
// take turns.

type Listener = (open: boolean) => void;
const listeners = new Map<string, Listener[]>();
const open = new Set<string>();
const wide = window.matchMedia('(min-width: 760px)');
const roomy = window.matchMedia('(min-width: 1100px)');

const sideOf = (id: string) => {
  const side = document.getElementById(id)!.dataset.side ?? '';
  return roomy.matches ? side : side.split('-')[0];
};

export function onSheet(id: string, fn: Listener) {
  listeners.set(id, [...(listeners.get(id) ?? []), fn]);
}

function notify(id: string, isOpen: boolean) {
  for (const fn of listeners.get(id) ?? []) fn(isOpen);
}

function updateBody() {
  document.body.classList.toggle('sheet-open', open.size > 0);
  for (const el of document.querySelectorAll<HTMLElement>('.sheet')) {
    document.body.classList.toggle(`open-${el.id}`, open.has(el.id));
  }
}

export function openSheet(id: string) {
  if (open.has(id)) return;
  const side = sideOf(id);
  for (const other of [...open]) {
    if (!wide.matches || sideOf(other) === side) closeSheet(other);
  }
  open.add(id);
  document.getElementById(id)!.hidden = false;
  updateBody();
  notify(id, true);
}

/** Closes one panel, or all of them. */
export function closeSheet(id?: string) {
  for (const s of id ? [id] : [...open]) {
    if (!open.delete(s)) continue;
    document.getElementById(s)!.hidden = true;
    notify(s, false);
  }
  updateBody();
}

export function toggleSheet(id: string) {
  if (open.has(id)) closeSheet(id);
  else openSheet(id);
}

export const isOpen = (id: string) => open.has(id);

// Every panel has a close button with data-close.
document.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('[data-close]');
  if (btn) closeSheet(btn.closest('.sheet')?.id);
});

// Making the window narrower: keep only the last panel opened in each spot.
function tidy() {
  const kept = new Set<string>();
  for (const s of [...open].reverse()) {
    const side = wide.matches ? sideOf(s) : '';
    if (kept.has(side)) closeSheet(s);
    else kept.add(side);
  }
}
wide.addEventListener('change', tidy);
roomy.addEventListener('change', tidy);
