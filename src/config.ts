// All external services the app talks to. Every one of them allows
// cross-origin requests, so the app needs no server of its own.

export const OFM_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
export const OFM_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';

// IGN PNOA aerial photos, CC BY 4.0.
export const PNOA_TILE_URL =
  'https://www.ign.es/wmts/pnoa-ma?layer=OI.OrthoimageCoverage&style=default' +
  '&tilematrixset=GoogleMapsCompatible&Service=WMTS&Request=GetTile&Version=1.0.0' +
  '&Format=image/jpeg&TileMatrix={z}&TileCol={x}&TileRow={y}';
export const PNOA_MAX_ZOOM = 20;

// Catastro WMS image layer. Online only, shown at low zoom for context.
export const CATASTRO_WMS_URL =
  'https://ovc.catastro.meh.es/Cartografia/WMS/ServidorWMS.aspx?SERVICE=WMS&VERSION=1.1.1' +
  '&REQUEST=GetMap&LAYERS=Catastro&STYLES=&SRS=EPSG:3857&BBOX={bbox-epsg-3857}' +
  '&WIDTH=256&HEIGHT=256&FORMAT=image/png&TRANSPARENT=TRUE';

// Catastro INSPIRE WFS: plot shapes. It refuses areas much over 1 km²,
// so plots are fetched per zoom-16 web mercator tile (about 0.5 km wide).
export const CATASTRO_WFS_URL = 'https://ovc.catastro.meh.es/INSPIRE/wfsCP.aspx';
export const PARCEL_TILE_ZOOM = 16;
// Below this map zoom, the app neither loads nor draws plot shapes.
export const PARCEL_MIN_ZOOM = 15;

export const ATTRIBUTION_CATASTRO =
  '<a href="https://www.sedecatastro.gob.es/" target="_blank">© Dirección General del Catastro</a>';
export const ATTRIBUTION_PNOA =
  '<a href="https://pnoa.ign.es/" target="_blank">PNOA © IGN</a>';

// ---------- extra layers (see layers.ts) ----------

const WMS_TILE =
  'SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&STYLES=&SRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256';

// IGN topographic map (MTN): tracks, springs, wells, ruins, place names.
export const TOPO_TILE_URL =
  'https://www.ign.es/wmts/mapa-raster?layer=MTN&style=default&tilematrixset=GoogleMapsCompatible' +
  '&Service=WMTS&Request=GetTile&Version=1.0.0&Format=image/jpeg&TileMatrix={z}&TileCol={x}&TileRow={y}';
export const ATTRIBUTION_IGN = '<a href="https://www.ign.es/" target="_blank">© IGN</a>';

// IGN historic aerial photos. Layer names from the service's capabilities.
export const HISTORIC_PHOTO_URL = `https://www.ign.es/wms/pnoa-historico?${WMS_TILE}&FORMAT=image/jpeg&LAYERS=`;

export const FLOOD_WMS = 'https://servicios.idee.es/wms-inspire/riesgos-naturales/inundaciones';
export const FLOOD_TILE_URL = `${FLOOD_WMS}?${WMS_TILE}&FORMAT=image/png&TRANSPARENT=TRUE&LAYERS=`;
export const ATTRIBUTION_FLOOD = '<a href="https://www.miteco.gob.es/es/agua/temas/gestion-de-los-riesgos-de-inundacion/snczi.html" target="_blank">SNCZI © MITECO</a>';

export const CONTOUR_TILE_URL =
  `https://servicios.idee.es/wms-inspire/mdt?${WMS_TILE}&FORMAT=image/png&TRANSPARENT=TRUE&LAYERS=EL.ContourLine`;
export const LANDCOVER_TILE_URL =
  `https://servicios.idee.es/wms-inspire/ocupacion-suelo?${WMS_TILE}&FORMAT=image/png&TRANSPARENT=TRUE&LAYERS=LC.LandCoverSurfaces`;
export const ATTRIBUTION_SIOSE = '<a href="https://www.siose.es/" target="_blank">SIOSE © IGN</a>';

// EU burnt areas (EFFIS, MODIS). One layer per year; fires of about 30 ha and up.
export const FIRE_WMS = 'https://maps.effis.emergency.copernicus.eu/effis';
export const FIRE_YEARS = Array.from({ length: 10 }, (_, i) => 2016 + i);
export const FIRE_LAYERS = FIRE_YEARS.map((y) => `modis.ba.poly.${y}`).join(',');
export const FIRE_TILE_URL = `${FIRE_WMS}?${WMS_TILE}&FORMAT=image/png&TRANSPARENT=TRUE&LAYERS=${FIRE_LAYERS}`;
export const ATTRIBUTION_EFFIS = '<a href="https://forest-fire.emergency.copernicus.eu/" target="_blank">EFFIS © EU</a>';

// ---------- plot details (see info.ts) ----------

export const CATASTRO_DNPRC_URL =
  'https://ovc.catastro.meh.es/OVCServWeb/OVCWcfCallejero/COVCCallejero.svc/json/Consulta_DNPRC?RefCat=';
export const SIGPAC_URL = 'https://sigpac-hubcloud.es/servicioconsultassigpac/query';

// Catastro buildings (INSPIRE): footprint, construction year, condition, use.
export const CATASTRO_BUILDINGS_WFS_URL = 'https://ovc.catastro.meh.es/INSPIRE/wfsBU.aspx';

// IGN LiDAR surface model, shaded: buildings, trees and terrace walls.
export const LIDAR_TILE_URL =
  'https://wmts-mapa-lidar.idee.es/lidar?layer=EL.GridCoverageDSM&style=default&tilematrixset=GoogleMapsCompatible' +
  '&Service=WMTS&Request=GetTile&Version=1.0.0&Format=image/png&TileMatrix={z}&TileCol={x}&TileRow={y}';

// Planning categories for La Vera, shipped with the app (scripts/fetch-planning.mjs).
export const PLANNING_DATA_URL = './data/planning-vera.geojson';
export const ATTRIBUTION_JUNTAEX = '<a href="https://www.juntaex.es/" target="_blank">Planeamiento © Junta de Extremadura</a>';

// OpenStreetMap place search (Nominatim). Their rules: at most one request a
// second and no search-as-you-type, so the app only searches on Enter.
export const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
