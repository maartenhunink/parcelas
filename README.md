# Parcelas

A web app for phones that shows Spanish Catastro plots on a street map, satellite photos or the IGN topographic map. Tap plots to colour them, see each plot's buildings, land use, flood and fire history, see where you are with GPS, and save areas for use without signal. You install it from the browser, with no app store.

## Data sources

| What | Source | Notes |
|---|---|---|
| Plot shapes | Catastro INSPIRE WFS (`ovc.catastro.meh.es/INSPIRE/wfsCP.aspx`) | Loaded from zoom 15, per zoom-16 tile (about 0.5 km), because the service refuses areas much over 1 km² |
| Plot outlines at zoom 13–15 | Catastro WMS | Online only |
| Street map | OpenFreeMap vector tiles (OpenStreetMap data) | |
| Satellite | IGN PNOA orthophotos, CC BY 4.0 | |
| Historic photos | IGN `wms/pnoa-historico` | 1956–57, 1973–86, 1981–86 and every year 2004–2024 |
| Topographic map | IGN `wmts/mapa-raster` (MTN) | Tracks, springs, wells, ruins |
| Flood zones | IDEE `wms-inspire/riesgos-naturales/inundaciones` (SNCZI) | 10, 100 and 500-year floods. Point queries return the water depth; no data comes back as 3.4E38, 999 or a negative number |
| Contour lines | IDEE `wms-inspire/mdt` | |
| Land cover | IDEE `wms-inspire/ocupacion-suelo` (SIOSE) | |
| Burnt areas | EU EFFIS `modis.ba.poly.<year>` | 2016 onwards, fires of about 30 ha and up |
| Buildings, crops | Catastro `Consulta_DNPRC` | Per cadastral reference |
| Building footprints by age | Catastro INSPIRE WFS (`wfsBU.aspx`) | Construction year, condition (functional, declined, ruin), use. Loaded per zoom-16 tile like the plots |
| Relief | IGN LiDAR surface model (`wmts-mapa-lidar.idee.es`) | About 2 m per pixel, so tiles stop at zoom 16 |
| Planning categories (La Vera) | Junta de Extremadura WFS (`mapas.ideex.es/CICTEX/urbanismo`) | Shipped as `public/data/planning-vera.geojson` because the server's certificate chain is incomplete and it sends no CORS header. `scripts/fetch-planning.mjs` refreshes it; the deploy workflow runs it before every build and on the 1st of each month |
| Land use, irrigation, slope | SIGPAC `servicioconsultassigpac/query/recinfoparc` | Rural references map directly: SIGPAC uses Catastro's municipality codes. Town plots fall back to `recinfobypoint` |

All of these allow requests straight from the browser, so there's no server of our own.

## How offline works

- **The app itself.** The service worker (`src/sw.js`) keeps a copy of the app, so it opens without signal.
- **Plots.** Every plot tile you've looked at, or downloaded, stays in IndexedDB.
- **Plot details.** Catastro and SIGPAC details are kept per plot in IndexedDB, both for plots you've opened and for every plot in a downloaded area (up to 2,500 per area). Flood and fire checks are point queries and need signal; their map layers work offline if they were on during the download.
- **Layers.** A download also saves the layers that are switched on at the time: topo map, historic photos, flood zones, contour lines, land cover, burnt areas.
- **Offline areas.** The Offline button saves the part of the map above the panel: plot shapes, satellite tiles up to the chosen zoom, and street tiles up to zoom 14. Each area gets its own cache (`area-<id>`), so deleting one frees its space. Fonts, map symbols and low-zoom street tiles (about 6 MB) are saved once and shared.
- **Selection.** The selected plots are saved on the phone and survive closing the app.
- **GPS** works without signal.

A rural area of 1×1 km at "Sharp (zoom 18)" comes to about 2–3 MB, plus the 6 MB shared files for the first area.

## Develop

```sh
npm install
npm run dev       # http://localhost:5173 (the service worker is off in dev)
npm run build     # builds to dist/
npm run preview   # serves dist/ on http://localhost:4173, service worker on
```

## Put it on your phones

Phones only allow GPS and offline mode on an HTTPS site. The app is hosted on GitHub Pages at https://maartenhunink.github.io/parcelas/. Every push to `main` builds and publishes it (`.github/workflows/deploy.yml`) within about a minute. Installed apps pick up the new version the next time they're opened with signal.

To install it, open the link on each phone:

- **iPhone.** Open it in Safari, tap Share, then "Add to Home Screen". Open the app from the home screen icon, not from Safari, because only the home-screen app keeps its offline data.
- **Android.** Open it in Chrome, then tap "Install app" (or menu ⋮, then "Add to Home screen").

The first time you tap the GPS button, the phone asks for location permission.

## Files

- `src/main.ts` sets up the map, tapping, the details panel, GPS and the status chip.
- `src/layers.ts` has the base maps, historic photos and overlays, and the Layers panel.
- `src/info.ts` fetches and shows plot details (Catastro, SIGPAC, flood, fire), and saves them.
- `src/sheets.ts` opens and closes the panels.
- `src/planning.ts` shows the La Vera planning categories and looks up the category at a point.
- `src/buildings.ts` fetches and parses Catastro buildings.
- `scripts/fetch-planning.mjs` downloads the planning categories into `public/data/`.
- `src/parcels.ts` fetches plots from the WFS, parses the GML and keeps the plot layer in step with the view.
- `src/offline.ts` downloads and deletes offline areas, and makes the size estimate.
- `src/panel.ts` is the Offline panel UI.
- `src/sw.js` is the service worker. `vite.config.ts` fills in its file list and build id.
- `src/db.ts` is the IndexedDB wrapper. `src/tiles.ts` has the tile math.
