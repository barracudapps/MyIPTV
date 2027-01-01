/**
 * Images différées sur Chromium 56 (TV Tizen 4) : l'observateur de visibilité n'y donne pas
 * `isIntersecting`. Sans la correction, aucune affiche ni aucun logo ne se chargeait.
 */
import { createElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

type Cb = (entries: object[]) => void;
const observers: { cb: Cb; els: Element[] }[] = [];

/** Observateur et entrées comme ceux de Chromium 56 : `intersectionRatio`, pas `isIntersecting`. */
class OldEntry {
  constructor(
    readonly target: Element,
    readonly intersectionRatio: number,
    readonly boundingClientRect: DOMRect,
    readonly rootBounds: DOMRect | null,
  ) {}
}
class OldObserver {
  els: Element[] = [];
  constructor(cb: Cb) {
    observers.push({ cb, els: this.els });
  }
  observe(el: Element) {
    this.els.push(el);
  }
  unobserve() {}
  disconnect() {}
}
const rect = (x: number, y: number, w: number, h: number) => ({ x, y, width: w, height: h, top: y, left: x, right: x + w, bottom: y + h }) as DOMRect;

(globalThis as Record<string, unknown>).IntersectionObserver = OldObserver;
(globalThis as Record<string, unknown>).IntersectionObserverEntry = OldEntry;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe("images différées sur Chromium 56", () => {
  it("isIntersecting déduit de intersectionRatio, et d'une sentinelle de surface nulle", async () => {
    const { polyfillIntersecting } = await import("../lib/compat");
    polyfillIntersecting();
    const el = document.createElement("div");
    const root = rect(0, 0, 1280, 720);
    expect((new OldEntry(el, 0.4, rect(0, 0, 10, 10), root) as unknown as IntersectionObserverEntry).isIntersecting).toBe(true);
    expect((new OldEntry(el, 0, rect(0, 900, 10, 10), root) as unknown as IntersectionObserverEntry).isIntersecting).toBe(false);
    expect((new OldEntry(el, 0, rect(0, 700, 100, 0), root) as unknown as IntersectionObserverEntry).isIntersecting).toBe(true);
  });

  it("LazyImg charge l'image quand sa place devient visible", async () => {
    vi.useFakeTimers();
    const { LazyImg } = await import("../components/LazyImg");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const r = createRoot(host);
    await act(async () => r.render(createElement(LazyImg, { src: "http://img.test/a.jpg", alt: "" })));
    expect(host.querySelector("img")).toBeNull();
    const wrap = host.querySelector(".lazy-img")!;
    const visible = observers.find((o) => o.els.includes(wrap))!;
    await act(async () => {
      visible.cb([new OldEntry(wrap, 0.5, rect(0, 0, 100, 150), rect(0, 0, 1280, 720))]);
      vi.advanceTimersByTime(200);
    });
    expect(host.querySelector("img")?.getAttribute("src")).toBe("http://img.test/a.jpg");
    vi.useRealTimers();
    r.unmount();
  });
});
