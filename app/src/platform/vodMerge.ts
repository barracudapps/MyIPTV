import type { Facet, VodFacets, VodItem, VodKind, VodPage, VodQuery } from "../types";
import { Shelf, compareKeys, fold, keysOfItem, langRank, type CategoryLabel, type SortKeys } from "./shelf";

/** Ce que le catalogue demande au cœur (contenus non Xtream : Internet Archive, listes M3U…). */
export interface CoreVod {
  query(q: VodQuery): VodPage;
  facets(kind: VodKind | undefined, prefs: string[], adult: boolean): VodFacets;
  label: CategoryLabel;
}

type Entry = { s: Shelf; r: number; k: SortKeys };
type Ref = VodItem | Entry;

interface MergeState {
  shelf: Entry[];
  coreTotal: number;
  coreBuf: VodItem[];
  coreKeys: SortKeys[];
  ci: number;
  si: number;
  merged: Ref[];
}

/** Taille des lots demandés au cœur pour la fusion (son maximum). */
const CORE_CHUNK = 500;
/** Requêtes gardées (filtres et tris récents) : rouvrir un écran ne refait pas le tri. */
const KEEP = 6;

/**
 * Contenus de toutes les sources : ceux du cœur et les catalogues Xtream compacts, fusionnés
 * dans l'ordre de la requête. La fusion avance au fil des pages demandées (défilement) et reste
 * en cache par requête : une page plus loin ne refait ni le filtre ni le tri.
 */
export class VodCatalog {
  private readonly shelves = new Map<string, Shelf[]>();
  private readonly states = new Map<string, MergeState>();
  private stamp = "";
  private coreVersion = 0;

  constructor(private readonly core: CoreVod) {}

  /** Le contenu du cœur a changé (source chargée ou retirée). */
  touchCore() {
    this.coreVersion++;
  }

  shelf(sourceId: string, kind: VodKind): Shelf {
    let list = this.shelves.get(sourceId);
    if (!list) this.shelves.set(sourceId, (list = []));
    let s = list.find((x) => x.kind === kind);
    if (!s) list.push((s = new Shelf(sourceId, kind)));
    return s;
  }

  remove(sourceId: string) {
    if (this.shelves.delete(sourceId)) this.states.clear();
  }

  has(sourceId: string): boolean {
    return this.shelves.has(sourceId);
  }

  /** Nombre de contenus par section d'une source au catalogue compact. */
  counts(sourceId: string): Record<string, number> {
    const out: Record<string, number> = {};
    for (const s of this.shelves.get(sourceId) ?? []) if (s.size) out[s.kind] = s.size;
    return out;
  }

  private all(kind?: VodKind): Shelf[] {
    const out: Shelf[] = [];
    this.shelves.forEach((list) => list.forEach((s) => (!kind || s.kind === kind) && s.size && out.push(s)));
    return out;
  }

  private fresh() {
    let v = String(this.coreVersion);
    this.shelves.forEach((list, id) => list.forEach((s) => (v += `|${id}${s.kind}${s.version}`)));
    if (v !== this.stamp) {
      this.stamp = v;
      this.states.clear();
    }
  }

  item(id: string): VodItem | null {
    for (const list of this.shelves.values())
      for (const s of list) {
        const r = s.row(id);
        if (r >= 0) return s.item(r);
      }
    return null;
  }

  byTmdb(ids: number[]): VodItem[] {
    const set = new Set(ids);
    const out: VodItem[] = [];
    for (const s of this.all()) for (const r of s.rowsByTmdb(set)) out.push(s.item(r));
    return out;
  }

