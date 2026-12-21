import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { deletePlaylist, getPlaylist, putPlaylist } from "../lib/playlists";
import { contentHash, findDuplicate, sourceKey, uniqueName } from "../lib/sourceKey";
import { BUILTIN_THEMES, type Theme } from "../lib/themes";
import { DEFAULT_CHILD_RULES, DEFAULT_PLAYER_PREFS, type HistoryEntry, type PlayerPrefs, type Profile, type ProfileKind } from "../lib/parental";
import { builtinSources, deviceLanguage } from "../lib/languages";
import type { Source } from "../types";
import { uid } from "../lib/util";
import { t } from "../lib/t";

/** Empreinte du code parental par défaut « 0000 » (voir `hashPin`). */
export const DEFAULT_PIN_HASH = "7776507b75cd0a8780238f927f1c4a266e8a77815960f830be228835ffa250dd";

export interface ParentalSettings {
  pinHash?: string;
  /** Le code est encore « 0000 » : l'interface invite à le changer. */
  pinIsDefault: boolean;
  /** Les réglages (sources, profils, contrôle parental) exigent le code. */
  protectSettings: boolean;
  /** Quitter un profil enfant exige le code. */
  lockChildProfiles: boolean;
  /** Contenus pour adultes : masqués tant que l'administrateur ne les autorise pas. */
  adultEnabled: boolean;
}

export interface PlaybackSettings {
  timeshift: boolean;
  windowMinutes: number;
  resumeLastChannel: boolean;
  autoMiniPlayer: boolean;
  /** Épisode suivant enchaîné automatiquement. */
  autoNext: boolean;
  /** Sources intégrées : garder les flux servis depuis une simple adresse IP (souvent des relais non officiels). */
  includeUnverified?: boolean;
  /** Guides gratuits par pays ajoutés pour les chaînes sans guide (désactivé : `false`). */
  autoEpg?: boolean;
  /** Mode « Hacker » : mesures techniques par-dessus le lecteur. */
  hacker?: boolean;
  /** Aperçu muet d'une chaîne ou d'une bande-annonce au survol / au focus (absent = activé). */
  preview?: boolean;
  /** TV : langues des catégories de directs Xtream chargées (absent : langues des profils). */
  liveLanguages?: string[];
}

export interface MetaSettings {
  tmdb: string;
  omdb: string;
  /** Application Trakt de l'utilisateur (trakt.tv/oauth/applications). */
  traktClientId?: string;
  traktClientSecret?: string;
}

export type Chattiness = "quiet" | "normal" | "chatty";

export interface FunSettings {
  mascot: boolean;
  mascotName: string;
  mascotColor: string;
  /** Personnage choisi ; absent des réglages enregistrés avant son ajout. */
  mascotKind?: import("../components/Mascot").MascotKind;
  chattiness: Chattiness;
  sounds: boolean;
  soundVolume: number;
  confetti: boolean;
  zapEffect: boolean;
  seasonal: boolean;
  achievements: boolean;
  surprise: boolean;
  easterEggs: boolean;
  /** Animations de l'interface ; absent des réglages enregistrés avant son ajout (= activées). */
  animations?: boolean;
  /** Accessibilité (cet appareil) : agrandissement du texte, contraste renforcé. */
  textScale?: number;
  highContrast?: boolean;
}

export const DEFAULT_FUN: FunSettings = {
  mascot: true,
  mascotName: "Zapi",
  mascotColor: "#6d5dfc",
  mascotKind: "zapi",
  chattiness: "normal",
  sounds: false,
  soundVolume: 0.4,
  confetti: true,
  zapEffect: true,
  seasonal: true,
  achievements: true,
  surprise: true,
  easterEggs: true,
  animations: true,
};

export interface ProfileStats {
  zaps: number;
  plays: number;
  favorites: number;
  searches: number;
  nightOwl: number;
  radios: string[];
}

interface SettingsState {
  profiles: Profile[];
  activeProfileId: string | null;
  customThemes: Theme[];
  sources: Source[];
  parental: ParentalSettings;
  playback: PlaybackSettings;
  meta: MetaSettings;
  fun: FunSettings;
  /** Sections masquées du menu. */
  hiddenSections: string[];
  /** Mode test : listes d'exemple pour essayer l'ajout de sources. */
  testMode: boolean;
  setTestMode(v: boolean): void;
  lastChannelId: Record<string, string>;
  stats: Record<string, ProfileStats>;
  achievements: Record<string, Record<string, number>>;

