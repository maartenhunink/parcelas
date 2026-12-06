// Downloads the planning categories (urban, buildable, the kinds of rural
// land) for La Vera from the Junta de Extremadura and saves them as
// public/data/planning-vera.geojson, which the app ships with.
//
// Why a file instead of loading the service in the app: the service's
// certificate chain is incomplete and it sends no CORS header, so a browser
// can't use it directly. The data changes rarely (Villanueva de la Vera's
// last amendments are from 2022 and 2023).
//
// Run: node scripts/fetch-planning.mjs
// If the service is down, the existing file is kept and the script exits 0,
// so a build never fails because of it.

import https from 'node:https';
import { writeFileSync, existsSync } from 'node:fs';

const OUT = new URL('../public/data/planning-vera.geojson', import.meta.url);
const SERVICE = 'https://mapas.ideex.es/CICTEX/urbanismo';
// La Vera, from Madrigal de la Vera to Tejeda de Tiétar, with a margin.
const BBOX = { south: 39.95, west: -5.95, north: 40.27, east: -5.3 };

// Layer suffix -> short category code used by the app (see planning.ts).
const LAYERS = {
  SUELO_URBANO_CONSOLIDADO: 'urban',
  SUELO_URBANO_NO_CONSOLIDADO: 'urban-new',
  SUELO_URBANIZABLE_CON_ORDENACION_DETALLADA: 'buildable',
  SUELO_URBANIZABLE_SIN_ORDENACION_DETALLADA: 'buildable',
  SUELO_NO_URBANIZABLE_COMUN: 'rural-common',
  SUELO_NO_URBANIZABLE_PROTECCION_ESTRUCTURAL: 'rural-structural',
  SUELO_NO_URBANIZABLE_PROTECCION_AMBIENTAL: 'rural-environmental',
  SUELO_NO_URBANIZABLE_PROTEGIDO: 'rural-protected',
  SUELO_NO_URBANIZABLE_INFRAESTRUCTURAS_EQUIPAMIENTO: 'rural-infrastructure',
};

// The server's certificate chain is incomplete, so Node can't verify it.
// This is public, read-only map data, fetched over HTTPS from a fixed host.
const agent = new https.Agent({ rejectUnauthorized: false });

function get(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { agent, timeout: 120_000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve(body));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

const round = (v) => Math.round(v * 1e5) / 1e5; // about 1 m
// Points that move an outline by less than this are dropped (about 2 m).
const TOLERANCE = 0.00002;

/**
 * Simplifies a closed ring. Douglas-Peucker needs two distinct end points, so
 * the ring is split at the point farthest from its start and each half is
 * simplified on its own.
 */
function simplify(ringPts, tol) {
  if (ringPts.length <= 5) return ringPts;
  const [sx, sy] = ringPts[0];
  let far = 1;
  for (let i = 1; i < ringPts.length; i++) {
    if (Math.hypot(ringPts[i][0] - sx, ringPts[i][1] - sy) > Math.hypot(ringPts[far][0] - sx, ringPts[far][1] - sy)) far = i;
  }
  const first = simplifyLine(ringPts.slice(0, far + 1), tol);
  const second = simplifyLine(ringPts.slice(far), tol);
  return [...first, ...second.slice(1)];
}

/** Douglas-Peucker line simplification (open line, distinct end points). */
function simplifyLine(points, tol) {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a];
    const [bx, by] = points[b];
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1e-12;
    let max = 0;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * points[i][0] - dx * points[i][1] + bx * ay - by * ax) / len;
      if (d > max) {
        max = d;
        idx = i;
      }
    }
    if (max > tol && idx > 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

function ring(posList) {
  const n = posList.trim().split(/\s+/).map(Number);
  const out = [];
  // posList is "lat lon ..." (EPSG:4326 axis order); GeoJSON wants [lon, lat].
  for (let i = 0; i + 1 < n.length; i += 2) {
    const p = [round(n[i + 1]), round(n[i])];
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  return out;
}

function parse(gml, cat) {
  if (gml.includes('ExceptionReport')) throw new Error(gml.slice(0, 300));
  const features = [];
  for (const [member] of gml.matchAll(/<wfs:member>[\s\S]*?<\/wfs:member>/g)) {
    const polygons = [];
    for (const [poly] of member.matchAll(/<gml:(?:Polygon|PolygonPatch)\b[\s\S]*?<\/gml:(?:Polygon|PolygonPatch)>/g)) {
      const ext = /<gml:exterior>[\s\S]*?<gml:posList[^>]*>([^<]*)</.exec(poly);
      if (!ext) continue;
      const rings = [simplify(ring(ext[1]), TOLERANCE)];
      for (const [, inner] of poly.matchAll(/<gml:interior>[\s\S]*?<gml:posList[^>]*>([^<]*)</g)) {
        const r = simplify(ring(inner), TOLERANCE);
        if (r.length >= 4) rings.push(r);
      }
      if (rings[0].length >= 4) polygons.push(rings);
    }
    if (polygons.length) {
      features.push({ type: 'Feature', properties: { cat }, geometry: { type: 'MultiPolygon', coordinates: polygons } });
    }
  }
  return features;
}

async function main() {
  const features = [];
  const { south, west, north, east } = BBOX;
  for (const [suffix, cat] of Object.entries(LAYERS)) {
    const type = `ms:CICTEX_URBANISMO_CATEGORIAS_${suffix}`;
    const url =
      `${SERVICE}?service=WFS&version=2.0.0&request=GetFeature&typeNames=${type}` +
      `&srsName=EPSG:4326&bbox=${south},${west},${north},${east},urn:ogc:def:crs:EPSG::4326`;
    const found = parse(await get(url), cat);
    console.log(`${cat.padEnd(22)} ${String(found.length).padStart(4)} areas  (${suffix})`);
    features.push(...found);
  }
  if (!features.length) throw new Error('no areas returned');
  const geojson = {
    type: 'FeatureCollection',
    source: 'Junta de Extremadura, CICTEX urbanismo (mapas.ideex.es)',
    fetched: new Date().toISOString().slice(0, 10),
    bbox: [west, south, east, north],
    features,
  };
  const text = JSON.stringify(geojson);
  writeFileSync(OUT, text);
  console.log(`wrote ${features.length} areas, ${Math.round(text.length / 1000)} KB`);
}

main().catch((err) => {
  console.warn(`planning download failed: ${err.message}`);
  console.warn(existsSync(OUT) ? 'keeping the existing file' : 'no planning file yet');
  process.exit(0);
});
