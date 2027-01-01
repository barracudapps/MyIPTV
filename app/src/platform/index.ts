import type { RecInfo, Recording } from "../types";
import type { VodItem } from "../types";
import type { Handoff, HandoffPeer } from "../types";
import type { Channel, EpgStats, MetaKeys, PersonView, PlayInfo, PlayRequest, Programme, RiskReport, SearchField, Source, SourceResult, VodDetail, VodFacets, VodKind, VodPage, VodQuery } from "../types";

/** Options de chargement d'une source. */
export interface LoadOptions {
  /** Adresse déjà fournie par une autre liste : l'entrée n'est ni analysée ni gardée (iptv-org). */
  known?: (url: string) => boolean;
  /** Empreinte du dernier contenu chargé : s'il n'a pas changé, rien n'est réanalysé. */
  hash?: string;
  /**
   * Version web : liste iptv-org dont les entrées déjà fournies par une autre liste iptv-org
   * ne sont ni analysées ni gardées (le cœur suit quelle liste fournit chaque adresse).
   */
  iptvOrg?: boolean;
  /** Version web : signature de la configuration ; le cœur range alors le résultat dans son cache. */
  signature?: string;
  /** Langues des profils : sur TV, les directs Xtream sont limités aux catégories dans ces langues. */
  languages?: string[];
}

/** Source reprise du cache de la version web (chaînes prêtes, contenus gardés par le cœur). */
export interface CachedLoad {
  id: string;
  channels: Channel[];
  /** Adresses fournies par une autre liste iptv-org. */
  shared: string[];
  epgUrls: string[];
  vodCounts: Record<string, number>;
  fetchedAt: number;
  hash?: string;
}

/** Place occupée par le cache des données retéléchargeables (octets). */
export interface CacheUsage {
  sources: number;
  guides: number;
  other: number;
}

export interface SourcePartial {
  channels: Channel[];
  /** Octets reçus et attendus (0 : inconnu). */
  done: number;
  total: number;
}

export interface SysStats {
  processCpu: number;
  systemCpu: number;
  cores: number;
  processMemory: number;
  totalMemory: number;
  usedMemory: number;
}

export interface CastDevice {
  id: string;
  name: string;
  kind: "chromecast" | "dlna";
  host: string;
  port: number;
  controlUrl?: string;
  model?: string;
}

export interface CastMedia {
  url: string;
  title: string;
  userAgent?: string;
  referrer?: string;
  live: boolean;
  start?: number;
  poster?: string;
}

export interface CastStatus {
  active: boolean;
  device?: string | null;
  state: string;
  position: number;
  duration?: number | null;
  error?: string | null;
}

export interface StreamProbe {
  ok: boolean;
  ms: number;
  error?: string;
}

export interface ShareInfo {
  code: string;
  addresses: string[];
  port: number;
  expiresAt: number;
}

export interface ShareStatus {
  active: boolean;
  downloads: number;
  expiresAt: number;
  closedReason?: string | null;
}

export interface RemoteInfo {
  url: string;
  addresses: string[];
  port: number;
  qrSvg: string;
}

export interface RemoteNowPlaying {
  title?: string;
  subtitle?: string;
  logo?: string;
}

