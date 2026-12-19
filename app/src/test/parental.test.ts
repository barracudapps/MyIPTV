import { describe, expect, it } from "vitest";
import { ADULT_GROUP, channelGroups, channelVisible, DEFAULT_CHILD_RULES, DEFAULT_PLAYER_PREFS, type Profile } from "../lib/parental";
import type { Channel } from "../types";

const profile = (kind: Profile["kind"]): Profile => ({
  id: kind, name: kind, avatar: "", color: "", kind, themeId: "", favorites: [], recent: [], languages: [], vodFavorites: [], ratings: {}, history: [],
  player: DEFAULT_PLAYER_PREFS, child: kind === "child" ? DEFAULT_CHILD_RULES(8) : undefined,
});
const ch = (adult: boolean, group = "News;Info"): Channel => ({ id: "s:1", sourceId: "s", name: "C", url: "u", group, adult });

describe("catégorie « Adultes »", () => {
  it("rassemble les chaînes adultes, quel que soit leur groupe", () => {
    expect(channelGroups(ch(true, "XXX;Movies"))).toEqual([ADULT_GROUP]);
    expect(channelGroups(ch(false))).toEqual(["News", "Info"]);
  });
  it("ne montre une chaîne adulte qu'après déverrouillage, jamais à un enfant", () => {
    expect(channelVisible(profile("standard"), ch(true), false, true)).toBe(false);
    expect(channelVisible(profile("standard"), ch(true), true, false)).toBe(false);
    expect(channelVisible(profile("standard"), ch(true), true, true)).toBe(true);
    expect(channelVisible(profile("child"), ch(true), true, true)).toBe(false);
    expect(channelVisible(profile("child"), ch(false), true, true)).toBe(true);
  });
});
