import { lazy, Suspense, useEffect, useRef } from "react";
import { removeDuplicateSources, useActiveProfile, useSettings, themeFor } from "./store/settings";
import { useLibrary } from "./store/library";
import { usePlayer } from "./store/player";
import { useUi } from "./store/ui";
import { applyTheme, BUILTIN_THEMES } from "./lib/themes";
import { focusScreen, installSpatialNavigation } from "./lib/spatial";
import { backAtHome } from "./lib/tv";
import { isTvDevice } from "./lib/compat";
import { offerPhonePairingOnce, openPhonePairing, PhonePairing } from "./components/PhonePairing";
import { isTauri } from "./platform";
import { channelAccess } from "./lib/parental";
import { Nav } from "./components/Nav";
import { LiveView } from "./components/LiveView";
import { ProfilePicker } from "./components/ProfilePicker";
import { Player } from "./components/Player";
import { PinDialog, Toasts } from "./components/Dialogs";
import { VodView } from "./components/VodView";
import { useRecordings } from "./store/recordings";
import { FunLayer, Mascot } from "./components/Mascot";
import { installEasterEggs } from "./lib/fun";
import { preloadEngines } from "./lib/engines";
import { importHistory } from "./lib/trakt";
import { ActivityBar } from "./components/ActivityIndicator";
import { UpdateBanner } from "./components/Updates";
import { PreviewLayer } from "./components/PreviewLayer";
import { ReminderAlerts } from "./components/Reminders";
import { installRemote } from "./lib/remote";
import { installHandoff } from "./lib/handoff";
import { installStats } from "./lib/stats";
import type { VodKind } from "./types";
import { t } from "./lib/t";

// Écrans secondaires chargés à la première ouverture : démarrage plus rapide sur TV.
const GuideView = lazy(() => import("./components/GuideView").then((m) => ({ default: m.GuideView })));
const SearchView = lazy(() => import("./components/SearchView").then((m) => ({ default: m.SearchView })));
const SourcesView = lazy(() => import("./components/SourcesView").then((m) => ({ default: m.SourcesView })));
const SettingsView = lazy(() => import("./components/SettingsView").then((m) => ({ default: m.SettingsView })));
const MultiView = lazy(() => import("./components/MultiView").then((m) => ({ default: m.MultiView })));
// Fiche et filmographie : chargées à la première ouverture d'un contenu.
const DetailView = lazy(() => import("./components/DetailView").then((m) => ({ default: m.DetailView })));
const PersonDialog = lazy(() => import("./components/DetailView").then((m) => ({ default: m.PersonDialog })));
const RecordingsView = lazy(() => import("./components/RecordingsView").then((m) => ({ default: m.RecordingsView })));

let startupDedupeDone = false;

/** Nom de l'écran affiché, pour la mémoire du focus de la télécommande. */
function screenKey() {
  const ui = useUi.getState();
  if (ui.person) return "person";
  if (ui.detailId != null) return `detail:${ui.detailId}`;
  return `view:${ui.view}`;
}

