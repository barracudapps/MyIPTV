import { describe, expect, it } from "vitest";
import { VodCatalog } from "../platform/vodMerge";
import type { VodItem, VodQuery } from "../types";

const core: VodItem[] = [1, 3, 5].map((n) => ({ id: `ia:${n}`, sourceId: "ia", kind: "movie", title: `Core ${n}`, rawName: `Core ${n}`, added: n }));
const fakeCore = {
  query(q: VodQuery) {
    const hits = core.filter((i) => !q.category && (!q.text || i.title.toLowerCase().includes(q.text.toLowerCase()))).sort((a, b) => (b.added ?? 0) - (a.added ?? 0));
    const off = q.offset ?? 0;
    return { total: hits.length, items: hits.slice(off, off + Math.min(q.limit ?? 60, 500)) };
  },
  facets: () => ({ total: 3, adult: 0, categories: [], genres: [], languages: [], countries: [] }),
  label: (n: string) => ({ label: n }),
};
const xt = (n: number): VodItem => ({ id: `xt:m${n}`, sourceId: "xt", kind: "movie", title: `Xtream ${n}`, rawName: `Xtream ${n}`, added: n, category: "FR| Action", url: `http://h/movie/u/p/${n}.mp4`, sourceRef: { type: "xtream", server: "http://h", username: "u", password: "p", id: n, container: "mp4" } as unknown as VodItem["sourceRef"] });

describe("catalogue fusionné", () => {
  it("regroupe les copies d'un même film, gardées en repli", () => {
    const c = new VodCatalog(fakeCore);
    const a = xt(20);
    const b = { ...xt(21), title: "Xtream 20" };
    c.shelf("xt", "movie").add([a, b]);
    expect(c.counts("xt")).toEqual({ movie: 1 });
    const it = c.item("xt:m21")!;
    expect(it.id).toBe("xt:m20");
    expect(it.alternates?.map((x) => x.url)).toEqual(["http://h/movie/u/p/21.mp4"]);
  });

  it("fusionne le cœur et le catalogue compact dans l'ordre, page par page", () => {
    const c = new VodCatalog(fakeCore);
    c.shelf("xt", "movie").add([2, 4, 6, 4].map(xt));
    const q: VodQuery = { kind: "movie", preferLanguages: [], sort: "added", limit: 2 };
    const p1 = c.query(q);
    expect(p1.total).toBe(6);
    expect(p1.items.map((i) => i.id)).toEqual(["xt:m6", "ia:5"]);
    expect(c.query({ ...q, offset: 2 }).items.map((i) => i.id)).toEqual(["xt:m4", "ia:3"]);
    expect(c.query({ ...q, offset: 4 }).items.map((i) => i.id)).toEqual(["xt:m2", "ia:1"]);
    // Fiche reconstruite : adresse et origine de lecture.
    const it = c.item("xt:m4")!;
    expect(it.url).toBe("http://h/movie/u/p/4.mp4");
    expect((it.sourceRef as unknown as { id: number }).id).toBe(4);
    expect(c.counts("xt")).toEqual({ movie: 3 });
  });

  it("cherche, filtre par catégorie et retrouve des identifiants", () => {
    const c = new VodCatalog(fakeCore);
    c.shelf("xt", "movie").add([10, 11, 12].map(xt));
    expect(c.query({ kind: "movie", preferLanguages: [], text: "xtream 11" }).items.map((i) => i.id)).toEqual(["xt:m11"]);
    expect(c.query({ kind: "movie", preferLanguages: [], category: "FR| Action" }).total).toBe(3);
    expect(c.query({ kind: "movie", preferLanguages: [], ids: ["xt:m12", "ia:3"] }).items.map((i) => i.id)).toEqual(["xt:m12", "ia:3"]);
    expect(c.facets("movie", [], false).total).toBe(6);
  });
});
