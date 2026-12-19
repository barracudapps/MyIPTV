import { channelIds, groupChannels } from "../lib/variants";
import { startTask } from "./activity";
import { t, plural } from "../lib/t";
import { withContent } from "../lib/playlists";
import { create } from "zustand";
import { getBackend, isTauri } from "../platform";
import type { Channel, EpgStats, Programme, Source } from "../types";
import { errorMessage, nowSec } from "../lib/util";
import { useSettings } from "./settings";
import { autoGuideUrls, filterEpgUrls } from "../lib/languages";

interface LibraryState {
  channels: Channel[];
  byId: Map<string, Channel>;
  loading: boolean;
  epgLoading: boolean;
  errors: Record<string, string>;
  epgStats: EpgStats | null;
  epgUrls: string[];
  /** Cache des programmes : chaîne -> liste, et fenêtre déjà chargée. */
  programmes: Record<string, Programme[]>;
  loadedRange: Record<string, [number, number]>;
  epgVersion: number;
  /** Nombre de contenus par section (films, séries…). */
  vodCounts: Record<string, number>;
  /** Incrémenté à chaque rechargement : invalide les vues de la bibliothèque. */
  libraryVersion: number;

  loadAll(force?: boolean): Promise<void>;
  loadEpg(force?: boolean): Promise<void>;
  ensureProgrammes(channels: Channel[], from: number, to: number): Promise<void>;
}

/** Chaînes dont les programmes restent en mémoire (le guide et les vignettes en redemandent au besoin). */
const MAX_GUIDE_CHANNELS = 1500;
/** Sources chargées en parallèle. */
const LOAD_CONCURRENCY = 6;
let loadGeneration = 0;

/** Résultat brut par source, gardé pour ne recharger que les sources nouvelles ou modifiées. */
interface LoadedSource {
  signature: string;
  channels: Channel[];
  epgUrls: string[];
  vodCounts: Record<string, number>;
  error?: string;
}
const loaded = new Map<string, LoadedSource>();
/** Chaînes déjà reçues d'une source encore en chargement (affichées au fur et à mesure). */
const partials = new Map<string, Channel[]>();
/** Intervalle minimal entre deux affichages intermédiaires (regroupement des copies compris). */
const PARTIAL_PUBLISH_MS = 600;
/** Guides du dernier chargement du guide : inutile de le relire s'ils n'ont pas changé. */
let lastEpgKey = "";

/** Ce qui change le contenu d'une source (pas son nom ni son état d'affichage). */
function sourceSignature(s: Source): string {
  const { name: _n, enabled: _e, addedAt: _a, risk: _r, ...rest } = s as Source & Record<string, unknown>;
  const r = rest as Record<string, unknown>;
  if (s.kind === "m3uText") {
    delete r.content;
    delete r.contentStored;
  }
  return JSON.stringify(r);
}

function canFetchGuides(): boolean {
  const w = window as unknown as { tizen?: unknown; webOS?: unknown; PalmSystem?: unknown };
  return isTauri || !!w.tizen || !!w.webOS || !!w.PalmSystem || location.protocol === "file:";
}

