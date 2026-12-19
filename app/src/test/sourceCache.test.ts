import { describe, expect, it } from "vitest";
import { channelKey, packChannels, unpackChannels } from "../lib/sourceCache";
import type { Channel } from "../types";

describe("cache des sources", () => {
  it("range les chaînes en colonnes sans rien perdre", () => {
    const list: Channel[] = [
      { id: "s1:abc", sourceId: "s1", name: "A", url: "http://a", logo: "l", countries: ["FR"], adult: false },
      { id: "s1:def~1", sourceId: "s1", name: "B", url: "http://b", tvgId: "B.fr", catchup: { kind: "flussonic", days: 3 } },
    ];
    const packed = JSON.parse(JSON.stringify(packChannels(list)));
    expect(unpackChannels(packed, "s1")).toEqual(list);
    expect(channelKey("s1:def~1")).toBe("def~1");
  });
});
