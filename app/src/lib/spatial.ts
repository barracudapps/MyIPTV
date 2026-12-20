/**
 * Navigation spatiale pour télécommande / clavier : les flèches déplacent le
 * focus vers l'élément le plus proche dans la direction demandée.
 */

import { isTvDevice as isTv } from "./compat";

type Dir = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]):not([tabindex="-1"]), select, textarea, [tabindex="0"]';

/**
 * Candidat atteignable : affiché, et pas à plus de deux écrans (les éléments hors de la fenêtre
 * restent atteignables, sinon le bas d'une liste qui défile ne l'était jamais).
 */
function reachable(r: ClientRect) {
  return r.width > 0 && r.height > 0 && r.bottom > -2 * innerHeight && r.right > -2 * innerWidth && r.top < 3 * innerHeight && r.left < 3 * innerWidth;
}

function scope(): HTMLElement | Document {
  // Les boîtes de dialogue capturent la navigation.
  const dialogs = document.querySelectorAll<HTMLElement>("[data-modal]");
  if (dialogs.length) return dialogs[dialogs.length - 1];
  // Grand lecteur d'un film : le focus reste sur ses commandes, l'écran dessous est masqué.
  return document.querySelector<HTMLElement>("[data-player-scope]") ?? document;
}

function candidates(root: ParentNode, except?: Element | null): HTMLElement[] {
  const out: HTMLElement[] = [];
  const list = root.querySelectorAll<HTMLElement>(FOCUSABLE);
  for (let i = 0; i < list.length; i++) {
    const el = list[i];
    if (el !== except && !el.closest("[aria-hidden='true'], [inert]") && reachable(el.getBoundingClientRect())) out.push(el);
  }
  return out;
}

/** Dernière position du focus : sert de point de départ quand l'élément focalisé a disparu. */
let lastRect: ClientRect | null = null;

