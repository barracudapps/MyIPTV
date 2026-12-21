import type { Facet, VodFacets, VodItem, VodKind, VodQuery } from "../types";

/**
 * Catalogue compact d'un compte Xtream (version web et TV, dans le Worker du cœur).
 *
 * Un compte peut proposer près de 200 000 films et 50 000 séries : en objets complets dans le
 * cœur (quelque 650 octets par fiche, en double pour le regroupement des copies), il dépassait
 * de loin la mémoire d'une TV. Ici chaque fiche tient en quelques colonnes (identifiant, titre,
 * année, affiche, catégorie, langues, genres, note, date d'ajout) ; la fiche complète, adresse de
 * lecture comprise, est reconstruite pour les seules pages affichées. Les catalogues sont lus
 * catégorie par catégorie en arrière-plan : le total grandit jusqu'au total réel.
 */

/** Minuscules sans accents, comme `vod::fold` du cœur. */
export function fold(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Pertinence d'un texte pour une recherche, comme `vod::text_score` du cœur. */
export function textScore(hay: string, q: string): number {
  if (!hay || !q) return 0;
  if (hay === q) return 100;
  if (hay.startsWith(q)) return 85;
  if (hay.indexOf(" " + q) >= 0) return 70;
  if (hay.indexOf(q) >= 0) return 50;
  return q.split(" ").every((w) => hay.indexOf(w) >= 0) ? 40 : 0;
}

/** Rang d'une liste de langues selon les préférences (comme `lang::rank`). */
export function langRank(langs: readonly string[] | undefined, prefs: readonly string[]): number {
  for (let i = 0; i < prefs.length; i++) if (langs && langs.indexOf(prefs[i]) >= 0) return i;
  return prefs.length;
}

/** Libellé d'une catégorie : préfixe de langue retiré (« FR| Action » -> fr, « Action »). */
export type CategoryLabel = (name: string) => { label: string; language?: string };

/** Valeurs répétées (catégories, listes de langues, extensions) gardées une fois, par indice. */
class Dict<T> {
  readonly list: T[] = [];
  private index = new Map<string, number>();
  id(v: T, key = String(v)): number {
    let i = this.index.get(key);
    if (i === undefined) {
      i = this.list.length;
      this.list.push(v);
      this.index.set(key, i);
    }
    return i;
  }
}

const NONE = -1;

export class Shelf {
  readonly kind: VodKind;
  private readonly sourceId: string;
  private readonly prefix: string;
  private num: number[] = [];
  private title: string[] = [];
  private folded: string[] = [];
  private year: number[] = [];
  private poster: (string | undefined)[] = [];
  private cat: number[] = [];
  private lang: number[] = [];
  private genre: number[] = [];
  private adult: boolean[] = [];
  private added: number[] = [];
  private rating: number[] = [];
  private tmdb: number[] = [];
  private ext: number[] = [];
  private readonly byNum = new Map<number, number>();
  /** Copies d'un même contenu (même titre, même année) regroupées sous une ligne, comme le cœur. */
  private readonly byTitle = new Map<string, number[]>();
  private readonly alts = new Map<number, { n: number; ext: number }[]>();
  private readonly cats = new Dict<string>();
  private readonly langs = new Dict<string[]>();
  private readonly genres = new Dict<string[]>();
  private readonly exts = new Dict<string>();
  /** Adresse de lecture et origine reconstruites à partir de la première fiche reçue. */
  private urlPrefix: string | null = null;
  private ref: Record<string, unknown> | null = null;
  /** Change à chaque ajout : les requêtes en cache sont à refaire. */
  version = 0;

  constructor(sourceId: string, kind: VodKind) {
    this.sourceId = sourceId;
    this.kind = kind;
    this.prefix = `${sourceId}:${kind === "series" ? "s" : "m"}`;
  }

  get size(): number {
    return this.num.length;
  }

  /** Ajoute les fiches d'une catégorie (fiches du cœur) ; les doublons sont ignorés. */
  add(items: VodItem[]): number {
    let added = 0;
    for (const it of items) {
      if (it.kind !== this.kind || !it.id.startsWith(this.prefix)) continue;
      const n = Number(it.id.slice(this.prefix.length));
      if (!Number.isFinite(n) || this.byNum.has(n)) continue;
      const ref = it.sourceRef as (Record<string, unknown> & { container?: string }) | undefined;
      if (!this.ref && ref) {
        const { id: _i, container: _c, ...base } = ref;
        this.ref = base;
      }
      const ext = ref?.container ?? "";
      const key = fold(it.title);
      const same = key ? this.byTitle.get(key)?.find((r) => this.adult[r] === !!it.adult && (!this.year[r] || !it.year || this.year[r] === it.year)) : undefined;
      if (same !== undefined) {
        // Autre copie (qualité, langue) : gardée comme repli de lecture de la première.
        const list = this.alts.get(same) ?? [];
        list.push({ n, ext: this.exts.id(ext) });
        this.alts.set(same, list);
        this.byNum.set(n, same);
        continue;
      }
      if (key) {
        const rows = this.byTitle.get(key);
        if (rows) rows.push(this.num.length);
        else this.byTitle.set(key, [this.num.length]);
      }
      if (this.urlPrefix === null && it.url) {
        const tail = `${n}${ext ? "." + ext : ""}`;
        if (it.url.endsWith(tail)) this.urlPrefix = it.url.slice(0, it.url.length - tail.length);
      }
      this.byNum.set(n, this.num.length);
      this.num.push(n);
      this.title.push(it.title);
      this.folded.push(fold(it.title + (it.rawName && it.rawName !== it.title ? " " + it.rawName : "")));
      this.year.push(it.year ?? 0);
      this.poster.push(it.poster);
      this.cat.push(it.category ? this.cats.id(it.category) : NONE);
      this.lang.push(it.languages?.length ? this.langs.id(it.languages, it.languages.join(",")) : NONE);
      this.genre.push(it.genres?.length ? this.genres.id(it.genres, it.genres.join("\n")) : NONE);
      this.adult.push(!!it.adult);
      this.added.push(it.added ?? 0);
      this.rating.push(it.rating ?? -1);
      this.tmdb.push(it.tmdbId ?? 0);
      this.ext.push(this.exts.id(ext));
      added++;
    }
    if (added) this.version++;
    return added;
  }

  /** Fiche complète de la ligne `r` (adresse de lecture et origine comprises). */
  item(r: number): VodItem {
    const n = this.num[r];
    const ext = this.exts.list[this.ext[r]];
    const it: VodItem = { id: this.prefix + n, sourceId: this.sourceId, kind: this.kind, title: this.title[r], rawName: this.title[r] };
    if (this.year[r]) it.year = this.year[r];
    if (this.poster[r]) it.poster = this.poster[r];
    if (this.cat[r] !== NONE) it.category = this.cats.list[this.cat[r]];
    if (this.lang[r] !== NONE) it.languages = this.langs.list[this.lang[r]];
    if (this.genre[r] !== NONE) it.genres = this.genres.list[this.genre[r]];
    if (this.adult[r]) it.adult = true;
    if (this.added[r]) it.added = this.added[r];
    if (this.rating[r] >= 0) it.rating = this.rating[r];
    if (this.tmdb[r]) it.tmdbId = this.tmdb[r];
    if (this.kind !== "series" && this.urlPrefix !== null) it.url = `${this.urlPrefix}${n}${ext ? "." + ext : ""}`;
    if (this.ref) it.sourceRef = { ...this.ref, id: n, container: ext || undefined } as unknown as VodItem["sourceRef"];
    const alts = this.alts.get(r);
    if (alts?.length)
      it.alternates = alts.map((a) => {
        const e = this.exts.list[a.ext];
        const copy: VodItem = { id: this.prefix + a.n, sourceId: this.sourceId, kind: this.kind, title: it.title, rawName: it.title };
        if (this.kind !== "series" && this.urlPrefix !== null) copy.url = `${this.urlPrefix}${a.n}${e ? "." + e : ""}`;
        if (this.ref) copy.sourceRef = { ...this.ref, id: a.n, container: e || undefined } as unknown as VodItem["sourceRef"];
        return copy;
      });
    return it;
  }

  /** Ligne d'un identifiant de fiche, ou -1. */
  row(id: string): number {
    if (!id.startsWith(this.prefix)) return -1;
    return this.byNum.get(Number(id.slice(this.prefix.length))) ?? -1;
  }

  rowsByTmdb(ids: Set<number>): number[] {
    const out: number[] = [];
    for (let r = 0; r < this.tmdb.length; r++) if (this.tmdb[r] && ids.has(this.tmdb[r])) out.push(r);
    return out;
  }

  /** Lignes qui répondent à la requête (sans tri), avec leur pertinence pour une recherche. */
  match(q: VodQuery, text: string | null): { rows: number[]; scores: number[] | null } {
    const rows: number[] = [];
    const scores: number[] | null = text ? [] : null;
    const cat = q.category !== undefined ? this.cats.list.indexOf(q.category) : NONE;
    if (q.category !== undefined && cat < 0) return { rows, scores };
    const genre = q.genre?.toLowerCase();
    // Pas de pays au niveau des listes Xtream : un filtre par pays ne garde rien d'ici.
    if (q.country) return { rows, scores };
    const langOk = this.langs.list.map((ls) => (!q.language || ls.indexOf(q.language) >= 0) && (!q.anyLanguages || ls.some((l) => q.anyLanguages!.indexOf(l) >= 0)));
    const noLangOk = !q.language && (!q.anyLanguages || !!q.includeUnknownLanguage);
    const genreOk = genre ? this.genres.list.map((gs) => gs.some((g) => g.toLowerCase() === genre)) : null;
    const field = q.field ?? "all";
    if (text && field !== "all" && field !== "title" && field !== "genre" && field !== "category" && field !== "year") return { rows, scores };
    for (let r = 0; r < this.num.length; r++) {
      if (q.adultOnly ? !this.adult[r] : !q.includeAdult && this.adult[r]) continue;
      if (cat !== NONE && this.cat[r] !== cat) continue;
      if (genreOk && (this.genre[r] === NONE || !genreOk[this.genre[r]])) continue;
      if (this.lang[r] === NONE ? !noLangOk : !langOk[this.lang[r]]) continue;
      if (text) {
        let s = 0;
        if (field === "all" || field === "title") s = textScore(this.folded[r], text);
        if (!s && field === "all" && this.year[r] && String(this.year[r]) === text) s = 60;
        if (field === "year") s = this.year[r] && String(this.year[r]) === text ? 100 : 0;
        if (field === "category" || field === "genre") s = this.cat[r] !== NONE ? textScore(fold(this.cats.list[this.cat[r]]), text) : 0;
        if (!s) continue;
        scores!.push(s);
      }
      rows.push(r);
    }
    return { rows, scores };
  }

  /** Clés de tri d'une ligne, comparables à celles d'une fiche du cœur. */
  keys(r: number, prefs: readonly string[]): SortKeys {
    return {
      rank: langRank(this.lang[r] === NONE ? undefined : this.langs.list[this.lang[r]], prefs),
      added: this.added[r],
      rating: this.rating[r],
      title: this.folded[r],
      year: this.year[r],
    };
  }

  /** Comptes par catégorie, genre et langue, pour les filtres de l'écran. */
  facets(prefs: readonly string[], includeAdult: boolean, label: CategoryLabel): VodFacets & { catRank: Map<string, number> } {
    const cats = new Map<number, { count: number; rank: number; langs: Map<string, number> }>();
    const genres = new Map<string, number>();
    const langs = new Map<string, number>();
    let total = 0;
    let adult = 0;
    const genreCount = new Map<number, number>();
    const langCount = new Map<number, number>();
    for (let r = 0; r < this.num.length; r++) {
      if (this.adult[r]) adult++;
      if (this.adult[r] && !includeAdult) continue;
      total++;
      const ls = this.lang[r] === NONE ? undefined : this.langs.list[this.lang[r]];
      if (this.cat[r] !== NONE) {
        let c = cats.get(this.cat[r]);
        if (!c) cats.set(this.cat[r], (c = { count: 0, rank: Infinity, langs: new Map() }));
        c.count++;
        c.rank = Math.min(c.rank, langRank(ls, prefs));
        if (ls?.length) c.langs.set(ls[0], (c.langs.get(ls[0]) ?? 0) + 1);
      }
      if (this.genre[r] !== NONE) genreCount.set(this.genre[r], (genreCount.get(this.genre[r]) ?? 0) + 1);
      if (this.lang[r] !== NONE) langCount.set(this.lang[r], (langCount.get(this.lang[r]) ?? 0) + 1);
    }
    genreCount.forEach((n, g) => this.genres.list[g].forEach((x) => genres.set(x.trim(), (genres.get(x.trim()) ?? 0) + n)));
    langCount.forEach((n, l) => this.langs.list[l].forEach((x) => langs.set(x, (langs.get(x) ?? 0) + n)));
    const catRank = new Map<string, number>();
    const categories: Facet[] = [];
    cats.forEach((c, i) => {
      const name = this.cats.list[i];
      const l = label(name);
      let majority: string | undefined;
      let best = 0;
      c.langs.forEach((n, k) => n > best && ((best = n), (majority = k)));
      catRank.set(name, c.rank);
      categories.push({ name, count: c.count, label: l.label, language: l.language ?? majority });
    });
    const asFacets = (m: Map<string, number>): Facet[] => [...m].map(([name, count]) => ({ name, count, label: name }));
    return { total, adult, categories, genres: asFacets(genres), languages: asFacets(langs), countries: [], catRank };
  }
}

/** Clés de tri communes aux fiches du cœur et du catalogue compact. */
export interface SortKeys {
  rank: number;
  added: number;
  rating: number;
  title: string;
  year: number;
  score?: number;
}

export function keysOfItem(it: VodItem, prefs: readonly string[], text: string | null): SortKeys {
  return {
    rank: langRank(it.languages, prefs),
    added: it.added ?? 0,
    rating: it.rating ?? -1,
    title: fold(it.title),
    year: it.year ?? 0,
    score: text ? Math.max(textScore(fold(it.title), text), textScore(fold(it.rawName ?? ""), text)) : undefined,
  };
}

/** Ordre de `vod::query` : par défaut langues préférées puis ajout récent (ou pertinence). */
export function compareKeys(sort: VodQuery["sort"], text: string | null): (a: SortKeys, b: SortKeys) => number {
  switch (sort ?? "default") {
    case "added":
      return (a, b) => b.added - a.added;
    case "rating":
      return (a, b) => b.rating - a.rating;
    case "title":
      return (a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0);
    case "year":
      return (a, b) => b.year - a.year;
    default:
      return text ? (a, b) => a.rank - b.rank || (b.score ?? 0) - (a.score ?? 0) : (a, b) => a.rank - b.rank || b.added - a.added;
  }
}
