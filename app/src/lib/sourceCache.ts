import type { Channel, VodItem } from "../types";

/**
 * Résultats analysés des sources (version web et TV), rangés dans IndexedDB : au lancement les
 * chaînes s'affichent depuis ce cache, sans retélécharger ni réanalyser des centaines de listes ;
 * elles sont actualisées ensuite, en arrière-plan. L'application native a son propre cache disque.
 *
 * Le stockage d'une TV Samsung 2018 est plafonné à ~7,5 Mo pour toute l'application : chaque
 * source est rangée en une seule chaîne JSON compacte (colonnes au lieu d'objets, identifiants
 * sans le préfixe de la source, chaînes partagées désignées par leur clé), les catalogues trop
 * volumineux ne sont pas gardés, et la date de téléchargement vit dans un petit index à part :
 * une liste inchangée n'est pas réécrite.
 */
const DB = "myiptv-cache";
/** Premier format, abandonné : trop volumineux pour le quota des TV. */
const OLD_DB = "myiptv-sources";
const STORE = "results";
const META = "__meta__";
/** Changer ce numéro invalide les caches d'un format précédent. */
export const CACHE_FORMAT = 2;
/** Catalogue (films, radios…) au-delà duquel il n'est pas gardé (caractères JSON). */
const MAX_VOD_CHARS = 1_000_000;

export interface CachedSource {
  /** Signature de la configuration de la source au moment du chargement. */
  signature: string;
  /** Date du téléchargement (ms). */
  fetchedAt: number;
  /** Empreinte du contenu téléchargé. */
  hash?: string;
  channels: Channel[];
  epgUrls: string[];
  /** Clés (identifiant sans la source) des chaînes fournies par une autre liste iptv-org. */
  sharedKeys: string[];
  /** Films, séries, radios, livres audio… de la source. */
  vod?: VodItem[];
  vodCounts?: Record<string, number>;
}

interface MetaEntry {
  sig: string;
  at: number;
  hash?: string;
}

let db: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  db ??= new Promise<IDBDatabase>((resolve, reject) => {
    try {
      indexedDB.deleteDatabase(OLD_DB);
    } catch {
      /* rien à libérer */
    }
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

/** Clé d'une chaîne : son identifiant sans le préfixe de la source. */
export const channelKey = (id: string) => id.slice(id.indexOf(":") + 1);

/** Chaînes en colonnes : noms des champs une fois, valeurs par chaîne. */
export function packChannels(list: Channel[]): { k: string[]; r: unknown[][] } {
  const keys: string[] = [];
  const seen = new Set<string>(["sourceId", "variants", "groupOrder"]);
  for (const c of list) for (const k in c) if (!seen.has(k)) (seen.add(k), keys.push(k));
  const rows = list.map((c) => keys.map((k) => (k === "id" ? channelKey(c.id) : ((c as unknown as Record<string, unknown>)[k] ?? 0))));
  return { k: keys, r: rows };
}

export function unpackChannels(p: { k: string[]; r: unknown[][] }, sourceId: string): Channel[] {
  return p.r.map((row) => {
    const c: Record<string, unknown> = { sourceId };
    p.k.forEach((k, i) => {
      const v = row[i];
      if (k === "id") c.id = `${sourceId}:${v}`;
      else if (v !== 0) c[k] = v;
    });
    return c as unknown as Channel;
  });
}

let meta: Record<string, MetaEntry> = {};

/** Tout le cache : une seule lecture, bien plus rapide qu'une requête par source sur TV. */
export async function readCache(): Promise<Map<string, CachedSource>> {
  const d = await open();
  const raw = await new Promise<{ keys: IDBValidKey[]; values: unknown[] }>((resolve, reject) => {
    const tx = d.transaction(STORE, "readonly");
    const store = tx.objectStore(STORE);
    const keys = store.getAllKeys();
    const values = store.getAll();
    tx.oncomplete = () => resolve({ keys: keys.result as IDBValidKey[], values: values.result as unknown[] });
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  const i = raw.keys.indexOf(META);
  const m = i >= 0 ? (raw.values[i] as { format: number; entries: Record<string, MetaEntry> }) : null;
  meta = m?.format === CACHE_FORMAT ? m.entries : {};
  const out = new Map<string, CachedSource>();
  raw.keys.forEach((k, j) => {
    const id = String(k);
    const e = meta[id];
    if (id === META || !e) return;
    try {
      const p = JSON.parse(raw.values[j] as string);
      out.set(id, { signature: e.sig, fetchedAt: e.at, hash: e.hash, channels: unpackChannels(p.c, id), epgUrls: p.e ?? [], sharedKeys: p.s ? (p.s as string).split("\n") : [], vod: p.v, vodCounts: p.vc });
    } catch {
      /* enregistrement illisible : la source sera rechargée */
    }
  });
  return out;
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

let metaTimer: ReturnType<typeof setTimeout> | undefined;
/** Index des dates écrit une fois par rafale d'actualisations. */
function saveMetaSoon() {
  clearTimeout(metaTimer);
  metaTimer = setTimeout(() => void write((s) => s.put({ format: CACHE_FORMAT, entries: meta }, META)).catch(() => undefined), 3000);
}

/** Range le résultat d'une source ; `content: false` ne met à jour que sa date (contenu inchangé). */
export function putCache(id: string, value: CachedSource, content = true): Promise<void> {
  const entry: MetaEntry = { sig: value.signature, at: value.fetchedAt, hash: value.hash };
  if (!content) {
    if (meta[id]) (meta[id] = entry), saveMetaSoon();
    return Promise.resolve();
  }
  const vodText = value.vod?.length ? JSON.stringify(value.vod) : "null";
  // Catalogue trop gros pour le quota : il sera rechargé à chaque lancement.
  if (vodText.length > MAX_VOD_CHARS) return deleteCache([id]);
  const text = `{"c":${JSON.stringify(packChannels(value.channels))},"e":${JSON.stringify(value.epgUrls)},"s":${JSON.stringify(value.sharedKeys.join("\n"))},"v":${vodText},"vc":${JSON.stringify(value.vodCounts ?? {})}}`;
  return write((s) => s.put(text, id)).then(
    () => {
      meta[id] = entry;
      saveMetaSoon();
    },
    () => undefined,
  );
}

export function deleteCache(ids: string[]): Promise<void> {
  if (!ids.length) return Promise.resolve();
  for (const id of ids) delete meta[id];
  saveMetaSoon();
  return write((s) => ids.forEach((id) => s.delete(id))).catch(() => undefined);
}
