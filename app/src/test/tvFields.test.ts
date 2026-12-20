import { describe, expect, it } from "vitest";
import { installTvFields } from "../lib/tv";

const key = (el: Element, key: string, keyCode = 0) => el.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode, bubbles: true, cancelable: true }));

describe("champs de saisie à la télécommande", () => {
  it("n'ouvre la saisie que sur OK et la ferme au retour", () => {
    let moved = 0;
    installTvFields(() => moved++);
    document.body.innerHTML = '<input id="q"><input id="ro" readonly><button id="b">x</button>';
    const q = document.getElementById("q") as HTMLInputElement;
    q.focus();
    expect(q.readOnly).toBe(true);
    key(q, "Enter", 13);
    expect(q.readOnly).toBe(false);
    expect(document.activeElement).toBe(q);
    key(q, "XF86Back", 10009);
    expect(q.readOnly).toBe(true);
    expect(document.activeElement).toBe(q);
    key(q, "Enter", 13);
    key(q, "Done", 65376);
    expect(q.readOnly).toBe(true);
    expect(moved).toBe(1);
    // Champ déjà en lecture seule : laissé tel quel.
    const ro = document.getElementById("ro") as HTMLInputElement;
    ro.focus();
    key(ro, "Enter", 13);
    expect(ro.readOnly).toBe(true);
    expect(ro.hasAttribute("data-tv-lock")).toBe(false);
  });
});
