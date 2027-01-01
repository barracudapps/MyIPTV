/**
 * Compatibilité des navigateurs anciens des téléviseurs (Tizen 4 = Chromium 56, Tizen 5 = 63,
 * webOS 5 = 68). Les polyfills de @vitejs/plugin-legacy couvrent le JavaScript, pas les API du
 * DOM ni le CSS : ce module comble ce qui manque et marque <html> pour les replis CSS générés au
 * build (voir scripts/legacy-css.ts). Sans effet sur les navigateurs récents.
 */

type Win = Window & Record<string, unknown>;
const w = window as unknown as Win;
const root = document.documentElement;

/** Téléviseur : Samsung Tizen, LG webOS ou application chargée depuis le système de fichiers. */
export const isTvDevice = !!(w.tizen || w.webOS || w.PalmSystem || /SMART-TV|Tizen|Web0S|webOS|NetCast/i.test(navigator.userAgent));

/** Contrôleur d'annulation, ou `null` sur Chromium < 66 (pas d'AbortController). */
export function newAbortController(): AbortController | null {
  return typeof AbortController === "function" ? new AbortController() : null;
}

function supports(prop: string, value: string) {
  try {
    return CSS.supports(prop, value);
  } catch {
    return false;
  }
}

/** `gap` des conteneurs flex (Chrome 84) : indétectable par CSS.supports, on le mesure. */
function flexGapSupported() {
  if (!document.body) return supports("display", "grid") && supports("aspect-ratio", "1");
  const el = document.createElement("div");
  el.style.cssText = "display:flex;flex-direction:column;row-gap:1px;position:absolute;visibility:hidden";
  el.appendChild(document.createElement("div"));
  el.appendChild(document.createElement("div"));
  document.body.appendChild(el);
  const ok = el.scrollHeight === 1;
  el.remove();
  return ok;
}

/** ResizeObserver minimal (Chromium < 64) : comparaison des tailles au redimensionnement et 3 fois par seconde. */
function polyfillResizeObserver() {
  type Entry = { target: Element; contentRect: { width: number; height: number } };
  class MiniResizeObserver {
    private sizes = new Map<Element, string>();
    private timer = 0;
    constructor(private cb: (entries: Entry[], obs: MiniResizeObserver) => void) {}
    private check = () => {
      if (document.hidden) return;
      const changed: Entry[] = [];
      this.sizes.forEach((last, el) => {
        const width = (el as HTMLElement).clientWidth;
        const height = (el as HTMLElement).clientHeight;
        const key = width + "x" + height;
        if (key !== last) {
          this.sizes.set(el, key);
          changed.push({ target: el, contentRect: { width, height } });
        }
      });
      if (changed.length) this.cb(changed, this);
    };
    observe(el: Element) {
      if (this.sizes.has(el)) return;
      this.sizes.set(el, "");
      if (!this.timer) {
        this.timer = window.setInterval(this.check, 350);
        window.addEventListener("resize", this.check);
      }
      window.setTimeout(this.check, 0);
    }
    unobserve(el: Element) {
      this.sizes.delete(el);
      if (!this.sizes.size) this.disconnect();
    }
    disconnect() {
      this.sizes.clear();
      window.clearInterval(this.timer);
      this.timer = 0;
      window.removeEventListener("resize", this.check);
    }
  }
  w.ResizeObserver = MiniResizeObserver;
}

function polyfillDom() {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  // scrollTo / scrollBy (Chrome 61) : options { top, left } appliquées directement.
  if (typeof proto.scrollTo !== "function") {
    proto.scrollTo = function (this: Element, a?: ScrollToOptions | number, b?: number) {
      const o = typeof a === "object" ? a : { left: a, top: b };
      if (o.top != null) this.scrollTop = o.top;
      if (o.left != null) this.scrollLeft = o.left;
    };
    proto.scrollBy = function (this: Element, a?: ScrollToOptions | number, b?: number) {
      const o = typeof a === "object" ? a : { left: a, top: b };
      this.scrollTop += o.top ?? 0;
      this.scrollLeft += o.left ?? 0;
    };
  }
  // scrollIntoView avec options (Chrome 61) : sans elles, Chromium 56 alignerait l'élément en haut.
  const native = Element.prototype.scrollIntoView;
  const ifNeeded = (proto as { scrollIntoViewIfNeeded?: (center?: boolean) => void }).scrollIntoViewIfNeeded;
  if (!("scrollBehavior" in root.style) && ifNeeded) {
    Element.prototype.scrollIntoView = function (this: Element, arg?: boolean | ScrollIntoViewOptions) {
      if (typeof arg === "object" && arg) ifNeeded.call(this, arg.block === "center" || arg.inline === "center");
      else native.call(this, arg);
    };
  }
  // Plein écran standard (Chrome 71) -> API préfixée.
  const d = document as unknown as Record<string, unknown>;
  if (!("fullscreenElement" in d) && "webkitFullscreenElement" in d) {
    Object.defineProperty(document, "fullscreenElement", { get: () => d.webkitFullscreenElement ?? null });
    d.exitFullscreen = () => {
      (d.webkitExitFullscreen as () => void).call(document);
      return Promise.resolve();
    };
    const hp = HTMLElement.prototype as unknown as Record<string, unknown>;
    hp.requestFullscreen = function (this: HTMLElement) {
      (this as unknown as { webkitRequestFullscreen(): void }).webkitRequestFullscreen();
      return Promise.resolve();
    };
    window.document.addEventListener("webkitfullscreenchange", () => window.document.dispatchEvent(new Event("fullscreenchange")));
  }
  if (typeof w.globalThis === "undefined") w.globalThis = w;
}

