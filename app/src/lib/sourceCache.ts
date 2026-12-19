import type { Channel, VodItem } from "../types";

/**
 * Résultats analysés des sources (version web et TV), rangés dans IndexedDB : au lancement les
 * chaînes s'affichent depuis ce cache, sans retélécharger ni réanalyser des centaines de listes ;
 * elles sont actualisées ensuite, en arrière-plan. L'application native a son propre cache disque.
 */
const DB = "myiptv-sources";
const STORE = "results";
/** Changer ce numéro invalide les caches d'un format précédent. */
export const CACHE_FORMAT = 1;

export interface CachedSource {
  format: number;
  /** Signature de la configuration de la source au moment du chargement. */
  signature: string;
  /** Date du téléchargement (ms). */
  fetchedAt: number;
  /** Empreinte du contenu téléchargé. */
  hash?: string;
  channels: Channel[];
  epgUrls: string[];
  /** Adresses fournies par une autre liste iptv-org. */
  shared: string[];
  /** Films, séries, radios, livres audio… de la source. */
  vod?: VodItem[];
  vodCounts?: Record<string, number>;
}

let db: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((e) => {
    db = null;
    throw e;
  });
  return db;
}

/** Tout le cache : une seule lecture (getAll), bien plus rapide qu'une requête par source sur TV. */
export async function readCache(): Promise<Map<string, CachedSource>> {
  const d = await open();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, "readonly");
    const store = tx.objectStore(STORE);
    const keys = store.getAllKeys();
    const values = store.getAll();
    tx.oncomplete = () => {
      const out = new Map<string, CachedSource>();
      const v = values.result as CachedSource[];
      (keys.result as IDBValidKey[]).forEach((k, i) => v[i]?.format === CACHE_FORMAT && out.set(String(k), v[i]));
      resolve(out);
    };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function write(fn: (s: IDBObjectStore) => void): Promise<void> {
  return open().then(
    (d) =>
      new Promise<void>((resolve, reject) => {
        const tx = d.transaction(STORE, "readwrite");
        fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

export const putCache = (id: string, value: CachedSource) => write((s) => s.put(value, id)).catch(() => undefined);
export const deleteCache = (ids: string[]) => (ids.length ? write((s) => ids.forEach((id) => s.delete(id))).catch(() => undefined) : Promise.resolve());
