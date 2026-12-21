import { describe, expect, it } from "vitest";
import { JsonArraySplitter, readJsonArray } from "../platform/jsonStream";

describe("découpe d'un tableau JSON au fil de l'eau", () => {
  it("rend les objets par lots, quelle que soit la coupe des morceaux", () => {
    const items = Array.from({ length: 23 }, (_, i) => ({ id: i, name: `a "quoted" } ] { [ ${i}`, sub: { x: [i, { y: "}" }] } }));
    const text = JSON.stringify(items);
    for (const step of [1, 3, 7, 50, text.length]) {
      const got: unknown[] = [];
      const s = new JsonArraySplitter((json) => got.push(...JSON.parse(json)), 5);
      for (let i = 0; i < text.length; i += step) s.push(text.slice(i, i + step));
      s.flush();
      expect(got).toEqual(items);
    }
  });

  it("lit une réponse en flux", async () => {
    const items = Array.from({ length: 1000 }, (_, i) => ({ stream_id: i, name: `Film ${i}` }));
    const batches: number[] = [];
    await readJsonArray(new Response(JSON.stringify(items)), (json) => void batches.push(JSON.parse(json).length), 300);
    expect(batches).toEqual([300, 300, 300, 100]);
  });
});