/** :focus-within (Chrome 60) : classe `fw` sur les ancêtres de l'élément focalisé. */
function polyfillFocusWithin() {
  let marked: Element[] = [];
  const update = () => {
    for (const el of marked) el.classList.remove("fw");
    marked = [];
    for (let el = document.activeElement; el && el !== document.body && el !== root; el = el.parentElement) {
      el.classList.add("fw");
      marked.push(el);
    }
  };
  document.addEventListener("focusin", update);
  document.addEventListener("focusout", () => setTimeout(update, 0));
}

const MIXED = ["bg", "surface", "surface-2", "border", "text", "text-dim", "accent", "live", "danger"];

/**
 * color-mix() (Chrome 111) : les replis CSS utilisent `rgba(var(--accent-rgb), .18)` ;
 * les composantes sont recalculées à chaque changement de thème.
 */
function exposeRgbVars() {
  const probe = document.createElement("i");
  probe.style.display = "none";
  document.body.appendChild(probe);
  let pending = false;
  let last = "";
  const compute = () => {
    pending = false;
    const cs = getComputedStyle(root);
    const values = MIXED.map((name) => cs.getPropertyValue(`--${name}`).trim());
    // Nos propres écritures relancent l'observateur : rien à faire si les couleurs n'ont pas changé.
    if (values.join("|") === last) return;
    last = values.join("|");
    values.forEach((value, i) => {
      probe.style.color = "";
      probe.style.color = value;
      const m = getComputedStyle(probe).color.match(/\d+(\.\d+)?/g);
      if (m) root.style.setProperty(`--${MIXED[i]}-rgb`, `${m[0]}, ${m[1]}, ${m[2]}`);
    });
  };
  compute();
  new MutationObserver(() => {
    if (pending) return;
    pending = true;
    setTimeout(compute, 0);
  }).observe(root, { attributes: true });
}

/** À appeler avant le premier rendu. */
/**
 * `IntersectionObserverEntry.isIntersecting` (Chromium 58) : absent sur Tizen 4 (Chromium 56,
 * mesuré le 01/01/2027), où seul `intersectionRatio` existe. Sans lui, aucune image différée ne
 * se chargeait sur la TV (affiches, logos) et les grilles ne se prolongeaient pas au défilement.
 * Une cible de surface nulle (sentinelle) compte comme visible si elle touche la zone observée.
 */
export function polyfillIntersecting() {
  const E = (w as unknown as { IntersectionObserverEntry?: { prototype: object } }).IntersectionObserverEntry;
  if (!E || "isIntersecting" in E.prototype) return;
  Object.defineProperty(E.prototype, "isIntersecting", {
    configurable: true,
    get(this: IntersectionObserverEntry) {
      if (this.intersectionRatio > 0) return true;
      const b = this.boundingClientRect;
      const r = this.rootBounds;
      if (!r || (b.width > 0 && b.height > 0)) return false;
      return b.top <= r.bottom && b.bottom >= r.top && b.left <= r.right && b.right >= r.left;
    },
  });
}

export function installCompat() {
  polyfillDom();
  polyfillIntersecting();
  if (typeof w.ResizeObserver !== "function") polyfillResizeObserver();
  if (isTvDevice) {
    root.classList.add("tv");
    // Interface pensée pour un écran de bureau : rendue en 1280 px de large et agrandie par la TV
    // (×1,5 sur un écran 1080p), pour des textes et des cibles lisibles à 3 m.
    if (screen.width >= 1600 || innerWidth >= 1600) {
      const meta = document.querySelector('meta[name="viewport"]') ?? document.head.appendChild(document.createElement("meta"));
      meta.setAttribute("name", "viewport");
      meta.setAttribute("content", "width=1280, user-scalable=no");
    }
  }
  if (!supports("display", "grid")) root.classList.add("no-grid");
  if (!flexGapSupported()) root.classList.add("no-flexgap");
  try {
    document.querySelector(":focus-within");
  } catch {
    root.classList.add("no-fw");
    polyfillFocusWithin();
  }
  if (!supports("color", "color-mix(in srgb, red, blue)")) exposeRgbVars();
}
