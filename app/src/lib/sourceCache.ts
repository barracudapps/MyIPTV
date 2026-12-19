import type { Channel, VodItem } from "../types";

/**
 * Résultats analysés des sources (version web et TV), rangés dans IndexedDB : au lancement les
 * chaînes s'affichent depuis ce cache, sans retélécharger ni réanalyser des centaines de listes ;
 * elles sont actualisées ensuite, en arrière-plan. L'application native a son propre cache disque.
 *
 * Le stockage d'une TV Samsung 2018 est plafonné à ~7,5 Mo pour toute l'application : chaque
 * source est rangée en une seule chaîne JSON compacte (colonnes au lieu d'objets, identifiants
 * sans le préfixe de la source, chaînes partagées désignées par leur clé) encodée en UTF-8 ; les
 * catalogues volumineux sont gardés sans leurs résumés, et une actualisation sans changement
 * n'écrit que sa date, à part : la source n'est pas réécrite.
 */
const DB = "myiptv-cache3";
/** Formats précédents, abandonnés : trop volumineux pour le quota des TV. */
const OLD_DBS = ["myiptv-sources", "myiptv-cache"];
const STORE = "results";
/** Changer ce numéro invalide les caches d'un format précédent. */
export const CACHE_FORMAT = 3;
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
    for (const old of OLD_DBS)
      try {
        indexedDB.deleteDatabase(old);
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

/** Enregistrement d'une source : contenu en JSON encodé en UTF-8 (moitié moins de place qu'une
 * chaîne JavaScript dès qu'un nom contient un caractère non latin). */
interface Row {
  f: number;
  sig: string;
  at: number;
  hash?: string;
  d: Uint8Array;
}
/** Date d'une actualisation sans changement, rangée à part : la source n'est pas réécrite. */
const AT = "at:";

const encoder = typeof TextEncoder === "function" ? new TextEncoder() : null;
const decoder = typeof TextDecoder === "function" ? new TextDecoder() : null;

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
  const dates = new Map<string, MetaEntry>();
  raw.keys.forEach((k, j) => String(k).startsWith(AT) && dates.set(String(k).slice(AT.length), raw.values[j] as MetaEntry));
  const out = new Map<string, CachedSource>();
  raw.keys.forEach((k, j) => {
    const id = String(k);
    const row = raw.values[j] as Row;
    if (id.startsWith(AT) || row?.f !== CACHE_FORMAT || !decoder) return;
    try {
      const p = JSON.parse(decoder.decode(row.d));
      const later = dates.get(id);
      const fresh = later && later.sig === row.sig && later.at > row.at ? later : null;
      out.set(id, {
        signature: row.sig,
        fetchedAt: fresh ? fresh.at : row.at,
        hash: fresh ? fresh.hash : row.hash,
        channels: unpackChannels(p.c, id),
        epgUrls: p.e ?? [],
        sharedKeys: p.s ? (p.s as string).split("\n") : [],
        vod: p.v ?? undefined,
        vodCounts: p.vc,
      });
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

/** Range le résultat d'une source ; `content: false` ne met à jour que sa date (contenu inchangé). */
export function putCache(id: string, value: CachedSource, content = true): Promise<void> {
  if (!encoder) return Promise.resolve();
  if (!content) return write((s) => s.put({ sig: value.signature, at: value.fetchedAt, hash: value.hash } as MetaEntry, AT + id)).catch(() => undefined);
  let vodText = value.vod?.length ? JSON.stringify(value.vod) : "null";
  // Catalogue volumineux : gardé sans les résumés (la fiche les relit à la source), ou pas du
  // tout s'il dépasse encore (rechargé alors à chaque lancement).
  if (vodText.length > MAX_VOD_CHARS) vodText = JSON.stringify(value.vod!.map(({ plot: _p, ...i }) => i));
  if (vodText.length > MAX_VOD_CHARS) return deleteCache([id]);
  const text = `{"c":${JSON.stringify(packChannels(value.channels))},"e":${JSON.stringify(value.epgUrls)},"s":${JSON.stringify(value.sharedKeys.join("\n"))},"v":${vodText},"vc":${JSON.stringify(value.vodCounts ?? {})}}`;
  const row: Row = { f: CACHE_FORMAT, sig: value.signature, at: value.fetchedAt, hash: value.hash, d: encoder.encode(text) };
  return write((s) => (s.put(row, id), s.delete(AT + id))).catch(() => undefined);
}

export function deleteCache(ids: string[]): Promise<void> {
  if (!ids.length) return Promise.resolve();
  return write((s) => ids.forEach((id) => (s.delete(id), s.delete(AT + id)))).catch(() => undefined);
}
