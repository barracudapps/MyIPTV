import { describe, expect, it } from "vitest";
import { findChannel } from "../lib/handoff";
import type { Channel } from "../types";

const ch = (id: string, name: string, tvgId?: string): Channel => ({ id, sourceId: "s", name, url: "u", tvgId });

describe("reprise entre appareils", () => {
  const channels = [ch("a:1", "France 2", "France2.fr"), ch("b:2", "Arte HD")];
  const byId = new Map(channels.map((c) => [c.id, c]));
  it("retrouve la chaîne par identifiant, guide puis nom", () => {
    expect(findChannel({ kind: "live", from: "x", at: 0, ids: ["a:1"] }, channels, byId)?.id).toBe("a:1");
    expect(findChannel({ kind: "live", from: "x", at: 0, ids: ["z:9"], tvgId: "France2.fr" }, channels, byId)?.id).toBe("a:1");
    expect(findChannel({ kind: "live", from: "x", at: 0, name: "arte hd" }, channels, byId)?.id).toBe("b:2");
    expect(findChannel({ kind: "live", from: "x", at: 0, name: "TF1" }, channels, byId)).toBeUndefined();
  });
});
