/**
 * Travail de fond découpé : rendre la main au navigateur entre deux morceaux et attendre que
 * l'utilisateur ne navigue plus. Sur TV (Chromium 56) il n'y a pas de requestIdleCallback
 * fiable : on se fonde sur la dernière touche ou le dernier geste.
 */

let lastInput = 0;
let installed = false;

function install() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const mark = () => (lastInput = Date.now());
  for (const ev of ["keydown", "pointerdown", "wheel", "touchstart"]) window.addEventListener(ev, mark, { capture: true, passive: true });
}

/** Instant (ms) de la dernière interaction : touche, clic, molette, toucher. */
export function lastInteraction(): number {
  install();
  return lastInput;
}

/** Rend la main au navigateur (touches, affichage) avant de continuer. */
export function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Attend que l'utilisateur soit inactif depuis `quietMs` et que la page soit visible, puis rend
 * la main une fois. Les minuteries sont gelées quand la page est cachée : rien ne tourne alors.
 */
export async function whenIdle(quietMs: number): Promise<void> {
  install();
  for (;;) {
    const wait = lastInput + quietMs - Date.now();
    if (wait <= 0 && !(typeof document !== "undefined" && document.hidden)) break;
    await new Promise((resolve) => setTimeout(resolve, Math.max(wait, 250)));
  }
  await yieldToMain();
}