  query(q: VodQuery): VodPage {
    const shelves = this.all(q.kind);
    if (!shelves.length) return this.core.query(q);
    this.fresh();
    const offset = q.offset ?? 0;
    const limit = Math.min(q.limit ?? 60, 500);
    if (q.ids) {
      // Liste explicite (historique, favoris) : copies du cœur et du catalogue compact, dans l'ordre donné.
      const core = this.core.query({ ...q, offset: 0, limit: 500 }).items;
      const found = new Map<string, VodItem>();
      for (const it of core) for (const id of [it.id, ...(it.alternates ?? []).map((a) => a.id)]) found.set(id, it);
      for (const id of q.ids) if (!found.has(id)) for (const s of shelves) {
        const r = s.row(id);
        if (r >= 0) {
          const it = s.item(r);
          if ((q.includeAdult || !it.adult) && (!q.adultOnly || it.adult)) found.set(id, it);
        }
      }
      const seen = new Set<VodItem>();
      const ordered: VodItem[] = [];
      for (const id of q.ids) {
        const it = found.get(id);
        if (it && !seen.has(it)) (seen.add(it), ordered.push(it));
      }
      return { total: ordered.length, items: ordered.slice(offset, offset + limit) };
    }
    const text = q.text ? fold(q.text) : null;
    const key = JSON.stringify({ ...q, offset: 0, limit: 0 });
    let st = this.states.get(key);
    if (!st) {
      const shelf: Entry[] = [];
      const prefs = q.preferLanguages ?? [];
      for (const s of shelves) {
        const { rows, scores } = s.match(q, text);
        rows.forEach((r, i) => {
          const k = s.keys(r, prefs);
          if (scores) k.score = scores[i];
          shelf.push({ s, r, k });
        });
      }
      const cmp = compareKeys(q.sort, text);
      shelf.sort((a, b) => cmp(a.k, b.k));
      st = { shelf, coreTotal: this.core.query({ ...q, offset: 0, limit: 0 }).total, coreBuf: [], coreKeys: [], ci: 0, si: 0, merged: [] };
      if (this.states.size >= KEEP) this.states.delete(this.states.keys().next().value as string);
      this.states.set(key, st);
    }
    this.advance(st, q, text, offset + limit);
    const items = st.merged.slice(offset, offset + limit).map((x) => ("s" in x && "r" in x ? (x as Entry).s.item((x as Entry).r) : (x as VodItem)));
    return { total: st.coreTotal + st.shelf.length, items };
  }

  private advance(st: MergeState, q: VodQuery, text: string | null, upTo: number) {
    const cmp = compareKeys(q.sort, text);
    const prefs = q.preferLanguages ?? [];
    while (st.merged.length < upTo && (st.ci < st.coreTotal || st.si < st.shelf.length)) {
      if (st.ci === st.coreBuf.length && st.coreBuf.length < st.coreTotal) {
        const more = this.core.query({ ...q, offset: st.coreBuf.length, limit: CORE_CHUNK }).items;
        if (!more.length) st.coreTotal = st.coreBuf.length;
        for (const it of more) (st.coreBuf.push(it), st.coreKeys.push(keysOfItem(it, prefs, text)));
        continue;
      }
      const hasCore = st.ci < st.coreBuf.length;
      const hasShelf = st.si < st.shelf.length;
      // À égalité, l'ordre du cœur d'abord (stable).
      if (hasCore && (!hasShelf || cmp(st.coreKeys[st.ci], st.shelf[st.si].k) <= 0)) st.merged.push(st.coreBuf[st.ci++]);
      else if (hasShelf) st.merged.push(st.shelf[st.si++]);
      else break;
    }
  }

  facets(kind: VodKind | undefined, prefs: string[], adult: boolean): VodFacets {
    const core = this.core.facets(kind, prefs, adult);
    const shelves = this.all(kind);
    if (!shelves.length) return core;
    const cats = new Map<string, Facet & { rank: number }>();
    for (const c of core.categories) cats.set(c.name, { ...c, rank: -1 });
    const sum = (into: Map<string, number>, list: Facet[]) => list.forEach((f) => into.set(f.name, (into.get(f.name) ?? 0) + f.count));
    const genres = new Map<string, number>();
    const langs = new Map<string, number>();
    sum(genres, core.genres);
    sum(langs, core.languages);
    let total = core.total;
    let adultCount = core.adult ?? 0;
    for (const s of shelves) {
      const f = s.facets(prefs, adult, this.core.label);
      total += f.total;
      adultCount += f.adult ?? 0;
      for (const c of f.categories) {
        const prev = cats.get(c.name);
        if (prev) prev.count += c.count;
        else cats.set(c.name, { ...c, rank: f.catRank.get(c.name) ?? prefs.length });
      }
      sum(genres, f.genres);
      sum(langs, f.languages);
    }
    // Catégories du cœur dans leur ordre, puis celles des catalogues compacts : langues
    // préférées d'abord, puis les plus fournies.
    const coreOrder = new Map(core.categories.map((c, i) => [c.name, i]));
    const categories = [...cats.values()]
      .sort((a, b) => {
        const ra = a.rank < 0 ? langRank(a.language ? [a.language] : [], prefs) : a.rank;
        const rb = b.rank < 0 ? langRank(b.language ? [b.language] : [], prefs) : b.rank;
        return ra - rb || b.count - a.count || (coreOrder.get(a.name) ?? 0) - (coreOrder.get(b.name) ?? 0);
      })
      .map(({ rank: _r, ...f }) => f);
    const byCount = (m: Map<string, number>, base: Facet[]): Facet[] => {
      const labels = new Map(base.map((f) => [f.name, f]));
      return [...m]
        .map(([name, count]) => ({ ...(labels.get(name) ?? { label: name }), name, count }))
        .sort((a, b) => b.count - a.count);
    };
    return { total, adult: adultCount, categories, genres: byCount(genres, core.genres), languages: byCount(langs, core.languages), countries: core.countries };
  }
}
