import { create } from "zustand";
import { usePlayer } from "../store/player";
import { useSettings } from "../store/settings";
import { channelGroups, ADULT_GROUP } from "./parental";

/**
 * Statistiques de visionnage, calculées et gardées sur l'appareil (rien n'est envoyé) :
 * temps par jour et par profil, contenus et catégories les plus regardés, santé des sources
 * (démarrages, temps de démarrage, échecs, bascules vers une autre copie).
 */

const KEY = "myiptv-stats";
/** Pas de comptage : une lecture est vérifiée toutes les 10 s. */
const TICK_S = 10;
const KEEP_DAYS = 120;
const MAX_ITEMS = 300;
const MAX_CHANNELS = 500;

export type StatKind = "live" | "vod";

export interface ItemStat {
  title: string;
  kind: StatKind;
  /** Sous-type (film, série, radio…) pour les contenus de la bibliothèque. */
  sub?: string;
  group?: string;
  adult?: boolean;
  seconds: number;
  last: number;
}

export interface ProfileStats {
  /** Secondes par jour (« 2026-12-19 ») et par type. */
  days: Record<string, { live: number; vod: number }>;
  items: Record<string, ItemStat>;
  /** Secondes par catégorie (groupe de chaîne, catégorie ou premier genre d'un film). */
  groups: Record<string, { seconds: number; adult?: boolean }>;
}

export interface SourceHealth {
  starts: number;
  failures: number;
  /** Somme des temps de démarrage réussis (ms), pour la moyenne. */
  startMs: number;
  switches: number;
}

export interface ChannelHealth {
  name: string;
  ok: number;
  fail: number;
  adult?: boolean;
  last: number;
}

export interface StatsData {
  version: 1;
  since: number;
  profiles: Record<string, ProfileStats>;
  sources: Record<string, SourceHealth>;
  channels: Record<string, ChannelHealth>;
}

const empty = (): StatsData => ({ version: 1, since: Date.now(), profiles: {}, sources: {}, channels: {} });

function load(): StatsData {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (d?.version === 1) return d;
  } catch {
    /* statistiques absentes ou illisibles */
  }
  return empty();
}

export const useStats = create<{ data: StatsData; clear(profileId?: string): void }>((set, get) => ({
  data: load(),
  clear(profileId) {
    const data = profileId ? { ...get().data, profiles: { ...get().data.profiles, [profileId]: { days: {}, items: {}, groups: {} } } } : empty();
    set({ data });
    persist(data, true);
  },
}));

let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** Enregistrement groupé (au plus toutes les 30 s) : l'écriture est synchrone et coûteuse. */
function persist(data: StatsData, now = false) {
  clearTimeout(saveTimer);
  const write = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
    } catch {
      /* stockage plein : les statistiques restent en mémoire */
    }
  };
  if (now) write();
  else saveTimer = setTimeout(write, 30_000);
}

export function dayKey(t = Date.now()): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Garde les plus récents / les plus regardés au-delà du plafond. */
function prune<T extends { last: number }>(rec: Record<string, T>, max: number): Record<string, T> {
  const keys = Object.keys(rec);
  if (keys.length <= max) return rec;
  return Object.fromEntries(keys.sort((a, b) => rec[b].last - rec[a].last).slice(0, max).map((k) => [k, rec[k]]));
}

function update(fn: (d: StatsData) => void) {
  const data = structuredCloneSafe(useStats.getState().data);
  fn(data);
  useStats.setState({ data });
  persist(data);
}

function structuredCloneSafe(d: StatsData): StatsData {
  return JSON.parse(JSON.stringify(d));
}

/** Ce qui est en lecture, décrit pour les statistiques. */
function current(): { key: string; item: Omit<ItemStat, "seconds" | "last">; source?: string } | null {
  const { channel, media, streams, streamIndex } = usePlayer.getState();
  if (media) {
    const it = media.item;
    return {
      key: `v:${it.id}`,
      item: { title: it.title, kind: "vod", sub: it.kind, group: it.category ?? it.genres?.[0], adult: !!it.adult },
      source: it.sourceId,
    };
  }
  if (channel) {
    const g = channelGroups(channel)[0];
    return {
      key: `c:${channel.id}`,
      item: { title: channel.name, kind: "live", group: g === ADULT_GROUP ? undefined : g, adult: !!channel.adult },
      source: streams[streamIndex]?.channel.sourceId ?? channel.sourceId,
    };
  }
  return null;
}