  addProfile(name: string, kind: ProfileKind, age?: number): Profile;
  updateProfile(id: string, patch: Partial<Profile>): void;
  removeProfile(id: string): void;
  setActiveProfile(id: string | null): void;
  toggleFavorite(channelId: string): void;
  pushRecent(channelId: string): void;
  setLanguages(langs: string[]): void;
  toggleVodFavorite(itemId: string): void;
  /** Crée une collection (avec un premier contenu) et renvoie son identifiant. */
  createCollection(name: string, itemId?: string): string;
  toggleInCollection(collectionId: string, itemId: string): void;
  renameCollection(collectionId: string, name: string): void;
  deleteCollection(collectionId: string): void;
  rate(itemId: string, stars: number): void;
  recordProgress(entry: Omit<HistoryEntry, "updatedAt">): void;
  /** Retire un contenu de l'historique (et ses copies d'autres sources). */
  removeHistory(itemId: string | string[]): void;
  /** Vide l'historique, ou seulement celui d'une section (films, séries…). */
  clearHistory(kind?: string): void;
  removeRecent(channelIds: string[]): void;
  clearRecent(): void;
  setPlayerPrefs(patch: Partial<PlayerPrefs>): void;

  saveTheme(t: Theme): void;
  removeTheme(id: string): void;

  /** Ajoute la source ; faux si elle existe déjà (même liste, compte ou fichier). */
  addSource(s: Source): boolean;
  updateSource(id: string, patch: Partial<Source>): void;
  removeSource(id: string): void;

  setParental(patch: Partial<ParentalSettings>): void;
  setPlayback(patch: Partial<PlaybackSettings>): void;
  setMeta(patch: Partial<MetaSettings>): void;
  setFun(patch: Partial<FunSettings>): void;
  setHiddenSections(v: string[]): void;
  setLastChannel(profileId: string, channelId: string): void;
  bumpStat(key: keyof Omit<ProfileStats, "radios">, by?: number): void;
  addRadioCountry(country: string): void;
  unlockAchievement(id: string): boolean;
}

const AVATARS = ["🦊", "🐼", "🦁", "🐙", "🦄", "🐸", "🚀", "🎧", "🌵", "⚽"];
const COLORS = ["#6d5dfc", "#22c3ee", "#f97316", "#22c55e", "#e11d48", "#eab308"];
const EMPTY_STATS: ProfileStats = { zaps: 0, plays: 0, favorites: 0, searches: 0, nightOwl: 0, radios: [] };

function withDefaults(p: Partial<Profile> & Pick<Profile, "id" | "name" | "kind">): Profile {
  return {
    avatar: "🦊",
    color: COLORS[0],
    themeId: "nuit",
    favorites: [],
    recent: [],
    languages: [deviceLanguage()],
    vodFavorites: [],
    ratings: {},
    history: [],
    ...p,
    player: { ...DEFAULT_PLAYER_PREFS, ...p.player },
  };
}

/**
 * Stockage local qui ne lève pas d'erreur quand il est plein : l'action en cours
 * (ajout de source, réglage…) aboutit, et l'interface prévient l'utilisateur.
 */
export const safeLocalStorage: Storage = {
  get length() {
    return localStorage.length;
  },
  key: (i) => localStorage.key(i),
  getItem: (k) => localStorage.getItem(k),
  removeItem: (k) => localStorage.removeItem(k),
  clear: () => localStorage.clear(),
  setItem(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch (e) {
      console.error(`[réglages] enregistrement impossible (${(v.length / 1e6).toFixed(1)} Mo) : ${e}`);
      window.dispatchEvent(new CustomEvent("myiptv-storage-full"));
    }
  },
};

/**
 * Retire les sources en double (même liste, compte ou fichier). Les fichiers dont
 * l'empreinte manque sont relus pour la calculer. Renvoie les noms retirés.
 */
let dedupeRun: Promise<string[]> | null = null;

export function removeDuplicateSources(): Promise<string[]> {
  // Un seul nettoyage à la fois : un second appel concurrent attend le premier.
  dedupeRun ??= dedupeSources().finally(() => (dedupeRun = null));
  return dedupeRun;
}

