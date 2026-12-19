import { describe, expect, it } from "vitest";
import postcss from "postcss";
import { evalMath, legacyCss, replaceColorMix } from "../lib/legacyCss";

const run = (css: string) => postcss([legacyCss()]).process(css, { from: undefined }).css;

describe("replis CSS des TV anciennes", () => {
  it("évalue min/max/clamp pour un écran 1920 × 1080", () => {
    expect(evalMath("clamp(16px, 3vw, 40px)")).toBe("40px");
    expect(evalMath("min(480px, calc(100% - 32px))")).toBe("480px");
    expect(evalMath("0 clamp(16px, 1vw, 40px)")).toBe("0 19.2px");
    expect(evalMath("clamp(1.8em, 4.2vw, 3.4em)")).toBe("3.4em");
  });

  it("remplace color-mix par des composantes rgba", () => {
    expect(replaceColorMix("color-mix(in srgb, var(--accent) 18%, transparent)")).toBe("rgba(var(--accent-rgb), 0.18)");
    expect(replaceColorMix("1px solid color-mix(in srgb, #f59e0b 16%, transparent)")).toBe("1px solid rgba(245, 158, 11, 0.16)");
  });

  it("développe inset et place-items, garde les sélecteurs compris", () => {
    const out = run(".a { inset: 0; place-items: center; } .b:hover, .b:focus-within { color: red; }");
    expect(out).toContain("top: 0");
    expect(out).toContain("justify-items: center");
    expect(out).not.toContain("inset:");
    expect(out).toContain(".b:hover, .b.fw");
  });

  it("transforme une grille en flex pour Chromium 56", () => {
    const out = run(".g { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }");
    expect(out).toContain("grid-gap: 8px");
    expect(out).toMatch(/html\.no-grid \.g \{[^}]*display: flex;[^}]*flex-wrap: wrap/);
    expect(out).toMatch(/html\.no-grid \.g > \* \{[^}]*flex: 0 0 150px/);
  });

  it("remplace gap des conteneurs flex par des marges", () => {
    const out = run(".f { display: flex; flex-direction: column; gap: 4px; } .x .f { flex-direction: row; } .push { margin-left: auto; }");
    expect(out).toMatch(/html\.no-flexgap \.f > \* \+ \* \{\s*margin-top: 4px/);
    expect(out).toMatch(/html\.no-flexgap \.x \.f > \* \+ \* \{\s*margin-left: 4px/);
    expect(out).toMatch(/html\.no-flexgap\.no-flexgap \.push \{\s*margin-left: auto/);
  });
});
