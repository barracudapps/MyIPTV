/**
 * Télécommandes de téléviseurs : Samsung Tizen ne transmet les touches multimédia
 * qu'après les avoir déclarées ; LG webOS envoie Retour (461) déjà géré par la navigation.
 */
type TizenInput = { tvinputdevice?: { registerKey(name: string): void } };

const TIZEN_KEYS = ["MediaPlayPause", "MediaPlay", "MediaPause", "MediaStop", "MediaFastForward", "MediaRewind", "ChannelUp", "ChannelDown", "ColorF0Red", "ColorF1Green", "ColorF2Yellow", "ColorF3Blue", "Info", "PreCh"];

/**
 * Navigateurs sans `:focus-visible` (Tizen 4 = Chromium 56) : la règle CSS entière est ignorée,
 * donc l'élément sélectionné à la télécommande n'était pas mis en évidence. On marque la page
 * pour activer les copies `:focus` des règles (générées au build, voir vite.config.ts).
 */
export function markFocusVisibleSupport() {
  try {
    document.querySelector(":focus-visible");
  } catch {
    document.documentElement.classList.add("no-fv");
  }
}

const ARROWS: Record<number, string> = { 37: "ArrowLeft", 38: "ArrowUp", 39: "ArrowRight", 40: "ArrowDown" };

export function installTvRemote() {
  markFocusVisibleSupport();
  const tizen = (window as unknown as { tizen?: TizenInput }).tizen;
  if (tizen?.tvinputdevice) {
    for (const key of TIZEN_KEYS) {
      try {
        tizen.tvinputdevice.registerKey(key);
      } catch {
        // Touche absente de ce modèle.
      }
    }
  }
  // Codes Tizen des touches multimédia -> noms standard, pour réutiliser les raccourcis du lecteur.
  const map: Record<number, string> = { 403: "ColorF0Red", 404: "ColorF1Green", 405: "ColorF2Yellow", 406: "ColorF3Blue", 457: "Info", 10252: "MediaPlayPause", 415: "MediaPlay", 19: "MediaPause", 417: "MediaFastForward", 412: "MediaRewind", 413: "MediaStop", 427: "ChannelUp", 428: "ChannelDown", 10190: "PreCh", 33: "ChannelUp", 34: "ChannelDown" };
  window.addEventListener(
    "keydown",
    (e) => {
      // Flèches des télécommandes rapportées « Left », « Up »… ou « Unidentified » par certains
      // moteurs de TV : renvoyées sous leur nom standard, sinon la navigation ne les voyait pas.
      const arrow = ARROWS[e.keyCode];
      if (arrow && e.key !== arrow && e.isTrusted) {
        e.preventDefault();
        e.stopPropagation();
        (e.target ?? window).dispatchEvent(new KeyboardEvent("keydown", { key: arrow, bubbles: true, cancelable: true }));
        return;
      }
      const name = map[e.keyCode];
      if (name && e.key !== name && !e.key.startsWith("Page")) {
        e.preventDefault();
        window.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
      }
    },
    true,
  );
}

type TizenApp = { application?: { getCurrentApplication(): { exit(): void } } };
let backAt = 0;

/**
 * Retour sur l'écran d'accueil d'une TV : un second appui dans les 2 secondes quitte
 * l'application (règle des TV Samsung). Renvoie `false` hors TV (le système décide).
 */
export function backAtHome(toast: (text: string) => void, message: string): boolean {
  const tizen = (window as unknown as { tizen?: TizenApp }).tizen;
  const webos = (window as unknown as { webOS?: { platformBack?: () => void } }).webOS;
  if (!tizen?.application && !webos?.platformBack) return false;
  if (Date.now() - backAt < 2000) {
    try {
      if (tizen?.application) tizen.application.getCurrentApplication().exit();
      else webos?.platformBack?.();
    } catch {
      // Sortie refusée par le système : rien à faire.
    }
    return true;
  }
  backAt = Date.now();
  toast(message);
  return true;
}
