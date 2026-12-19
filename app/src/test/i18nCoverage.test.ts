import { describe, expect, it } from "vitest";
import { EN } from "../i18n/en";

/** Code de l'interface (hors tests, traductions et WASM), lu tel quel. */
const files = import.meta.glob(["../**/*.{ts,tsx}", "!../test/**", "!../i18n/**", "!../wasm/**"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("traduction anglaise", () => {
  it("couvre chaque texte littéral passé à t()", () => {
    const missing = new Set<string>();
    for (const [file, code] of Object.entries(files)) {
      for (const m of code.matchAll(/\bt\("((?:[^"\\]|\\.)+)"/g)) {
        const key = m[1].replace(/\\"/g, '"').replace(/\\n/g, "\n");
        const base = key.split("|")[0];
        if (!(key in EN) && !(base in EN)) missing.add(`${file}: ${key}`);
      }
    }
    expect(Object.keys(files).length).toBeGreaterThan(50);
    expect([...missing]).toEqual([]);
  });
});
