import { describe, expect, it } from "vitest";
import { addWatch, dayKey, type StatsData } from "../lib/stats";

describe("statistiques de visionnage", () => {
  it("cumule par jour, contenu et catégorie, et oublie les jours anciens", () => {
    const d: StatsData = { version: 1, since: 0, profiles: {}, sources: {}, channels: {} };
    const now = new Date(2026, 11, 19, 20).getTime();
    addWatch(d, "p", "c:1", { title: "Arte", kind: "live", group: "Culture" }, 10, now);
    addWatch(d, "p", "c:1", { title: "Arte", kind: "live", group: "Culture" }, 10, now);
    addWatch(d, "p", "v:2", { title: "Film", kind: "vod", group: "Drame" }, 30, now);
    const p = d.profiles.p;
    expect(p.days[dayKey(now)]).toEqual({ live: 20, vod: 30 });
    expect(p.items["c:1"].seconds).toBe(20);
    expect(p.groups.Culture.seconds).toBe(20);
    for (let i = 1; i <= 130; i++) addWatch(d, "p", "c:1", { title: "Arte", kind: "live" }, 10, now + i * 86_400_000);
    expect(Object.keys(p.days).length).toBe(120);
  });
});