async function dedupeSources(): Promise<string[]> {
  const { sources } = useSettings.getState();
  const hashes = new Map<string, string>();
  await Promise.all(
    sources.map(async (x) => {
      if (x.kind !== "m3uText" || x.contentHash) return;
      const content = x.content || (await getPlaylist(x.id).catch(() => undefined));
      if (content) hashes.set(x.id, contentHash(content));
    }),
  );
  const withHashes = sources.map((x) => (hashes.has(x.id) ? ({ ...x, contentHash: hashes.get(x.id) } as Source) : x));
  const seen = new Set<string>();
  const kept: Source[] = [];
  const removed: Source[] = [];
  for (const x of withHashes) {
    const key = sourceKey({ ...x, ...(x.kind === "m3uText" ? { content: "" } : {}) } as Source);
    if (key && seen.has(key)) removed.push(x);
    else {
      if (key) seen.add(key);
      kept.push(x);
    }
  }
  if (!removed.length && !hashes.size) return [];
  useSettings.setState({ sources: kept });
  for (const x of removed) if (x.kind === "m3uText") deletePlaylist(x.id).catch(() => undefined);
  if (removed.length) {
    console.info(`[réglages] ${removed.length} source(s) en double retirée(s) : ${removed.map((x) => x.name).join(", ")}`);
    const backend = await import("../platform").then((m) => m.getBackend());
    await Promise.all(removed.map((x) => backend.removeSource(x.id, true).catch(() => undefined)));
  }
  return removed.map((x) => x.name);
}

function storePlaylist(id: string, content: string) {
  putPlaylist(id, content)
    .then(() => useSettings.getState().updateSource(id, { contentStored: true }))
    .catch((e) => console.error(`[réglages] fichier importé non rangé : ${e}`));
}

