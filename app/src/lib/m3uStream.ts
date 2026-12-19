/**
 * Chargement progressif d'une liste M3U (version web et TV) : le texte est lu au fil du
 * téléchargement et chaque morceau d'entrées complètes est analysé et transmis aussitôt, pour
 * afficher les premières chaînes sans attendre la fin. L'appelant analyse ensuite le texte
 * entier : ordre et dédoublonnage finaux inchangés.
 */

/** Fin de la dernière entrée complète (après une ligne d'adresse), ou 0. */
export function completePrefix(text: string): number {
  let end = 0;
  let start = 0;
  for (let nl = text.indexOf("\n"); nl >= 0; nl = text.indexOf("\n", start)) {
    const line = text.slice(start, nl).trim();
    if (line && line[0] !== "#") end = nl + 1;
    start = nl + 1;
  }
  return end;
}

/** En-tête `#EXTM3U` (guides, replay) répété devant les morceaux suivants. */
export function headerLine(text: string): string {
  const first = text.replace(/^﻿/, "").split("\n", 1)[0] ?? "";
  return first.trimStart().startsWith("#EXTM3U") ? first : "";
}

export interface Progress {
  done: number;
  total: number;
}

/**
 * Lit la réponse en entier ; `onChunk(texte)` reçoit chaque morceau d'au moins `chunkChars`
 * caractères d'entrées complètes, précédé de l'en-tête. Sans flux lisible (anciens moteurs),
 * le texte est lu en une fois.
 */
export async function readM3uProgressive(r: Response, onChunk: (text: string, p: Progress, consumed: number) => void, chunkChars = 1 << 20): Promise<string> {
  const total = Number(r.headers.get("content-length")) || 0;
  const reader = r.body && typeof r.body.getReader === "function" ? r.body.getReader() : null;
  if (!reader || typeof TextDecoder === "undefined") return r.text();
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let pending = "";
  let header: string | null = null;
  let done = 0;
  let consumed = 0;
  for (;;) {
    const { value, done: end } = await reader.read();
    if (end || !value) break;
    done += value.length;
    // Compressé (gzip sans en-tête HTTP) : pas d'analyse progressive possible.
    if (header === null && !parts.length && !pending && value[0] === 0x1f && value[1] === 0x8b) {
      const rest: Uint8Array[] = [value];
      for (let n = await reader.read(); !n.done && n.value; n = await reader.read()) rest.push(n.value);
      return new Response(new Blob(rest as BlobPart[])).text();
    }
    pending += decoder.decode(value, { stream: true });
    if (pending.length < chunkChars) continue;
    const cut = completePrefix(pending);
    if (!cut) continue;
    const piece = pending.slice(0, cut);
    if (header === null) header = headerLine(piece);
    consumed += piece.length;
    onChunk(parts.length ? header + "\n" + piece : piece, { done, total }, consumed);
    parts.push(piece);
    pending = pending.slice(cut);
  }
  pending += decoder.decode();
  parts.push(pending);
  return parts.join("");
}

/** Liste du catalogue iptv-org (index et sous-listes par catégorie, pays, langue, région, ville…). */
export function isIptvOrgList(url: string): boolean {
  return /^https?:\/\/iptv-org\.github\.io\/iptv\//i.test(url.trim());
}

/** Sous-liste iptv-org : un sous-ensemble des chaînes de l'index, chargé après lui. */
export function isIptvOrgSubList(url: string): boolean {
  return /^https?:\/\/iptv-org\.github\.io\/iptv\/(categories|countries|languages|regions|subdivisions|cities)\//i.test(url.trim());
}

/**
 * Retire d'une liste les entrées dont l'adresse est déjà fournie par une autre liste
 * (`known`) : les sous-listes iptv-org reprennent les entrées de l'index à l'identique,
 * inutile de les analyser et de les garder en mémoire des centaines de fois. Une entrée va
 * de la ligne qui suit l'adresse précédente jusqu'à son adresse (`#EXTINF` et options),
 * comme pour l'analyseur ; l'en-tête `#EXTM3U` est conservé. Les adresses avec en-têtes
 * après `|` sont gardées telles quelles.
 */
export function dropKnownEntries(text: string, known: (url: string) => boolean): { text: string; shared: string[] } {
  const lines = text.split("\n");
  const keep: string[] = [];
  const shared: string[] = [];
  let start = 0;
  let hasInfo = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim().replace(/^\ufeff/, "");
    if (!line) continue;
    if (line[0] === "#") {
      if (line.startsWith("#EXTINF:")) hasInfo = true;
      continue;
    }
    if (hasInfo && line.indexOf("|") < 0 && known(line)) {
      shared.push(line);
      for (let j = start; j < i; j++) if (/^\ufeff?\s*#EXTM3U/.test(lines[j])) keep.push(lines[j]);
    } else {
      for (let j = start; j <= i; j++) keep.push(lines[j]);
    }
    start = i + 1;
    hasInfo = false;
  }
  for (let j = start; j < lines.length; j++) keep.push(lines[j]);
  return { text: shared.length ? keep.join("\n") : text, shared };
}

/**
 * Identifiants uniques sur des morceaux analysés séparément, comme l'analyse d'un seul tenant :
 * la 2e occurrence d'un identifiant devient `id~1`, la 3e `id~2`… (le cœur ne le fait que dans
 * chaque morceau).
 */
export class IdDeduper {
  private seen = new Map<string, number>();
  fix<T extends { id: string }>(items: T[]): T[] {
    // Base de l'identifiant : sans le suffixe ajouté par le cœur dans ce même morceau.
    const local = new Set<string>();
    for (const it of items) {
      const m = /^(.*)~(\d+)$/.exec(it.id);
      const base = m && local.has(m[1]) ? m[1] : it.id;
      local.add(base);
      const n = this.seen.get(base) ?? 0;
      this.seen.set(base, n + 1);
      const id = n ? `${base}~${n}` : base;
      if (id !== it.id) it.id = id;
    }
    return items;
  }
}
