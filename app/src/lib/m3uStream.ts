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
export async function readM3uProgressive(r: Response, onChunk: (text: string, p: Progress) => void, chunkChars = 1 << 20): Promise<string> {
  const total = Number(r.headers.get("content-length")) || 0;
  const reader = r.body && typeof r.body.getReader === "function" ? r.body.getReader() : null;
  if (!reader || typeof TextDecoder === "undefined") return r.text();
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let pending = "";
  let header: string | null = null;
  let done = 0;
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
    onChunk(parts.length ? header + "\n" + piece : piece, { done, total });
    parts.push(piece);
    pending = pending.slice(cut);
  }
  pending += decoder.decode();
  parts.push(pending);
  return parts.join("");
}