/** Assemble les chaînes de toutes les sources chargées, dans l'ordre des sources. */
function publish(set: (fn: (s: LibraryState) => Partial<LibraryState>) => void, sources: Source[], intermediate = false) {
  const includeUnverified = useSettings.getState().playback.includeUnverified;
  const all: Channel[] = [];
  const epgUrls: string[] = [];
  const vodCounts: Record<string, number> = {};
  const errors: Record<string, string> = {};
  for (const s of sources) {
    const partial = partials.get(s.id);
    const r = loaded.get(s.id) ?? (partial ? { signature: "", channels: partial, epgUrls: [], vodCounts: {} } : undefined);
    if (!r) continue;
    if (r.error) errors[s.id] = r.error;
    // Listes intégrées : un flux servi depuis une adresse IP brute est le plus souvent un relais
    // non officiel d'une chaîne ; écarté sauf choix contraire de l'utilisateur.
    all.push(...(!s.builtin || includeUnverified ? r.channels : r.channels.filter((c) => !/^https?:\/\/\d{1,3}(\.\d{1,3}){3}[:/]/.test(c.url))));
    epgUrls.push(...r.epgUrls);
    for (const [k, n] of Object.entries(r.vodCounts)) vodCounts[k] = (vodCounts[k] ?? 0) + n;
  }
  // Guides limités aux pays des langues favorites de tous les profils.
  const langs = [...new Set(useSettings.getState().profiles.flatMap((p) => p.languages))];
  // Guides par pays : seulement là où ils sont lisibles (le navigateur seul est bloqué par CORS).
  const autoGuide = useSettings.getState().playback.autoEpg !== false && canFetchGuides() && all.some((c) => c.tvgId);
  // Copies d'une même chaîne (sources, qualités) regroupées sous une seule entrée.
  const grouped = groupChannels(all);
  const byId = new Map<string, Channel>();
  for (const c of grouped) for (const id of channelIds(c)) byId.set(id, c);
  set((st) => ({
    channels: grouped,
    byId,
    errors,
    loading: intermediate,
    vodCounts,
    libraryVersion: st.libraryVersion + 1,
    epgUrls: filterEpgUrls([...new Set([...epgUrls, ...(autoGuide ? autoGuideUrls(langs) : [])])], langs),
  }));
}

