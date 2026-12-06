// Small IndexedDB wrapper. Two stores:
//   parcels: plot shapes per zoom-16 tile, keyed "16/x/y"
//   areas:   downloaded offline areas

import type { Feature, MultiPolygon } from 'geojson';
import type { Bbox } from './tiles';

export interface ParcelProps { ref: string; area: number; label: string }
export type ParcelFeature = Feature<MultiPolygon, ParcelProps>;
export interface ParcelTile { features: ParcelFeature[]; fetched: number }

export interface OfflineArea {
  id: string;
  name: string;
  bbox: Bbox;
  maxZoom: number;
  created: number;
  bytes: number;
  complete: boolean;
  /** Catastro buildings saved with the area. */
  buildings?: boolean;
  /** Extra layers saved with the area (see layers.ts). */
  extra?: { name: string; template: string; maxZoom: number; avgBytes: number }[];
}

type StoreName = 'parcels' | 'areas' | 'info';

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('parcelas', 2);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (e.oldVersion < 1) {
        db.createObjectStore('parcels');
        db.createObjectStore('areas', { keyPath: 'id' });
      }
      // v2: plot details (Catastro, SIGPAC, flood, fire), keyed by cadastral reference.
      if (e.oldVersion < 2) db.createObjectStore('info');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function run<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req.result as T);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const getParcelTile = (key: string) => run<ParcelTile | undefined>('parcels', 'readonly', (s) => s.get(key));
export const putParcelTile = (key: string, tile: ParcelTile) => run<void>('parcels', 'readwrite', (s) => s.put(tile, key));
export const hasParcelTile = async (key: string) => (await run<number>('parcels', 'readonly', (s) => s.count(key))) > 0;
export const deleteParcelTile = (key: string) => run<void>('parcels', 'readwrite', (s) => s.delete(key));

export const getInfo = <T>(ref: string) => run<T | undefined>('info', 'readonly', (s) => s.get(ref));
export const putInfo = <T>(ref: string, info: T) => run<void>('info', 'readwrite', (s) => s.put(info, ref));

export const getAreas = () => run<OfflineArea[]>('areas', 'readonly', (s) => s.getAll());
export const putArea = (area: OfflineArea) => run<void>('areas', 'readwrite', (s) => s.put(area));
export const deleteArea = (id: string) => run<void>('areas', 'readwrite', (s) => s.delete(id));
