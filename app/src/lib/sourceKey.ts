import type { Source } from "../types";

/** Empreinte rapide (FNV-1a 32 bits) du contenu d'un fichier importé. */
export function contentHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(16)}-${text.length}`;
}

const memo = new Map<string, string>();

/**
 * Adresse comparable : casse du protocole et de l'hôte, port par défaut, fragment, barre finale
 * et ordre des paramètres ignorés. Sans `URL` : sur TV (Chromium 56), le polyfill de `URL`
 * remplace l'objet natif et normaliser 1 100 sources à chaque lancement prenait près d'une seconde.
 */
export function normalizeUrl(raw: string): string {
  const hit = memo.get(raw);
  if (hit !== undefined) return hit;
  const out = normalize(raw.trim());
  if (memo.size > 5000) memo.clear();
  memo.set(raw, out);
  return out;
}

function normalize(text: string): string {
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?/i.exec(text);
  if (!m) return text.replace(/\/+$/, "");
  const scheme = m[1].toLowerCase();
  let host = m[2].toLowerCase();
  if ((scheme === "http" && host.endsWith(":80")) || (scheme === "https" && host.endsWith(":443"))) host = host.slice(0, host.lastIndexOf(":"));
  const path = m[3].replace(/\/+$/, "") || "/";
  const params = (m[4] ?? "").slice(1).split("&").filter(Boolean);
  // Tri stable par nom, comme URLSearchParams.sort().
  const sorted = params.map((p, i) => [p.split("=")[0], i, p] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]));
  return `${scheme}://${host}${path}${sorted.length ? "?" + sorted.map((x) => x[2]).join("&") : ""}`;
}

/**
 * Identité d'une source, indépendante de son nom et de son identifiant local :
 * même liste, même compte ou même fichier = même source.
 */
export function sourceKey(s: Source): string | null {
  switch (s.kind) {
    case "m3uUrl":
      return `m3u:${normalizeUrl(s.url)}`;
    case "m3uText":
      return s.content ? `file:${contentHash(s.content)}` : s.contentHash ? `file:${s.contentHash}` : null;
    case "xtream":
      return `xtream:${normalizeUrl(s.server).toLowerCase()}|${s.username}`;
    case "jellyfin":
      return `jellyfin:${normalizeUrl(s.server).toLowerCase()}|${s.userId}`;
    default:
      return `${s.kind}:${s.id}`;
  }
}

/** Source déjà présente parmi `sources`, s'il y en a une. */
export function findDuplicate(s: Source, sources: Source[]): Source | undefined {
  const key = sourceKey(s);
  return key ? sources.find((x) => x.id !== s.id && sourceKey(x) === key) : undefined;
}

/** Nom libre : « Nom (2) », « Nom (3) »… si le nom est déjà pris par une autre source. */
export function uniqueName(name: string, sources: Source[]): string {
  const taken = new Set(sources.map((x) => x.name));
  if (!taken.has(name)) return name;
  let n = 2;
  while (taken.has(`${name} (${n})`)) n++;
  return `${name} (${n})`;
}