export const useSettings = create<SettingsState>()(
  persist(
    (set, get) => {
      const updateActive = (fn: (p: Profile) => Profile) => {
        const id = get().activeProfileId;
        set((s) => ({ profiles: s.profiles.map((p) => (p.id === id ? fn(p) : p)) }));
      };
      return {
        profiles: [],
        activeProfileId: null,
        customThemes: [],
        sources: [],
        parental: { pinHash: DEFAULT_PIN_HASH, pinIsDefault: true, protectSettings: false, lockChildProfiles: true, adultEnabled: false },
        playback: { timeshift: true, windowMinutes: 120, resumeLastChannel: true, autoMiniPlayer: true, autoNext: true },
        meta: { tmdb: "", omdb: "" },
        fun: DEFAULT_FUN,
        hiddenSections: [],
        testMode: false,
        setTestMode: (testMode) => set({ testMode }),
        lastChannelId: {},
        stats: {},
        achievements: {},

        addProfile(name, kind, age) {
          const s = get();
          const n = s.profiles.length;
          const admin = s.profiles.find((p) => p.kind === "admin");
          const p = withDefaults({
            id: uid(),
            name,
            kind,
            avatar: AVATARS[n % AVATARS.length],
            color: COLORS[n % COLORS.length],
            themeId: kind === "child" ? "enfants" : "nuit",
            languages: admin?.languages ?? [deviceLanguage()],
            child: kind === "child" ? DEFAULT_CHILD_RULES(age ?? 8) : undefined,
          });
          // Première ouverture : les sources légales intégrées sont ajoutées d'office.
          const sources = s.sources.length ? s.sources : builtinSources(p.languages);
          set({ profiles: [...s.profiles, p], sources });
          return p;
        },
        updateProfile: (id, patch) => set((s) => ({ profiles: s.profiles.map((p) => (p.id === id ? { ...p, ...patch } : p)) })),
        removeProfile: (id) =>
          set((s) => ({
            profiles: s.profiles.filter((p) => p.id !== id),
            activeProfileId: s.activeProfileId === id ? null : s.activeProfileId,
          })),
        setActiveProfile: (id) => set({ activeProfileId: id }),
        toggleFavorite: (channelId) =>
          updateActive((p) => ({ ...p, favorites: p.favorites.includes(channelId) ? p.favorites.filter((f) => f !== channelId) : [...p.favorites, channelId] })),
        pushRecent: (channelId) => updateActive((p) => ({ ...p, recent: [channelId, ...p.recent.filter((r) => r !== channelId)].slice(0, 20) })),
        setLanguages: (languages) => updateActive((p) => ({ ...p, languages })),
        toggleVodFavorite: (itemId) =>
          updateActive((p) => ({ ...p, vodFavorites: p.vodFavorites.includes(itemId) ? p.vodFavorites.filter((f) => f !== itemId) : [itemId, ...p.vodFavorites] })),
        createCollection: (name, itemId) => {
          const id = `col-${Date.now().toString(36)}`;
          updateActive((p) => ({ ...p, collections: [...(p.collections ?? []), { id, name: name.trim() || t("Ma collection"), itemIds: itemId ? [itemId] : [] }] }));
          return id;
        },
        toggleInCollection: (collectionId, itemId) =>
          updateActive((p) => ({
            ...p,
            collections: (p.collections ?? []).map((c) =>
              c.id !== collectionId ? c : { ...c, itemIds: c.itemIds.includes(itemId) ? c.itemIds.filter((i) => i !== itemId) : [itemId, ...c.itemIds] },
            ),
          })),
        renameCollection: (collectionId, name) =>
          updateActive((p) => ({ ...p, collections: (p.collections ?? []).map((c) => (c.id === collectionId ? { ...c, name: name.trim() || c.name } : c)) })),
        deleteCollection: (collectionId) => updateActive((p) => ({ ...p, collections: (p.collections ?? []).filter((c) => c.id !== collectionId) })),
        rate: (itemId, stars) =>
          updateActive((p) => {
            const ratings = { ...p.ratings };
            if (stars <= 0 || ratings[itemId] === stars) delete ratings[itemId];
            else ratings[itemId] = stars;
            return { ...p, ratings };
          }),
        recordProgress: (entry) =>
          updateActive((p) => ({
            ...p,
            history: [{ ...entry, updatedAt: Date.now() }, ...p.history.filter((h) => h.itemId !== entry.itemId)].slice(0, 300),
          })),
        removeHistory: (itemId) => {
          const ids = new Set(Array.isArray(itemId) ? itemId : [itemId]);
          updateActive((p) => ({ ...p, history: p.history.filter((h) => !ids.has(h.itemId)) }));
        },
        clearHistory: (kind) => updateActive((p) => ({ ...p, history: kind ? p.history.filter((h) => h.kind !== kind) : [] })),
        removeRecent: (channelIds) => updateActive((p) => ({ ...p, recent: p.recent.filter((r) => !channelIds.includes(r)) })),
        clearRecent: () => updateActive((p) => ({ ...p, recent: [] })),
        setPlayerPrefs: (patch) => updateActive((p) => ({ ...p, player: { ...p.player, ...patch } })),

        saveTheme: (t) => set((s) => ({ customThemes: [...s.customThemes.filter((x) => x.id !== t.id), { ...t, builtin: false }] })),
        removeTheme: (id) =>
          set((s) => ({
            customThemes: s.customThemes.filter((t) => t.id !== id),
            profiles: s.profiles.map((p) => (p.themeId === id ? { ...p, themeId: "nuit" } : p)),
          })),

        addSource(src) {
          const sources = get().sources;
          // Même identifiant (double validation) ou même liste, compte ou fichier : rien n'est ajouté.
          if (sources.some((x) => x.id === src.id) || findDuplicate(src, sources)) return false;
          const added = { ...src, name: uniqueName(src.name, sources) } as Source;
          if (added.kind === "m3uText" && added.content) added.contentHash = contentHash(added.content);
          set((s) => ({ sources: [...s.sources, added] }));
          if (added.kind === "m3uText" && added.content) storePlaylist(added.id, added.content);
          return true;
        },
        updateSource: (id, patch) => set((s) => ({ sources: s.sources.map((x) => (x.id === id ? ({ ...x, ...patch } as Source) : x)) })),
        removeSource(id) {
          set((s) => ({ sources: s.sources.filter((x) => x.id !== id) }));
          deletePlaylist(id).catch(() => undefined);
        },

        setParental: (patch) => set((s) => ({ parental: { ...s.parental, ...patch } })),
        setPlayback: (patch) => set((s) => ({ playback: { ...s.playback, ...patch } })),
        setMeta: (patch) => set((s) => ({ meta: { ...s.meta, ...patch } })),
        setFun: (patch) => set((s) => ({ fun: { ...s.fun, ...patch } })),
        setHiddenSections: (hiddenSections) => set({ hiddenSections }),
        setLastChannel: (profileId, channelId) => set((s) => ({ lastChannelId: { ...s.lastChannelId, [profileId]: channelId } })),
        bumpStat(key, by = 1) {
          const id = get().activeProfileId;
          if (!id) return;
          set((s) => {
            const cur = { ...EMPTY_STATS, ...s.stats[id] };
            return { stats: { ...s.stats, [id]: { ...cur, [key]: cur[key] + by } } };
          });
        },
        addRadioCountry(country) {
          const id = get().activeProfileId;
          if (!id) return;
          set((s) => {
            const cur = { ...EMPTY_STATS, ...s.stats[id] };
            return cur.radios.includes(country) ? {} : { stats: { ...s.stats, [id]: { ...cur, radios: [...cur.radios, country] } } };
          });
        },
        unlockAchievement(achId) {
          const id = get().activeProfileId;
          if (!id || !get().fun.achievements || get().achievements[id]?.[achId]) return false;
          set((s) => ({ achievements: { ...s.achievements, [id]: { ...s.achievements[id], [achId]: Date.now() } } }));
          return true;
        },
      };
    },
    {
      name: "myiptv-settings",
      version: 2,
      storage: createJSONStorage(() => safeLocalStorage),
      // Le contenu des fichiers importés n'est retiré qu'une fois copié dans IndexedDB.
      partialize: (s) => ({ ...s, sources: s.sources.map((x) => (x.kind === "m3uText" && x.contentStored ? { ...x, content: "" } : x)) }),
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        for (const x of state.sources) if (x.kind === "m3uText" && x.content && !x.contentStored) storePlaylist(x.id, x.content);
      },
      migrate(persisted, version) {
        const s = persisted as Record<string, any>;
        if (version < 2) {
          // Profils : nouvelles préférences (langues, historique, lecteur…).
          s.profiles = (s.profiles ?? []).map((p: Profile) => withDefaults(p));
          // Contrôle parental : contenu adulte désactivé par défaut, code « 0000 » si aucun code n'existait.
          const { hideAdultForStandard: _old, ...parental } = s.parental ?? {};
          s.parental = { ...parental, adultEnabled: false, pinIsDefault: !parental.pinHash, pinHash: parental.pinHash ?? DEFAULT_PIN_HASH };
          s.playback = { autoNext: true, ...s.playback };
          s.meta = { tmdb: "", omdb: "", ...s.meta };
          s.fun = { ...DEFAULT_FUN, ...s.fun };
          s.hiddenSections = s.hiddenSections ?? [];
          s.stats = s.stats ?? {};
          s.achievements = s.achievements ?? {};
          // Sources légales intégrées ajoutées aux installations existantes.
          const langs = s.profiles[0]?.languages ?? [deviceLanguage()];
          const existing = new Set((s.sources ?? []).map((x: Source) => x.id));
          const builtinUrls = new Set((s.sources ?? []).map((x: Source) => ("url" in x ? x.url : "")));
          const missing = builtinSources(langs).filter((b) => !existing.has(b.id) && !("url" in b && builtinUrls.has(b.url)));
          s.sources = [...missing, ...(s.sources ?? [])];
        }
        return s as unknown as SettingsState;
      },
    },
  ),
);

export function useActiveProfile(): Profile | undefined {
  return useSettings((s) => s.profiles.find((p) => p.id === s.activeProfileId));
}

export function allThemes(custom: Theme[]): Theme[] {
  return [...BUILTIN_THEMES, ...custom];
}

export function themeFor(profile: Profile | undefined, custom: Theme[]): Theme {
  return allThemes(custom).find((t) => t.id === profile?.themeId) ?? BUILTIN_THEMES[0];
}

/** Clés de métadonnées + langue des fiches, d'après la première langue favorite. */
export function metaKeys() {
  const s = useSettings.getState();
  const p = s.profiles.find((x) => x.id === s.activeProfileId);
  const lang = p?.languages[0] ?? "fr";
  return { tmdb: s.meta.tmdb || undefined, omdb: s.meta.omdb || undefined, language: `${lang}-${lang === "en" ? "US" : lang.toUpperCase()}` };
}
