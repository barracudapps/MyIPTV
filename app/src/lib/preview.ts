import { create } from "zustand";
import type { Channel } from "../types";
import { usePlayer } from "../store/player";
import { useSettings } from "../store/settings";
import { isTvDevice } from "./compat";

/**
 * Aperçu au survol ou au focus de la télécommande : après un court délai, la chaîne (ou la
 * bande-annonce) se lance en petit et sans le son, et s'arrête dès que le focus part. Un seul
 * aperçu à la fois, jamais pendant une lecture ni pour un contenu adulte.
 */
export type PreviewTarget = { kind: "channel"; channel: Channel } | { kind: "trailer"; youtubeKey: string };

interface PreviewState {
  target: PreviewTarget | null;
  rect: DOMRect | null;
  key: string | null;
}

export const usePreview = create<PreviewState>(() => ({ target: null, rect: null, key: null }));

const DELAY_MS = 1200;
let timer: ReturnType<typeof setTimeout> | undefined;
let pendingKey: string | null = null;

function enabled(): boolean {
  const p = usePlayer.getState();
  // TV : un seul décodeur vidéo matériel et un processeur modeste ; aperçus seulement si demandés.
  const pref = useSettings.getState().playback.preview;
  return (isTvDevice ? pref === true : pref !== false) && !p.channel && !p.media && !document.hidden;
}

export function clearPreview(key?: string) {
  if (key && pendingKey !== key && usePreview.getState().key !== key) return;
  clearTimeout(timer);
  pendingKey = null;
  if (usePreview.getState().target) usePreview.setState({ target: null, rect: null, key: null });
}

function schedule(el: HTMLElement, key: string, target: PreviewTarget) {
  clearPreview();
  if (!enabled()) return;
  pendingKey = key;
  timer = setTimeout(() => {
    if (pendingKey !== key || !el.isConnected || !enabled()) return;
    usePreview.setState({ target, rect: el.getBoundingClientRect(), key });
  }, DELAY_MS);
}

/** Gestionnaires à poser sur l'élément déclencheur (souris et focus de la télécommande). */
export function previewHandlers(key: string, target: PreviewTarget | null) {
  if (!target || (target.kind === "channel" && target.channel.adult)) return {};
  const start = (e: { currentTarget: HTMLElement }) => schedule(e.currentTarget, key, target);
  const stop = () => clearPreview(key);
  return { onMouseEnter: start, onMouseLeave: stop, onFocus: start, onBlur: stop };
}

// Tout départ (défilement, fenêtre cachée, lecture lancée) coupe l'aperçu.
if (typeof window !== "undefined") {
  addEventListener("scroll", () => clearPreview(), true);
  document.addEventListener("visibilitychange", () => document.hidden && clearPreview());
  usePlayer.subscribe((s) => (s.channel || s.media) && clearPreview());
}