/** Services fournis par la plateforme : natif (Tauri + Rust) ou web/TV (WASM). */
export interface Backend {
  readonly name: "native" | "web";
  /** Timeshift sur disque disponible (pause longue du direct). */
  readonly diskTimeshift: boolean;
  /** Chargements et analyses hors du fil de l'interface (Web Worker) : rien à espacer. */
  readonly offThread?: boolean;
  /**
   * Charge une source. `onPartial` reçoit, pendant le chargement, des lots de chaînes déjà
   * prêtes (affichage au fur et à mesure) ; le résultat final les remplace.
   */
  loadSource(source: Source, force: boolean, onPartial?: (p: SourcePartial) => void, options?: LoadOptions): Promise<SourceResult>;
  previewSource(source: Source): Promise<SourceResult & { risk: RiskReport }>;
  /**
   * Version web : reprend du cache les sources dont la signature n'a pas changé (`onSource` reçoit
   * chacune, listes iptv-org d'abord) et oublie celles qui ne sont plus dans `configured`.
   */
  cacheLoad?(sources: { id: string; signature: string; iptvOrg: boolean; kind: Source["kind"]; source?: Source }[], configured: string[], onSource: (r: CachedLoad) => void): Promise<void>;
  /** Version web : guide gardé du lancement précédent pour ces adresses, aussitôt disponible. */
  epgRestore?(urls: string[]): Promise<EpgStats | null>;
  /**
   * Version web : catalogue Xtream lu catégorie par catégorie en arrière-plan ; `cb` reçoit les
   * nombres de contenus de la source au fil de la lecture (`done` à la fin).
   */
  onCatalog?(cb: (sourceId: string, counts: Record<string, number>, done: boolean, error?: string) => void): void;
  /** Version web : oublie la dernière lecture et les essais en attente d'une source (« Recharger »). */
  forgetSource?(id: string): Promise<void>;
  /** Diagnostic du cœur de la version web (mémoire, sources gardées). */
  diag?(): Promise<{ memory: number; sources: number; catalogues: number; owners: number; ingests?: number; xlog?: string[] }>;
  /** Place occupée par le cache (données retéléchargeables). */
  cacheUsage?(): Promise<CacheUsage>;
  /** Vide le cache : listes, guides, métadonnées. Configuration, profils et progression restent. */
  clearCache?(): Promise<void>;
  removeSource(id: string, purge: boolean): Promise<void>;
  /** `onProgress` : guide partiel déjà consultable (version web, guide par guide). */
  loadEpg(urls: string[], force: boolean, onProgress?: (s: EpgStats) => void): Promise<EpgStats>;
  programmes(channels: Channel[], from: number, to: number): Promise<Record<string, Programme[]>>;
  catchupUrl(channel: Channel, start: number, stop: number): Promise<string | null>;
  searchProgrammes(query: string, limit: number): Promise<{ channelId: string; programme: Programme }[]>;
  vodQuery(query: VodQuery): Promise<VodPage>;
  vodFacets(kind: VodKind | undefined, preferLanguages: string[], includeAdult: boolean): Promise<VodFacets>;
  vodSearch(text: string, field: SearchField, preferLanguages: string[], includeAdult: boolean, perKind: number): Promise<Partial<Record<VodKind, VodPage>>>;
  vodDetail(id: string, keys: MetaKeys): Promise<VodDetail>;
  /** Contenus de la bibliothèque par identifiant TMDB (synchronisation Trakt). */
  vodByTmdb(ids: number[]): Promise<VodItem[]>;
  person(name: string, tmdbId: number | undefined, keys: MetaKeys): Promise<PersonView>;
  jellyfinLogin(server: string, username: string, password: string): Promise<{ server: string; userId: string; token: string; serverName?: string }>;
  recList(): Promise<Recording[]>;
  recSchedule(req: { channel: Channel; title: string; subtitle?: string; start: number; stop: number; profileId?: string }): Promise<Recording>;
  recCancel(id: string, deleteFile: boolean): Promise<void>;
  recInfo(): Promise<RecInfo | null>;
  /** Ouverture d'un partage réseau : appareils natifs seulement (bureau, Android). */
  share?: {
    start(payload: string): Promise<ShareInfo>;
    status(): Promise<ShareStatus>;
    stop(): Promise<void>;
  };
  /** Télécommande sur téléphone (page servie sur le réseau local) : appareils natifs seulement. */
  remote?: {
    start(): Promise<RemoteInfo>;
    stop(): Promise<void>;
    active(): Promise<RemoteInfo | null>;
    publish(state: RemoteNowPlaying): Promise<void>;
  };
  /** Diffusion vers un écran du réseau (Chromecast, DLNA) : appareils natifs seulement. */
  cast?: {
    discover(): Promise<CastDevice[]>;
    start(device: CastDevice, media: CastMedia): Promise<void>;
    control(action: "play" | "pause" | "seek", position?: number): Promise<void>;
    stop(): Promise<void>;
    status(): Promise<CastStatus>;
  };
  /** Enregistre un fichier exporté et renvoie son emplacement (natif) ; sinon téléchargement du navigateur. */
  saveFile?(name: string, content: string): Promise<string>;
  /** Place occupée sur le disque (tableau de bord) : appareils natifs seulement. */
  storageUsage?(): Promise<{ sources: number; guides: number; metadata: number; timeshift: number; updates: number; recordings: number }>;
  /** Processeur et mémoire de l'application (mode Hacker) : appareils natifs seulement. */
  sysStats?(): Promise<SysStats>;
  /** Reprise entre appareils : écoute, annonce et découverte réseau (appareils natifs seulement). */
  handoff?: {
    start(code: string, name: string, deviceId: string): Promise<number>;
    stop(): Promise<void>;
    publish(state: Handoff | null): Promise<void>;
    discover(code: string, deviceId: string): Promise<HandoffPeer[]>;
  };
  /** Demande à un appareil natif de reprendre une lecture (message chiffré avec le code du foyer). */
  handoffSend(code: string, host: string, port: number, payload: Handoff): Promise<void>;
  /** Ce qui est en lecture sur un appareil natif ; `null` : rien. */
  handoffFetch(code: string, host: string, port: number): Promise<Handoff | null>;
  /** Récupère et déchiffre la configuration partagée par un autre appareil. */
  shareFetch(address: string, code: string): Promise<string>;
  /** Test rapide d'un flux : répond-il, et en combien de temps ? */
  probeStream(stream: { url: string; userAgent?: string; referrer?: string }, timeoutMs: number): Promise<StreamProbe>;
  play(req: PlayRequest): Promise<PlayInfo>;
  /** Flux secondaire (multivue) : n'interrompt pas la lecture principale. */
  openStream(stream: { url: string; userAgent?: string; referrer?: string }): Promise<PlayInfo>;
  stop(): Promise<void>;
}

export const isTauri = __NATIVE_BACKEND__ && typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

let backend: Promise<Backend> | null = null;

export function getBackend(): Promise<Backend> {
  backend ??=
    __NATIVE_BACKEND__ && (isTauri || !__WEB_BACKEND__)
      ? import("./native").then((m) => m.createNativeBackend())
      : import("./web").then((m) => m.createWebBackend());
  return backend;
}

// Diagnostic à distance (débogage d'une TV) : mémoire du cœur et sources gardées.
if (typeof window !== "undefined") (window as unknown as { __myiptvDiag?: () => Promise<unknown> }).__myiptvDiag = () => getBackend().then((b) => b.diag?.() ?? null);