function focusEl(el: HTMLElement) {
  el.focus();
  // Chromium 56 : scrollIntoView({ block: "nearest" }) passe par scrollIntoViewIfNeeded (lib/compat.ts).
  el.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** Écart entre deux intervalles (0 s'ils se chevauchent). */
const gap = (a1: number, a2: number, b1: number, b2: number) => Math.max(0, b1 - a2, a1 - b2);

export function moveFocus(dir: Dir): boolean {
  const root = scope();
  let from = document.activeElement as HTMLElement | null;
  if (from === document.body || (from && !from.isConnected)) from = null;
  // Focus resté derrière une boîte de dialogue : on entre dans la boîte.
  if (from && root !== document && !(root as HTMLElement).contains(from)) from = null;
  const all = candidates(root, from);
  if (!all.length) return false;
  const a = from?.getBoundingClientRect() ?? (root === document ? lastRect : null);
  if (!a) {
    focusEl(all[0]);
    return true;
  }
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const el of all) {
    const b = el.getBoundingClientRect();
    let main: number;
    let cross: number;
    switch (dir) {
      case "ArrowRight":
        if (b.left < a.right - 4) continue;
        main = b.left - a.right;
        cross = gap(a.top, a.bottom, b.top, b.bottom);
        break;
      case "ArrowLeft":
        if (b.right > a.left + 4) continue;
        main = a.left - b.right;
        cross = gap(a.top, a.bottom, b.top, b.bottom);
        break;
      case "ArrowDown":
        if (b.top < a.bottom - 4) continue;
        main = b.top - a.bottom;
        cross = gap(a.left, a.right, b.left, b.right);
        break;
      case "ArrowUp":
        if (b.bottom > a.top + 4) continue;
        main = a.top - b.bottom;
        cross = gap(a.left, a.right, b.left, b.right);
        break;
    }
    // Alignés d'abord (chevauchement), puis le plus proche ; à égalité, le plus proche du centre.
    const centre = dir === "ArrowLeft" || dir === "ArrowRight" ? Math.abs(b.top + b.height / 2 - (a.top + a.height / 2)) : Math.abs(b.left + b.width / 2 - (a.left + a.width / 2));
    const score = Math.max(0, main) + cross * 3 + centre * 0.05;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  if (best) {
    focusEl(best);
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Mémoire du focus par écran : au retour sur un écran, le focus revient où il était.

type Mark = { el: HTMLElement; tag: string; label: string };
const memory = new Map<string, Mark>();
let screenKey: () => string = () => "";

function labelOf(el: HTMLElement) {
  return (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").trim().slice(0, 60);
}

/** L'élément lui-même s'il est encore affiché, sinon un élément du même type et du même libellé. */
function find(mark: Mark, root: ParentNode): HTMLElement | null {
  if (mark.el.isConnected && (root as Node).contains(mark.el)) return mark.el;
  return candidates(root).find((x) => x.tagName === mark.tag && labelOf(x) === mark.label) ?? null;
}

/**
 * Focus à l'arrivée sur un écran : celui d'avant s'il existe encore, sinon l'élément marqué
 * `data-autofocus`, sinon le premier élément du contenu. Sans effet si le focus est déjà dedans.
 */
export function focusScreen(key: string, container: ParentNode | null) {
  if (!container) return;
  const active = document.activeElement as HTMLElement | null;
  if (active && active !== document.body && (container as Node).contains(active)) return;
  const mark = memory.get(key);
  const all = mark ? [] : candidates(container);
  // TV : pas d'arrivée sur un champ de saisie (il ouvrirait le clavier) quand autre chose existe.
  const first = (isTv && all.find((x) => x.tagName !== "INPUT" && x.tagName !== "TEXTAREA")) || all[0];
  const el = (mark && find(mark, container)) || container.querySelector<HTMLElement>("[data-autofocus]") || first || candidates(container)[0];
  if (el) focusEl(el);
}

/**
 * `onBack` renvoie `false` quand il n'y a plus rien à fermer. Le bouton Retour d'Android
 * n'arrive pas en touche clavier : l'activité appelle `window.__myiptvBack()`.
 * `key` nomme l'écran affiché (mémoire du focus par écran).
 */
export function installSpatialNavigation(onBack: () => boolean, key?: () => string) {
  (window as unknown as { __myiptvBack?: () => boolean }).__myiptvBack = onBack;
  if (key) screenKey = key;
  const onFocus = (e: FocusEvent) => {
    const t = e.target as HTMLElement;
    if (!t || t === document.body || !t.getBoundingClientRect) return;
    lastRect = t.getBoundingClientRect();
    const k = screenKey();
    if (k) memory.set(k, { el: t, tag: t.tagName, label: labelOf(t) });
  };
  const handler = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    // Champ en lecture seule (TV : champ pas encore ouvert à la saisie) : simple étape de navigation.
    const typing = (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT") && !(t as HTMLInputElement).readOnly;
    // Clavier virtuel Samsung : « Terminé » (65376) / « Annuler » (65385) ferment le clavier ;
    // le focus passe à l'élément suivant pour ne pas rester piégé dans le champ.
    if (typing && (e.keyCode === 65376 || e.keyCode === 65385)) {
      e.preventDefault();
      if (!moveFocus("ArrowDown") && !moveFocus("ArrowUp")) t.blur();
      return;
    }
    // OK sans rien de focalisé (démarrage, élément disparu) : le focus va d'abord sur l'écran.
    if (e.key === "Enter" && (t === document.body || t === document.documentElement)) {
      if (moveFocus("ArrowDown")) e.preventDefault();
      return;
    }
    if (e.key.startsWith("Arrow")) {
      // Dans un champ texte, gauche/droite déplacent le curseur.
      if (typing && (e.key === "ArrowLeft" || e.key === "ArrowRight")) return;
      if (t.closest("[data-own-arrows]")) return;
      if (moveFocus(e.key as Dir)) e.preventDefault();
    } else if (e.key === "Escape" || e.key === "GoBack" || e.key === "BrowserBack" || (e.key === "Backspace" && !typing) || e.keyCode === 10009 /* Tizen */ || e.keyCode === 461 /* webOS */) {
      e.preventDefault();
      onBack();
    }
  };
  window.addEventListener("keydown", handler);
  document.addEventListener("focusin", onFocus);
  return () => {
    window.removeEventListener("keydown", handler);
    document.removeEventListener("focusin", onFocus);
  };
}