export const useLibrary = create<LibraryState>()((set, get) => ({
  channels: [],
  byId: new Map(),
  loading: false,
  epgLoading: false,
  errors: {},
  epgStats: null,
  epgUrls: [],
  programmes: {},
  loadedRange: {},
  epgVersion: 0,
  vodCounts: {},
  libraryVersion: 0,

  async loadAll(force = false) {
    // Un nouveau chargement remplace le précédent : celui-ci s'arrête. Les sources déjà
    // chargées restent acquises, le suivant ne refait que ce qui manque.
    const gen = ++loadGeneration;
    const current = () => gen === loadGeneration;
    const backend = await getBackend();
    const all_sources = useSettings.getState().sources;
    const sources = all_sources.filter((s) => s.enabled);
    const wanted = new Set(sources.map((s) => s.id));

    // Sources retirées ou désactivées : libérées du backend (le cache disque est conservé).
    for (const id of [...loaded.keys()]) if (!wanted.has(id)) loaded.delete(id);
    await Promise.all(all_sources.filter((s) => !s.enabled).map((s) => backend.removeSource(s.id, false).catch(() => undefined)));

    // Seules les sources nouvelles ou dont la configuration a changé sont (re)chargées.
    const pending = sources.filter((s) => force || loaded.get(s.id)?.signature !== sourceSignature(s));
    if (!pending.length && !force) {
      publish(set, sources);
      if (get().epgUrls.join() !== lastEpgKey) await get().loadEpg();
      return;
    }
    set({ loading: true });
    const task = startTask(pending.length === sources.length ? t("Chargement des sources") : t("Chargement des nouvelles sources"), { done: 0, total: pending.length });
    // Quelques sources à la fois : des centaines en même temps saturent le réseau et l'app.
    // Une source en échec n'empêche pas les autres.
    const queue = [...pending];
    // Affichage au fur et à mesure : chaque source terminée, et chaque lot de chaînes d'une
    // grande liste, est publié sans attendre les autres (au plus toutes les 600 ms).
    let lastPublish = 0;
    let publishCost = 0;
    let publishTimer: ReturnType<typeof setTimeout> | undefined;
    const publishSoon = () => {
      if (publishTimer) return;
      // Publication proportionnée à son coût : regrouper des dizaines de milliers de chaînes prend
      // plus d'une seconde sur une TV ; à 600 ms d'intervalle le fil principal ne respirait plus.
      const wait = Math.max(0, lastPublish + Math.max(PARTIAL_PUBLISH_MS, publishCost * 4) - Date.now());
      publishTimer = setTimeout(() => {
        publishTimer = undefined;
        if (!current()) return;
        const started = Date.now();
        publish(set, sources, true);
        lastPublish = Date.now();
        publishCost = lastPublish - started;
      }, wait);
    };
    const worker = async () => {
      for (let s = queue.shift(); s && current(); s = queue.shift()) {
        const src = s;
        try {
          task.update({ detail: src.name });
          const r = await backend.loadSource(await withContent(src), force, (p) => {
            if (!current()) return;
            const list = [...(partials.get(src.id) ?? []), ...p.channels];
            partials.set(src.id, list);
            task.update({ detail: `${src.name} · ${plural(list.length, "{n} chaîne", "{n} chaînes")}${p.total ? ` (${Math.round((p.done / p.total) * 100)} %)` : ""}` });
            publishSoon();
          });
          loaded.set(s.id, { signature: sourceSignature(s), channels: r.channels, epgUrls: r.epgUrls, vodCounts: r.vodCounts ?? {} });
        } catch (e) {
          loaded.set(s.id, { signature: sourceSignature(s), channels: [], epgUrls: [], vodCounts: {}, error: errorMessage(e) });
        } finally {
          partials.delete(src.id);
          task.step();
          if (queue.length || pendingWorkers > 1) publishSoon();
        }
      }
    };
    let pendingWorkers = Math.min(LOAD_CONCURRENCY, queue.length);
    await Promise.all(Array.from({ length: pendingWorkers }, () => worker().finally(() => pendingWorkers--)));
    clearTimeout(publishTimer);
    task.end();
    if (!current()) return;
    publish(set, sources);
    // Le guide n'est relu que si ses adresses ont changé ou si de nouvelles chaînes peuvent s'y rattacher.
    const newChannels = pending.some((p) => loaded.get(p.id)?.channels.length);
    if (force || newChannels || get().epgUrls.join() !== lastEpgKey) await get().loadEpg(force);
  },

  async loadEpg(force = false) {
    const urls = get().epgUrls;
    if (!urls.length) {
      set({ epgStats: null });
      return;
    }
    lastEpgKey = urls.join();
    set({ epgLoading: true });
    const task = startTask(t("Guide des programmes"), { detail: plural(urls.length, "{n} guide à lire", "{n} guides à lire") });
    try {
      const backend = await getBackend();
      const stats = await backend.loadEpg(urls, force);
      set((s) => ({ epgStats: stats, programmes: {}, loadedRange: {}, epgVersion: s.epgVersion + 1 }));
    } catch (e) {
      set({ epgStats: { channels: 0, programmes: 0, errors: [errorMessage(e)] } });
    } finally {
      task.end();
      set({ epgLoading: false });
    }
  },

  async ensureProgrammes(channels, from, to) {
    const { loadedRange } = get();
    const missing = channels.filter((c) => {
      const r = loadedRange[c.id];
      return !r || r[0] > from || r[1] < to;
    });
    if (!missing.length) return;
    // Fenêtre élargie pour limiter les allers-retours.
    const f = Math.min(from, nowSec() - 6 * 3600);
    const t = Math.max(to, nowSec() + 24 * 3600);
    const backend = await getBackend();
    // Les copies regroupées n'intéressent pas le guide : inutile de les transmettre.
    const res = await backend.programmes(missing.map(({ variants: _v, ...c }) => c), f, t);
    set((s) => {
      const programmes: Record<string, Programme[]> = { ...s.programmes };
      const loadedRange = { ...s.loadedRange };
      // Les chaînes vues récemment passent en fin de liste ; les plus anciennes sont oubliées au-delà du plafond.
      for (const c of missing) {
        delete programmes[c.id];
        delete loadedRange[c.id];
        programmes[c.id] = res[c.id] ?? [];
        loadedRange[c.id] = [f, t];
      }
      const keys = Object.keys(programmes);
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_GUIDE_CHANNELS))) {
        delete programmes[k];
        delete loadedRange[k];
      }
      return { programmes, loadedRange };
    });
  },
}));
