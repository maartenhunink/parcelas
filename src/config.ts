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
