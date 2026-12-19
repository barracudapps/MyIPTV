import { create } from "zustand";
import { isTauri } from "../platform";
import { compareVersions, fetchLatestRelease, RELEASES_PAGE, type ReleaseInfo } from "./release";

/**
 * Mises à jour depuis les releases publiées sur GitHub :
 * - bureau : module Tauri (paquet signé téléchargé, installé, application relancée) ;
 * - Android (installé hors store) : APK de la release téléchargé, vérifié puis confié à l'installeur ;
 * - TV et navigateur : une application installée par paquet ne peut pas se remplacer seule,
 *   la nouvelle version est seulement annoncée avec la marche à suivre.
 */
export type UpdateMode = "desktop" | "android" | "notify";

const isAndroid = typeof navigator !== "undefined" && /android/i.test(navigator.userAgent);
export const updateMode: UpdateMode = isTauri ? (isAndroid ? "android" : "desktop") : "notify";
/** Rétrocompatibilité : installation automatique possible (bureau, Android). */
export const canUpdate = updateMode !== "notify";

/** Plateforme TV de la version web, pour la marche à suivre. */
export function tvPlatform(): "tizen" | "webos" | "browser" {
  const w = window as unknown as { tizen?: unknown; webOS?: unknown; PalmSystem?: unknown };
  if (w.tizen) return "tizen";
  if (w.webOS || w.PalmSystem) return "webos";
  return "browser";
}

const AUTO_KEY = "myiptv-updates-auto";

export function autoCheckEnabled(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setAutoCheck(on: boolean) {
  try {
    localStorage.setItem(AUTO_KEY, on ? "on" : "off");
  } catch {
    /* préférence facultative */
  }
}

type Update = Awaited<ReturnType<typeof import("@tauri-apps/plugin-updater").check>>;

interface AndroidBridge {
  installApk(path: string): string;
  canInstall(): boolean;
}
const androidBridge = () => (window as unknown as { MyIptvAndroid?: AndroidBridge }).MyIptvAndroid;

interface UpdateState {
  status: "idle" | "checking" | "none" | "available" | "downloading" | "ready" | "permission" | "error";
  version?: string;
  notes?: string;
  page: string;
  progress: number;
  error?: string;
  update?: NonNullable<Update>;
  release?: ReleaseInfo;
  check(): Promise<void>;
  install(): Promise<void>;
}

async function latestRelease(): Promise<ReleaseInfo> {
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<ReleaseInfo>("latest_release");
  }
  return fetchLatestRelease();
}

export const useUpdates = create<UpdateState>((set, get) => ({
  status: "idle",
  progress: 0,
  page: RELEASES_PAGE,
  async check() {
    if (get().status === "checking" || get().status === "downloading") return;
    set({ status: "checking", error: undefined });
    try {
      if (updateMode === "desktop") {
        const { check } = await import("@tauri-apps/plugin-updater");
        const update = await check({ timeout: 15_000 });
        if (update) set({ status: "available", update, version: update.version, notes: update.body ?? undefined });
        else set({ status: "none" });
        return;
      }
      const release = await latestRelease();
      const newer = compareVersions(release.version, __APP_VERSION__) > 0;
      // Android : sans APK dans la release, rien à installer (la version est quand même annoncée).
      set({ status: newer ? "available" : "none", release, version: release.version, notes: release.notes, page: release.page });
    } catch (e) {
      set({ status: "error", error: e instanceof Error ? e.message : String(e) });
    }
  },
  async install() {
    if (updateMode === "notify") return;
    if (updateMode === "android") return installAndroid(set, get);
    const update = get().update;
    if (!update) return;
    set({ status: "downloading", progress: 0 });
    try {
      let total = 0;
      let done = 0;
      await update.downloadAndInstall((ev) => {
        if (ev.event === "Started") total = ev.data.contentLength ?? 0;
        else if (ev.event === "Progress") {
          done += ev.data.chunkLength;
          set({ progress: total ? done / total : 0 });
        }
      });
      set({ status: "ready" });
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (e) {
      set({ status: "error", error: e instanceof Error ? e.message : String(e) });
    }
  },
}));

/** APK téléchargé une fois par session : une seconde tentative (après autorisation) le réutilise. */
let downloadedApk: { version: string; path: string } | null = null;

async function installAndroid(set: (p: Partial<UpdateState>) => void, get: () => UpdateState) {
  const { release } = get();
  const bridge = androidBridge();
  if (!release?.apk || !bridge) {
    set({ status: "error", error: "APK absent de la release" });
    return;
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    if (downloadedApk?.version !== release.version) {
      set({ status: "downloading", progress: 0 });
      const { listen } = await import("@tauri-apps/api/event");
      const unlisten = await listen<number>("update-progress", (e) => set({ progress: e.payload }));
      try {
        const path = await invoke<string>("download_apk", { url: release.apk.url, size: release.apk.size });
        downloadedApk = { version: release.version, path };
      } finally {
        unlisten();
      }
    }
    const res = bridge.installApk(downloadedApk!.path);
    if (res === "ok") set({ status: "ready" });
    else if (res === "permission") set({ status: "permission" });
    else set({ status: "error", error: res });
  } catch (e) {
    set({ status: "error", error: e instanceof Error ? e.message : String(e) });
  }
}
