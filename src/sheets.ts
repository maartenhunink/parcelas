// Bottom panels ("sheets"). One is open at a time; the bottom bar hides while
// a panel is open.

type Listener = (open: boolean) => void;
const listeners = new Map<string, Listener[]>();
let current: string | null = null;

export function onSheet(id: string, fn: Listener) {
  listeners.set(id, [...(listeners.get(id) ?? []), fn]);
}

function notify(id: string, open: boolean) {
  for (const fn of listeners.get(id) ?? []) fn(open);
}

export function openSheet(id: string) {
  if (current === id) return;
  if (current) closeSheet();
  current = id;
  document.getElementById(id)!.hidden = false;
  document.body.classList.add('sheet-open');
  notify(id, true);
}

export function closeSheet() {
  if (!current) return;
  const id = current;
  current = null;
  document.getElementById(id)!.hidden = true;
  document.body.classList.remove('sheet-open');
  notify(id, false);
}

export function toggleSheet(id: string) {
  if (current === id) closeSheet();
  else openSheet(id);
}

export const isOpen = (id: string) => current === id;

// Every sheet has a close button with data-close.
document.addEventListener('click', (e) => {
  if ((e.target as HTMLElement).closest('[data-close]')) closeSheet();
});
