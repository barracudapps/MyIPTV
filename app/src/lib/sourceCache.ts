import type { Channel } from "../types";

/**
 * Cache de la version web et TV, rangé dans IndexedDB par le cœur (Web Worker) : résultats
 * analysés des sources (au lancement les chaînes et les films s'affichent sans retélécharger ni
 * réanalyser des centaines de listes) et guide des programmes de la fenêtre utile. L'application
 * native a son propre cache disque.
 *
 * Le stockage d'une TV Samsung 2018 est plafonné à ~5,7 Mo pour toute l'application : chaque
 * source est rangée en JSON compact (colonnes au lieu d'objets, identifiants sans le préfixe de
 * la source, chaînes partagées désignées par leur clé) encodé en UTF-8 puis compressé (gzip,
 * quatre à six fois moins de place). Une actualisation sans changement n'écrit que sa date, à
 * part. Le guide est rangé à part et passe après les sources : il est évincé le premier.
 */
const DB = "myiptv-cache3";
/** Formats précédents, abandonnés : trop volumineux pour le quota des TV. */
const OLD_DBS = ["myiptv-sources", "myiptv-cache"];
const STORE = "results";
const GUIDE = "guide";
/** Format des enregistrements : 3 = JSON en UTF-8, 4 = idem compressé (gzip), films à part. */
export const CACHE_FORMAT = 4;
const PLAIN_FORMAT = 3;
/** Catalogue (films, radios…) au-delà duquel il est gardé sans résumés, puis plus du tout (caractères JSON). */
const MAX_VOD_CHARS = 1_500_000;
const MAX_VOD_CHARS_NO_PLOT = 4_000_000;

export interface Codec {
  gzip(bytes: Uint8Array): Uint8Array;
  gunzip(bytes: Uint8Array): Uint8Array;
}

/** Source relue du cache : les films restent en texte JSON (transmis tel quel au cœur). */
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
  /** Films, séries, radios, livres audio… de la source, en JSON. */
  vodJson?: string;
  vodCounts?: Record<string, number>;
  /** Enregistré dans un format précédent : à réécrire compressé. */
  old?: boolean;
  /** Octets occupés. */
  size?: number;
}

interface MetaEntry {
  sig: string;
  at: number;
  hash?: string;
}

/** Enregistrement d'une source. */
interface Row {
  f: number;
  sig: string;
  at: number;
  hash?: string;
  /** Chaînes, guides annoncés, clés partagées, nombres de contenus (JSON en UTF-8, gzip au format 4). */
  d: Uint8Array;
  /** Films (JSON en UTF-8 compressé), format 4. */
  v?: Uint8Array;
}

/** Guide des programmes exporté par le cœur (gzip), avec ce qui permet de le savoir à jour. */
export interface GuideEntry {
  /** Adresses des guides lus, dans l'ordre. */
  urls: string[];
  /** Empreinte de chaque guide (ETag, date ou taille annoncées par le serveur). */
  prints: string[];
  at: number;
  from: number;
  to: number;
  programmes: number;
  data: Uint8Array;
}

/** Date d'une actualisation sans changement, rangée à part : la source n'est pas réécrite. */
const AT = "at:";
const GUIDE_KEY = "current";

const encoder = typeof TextEncoder === "function" ? new TextEncoder() : null;
const decoder = typeof TextDecoder === "function" ? new TextDecoder() : null;

let db: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  db ??= new Promise<IDBDatabase>((resolve, reject) => {
    for (const old of OLD_DBS)
      try {
        indexedDB.deleteDatabase(old);
      } catch {
        /* rien à libérer */
      }
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE);
      if (!d.objectStoreNames.contains(GUIDE)) d.createObjectStore(GUIDE);
    };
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
  const seen = new Set<string>(["sourceId", "variants", "groupOrder", "_b"]);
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

