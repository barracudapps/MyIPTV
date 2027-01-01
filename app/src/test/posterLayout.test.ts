/**
 * Grille des affiches : une carte de film est un <button>, qui se règle sur son contenu. Sans
 * largeur explicite, chaque affiche prenait la taille de son image (régression 0.11.0 sur macOS :
 * affiches énormes ou minuscules). jsdom ne calcule pas la mise en page : on garde les règles.
 */
import { beforeAll, describe, expect, it } from "vitest";

// Lu tel quel (vitest vide les feuilles de style importées) ; types de Node absents du projet.
let css = "";
beforeAll(async () => {
  const fs = (await import("node:" + "fs")) as { readFileSync(p: string, enc: string): string };
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
  css = fs.readFileSync(`${cwd}/src/styles/app.css`, "utf8");
});

const rule = (selector: string) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`(^|\\n)${esc} \\{([^}]*)\\}`).exec(css);
  return m ? m[2] : "";
};

describe("grille des affiches", () => {
  it("lit la feuille de style", () => expect(css.length).toBeGreaterThan(10000));
  it("la carte occupe toute sa colonne", () => {
    expect(rule(".vod-card")).toMatch(/width: 100%/);
  });
  it("l'affiche a la largeur de la carte et une hauteur tirée de son rapport", () => {
    const r = rule(".vod-poster");
    expect(r).toMatch(/width: 100%/);
    expect(r).toMatch(/aspect-ratio: 2 \/ 3/);
    expect(r).toMatch(/overflow: hidden/);
    expect(r).toMatch(/position: relative/);
  });
  it("image et repli sont posés dans l'affiche, pas dans le flux", () => {
    expect(rule(".vod-poster > .lazy-img")).toMatch(/position: absolute/);
    expect(rule(".vod-poster-fallback")).toMatch(/position: absolute/);
  });
});
