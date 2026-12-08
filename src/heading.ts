// Which way the phone points: a light-blue cone on the location dot.
//
// iPhone gives a compass heading (webkitCompassHeading) once the user has
// allowed motion and orientation access, which must be asked from a tap.
// Android Chrome gives an absolute orientation (alpha) without asking.

import type { GeolocateControl, Map as MlMap } from 'maplibre-gl';

type IosOrientationEvent = DeviceOrientationEvent & { webkitCompassHeading?: number };
type PermissionApi = { requestPermission?: () => Promise<'granted' | 'denied'> };

let heading: number | null = null;
let frame = 0;
let listening = false;

/** Screen rotation, so the cone stays right when the phone is held sideways. */
const screenAngle = () => screen.orientation?.angle ?? (window as { orientation?: number }).orientation ?? 0;

function onIos(e: IosOrientationEvent) {
  if (e.webkitCompassHeading == null) return;
  set(e.webkitCompassHeading + screenAngle());
}

function onAbsolute(e: DeviceOrientationEvent) {
  if (e.alpha == null) return;
  set(360 - e.alpha + screenAngle());
}

let draw: () => void = () => {};
function set(deg: number) {
  heading = ((deg % 360) + 360) % 360;
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(draw);
}

async function listen() {
  if (listening) return;
  const api = (window.DeviceOrientationEvent ?? {}) as PermissionApi;
  const absolute = 'ondeviceorientationabsolute' in window;
  if (typeof api.requestPermission === 'function') {
    // iPhone asks "allow access to motion and orientation" the first time.
    // Newer Chrome has the same call; Android works without it.
    let granted = false;
    try {
      granted = (await api.requestPermission()) === 'granted';
    } catch {
      /* not asked from a tap, or not supported */
    }
    if (!granted && !absolute) return;
  }
  listening = true;
  if (absolute) {
    // Android Chrome: orientation relative to north.
    window.addEventListener('deviceorientationabsolute', onAbsolute as EventListener);
  } else {
    // iPhone gives webkitCompassHeading; elsewhere only trust absolute events.
    window.addEventListener('deviceorientation', (e: DeviceOrientationEvent) => {
      const ios = e as IosOrientationEvent;
      if (ios.webkitCompassHeading != null) onIos(ios);
      else if (e.absolute) onAbsolute(e);
    });
  }
}

export function initHeading(map: MlMap, geolocate: GeolocateControl) {
  draw = () => {
    const dot = document.querySelector<HTMLElement>('.maplibregl-user-location-dot');
    if (!dot || heading == null) return;
    let cone = dot.querySelector<HTMLElement>('.heading-cone');
    if (!cone) {
      cone = document.createElement('div');
      cone.className = 'heading-cone';
      dot.append(cone);
    }
    // The dot doesn't turn with the map, so take the map's rotation off.
    cone.style.transform = `rotate(${heading - map.getBearing()}deg)`;
  };
  map.on('rotate', () => draw());
  geolocate.on('geolocate', () => draw());

  // Permission has to be asked inside the tap on the location button. The
  // button appears a moment after the control is added, so listen on the page.
  document.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('.maplibregl-ctrl-geolocate')) void listen();
  });
}