function getAll(store: string): Promise<{ keys: IDBValidKey[]; values: unknown[] }> {
  return open().then(
    (d) =>
      new Promise((resolve, reject) => {
        const tx = d.transaction(store, "readonly");
        const s = tx.objectStore(store);
        const keys = s.getAllKeys();
        const values = s.getAll();
        tx.oncomplete = () => resolve({ keys: keys.result as IDBValidKey[], values: values.result as unknown[] });
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

/**
 * Tout le cache des sources : une seule lecture, bien plus rapide qu'une requête par source sur
 * TV. Seules les sources de `wanted` (identifiant -> signature attendue) sont décodées ; les
 * enregistrements des sources qui ne sont plus configurées sont renvoyés dans `unknown`.
 */
export async function readCache(codec: Codec, wanted: Map<string, string>, configured: Set<string>): Promise<{ sources: Map<string, CachedSource>; unknown: string[]; bytes: number; old: number }> {
  const raw = await getAll(STORE);
  let bytes = 0;
  let oldRows = 0;
  raw.values.forEach((v) => {
    const r = v as Row;
    if (r?.d) bytes += r.d.byteLength + (r.v?.byteLength ?? 0);
    if (r?.f === PLAIN_FORMAT) oldRows++;
  });
  const dates = new Map<string, MetaEntry>();
  raw.keys.forEach((k, j) => String(k).startsWith(AT) && dates.set(String(k).slice(AT.length), raw.values[j] as MetaEntry));
  const out = new Map<string, CachedSource>();
  const unknown: string[] = [];
  raw.keys.forEach((k, j) => {
    const id = String(k);
    if (id.startsWith(AT)) return;
    if (!configured.has(id)) {
      unknown.push(id);
      return;
    }
    const row = raw.values[j] as Row;
    const sig = wanted.get(id);
    if (sig === undefined || (row?.f !== CACHE_FORMAT && row?.f !== PLAIN_FORMAT) || row.sig !== sig || !decoder) return;
    try {
      const old = row.f === PLAIN_FORMAT;
      const p = JSON.parse(decoder.decode(old ? row.d : codec.gunzip(row.d)));
      const later = dates.get(id);
      const fresh = later && later.sig === row.sig && later.at > row.at ? later : null;
      out.set(id, {
        signature: row.sig,
        fetchedAt: fresh ? fresh.at : row.at,
        hash: fresh ? fresh.hash : row.hash,
        channels: unpackChannels(p.c, id),
        epgUrls: p.e ?? [],
        sharedKeys: p.s ? (p.s as string).split("\n") : [],
        vodJson: row.v ? decoder.decode(codec.gunzip(row.v)) : p.v ? JSON.stringify(p.v) : undefined,
        vodCounts: p.vc,
        old,
        size: row.d.byteLength + (row.v?.byteLength ?? 0),
      });
    } catch {
      /* enregistrement illisible : la source sera rechargée */
    }
  });
  return { sources: out, unknown, bytes, old: oldRows };
}

/**
 * Efface toute la base et la recrée vide. Sur TV, le stockage plein ne se libère pas en effaçant
 * des enregistrements (la place n'est rendue qu'au compactage) : seule la suppression de la base
 * rend aussitôt la place, et des écritures refusées en boucle faisaient tomber l'application.
 */
export async function resetCache(): Promise<void> {
  const d = await db?.catch(() => null);
  d?.close();
  db = null;
  await new Promise<void>((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(DB);
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

function write(store: string, fn: (s: IDBObjectStore) => void): Promise<void> {
  return open().then(
    (d) =>
      new Promise<void>((resolve, reject) => {
        const tx = d.transaction(store, "readwrite");
        fn(tx.objectStore(store));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

/** Ce qu'il faut pour ranger une source. */
export interface SourceToCache {
  signature: string;
  fetchedAt: number;
  hash?: string;
  channels: Channel[];
  epgUrls: string[];
  sharedKeys: string[];
  vodJson?: string;
  vodCounts?: Record<string, number>;
}

/** Catalogue à ranger : sans les résumés s'il est volumineux (la fiche les relit à la source). */
export function vodForCache(items: { plot?: string }[] | undefined): string | undefined {
  if (!items?.length) return undefined;
  let text = JSON.stringify(items);
  if (text.length > MAX_VOD_CHARS) text = JSON.stringify(items.map(({ plot: _p, ...i }) => i));
  return text.length > MAX_VOD_CHARS_NO_PLOT ? undefined : text;
}

/** Range le résultat d'une source ; renvoie la place occupée (octets), 0 en cas d'échec. */
export async function putCache(codec: Codec, id: string, value: SourceToCache): Promise<number> {
  if (!encoder) return 0;
  const text = `{"c":${JSON.stringify(packChannels(value.channels))},"e":${JSON.stringify(value.epgUrls)},"s":${JSON.stringify(value.sharedKeys.join("\n"))},"vc":${JSON.stringify(value.vodCounts ?? {})}}`;
  const row: Row = { f: CACHE_FORMAT, sig: value.signature, at: value.fetchedAt, hash: value.hash, d: codec.gzip(encoder.encode(text)) };
  if (value.vodJson) row.v = codec.gzip(encoder.encode(value.vodJson));
  try {
    await write(STORE, (s) => (s.put(row, id), s.delete(AT + id)));
    return row.d.byteLength + (row.v?.byteLength ?? 0);
  } catch {
    return 0;
  }
}

/** Actualisation sans changement : seule la date est écrite. */
export function touchCache(id: string, sig: string, at: number, hash?: string): Promise<void> {
  return write(STORE, (s) => s.put({ sig, at, hash } as MetaEntry, AT + id)).catch(() => undefined);
}

export function deleteCache(ids: string[]): Promise<void> {
  if (!ids.length) return Promise.resolve();
  return write(STORE, (s) => ids.forEach((id) => (s.delete(id), s.delete(AT + id)))).catch(() => undefined);
}

export async function readGuide(): Promise<GuideEntry | null> {
  const raw = await getAll(GUIDE).catch(() => null);
  const i = raw ? raw.keys.indexOf(GUIDE_KEY) : -1;
  return raw && i >= 0 ? (raw.values[i] as GuideEntry) : null;
}

/** Range le guide ; renvoie faux si la place manque (il est alors relu au lancement suivant). */
export function putGuide(g: GuideEntry): Promise<boolean> {
  return write(GUIDE, (s) => s.put(g, GUIDE_KEY)).then(
    () => true,
    () => false,
  );
}

/** Petite date rangée à part (dernière lecture complète d'un catalogue Xtream…). */
export async function readStamp(key: string): Promise<number> {
  const raw = await getAll(GUIDE).catch(() => null);
  const i = raw ? raw.keys.indexOf("stamp:" + key) : -1;
  return raw && i >= 0 ? Number(raw.values[i]) || 0 : 0;
}

export function writeStamp(key: string, at: number): Promise<void> {
  return write(GUIDE, (s) => s.put(at, "stamp:" + key)).catch(() => undefined);
}

export function deleteGuide(): Promise<void> {
  return write(GUIDE, (s) => s.delete(GUIDE_KEY)).catch(() => undefined);
}

/** Place occupée par le cache (octets) : sources et guide. */
export async function cacheUsage(): Promise<{ sources: number; guide: number }> {
  let sources = 0;
  const raw = await getAll(STORE).catch(() => null);
  raw?.values.forEach((v) => {
    const r = v as Row;
    sources += r?.d ? r.d.byteLength + (r.v?.byteLength ?? 0) + 64 : 64;
  });
  const g = await readGuide();
  return { sources, guide: g?.data.byteLength ?? 0 };
  // (les dates de lecture rangées avec le guide sont négligeables)
}

/** Vide tout le cache (données retéléchargeables seulement : la configuration est ailleurs). */
export async function clearCache(): Promise<void> {
  await resetCache();
}