export default function App() {
  const profile = useActiveProfile();
  const custom = useSettings((s) => s.customThemes);
  const view = useUi((s) => s.view);
  const hasDetail = useUi((s) => s.detailId != null);
  const hasPerson = useUi((s) => s.person != null);
  const sourcesKey = useSettings((s) => s.sources.map((x) => x.id + x.enabled).join());

  useEffect(() => applyTheme(profile ? themeFor(profile, custom) : BUILTIN_THEMES[0]), [profile, custom]);

  // (Re)chargement des chaînes au démarrage et quand les sources changent.
  // Léger délai : un import groupé ou un nettoyage modifie les sources plusieurs fois de suite,
  // un seul chargement suffit.
  useEffect(() => {
    const t = window.setTimeout(() => useLibrary.getState().loadAll(), 300);
    return () => window.clearTimeout(t);
  }, [sourcesKey]);

  useEffect(preloadEngines, []);
  useEffect(installRemote, []);
  useEffect(installHandoff, []);
  useEffect(installStats, []);

  // Mode Hacker : Ctrl (ou Cmd) + Maj + H.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        const on = !useSettings.getState().playback.hacker;
        useSettings.getState().setPlayback({ hacker: on });
        useUi.getState().toast(on ? t("Mode Hacker activé.") : t("Mode Hacker désactivé."), "info");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Trakt : historique importé une fois la bibliothèque chargée, au plus toutes les 6 heures.
  const libraryVersion = useLibrary((s) => s.libraryVersion);
  const traktProfile = profile?.trakt ? profile.id : null;
  useEffect(() => {
    if (!traktProfile || !libraryVersion) return;
    const last = useSettings.getState().profiles.find((p) => p.id === traktProfile)?.trakt?.lastImport ?? 0;
    if (Date.now() - last < 6 * 3600_000) return;
    void importHistory().catch((e) => console.warn(`[trakt] import impossible : ${e}`));
  }, [traktProfile, libraryVersion]);

  // Doublons de sources créés par d'anciennes versions : retirés une fois au démarrage.
  useEffect(() => {
    if (startupDedupeDone) return;
    startupDedupeDone = true;
    removeDuplicateSources().then((names) => {
      if (!names.length) return;
      useUi.getState().toast(names.length === 1 ? t("Source en double retirée : « {name} ».", { name: names[0] }) : t("{n} sources en double retirées.", { n: names.length }), "info");
    });
  }, []);

  useEffect(() => {
    let warned = false;
    const onFull = () => {
      if (warned) return;
      warned = true;
      useUi.getState().toast(t("Stockage plein : vos derniers réglages n'ont pas pu être enregistrés."), "error");
    };
    window.addEventListener("myiptv-storage-full", onFull);
    return () => window.removeEventListener("myiptv-storage-full", onFull);
  }, []);

  const animations = useSettings((s) => s.fun.animations !== false);
  useEffect(() => void (document.documentElement.dataset.motion = animations ? "on" : "off"), [animations]);
  const textScale = useSettings((s) => s.fun.textScale ?? 1);
  const highContrast = useSettings((s) => !!s.fun.highContrast);
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--a11y-scale", String(textScale));
    root.dataset.contrast = highContrast ? "high" : "normal";
  }, [textScale, highContrast]);

  // Reprise de la dernière chaîne du profil.
  const resumed = useRef<string | null>(null);
  const channelsLoaded = useLibrary((s) => s.channels.length > 0);
  useEffect(() => {
    if (!profile || !channelsLoaded || resumed.current === profile.id) return;
    resumed.current = profile.id;
    const { playback, lastChannelId } = useSettings.getState();
    const ch = useLibrary.getState().byId.get(lastChannelId[profile.id] ?? "");
    const adult = { enabled: useSettings.getState().parental.adultEnabled, unlocked: false };
    if (playback.resumeLastChannel && ch && channelAccess(profile, ch, adult).ok) usePlayer.getState().play(ch);
  }, [profile, channelsLoaded]);

  // Télécommande / clavier : flèches, retour, recherche rapide.
  useEffect(
    () =>
      installSpatialNavigation((): boolean => {
        const ui = useUi.getState();
        if (ui.pin) return true;
        const player = usePlayer.getState();
        if (document.fullscreenElement) document.exitFullscreen();
        else if (document.querySelector("[data-modal]")) (document.querySelector("[data-modal] header .icon-btn") as HTMLElement | null)?.click();
        else if (document.querySelector("[data-player-scope]")) player.setMode("mini");
        else if (ui.person) useUi.setState({ person: null });
        else if (ui.detailId) useUi.setState({ detailId: null });
        else if (player.mode === "mini" && player.channel && ui.view === "live") player.setMode("docked");
        else if (ui.view !== "live") ui.setView("live");
        // Écran d'accueil : Retour rend la main au système (sortie de l'application sur Android ;
        // sur TV, second appui pour quitter).
        else return backAtHome((text) => ui.toast(text, "info"), t("Appuyez de nouveau sur Retour pour quitter."));
        return true;
      }, screenKey),
    [],
  );

  // Focus à l'arrivée sur chaque écran (et retour au dernier élément visité de cet écran).
  const detailId = useUi((s) => s.detailId);
  const personKey = useUi((s) => s.person?.name ?? "");
  useEffect(() => {
    if (!profile) return;
    const key = screenKey();
    const timer = window.setTimeout(() => {
      if (document.querySelector("[data-modal]")) return;
      const layers = document.querySelectorAll(".detail-backdrop");
      const container = hasPerson || detailId != null ? layers[layers.length - 1] ?? null : document.querySelector("main.main");
      focusScreen(key, container);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [view, detailId, personKey, hasPerson, profile]);

  // Touches de couleur de la télécommande : raccourcis (rappelés en bas de l'écran sur TV).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tg = e.target as HTMLElement;
      if (tg.tagName === "INPUT" || tg.tagName === "TEXTAREA" || useUi.getState().pin) return;
      const go = (v: Parameters<ReturnType<typeof useUi.getState>["setView"]>[0]) => {
        useUi.setState({ detailId: null, person: null });
        useUi.getState().setView(v);
      };
      switch (e.key) {
        case "ColorF0Red":
          go("guide");
          break;
        case "ColorF1Green":
          go("favorites");
          break;
        case "ColorF2Yellow":
          openPhonePairing();
          break;
        case "ColorF3Blue":
          go("search");
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (profile) offerPhonePairingOnce();
  }, [profile]);
  useEffect(() => installEasterEggs(), []);
  useEffect(() => {
    useRecordings.getState().refresh();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === "/" && t.tagName !== "INPUT" && t.tagName !== "TEXTAREA") {
        e.preventDefault();
        useUi.getState().setView("search");
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  if (!profile) {
    return (
      <>
        <ProfilePicker />
        <PinDialog />
        <Toasts />
        <FunLayer />
      </>
    );
  }

  return (
    <div className="app">
      <Nav />
      <main className="main">
        {view === "live" && <LiveView scope="all" />}
        {view === "favorites" && <LiveView scope="favorites" />}
        <Suspense fallback={null}>
        {view === "guide" && <GuideView />}
        {view === "multiview" && <MultiView />}
        {view === "search" && <SearchView />}
        {view === "sources" && <SourcesView />}
        {view === "settings" && <SettingsView />}
        {view.startsWith("vod:") && <VodView kind={view.slice(4) as VodKind} />}
        {view === "recordings" && <RecordingsView />}
        </Suspense>
      </main>
      <Player />
      <Suspense fallback={null}>
        {hasDetail && <DetailView />}
        {hasPerson && <PersonDialog />}
      </Suspense>
      <Mascot />
      <FunLayer />
      <PinDialog />
      <Toasts />
      <ActivityBar />
      <UpdateBanner />
      <PreviewLayer />
      <ReminderAlerts />
      {!isTauri && <PhonePairing />}
      {isTvDevice && <TvKeys />}
    </div>
  );
}

/** Rappel des touches de couleur (TV seulement, masqué en plein écran). */
function TvKeys() {
  return (
    <div className="tv-keys" aria-hidden="true">
      <span>
        <i className="tv-key-dot red" />
        {t("Guide")}
      </span>
      <span>
        <i className="tv-key-dot green" />
        {t("Favoris")}
      </span>
      <span>
        <i className="tv-key-dot yellow" />
        {t("Télécommande sur téléphone")}
      </span>
      <span>
        <i className="tv-key-dot blue" />
        {t("Recherche")}
      </span>
    </div>
  );
}