/** Ajoute `seconds` de visionnage au profil actif (fonction pure exportée pour les tests). */
export function addWatch(data: StatsData, profileId: string, key: string, item: Omit<ItemStat, "seconds" | "last">, seconds: number, now = Date.now()) {
  const p = (data.profiles[profileId] ??= { days: {}, items: {}, groups: {} });
  const day = (p.days[dayKey(now)] ??= { live: 0, vod: 0 });
  day[item.kind] += seconds;
  const it = (p.items[key] ??= { ...item, seconds: 0, last: now });
  it.seconds += seconds;
  it.last = now;
  it.title = item.title;
  if (item.group) {
    const g = (p.groups[item.group] ??= { seconds: 0, adult: item.adult });
    g.seconds += seconds;
  }
  p.items = prune(p.items, MAX_ITEMS);
  const days = Object.keys(p.days).sort();
  for (const d of days.slice(0, Math.max(0, days.length - KEEP_DAYS))) delete p.days[d];
}

/** Démarre le comptage ; renvoie la fonction d'arrêt. */
export function installStats(): () => void {
  let playToken = -1;
  let startAt = 0;
  let started = false;
  let lastIndex = 0;
  let failedToken = -1;

  // Temps de visionnage : seulement quand l'image avance vraiment (pas en pause, ni en échec).
  const tick = setInterval(() => {
    const v = document.querySelector(".player video") as HTMLVideoElement | null;
    const profileId = useSettings.getState().activeProfileId;
    const cur = current();
    if (!v || v.paused || v.ended || v.readyState < 2 || !profileId || !cur) return;
    update((d) => addWatch(d, profileId, cur.key, cur.item, TICK_S));
  }, TICK_S * 1000);

  // Santé des sources : temps jusqu'à la première image, échecs, bascules.
  const unsub = usePlayer.subscribe((s) => {
    if (s.token !== playToken && (s.channel || s.media)) {
      playToken = s.token;
      startAt = performance.now();
      started = false;
      lastIndex = s.streamIndex;
    }
    const cur = current();
    if (!cur?.source) return;
    if (s.streamIndex > lastIndex) {
      lastIndex = s.streamIndex;
      update((d) => void ((d.sources[cur.source!] ??= { starts: 0, failures: 0, startMs: 0, switches: 0 }).switches += 1));
    }
    if (s.error && failedToken !== s.token) {
      failedToken = s.token;
      update((d) => {
        (d.sources[cur.source!] ??= { starts: 0, failures: 0, startMs: 0, switches: 0 }).failures += 1;
        if (s.channel) {
          const c = (d.channels[s.channel.id] ??= { name: s.channel.name, ok: 0, fail: 0, adult: !!s.channel.adult, last: 0 });
          c.fail += 1;
          c.last = Date.now();
          d.channels = prune(d.channels, MAX_CHANNELS);
        }
      });
    }
  });
  const onPlaying = (e: Event) => {
    if (started || !(e.target as Element).closest?.(".player")) return;
    started = true;
    const ms = performance.now() - startAt;
    const cur = current();
    const ch = usePlayer.getState().channel;
    if (!cur?.source) return;
    update((d) => {
      const h = (d.sources[cur.source!] ??= { starts: 0, failures: 0, startMs: 0, switches: 0 });
      h.starts += 1;
      h.startMs += Math.min(ms, 60_000);
      if (ch) {
        const c = (d.channels[ch.id] ??= { name: ch.name, ok: 0, fail: 0, adult: !!ch.adult, last: 0 });
        c.ok += 1;
        c.last = Date.now();
      }
    });
  };
  // Les événements des médias ne remontent pas : écoute en phase de capture.
  document.addEventListener("playing", onPlaying, true);
  const flush = () => document.hidden && persist(useStats.getState().data, true);
  document.addEventListener("visibilitychange", flush);
  return () => {
    clearInterval(tick);
    unsub();
    document.removeEventListener("playing", onPlaying, true);
    document.removeEventListener("visibilitychange", flush);
    persist(useStats.getState().data, true);
  };
}
