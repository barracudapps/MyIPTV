import { IdDeduper, completePrefix, dropKnownEntries, headerLine, isIptvOrgList, readM3uProgressive } from "../lib/m3uStream";
import { contentHash } from "../lib/sourceKey";
import { whenIdle, yieldToMain } from "../lib/sched";
import { t } from "../lib/t";
import { readJsonText } from "./jsonStream";
import { checkedBody, hostKey, responseFeed, xtreamHttpError, xtreamUserAgent, XtreamError, type XtreamBody, type XtreamSource } from "./xtreamHttp";
import { channelKey, clearCache, readStamp, writeStamp, deleteCache, deleteGuide, putCache, putGuide, readCache, readGuide, resetCache, touchCache, cacheUsage, vodForCache, type CachedSource, type Codec, type GuideEntry, type SourceToCache } from "../lib/sourceCache";
import type { Backend, CachedLoad, LoadOptions, SourcePartial } from ".";
import { VodCatalog } from "./vodMerge";
import { tagBaseNames } from "../lib/variants";
import type { EpgStats, Handoff } from "../types";
import type { Channel, Credit, PlayInfo, RiskReport, StreamKind, VodDetail, VodFacets, VodItem, VodKind, VodPage, VodQuery } from "../types";

/**
 * Version web / smart TV : le cœur Rust tourne en WebAssembly (en JavaScript sur les TV sans
 * WebAssembly), dans un Web Worker (platform/web.worker.ts) : téléchargements, analyses, index
 * des films, guide et cache ne prennent jamais le fil de l'interface. Sans Worker, ce même code
 * tourne sur le fil principal, découpé en tranches.
 * Limites : pas de proxy (le serveur doit autoriser CORS) et timeshift limité au tampon
 * mémoire du lecteur.
 */
export type Wasm = {
  default: (input?: unknown) => Promise<unknown>;
  parseM3u(text: string, sourceId: string): { channels: Channel[]; epgUrls: string[]; vod?: VodItem[] };
  m3uVod(text: string, sourceId: string): VodItem[];
  handoffSeal(code: string, json: string, nonce: Uint8Array): Uint8Array;
  handoffReceive(code: string, data: Uint8Array, now: number): Handoff;
  xtreamApiUrl(server: string, user: string, pass: string, action?: string): string;
  xtreamXmltvUrl(server: string, user: string, pass: string): string;
  xtreamChannels(server: string, user: string, pass: string, output: string, sourceId: string, cats: string, streams: string): Channel[];
  clearEpg(): void;
  epgFilter(ids: string[], names: string[], from: number, to: number): void;
  epgFeed(bytes: Uint8Array): void;
  epgEnd(): number;
  epgAbort(): void;
  programmes(channels: Channel[], from: number, to: number): Record<string, never>;
  catchupUrl(channel: Channel, start: number, stop: number, now: number): string | undefined;
  analyzeRisk(channels: Channel[]): RiskReport;
  youtubeEmbed(url: string): string | undefined;
  isYoutube(url: string): boolean;
  setVod(sourceId: string, items: VodItem[]): void;
  vodQuery(q: VodQuery): VodPage;
  vodFacets(kind: string | undefined, prefs: string[], adult: boolean): VodFacets;
  vodSearch(text: string, field: string, prefs: string[], adult: boolean, perKind: number): Partial<Record<VodKind, VodPage>>;
  vodItem(id: string): VodItem | null;
  vodByTmdb(ids: number[]): VodItem[];
  vodEnrich(id: string, detail: VodDetail): void;
  vodWithPerson(name: string): VodItem[];
  vodMatchCredit(title: string, year: number | undefined, tmdbId: number | undefined, kind: string): VodItem | null;
  xtreamVodItems(server: string, user: string, pass: string, output: string, sourceId: string, vcats: string, vstreams: string, scats: string, series: string): VodItem[];
  archiveSearchUrl(collection: string, mediatype: string, rows: number): string;
  archiveItems(json: string, kind: string, sourceId: string, groupShows: boolean): VodItem[];
  librivoxUrl(language: string | undefined, rows: number): string;
  radioSearchUrl(country: string | undefined, limit: number): string;
  radioItems(json: string, sourceId: string): VodItem[];
  podcastChartUrl(country: string, limit: number): string;
  podcastChartIds(json: string): string[];
  podcastLookupUrl(ids: string[], country: string): string;
  podcastItems(json: string, sourceId: string, country: string): VodItem[];
  jellyfinItemsUrl(server: string, userId: string): string;
  jellyfinAuthHeader(token?: string): string;
  jellyfinItems(json: string, sourceId: string, server: string, token: string): VodItem[];
  detailPlan(item: VodItem, jellyfinUser?: string): { kind: string; url?: string; episodesUrl?: string };
  detailBuild(item: VodItem, body?: string, episodesBody?: string, rss?: Uint8Array): VodDetail;
  tmdbIsBearer(key: string): boolean;
  tmdbSearchUrl(kind: string, title: string, year: number | undefined, key: string, lang: string): string;
  tmdbPick(json: string, title: string): number | undefined;
  tmdbDetailsUrl(kind: string, id: number, key: string, lang: string): string;
  tmdbApply(detail: VodDetail, json: string): VodDetail;
  omdbUrl(imdbId: string, key: string): string;
  omdbApply(detail: VodDetail, json: string): VodDetail;
  tmdbPersonSearchUrl(name: string, key: string, lang: string): string;
  tmdbPersonUrl(id: number, key: string, lang: string): string;
  tmdbPersonInfo(json: string): { photo?: string; biography?: string; birthday?: string; knownFor?: string; credits: (Credit & { tmdbId: number; title: string; year?: number; kind: string })[] };
  shareId(code: string): string;
  shareOpen(code: string, data: Uint8Array): string;
  gzip(bytes: Uint8Array): Uint8Array;
  gunzip(bytes: Uint8Array): Uint8Array;
  epgExport(from: number, to: number, keepDesc: boolean): Uint8Array;
  epgImport(bytes: Uint8Array): number;
  epgBegin(): void;
  epgCommit(): void;
  programmesJson(channels: string, from: number, to: number): Record<string, never>;
  setVodJson(sourceId: string, json: string): void;
  categoryLabel(name: string): string[];
};

/** Où tourne le cœur. */
export interface CoreEnv {
  /** Téléviseur : fenêtre du guide réduite. */
  tv: boolean;
  /** Dans un Web Worker : rien à céder à l'interface, seulement aux autres requêtes. */
  worker: boolean;
  /** Événement vers l'interface (catalogue Xtream qui grandit). */
  emit?: (sourceId: string, counts: Record<string, number>, done: boolean, error?: string) => void;
  /** Journal de diagnostic vers l'interface (débogage à distance d'une TV). */
  log?: (m: string) => void;
  /** GET natif du fil principal (TV Samsung) : User-Agent choisi, pas d'en-tête Origin. */
  nativeGet?: (url: string, headers: Record<string, string>, onChunk: (text: string) => Promise<void> | void) => Promise<void>;
}

const SHARE_PORT = 47820;

const wasmModules = import.meta.glob("../wasm/iptv_core.js");
// Repli JavaScript pur (wasm2js) pour les navigateurs sans WebAssembly (TV Samsung 2018, Tizen 4 = Chromium 56).
const jsModules = import.meta.glob("../wasm-js/iptv_core.js");
/** Mémoire du cœur en JavaScript (diagnostic : elle ne rétrécit jamais). */
const jsMemory = import.meta.glob("../wasm-js/iptv_core_bg.wasm.js");

/** `wasmUrl` : adresse du module WebAssembly (dans un Worker, `import.meta.url` ne la donne pas). */
export async function loadWasm(wasmUrl?: string): Promise<Wasm> {
  if (typeof WebAssembly !== "object") {
    const fallback = jsModules["../wasm-js/iptv_core.js"];
    if (!fallback) throw new Error("Repli JavaScript absent : lancez `npm run wasm:js`.");
    // Le module est déjà initialisé à l'import (cible bundler) : pas d'appel à default().
    return (await fallback()) as Wasm;
  }
  const loader = wasmModules["../wasm/iptv_core.js"];
  if (!loader) throw new Error("Module WebAssembly absent : lancez `npm run wasm`.");
  const mod = (await loader()) as Wasm;
  await mod.default(wasmUrl ? { module_or_path: wasmUrl } : undefined);
  return mod;
}

function guessKind(url: string): StreamKind {
  const path = url.split(/[?#]/)[0].toLowerCase();
  if (path.endsWith(".m3u8") || path.endsWith(".m3u")) return "hls";
  if (/\.(mp4|mkv|webm|mov|m4v|mp3|aac)$/.test(path)) return "native";
  return "mpegts";
}

const now = () => Math.floor(Date.now() / 1000);

const HAS_WASM = typeof WebAssembly === "object";
/** Guide en cache gardé tant que ses guides n'ont pas changé, au plus ce temps (ms). */
const GUIDE_MAX_AGE = 20 * 3600 * 1000;
/** Guide en cache au-delà duquel il est repris sans résumés (octets compressés). */
const GUIDE_MAX_BYTES = 1_200_000;
/**
 * Place que le cache s'autorise sur TV (octets compressés) : le quota d'une TV Samsung 2018 est de
 * 5 à 7,5 Mo pour toute l'application et une base pleine refuse toute écriture. Au-delà, les
 * sources ne sont plus rangées (rechargées au lancement suivant) ; le guide passe après elles.
 */
const TV_CACHE_BUDGET = 4_500_000;
/** Catalogue Xtream déjà en mémoire : une actualisation au plus par 24 h. */
const XTREAM_REFRESH_MS = 24 * 3600 * 1000;

export function createWebCore(w: Wasm, env: CoreEnv): Backend {
  /**
   * Taille des morceaux de liste analysés d'un seul tenant : ~0,3 s sur une TV de 2018 avec le
   * cœur en JavaScript ; plus large là où WebAssembly est disponible. Dans un Worker, la seule
   * attente est celle des autres requêtes (page de films demandée pendant un chargement).
   */
  const PARSE_CHUNK = HAS_WASM ? 1 << 20 : env.worker ? 192 * 1024 : 96 * 1024;
  /**
   * Contenus Internet Archive demandés au plus (les plus téléchargés d'abord) sur le fil de
   * l'interface sans WebAssembly : 3 000 fiches la bloquaient plus de 8 s. Dans un Worker, tout.
   */
  const MAX_ARCHIVE_ROWS = HAS_WASM || env.worker ? Infinity : 800;
  /** Octets de guide (souvent compressés) transmis au cœur d'un seul tenant. */
  const EPG_FEED = HAS_WASM ? 256 * 1024 : 16 * 1024;
  /** Pause entre deux tranches : les autres requêtes passent ; sur le fil de l'interface, les touches. */
  const pause = (): Promise<void> => (env.worker || !env.tv ? yieldToMain() : whenIdle(1500));
  const codec: Codec = { gzip: (b) => w.gzip(b), gunzip: (b) => w.gunzip(b) };
  /** Contenus du cœur et catalogues Xtream compacts, fusionnés page par page. */
  const catalog = new VodCatalog({
    query: (q) => w.vodQuery(q),
    facets: (kind, prefs, adult) => w.vodFacets(kind, prefs, adult),
    label: (name) => {
      const [label, language] = w.categoryLabel(name);
      return { label, language: language || undefined };
    },
  });
  const catalogListeners: ((sourceId: string, counts: Record<string, number>, done: boolean, error?: string) => void)[] = [];
  const emitCatalog = (sid: string, done: boolean) => {
    const counts = catalog.counts(sid);
    const error = catalogErrors.get(sid);
    env.emit?.(sid, counts, done, error);
    catalogListeners.forEach((f) => f(sid, counts, done, error));
  };
  /** Lecture des catalogues Xtream en cours, par source : une nouvelle lecture arrête la précédente. */
  const ingesting = new Map<string, number>();

  /**
   * Films et séries d'un compte Xtream, catégorie par catégorie, en arrière-plan : chaque
   * catégorie est analysée par le cœur puis rangée en colonnes compactes. Le total grandit au fil
   * de la lecture ; l'interface en est prévenue au plus toutes les 3 s.
   */
  /** Journal court des comptes Xtream (diagnostic, sans adresse ni identifiant). */
  const xlog: string[] = [];
  const note = (m: string) => {
    const line = `${Math.round(performance.now() / 1000)}s ${m}`;
    xlog.push(line);
    if (xlog.length > 40) xlog.shift();
    env.log?.(line);
  };
  /** Lectures de catalogues Xtream en cours : le guide attend qu'elles soient finies. */
  let activeIngests = 0;
  async function ingestXtream(source: Extract<Parameters<Backend["loadSource"]>[0], { kind: "xtream" }>, force = false) {
    activeIngests++;
    try {
      await ingestXtreamNow(source, force);
    } finally {
      activeIngests--;
    }
  }
  /** Serveurs Xtream qui refusent le navigateur de la TV : lus par la connexion native. */
  const nativeHosts = new Set<string>();
  /** User-Agent natif retenu par serveur (fiches des films et séries). */
  const nativeUa = new Map<string, string>();
  const urlHost = (url: string) => {
    try {
      return new URL(url).host.toLowerCase();
    } catch {
      return "";
    }
  };
  /**
   * Réponse d'un serveur Xtream : `GET` ordinaire, ou requête native de la TV (User-Agent de la
   * source, sans en-tête Origin) quand le serveur refuse le navigateur (HTTP 403). Nouveaux
   * essais seulement sur une panne du réseau ou du serveur (2 puis 8 s) ; jamais sur un refus
   * (401, 403, 404) : un serveur qui refuse n'est pas relancé en boucle.
   */
  async function xtreamGet(source: XtreamSource, action?: string): Promise<XtreamBody> {
    const url = w.xtreamApiUrl(source.server, source.username, source.password, action);
    const host = urlHost(url) || hostKey(source.server);
    const viaNative = () => nativeBody(url, source);
    if (env.nativeGet && nativeHosts.has(host)) return viaNative();
    let wait = 2000;
    for (let attempt = 0; ; attempt++) {
      let status = 0;
      try {
        const r = await fetch(url);
        if (r.ok) return checkedBody(responseFeed(r));
        status = r.status;
      } catch {
        status = 0;
      }
      if (status === 403 && env.nativeGet) {
        note(`${action ?? "compte"}: HTTP 403 du navigateur, essai par la connexion native`);
        nativeHosts.add(host);
        nativeUa.set(host, xtreamUserAgent(source));
        return viaNative();
      }
      const retry = status === 0 || status >= 500;
      if (!retry || attempt >= 2) throw xtreamHttpError(status);
      await new Promise((r) => setTimeout(r, wait));
      wait *= 4;
    }
  }
  /** Corps lu par la connexion native de la TV ; la requête part à la première lecture. */
  function nativeBody(url: string, source: XtreamSource): XtreamBody {
    const ua = xtreamUserAgent(source);
    const feed = (onText: (t: string) => Promise<void> | void) =>
      env.nativeGet!(url, { "User-Agent": ua, Accept: "*/*" }, onText).catch((e) => {
        throw new XtreamError(t("Le serveur Xtream refuse l'accès (HTTP 403), même par la connexion native de la TV avec le User-Agent « {ua} » ({detail}).", { ua, detail: e instanceof Error ? e.message.slice(0, 60) : "" }), "refused", 403);
      });
    return checkedBody(feed);
  }

  /**
   * Films et séries d'un compte Xtream : la liste complète de chaque section en une requête,
   * lue en flux et analysée par lots de 400 fiches (jamais le document entier en mémoire),
   * puis rangée en colonnes compactes. Quatre requêtes par lecture, au lieu d'une par catégorie
   * (des centaines d'affilée déclenchaient la protection anti-abus du serveur). Lu à chaque
   * démarrage (le catalogue ne tient pas dans le stockage d'une TV), actualisé au plus par 24 h.
   */
  async function ingestXtreamNow(source: Extract<Parameters<Backend["loadSource"]>[0], { kind: "xtream" }>, force: boolean) {
    const sid = source.id;
    const gen = (ingesting.get(sid) ?? 0) + 1;
    ingesting.set(sid, gen);
    const alive = () => ingesting.get(sid) === gen;
    const last = await readStamp("xtream:" + sid).catch(() => 0);
    const empty = !catalog.counts(sid).movie && !catalog.counts(sid).series;
    const age = Date.now() - last;
    // Démarrage sans catalogue : toujours lu. Catalogue déjà en mémoire : actualisé au plus une
    // fois par 24 h (jamais l'utilisateur sans ses films, jamais de lectures en rafale).
    if (!empty && age < XTREAM_REFRESH_MS && !force) {
      note(`catalogue: dernière lecture il y a ${Math.round(age / 60000)} min, pas de nouvelle lecture`);
      return;
    }
    clearTimeout(ingestRetry.get(sid)?.timer);
    const output = source.output ?? "m3u8";
    let told = Date.now();
    let failed: unknown = null;
    for (const [kind, catAction, listAction] of [
      ["movie", "get_vod_categories", "get_vod_streams"],
      ["series", "get_series_categories", "get_series"],
    ] as const) {
      if (!alive()) return;
      try {
        const catsText = await (await xtreamGet(source, catAction)).text();
        const body = await xtreamGet(source, listAction);
        const shelf = catalog.shelf(sid, kind);
        await readJsonText(body.feed, async (batch) => {
          if (!alive()) return;
          const items = kind === "movie" ? w.xtreamVodItems(source.server, source.username, source.password, output, sid, catsText, batch, "[]", "[]") : w.xtreamVodItems(source.server, source.username, source.password, output, sid, "[]", "[]", catsText, batch);
          shelf.add(items);
          if (Date.now() - told > 3000) (emitCatalog(sid, false), (told = Date.now()));
          await yieldToMain();
        });
        note(`${kind}: ${shelf.size} fiches`);
      } catch (e) {
        // Refus ou panne : arrêt de cette lecture, nouvel essai plus tard (jamais en boucle).
        note(`${kind}: lecture arrêtée (${e instanceof Error ? e.message.slice(0, 80) : ""})`);
        failed = e;
        break;
      }
    }
    if (!alive()) return;
    if (failed) {
      catalogErrors.set(sid, failed instanceof Error ? failed.message : String(failed));
      scheduleIngestRetry(source, failed);
    } else {
      catalogErrors.delete(sid);
      ingestRetry.delete(sid);
      // Lecture réussie seulement : un échec ne se fige jamais dans le cache.
      await writeStamp("xtream:" + sid, Date.now()).catch(() => undefined);
    }
    emitCatalog(sid, true);
  }
  /** Catalogue Xtream en échec : message montré sur la source (refus, identifiants, réseau). */
  const catalogErrors = new Map<string, string>();
  /** Nouveaux essais d'un catalogue en échec : 2, 10, 30 puis 60 min, une requête à chaque fois. */
  const INGEST_RETRY_MIN = [2, 10, 30, 60];
  const ingestRetry = new Map<string, { attempt: number; timer?: ReturnType<typeof setTimeout> }>();
  function scheduleIngestRetry(source: Extract<Parameters<Backend["loadSource"]>[0], { kind: "xtream" }>, e: unknown) {
    const sid = source.id;
    const st = ingestRetry.get(sid) ?? { attempt: 0 };
    clearTimeout(st.timer);
    // Identifiants refusés : rien à espérer d'un nouvel essai, l'utilisateur corrige la source.
    if (e instanceof XtreamError && e.failure === "credentials") return;
    if (st.attempt >= INGEST_RETRY_MIN.length) return void note("catalogue: plus de nouvel essai avant « Recharger »");
    const min = INGEST_RETRY_MIN[st.attempt++];
    note(`catalogue: nouvel essai dans ${min} min`);
    st.timer = setTimeout(() => void ingestXtream(source, true), min * 60_000);
    ingestRetry.set(sid, st);
  }

  /** Octets rangés par source (tenue du budget sur TV). */
  const stored = new Map<string, number>();
  const storedTotal = () => {
    let n = 0;
    for (const v of stored.values()) n += v;
    return n;
  };
  const budget = env.tv ? TV_CACHE_BUDGET : Infinity;
  /**
   * Écritures du cache, une à la fois : au premier chargement, des centaines de sous-listes se
   * terminent en quelques secondes, et autant de transactions IndexedDB simultanées depuis le
   * Worker faisaient tomber l'application sur TV (Chromium 56). Une source écrite deux fois
   * avant son tour ne l'est qu'avec sa dernière version.
   */
  const writes = new Map<string, () => Promise<void>>();
  let writing = false;
  function queueWrite(id: string, job: () => Promise<void>) {
    writes.delete(id);
    writes.set(id, job);
    if (writing) return;
    writing = true;
    void (async () => {
      while (writes.size) {
        const [key, next] = writes.entries().next().value as [string, () => Promise<void>];
        writes.delete(key);
        await next().catch(() => undefined);
        await new Promise((r) => setTimeout(r, 30));
      }
      writing = false;
    })();
  }
  /** Range une source (à son tour) si le budget le permet ; sinon l'enregistrement précédent est retiré. */
  function store(id: string, value: SourceToCache): Promise<void> {
    return new Promise((resolve) => queueWrite(id, () => storeNow(id, value).then(resolve, resolve)));
  }
  async function storeNow(id: string, value: SourceToCache) {
    const before = stored.get(id) ?? 0;
    // Estimation avant compression (~5:1) ; la taille exacte est notée après écriture.
    const guess = value.channels.length * 40 + (value.vodJson?.length ?? 0) / 5;
    if (storedTotal() - before + guess > budget) {
      stored.delete(id);
      if (before) await deleteCache([id]);
      return;
    }
    const n = await putCache(codec, id, value);
    if (n) stored.set(id, n);
    else stored.delete(id);
  }
  const loaded = new Map<string, Channel[]>();
  /** Sources dont des films, séries ou radios sont dans l'index du cœur. */
  const withVod = new Set<string>();
  /**
   * Contenus repris du cache, transmis au cœur à la première requête sur les contenus et une
   * source à la fois : les convertir coûte plus d'une seconde par catalogue sur TV.
   */
  const pendingVod = new Map<string, string>();
  async function flushVod() {
    for (const [id, json] of [...pendingVod]) {
      if (!pendingVod.delete(id)) continue;
      try {
        w.setVodJson(id, json);
        withVod.add(id);
        catalog.touchCore();
      } catch {
        /* catalogue illisible : rechargé à la prochaine actualisation */
      }
      if (pendingVod.size) await yieldToMain();
    }
  }

  /**
   * Listes iptv-org : adresse -> chaîne de la liste qui la fournit. Les centaines de sous-listes
   * (catégories, pays, langues, régions, villes) reprennent les entrées de l'index : chacune n'y
   * est analysée et gardée qu'une fois, les autres listes y renvoient.
   */
  const owners = new Map<string, Channel>();
  const owned = new Map<string, Channel[]>();
  function claim(sid: string, channels: Channel[]) {
    const mine: Channel[] = [];
    for (const c of channels) if (!owners.has(c.url)) (owners.set(c.url, c), mine.push(c));
    owned.set(sid, mine);
  }
  function release(sid: string) {
    for (const c of owned.get(sid) ?? []) if (owners.get(c.url) === c) owners.delete(c.url);
    owned.delete(sid);
  }
  const knownFor = (sid: string) => (url: string) => {
    const o = owners.get(url);
    return !!o && o.sourceId !== sid;
  };
  const sharedKeys = (shared: string[]) => {
    const keys: string[] = [];
    for (const u of shared) {
      const o = owners.get(u);
      if (o) keys.push(channelKey(o.id));
    }
    return keys;
  };

  async function fetchJson(url: string, headers?: Record<string, string>): Promise<string> {
    const r = await fetch(url, headers ? { headers } : undefined).catch(() => {
      throw new Error("Service injoignable depuis le navigateur.");
    });
    if (!r.ok) throw new Error(t("Le serveur a répondu {status}", { status: r.status }));
    return r.text();
  }

  /** Comptes Jellyfin chargés : source -> utilisateur (nécessaire aux fiches). */
  const jellyfinUsers = new Map<string, string>();

  type Loaded = { channels: Channel[]; epgUrls: string[]; vod: VodItem[] };

  /**
   * Assemblage de morceaux d'une liste M3U analysés séparément, avec le même résultat qu'une
   * analyse d'un seul tenant : identifiants renumérotés d'un morceau à l'autre, films et séries
   * regroupés sur les seuls morceaux qui en contiennent (les épisodes d'une série peuvent être
   * dans plusieurs morceaux).
   */
  function m3uAssembler(sid: string, known?: (url: string) => boolean) {
    const ids = new IdDeduper();
    const channels: Channel[] = [];
    const shared: string[] = [];
    const epgUrls = new Set<string>();
    const vodPieces: string[] = [];
    let vod: VodItem[] = [];
    return {
      /** Analyse un morceau (en-tête compris) ; renvoie ses nouvelles chaînes. */
      add(piece: string): Channel[] {
        const f = known ? dropKnownEntries(piece, known) : { text: piece, shared: [] };
        for (const u of f.shared) shared.push(u);
        const pl = w.parseM3u(f.text, sid);
        if (pl.vod?.length) (vodPieces.push(f.text), (vod = pl.vod));
        for (const u of pl.epgUrls) epgUrls.add(u);
        const fresh = ids.fix(pl.channels);
        for (const c of fresh) channels.push(c);
        return fresh;
      },
      result(): Loaded & { shared: string[] } {
        if (vodPieces.length > 1) vod = w.m3uVod(vodPieces.join("\n"), sid);
        return { channels, epgUrls: [...epgUrls], vod, shared };
      },
    };
  }

  /**
   * Analyse d'une liste M3U par morceaux d'entrées complètes, en rendant la main entre deux :
   * l'index iptv-org (2,6 Mo) bloquait la TV 8 à 14 s d'un seul tenant avec le cœur en
   * JavaScript (wasm2js). Les entrées déjà fournies par une autre liste (`known`) sont
   * écartées avant l'analyse.
   */
  async function parseM3uSliced(text: string, sid: string, opts: LoadOptions | undefined, onPartial?: (p: SourcePartial) => void): Promise<Loaded & { shared: string[] }> {
    const parts = m3uAssembler(sid, opts?.known);
    await feedSliced(parts, text, onPartial);
    return parts.result();
  }

  /** Transmet `text` par morceaux d'entrées complètes (en-tête répété), en rendant la main entre deux. */
  async function feedSliced(parts: ReturnType<typeof m3uAssembler>, text: string, onPartial?: (p: SourcePartial) => void) {
    const header = headerLine(text);
    for (let pos = 0; pos < text.length; ) {
      let end = text.length;
      if (end - pos > PARSE_CHUNK) {
        const cut = completePrefix(text.slice(pos, pos + PARSE_CHUNK));
        if (cut) end = pos + cut;
      }
      const piece = text.slice(pos, end);
      const fresh = parts.add(pos && header ? header + "\n" + piece : piece);
      pos = end;
      if (onPartial && fresh.length) onPartial({ channels: fresh, done: 0, total: 0 });
      if (pos < text.length) await pause();
    }
  }

  /** Mêmes sources que l'application native, avec les analyseurs du cœur en WebAssembly. */
  async function fetchSource(source: Parameters<Backend["loadSource"]>[0], onPartial?: Parameters<Backend["loadSource"]>[2], opts?: LoadOptions): Promise<Loaded & { shared?: string[]; hash?: string; unchanged?: boolean; xtream?: boolean }> {
    const sid = source.id;
    switch (source.kind) {
      case "m3uUrl": {
        const r = await fetch(source.url).catch(() => {
          throw new Error(t("Téléchargement impossible (le serveur n'autorise peut-être pas l'accès depuis le navigateur)."));
        });
        if (!r.ok) throw new Error(t("Le serveur a répondu {status}", { status: r.status }));
        if (!onPartial || opts?.hash) {
          // Actualisation : un contenu identique au précédent n'est pas réanalysé.
          const text = await r.text();
          const hash = contentHash(text);
          if (hash === opts?.hash) return { channels: [], epgUrls: [], vod: [], hash, unchanged: true };
          return { ...(await parseM3uSliced(text, sid, opts, onPartial)), hash };
        }
        // Premier chargement : chaque morceau est analysé pendant le téléchargement (premières
        // chaînes affichées sans attendre la fin) et le résultat final en est l'assemblage.
        const parts = m3uAssembler(sid, opts?.known);
        let consumed = 0;
        const text = await readM3uProgressive(
          r,
          (chunk, p, upTo) => {
            consumed = upTo;
            const fresh = parts.add(chunk);
            if (fresh.length) onPartial({ channels: fresh, ...p });
          },
          PARSE_CHUNK,
        );
        // Reste de la liste après le dernier morceau, découpé à son tour.
        const rest = text.slice(consumed);
        const head = consumed ? headerLine(text) : "";
        if (rest.trim()) await feedSliced(parts, head ? head + "\n" + rest : rest, onPartial);
        return { ...parts.result(), hash: contentHash(text) };
      }
      case "m3uText":
        return parseM3uSliced(source.content, sid, opts, onPartial);
      case "xtream": {
        const { server, username, password } = source;
        const output = source.output ?? "m3u8";
        // Films et séries d'abord (priorité du propriétaire) : leur lecture démarre avant celle
        // des directs et se poursuit en arrière-plan.
        if (onPartial || !opts?.hash) void ingestXtream(source);
        // Catégories des directs : un refus (403, identifiants) arrête ici avec son message,
        // au lieu d'une liste vide et d'une requête de plus pour le constater.
        const cats = await (await xtreamGet(source, "get_live_categories")).text();
        let channels: Channel[] = [];
        if (env.tv) {
          // TV : directs lus par catégorie, seulement celles dans les langues des profils (ou sans
          // langue repérée). D'un seul tenant, les 57 000 directs d'un compte (21 Mo de JSON)
          // dépassaient la mémoire du cœur ; les films et séries, eux, sont tous lus (ingestXtream).
          const langs = opts?.languages ?? [];
          let list: { category_id?: string | number; category_name?: string }[] = [];
          try {
            const parsed = JSON.parse(cats);
            if (Array.isArray(parsed)) list = parsed;
          } catch {
            /* catégories illisibles */
          }
          const kept = list.filter((c) => {
            const lang = w.categoryLabel(String(c.category_name ?? ""))[1];
            return !lang || !langs.length || langs.indexOf(lang) >= 0;
          });
          note(`directs: ${kept.length} catégories sur ${list.length}`);
          // Liste complète en une requête, lue en flux par lots ; seuls les directs des
          // catégories retenues sont gardés.
          const keep = new Set(kept.map((c) => String(c.category_name ?? "")));
          try {
            const body = await xtreamGet(source, "get_live_streams");
            await readJsonText(body.feed, async (batch) => {
              const part = w.xtreamChannels(server, username, password, output, sid, cats, batch).filter((ch) => !ch.group || keep.has(ch.group));
              for (const ch of part) channels.push(ch);
              if (onPartial && part.length) onPartial({ channels: part, done: 0, total: 0 });
              await pause();
            });
          } catch (e) {
            note(`directs: lecture arrêtée (${e instanceof Error ? e.message.slice(0, 80) : ""})`);
            if (!channels.length) throw e;
          }
        } else {
          const streams = await (await xtreamGet(source, "get_live_streams")).text();
          channels = w.xtreamChannels(server, username, password, output, sid, cats, streams);
        }
        return { channels, epgUrls: [w.xtreamXmltvUrl(server, username, password)], vod: [], xtream: true };
      }
      case "archive":
        return { channels: [], epgUrls: [], vod: w.archiveItems(await fetchJson(w.archiveSearchUrl(source.collection, source.mediatype, Math.min(source.rows ?? 400, MAX_ARCHIVE_ROWS))), source.content, sid, true) };
      case "librivox": {
        const langs = source.languages.length ? source.languages.slice(0, 6) : [undefined];
        const vod: VodItem[] = [];
        for (const l of langs) {
          const text = await fetchJson(w.librivoxUrl(l, 400)).catch(() => null);
          if (!text) continue;
          for (const i of w.archiveItems(text, "audiobook", sid, false)) vod.push(i.languages?.length || !l ? i : { ...i, languages: [l] });
        }
        return { channels: [], epgUrls: [], vod };
      }
      case "radioBrowser": {
        const urls = [...source.countries.slice(0, 8).map((c) => w.radioSearchUrl(c, 300)), w.radioSearchUrl(undefined, 300)];
        const seen = new Set<string>();
        const vod: VodItem[] = [];
        for (const u of urls) {
          const text = await fetchJson(u).catch(() => null);
          if (text) for (const i of w.radioItems(text, sid)) if (!seen.has(i.id)) (seen.add(i.id), vod.push(i));
        }
        if (!vod.length) throw new Error("Annuaire des radios injoignable.");
        return { channels: [], epgUrls: [], vod };
      }
      case "podcasts": {
        const seen = new Set<string>();
        const vod: VodItem[] = [];
        for (const c of source.countries.slice(0, 6)) {
          const chart = await fetchJson(w.podcastChartUrl(c, 200)).catch(() => null);
          if (!chart) continue;
          const ids = w.podcastChartIds(chart);
          for (let i = 0; i < ids.length; i += 100) {
            const text = await fetchJson(w.podcastLookupUrl(ids.slice(i, i + 100), c)).catch(() => null);
            if (text) for (const it of w.podcastItems(text, sid, c)) if (!seen.has(it.id)) (seen.add(it.id), vod.push(it));
          }
        }
        return { channels: [], epgUrls: [], vod };
      }
      case "jellyfin": {
        jellyfinUsers.set(sid, source.userId);
        const r = await fetch(w.jellyfinItemsUrl(source.server, source.userId), { headers: { Authorization: w.jellyfinAuthHeader(source.token) } }).catch(() => {
          throw new Error("Service injoignable depuis le navigateur.");
        });
        // Jeton refusé (session fermée, importé d'un autre appareil) : il faut se reconnecter ;
        // la source n'est pas réessayée avant le prochain lancement.
        if (r.status === 401 || r.status === 403) throw new Error(t("Session Jellyfin expirée : reconnectez-vous à ce serveur dans Sources."));
        if (!r.ok) throw new Error(t("Le serveur a répondu {status}", { status: r.status }));
        const text = await r.text();
        return { channels: [], epgUrls: [], vod: w.jellyfinItems(text, sid, source.server, source.token) };
      }
    }
  }

  const vodCounts = (vod: VodItem[]) => {
    const n: Record<string, number> = {};
    for (const i of vod) if (i.kind) n[i.kind] = (n[i.kind] ?? 0) + 1;
    return n;
  };

  /** Fiches et réponses des API de métadonnées, gardées pour la session. */
  const details = new Map<string, VodDetail>();
  const metaCache = new Map<string, string>();
  async function metaJson(url: string, bearer?: string): Promise<string> {
    const hit = metaCache.get(url);
    if (hit) return hit;
    const text = await fetchJson(url, bearer ? { Authorization: `Bearer ${bearer.trim()}` } : undefined);
    if (metaCache.size > 500) metaCache.clear();
    metaCache.set(url, text);
    return text;
  }

  /** Fiche selon la source du contenu (épisodes, pistes, fichiers). */
  async function sourceDetail(item: VodItem): Promise<VodDetail> {
    const plan = w.detailPlan(item, jellyfinUsers.get(item.sourceId));
    const jf = item.sourceRef?.type === "jellyfin" ? { Authorization: w.jellyfinAuthHeader(item.sourceRef.token) } : undefined;
    switch (plan.kind) {
      case "xtream-series":
      case "xtream-movie":
        // Serveur qui refuse le navigateur de la TV : la fiche passe aussi par la connexion native.
        if (env.nativeGet && nativeHosts.has(urlHost(plan.url!))) return w.detailBuild(item, await checkedBody((f) => env.nativeGet!(plan.url!, { "User-Agent": nativeUa.get(urlHost(plan.url!)) ?? xtreamUserAgent({}), Accept: "*/*" }, f), false).text());
        return w.detailBuild(item, await fetchJson(plan.url!));
      case "archive":
        return w.detailBuild(item, await fetchJson(plan.url!));
      case "jellyfin":
        return w.detailBuild(item, await fetchJson(plan.url!, jf), plan.episodesUrl ? await fetchJson(plan.episodesUrl, jf).catch(() => undefined) : undefined);
      case "rss": {
        const r = await fetch(plan.url!).catch(() => {
          throw new Error("Flux du podcast injoignable depuis le navigateur.");
        });
        return w.detailBuild(item, undefined, undefined, new Uint8Array(await r.arrayBuffer()));
      }
      default:
        return w.detailBuild(item);
    }
  }

  /** Lecture du guide en cours (la plus récente seule continue). */
  let epgGen = 0;
  /** Guide repris du cache et ce qui l'identifie ; `null` : rien de repris. */
  let restored: GuideEntry | null = null;
  const guideWindow = (): [number, number] => {
    const n = now();
    // TV : de 2 h avant à 24 h après (le guide et les vignettes) ; ailleurs le replay sur 8 jours.
    return env.tv ? [n - 2 * 3600, n + 24 * 3600] : [n - 8 * 86400, n + 4 * 86400];
  };
  const sameUrls = (a: string[], b: string[]) => a.length === b.length && a.every((u, i) => u === b[i]);
  /** Empreinte d'un guide annoncée par son serveur, sans le télécharger. */
  const printOf = (h: Headers) => h.get("etag") || h.get("last-modified") || h.get("content-length") || "";
  async function headPrint(url: string): Promise<string> {
    try {
      const r = await fetch(url, { method: "HEAD" });
      return r.ok ? printOf(r.headers) : "";
    } catch {
      return "";
    }
  }

  /**
   * Cache d'une version précédente (non compressé) ou trop gros pour le budget : toute la base
   * est effacée (seul moyen de rendre la place sur TV), puis les sources relues sont réécrites
   * compressées, catalogues et listes principales d'abord, sans dépasser le budget.
   */
  const rewrite: [string, CachedSource, number][] = [];
  let rewriting = false;
  async function rebuild() {
    if (rewriting) return;
    rewriting = true;
    await resetCache();
    stored.clear();
    rewrite.sort((a, b) => a[2] - b[2]);
    for (let e = rewrite.shift(); e; e = rewrite.shift()) {
      const [id, c] = e;
      await store(id, c);
      await new Promise((r) => setTimeout(r, 20));
    }
    rewriting = false;
  }

  return {
    name: "web",
    diskTimeshift: false,
    async loadSource(source, _force, onPartial, opts) {
      const sid = source.id;
      if (source.kind !== "m3uUrl") note(`charge ${source.kind}`);
      const iptv = !!opts?.iptvOrg && source.kind === "m3uUrl" && isIptvOrgList(source.url);
      let pl: Awaited<ReturnType<typeof fetchSource>>;
      try {
        // Noms nettoyés joints aux chaînes envoyées à l'interface (voir lib/variants).
        const partial = onPartial && env.worker ? (p: SourcePartial) => onPartial({ ...p, channels: tagBaseNames(p.channels) }) : onPartial;
        pl = await fetchSource(source, partial, iptv ? { ...opts, known: knownFor(sid) } : opts);
      } catch (e) {
        if (source.kind !== "m3uUrl") note(`échec ${source.kind}: ${e instanceof Error ? e.message.slice(0, 80) : ""}`);
        throw e;
      }
      if (source.kind !== "m3uUrl") note(`ok ${source.kind}: ${pl.channels.length} chaînes, ${pl.vod.length} contenus`);
      if (pl.unchanged) {
        if (opts?.signature) {
          const sig = opts.signature;
          queueWrite("at:" + sid, () => touchCache(sid, sig, Date.now(), pl.hash));
        }
        return { channels: [], vodCounts: {}, epgUrls: [], fetchedAt: now(), hash: pl.hash, unchanged: true };
      }
      loaded.set(sid, pl.channels);
      // Reconstruire l'index des films coûte cher : rien à faire pour une liste sans contenus.
      pendingVod.delete(sid);
      if (pl.vod.length || withVod.has(sid)) (w.setVod(sid, pl.vod), catalog.touchCore());
      if (pl.vod.length) withVod.add(sid);
      else withVod.delete(sid);
      if (iptv) (release(sid), claim(sid, pl.channels));
      const epgUrls = [...pl.epgUrls, ...source.epgUrls];
      // Actualisation d'un compte Xtream : relecture des films et séries après celle des directs.
      if (pl.xtream && source.kind === "xtream" && !onPartial && opts?.hash) void ingestXtream(source);
      const counts = pl.xtream ? catalog.counts(sid) : vodCounts(pl.vod);
      if (opts?.signature)
        void store(sid, { signature: opts.signature, fetchedAt: Date.now(), hash: pl.hash, channels: pl.channels, epgUrls, sharedKeys: sharedKeys(pl.shared ?? []), vodJson: vodForCache(pl.vod), vodCounts: counts });
      // L'analyse des risques sert à l'ajout d'une source (aperçu), pas à chaque chargement.
      // Les contenus restent dans le cœur : l'interface n'en demande que des pages.
      return { channels: env.worker ? tagBaseNames(pl.channels) : pl.channels, vodCounts: counts, epgUrls, fetchedAt: now(), shared: pl.shared, hash: pl.hash };
    },
    async cacheLoad(reqs, configured, onSource) {
      const wanted = new Map(reqs.map((r) => [r.id, r.signature]));
      const { sources, unknown, bytes, old } = await readCache(codec, wanted, new Set(configured));
      const reset = old > 0 || bytes > budget;
      if (!reset) void deleteCache(unknown);
      // Listes iptv-org d'abord : les clés des chaînes partagées se résolvent sur leurs chaînes.
      const ordered = [...reqs.filter((r) => r.iptvOrg), ...reqs.filter((r) => !r.iptvOrg)];
      const byKey = new Map<string, string>();
      for (const r of ordered) if (r.iptvOrg) for (const c of sources.get(r.id)?.channels ?? []) byKey.set(channelKey(c.id), c.url);
      for (const r of ordered) {
        const c = sources.get(r.id);
        if (!c) continue;
        const shared: string[] = [];
        for (const k of c.sharedKeys) {
          const u = byKey.get(k);
          if (u) shared.push(u);
        }
        // Une chaîne partagée introuvable : la source est rechargée plutôt qu'incomplète.
        if (shared.length < c.sharedKeys.length) continue;
        loaded.set(r.id, c.channels);
        if (r.iptvOrg) claim(r.id, c.channels);
        // Compte Xtream : catalogue relu catégorie par catégorie (colonnes compactes), pas depuis le cache.
        if (r.kind === "xtream" && r.source?.kind === "xtream") void ingestXtream(r.source);
        else if (c.vodJson) pendingVod.set(r.id, c.vodJson);
        if (reset) rewrite.push([r.id, c, r.kind === "archive" || r.kind === "radioBrowser" || r.kind === "podcasts" || r.kind === "librivox" ? 0 : r.iptvOrg ? 1 : 2]);
        else stored.set(r.id, c.size ?? 0);
        // Catalogue Internet Archive rangé par une version qui le plafonnait à 800 fiches sur TV :
        // actualisé tout de suite pour montrer tous les films.
        const capped = c.old && r.kind === "archive" && env.worker && !HAS_WASM;
        if (env.worker) tagBaseNames(c.channels);
        const out: CachedLoad = { id: r.id, channels: c.channels, shared, epgUrls: c.epgUrls, vodCounts: c.vodCounts ?? {}, fetchedAt: capped ? 0 : c.fetchedAt, hash: capped ? undefined : c.hash };
        onSource(out);
      }
      if (reset) void rebuild();
    },
    async epgRestore(urls) {
      const g = await readGuide().catch(() => null);
      if (!g || !sameUrls(g.urls, urls) || g.to < now() + 3600) return null;
      try {
        w.clearEpg();
        w.epgImport(g.data);
      } catch {
        return null;
      }
      restored = g;
      return { channels: 0, programmes: g.programmes, errors: [] };
    },
    async forgetSource(id) {
      clearTimeout(ingestRetry.get(id)?.timer);
      ingestRetry.delete(id);
      catalogErrors.delete(id);
      await writeStamp("xtream:" + id, 0).catch(() => undefined);
    },
    async diag() {
      const m = jsMemory["../wasm-js/iptv_core_bg.wasm.js"];
      const mem = !HAS_WASM && m ? ((await m()) as { memory?: { buffer: ArrayBuffer } }).memory?.buffer.byteLength : undefined;
      return { memory: mem ?? 0, sources: loaded.size, catalogues: withVod.size + pendingVod.size, owners: owners.size, ingests: activeIngests, xlog: xlog.slice(-12) };
    },
    async cacheUsage() {
      const u = await cacheUsage();
      return { sources: u.sources, guides: u.guide, other: 0 };
    },
    async clearCache() {
      await clearCache();
      stored.clear();
      restored = null;
    },
    async previewSource(source) {
      const pl = await fetchSource(source);
      // Les films et séries comptent dans l'analyse, comme dans l'application native.
      const asChannels = pl.vod.map((i) => ({ id: i.id, sourceId: i.sourceId, name: i.rawName || i.title, url: i.url ?? "", group: i.category }) as Channel);
      return { channels: [], vodCounts: vodCounts(pl.vod), epgUrls: pl.epgUrls, risk: w.analyzeRisk([...pl.channels, ...asChannels]), fetchedAt: now() };
    },
    async removeSource(id, purge) {
      loaded.delete(id);
      pendingVod.delete(id);
      release(id);
      if (withVod.delete(id)) (w.setVod(id, []), catalog.touchCore());
      ingesting.delete(id);
      catalog.remove(id);
      jellyfinUsers.delete(id);
      if (purge) void deleteCache([id]);
    },
    async loadEpg(urls, force, onProgress) {
      // Une nouvelle lecture du guide remplace la précédente (le cœur n'en lit qu'une à la fois).
      const gen = ++epgGen;
      const current = () => gen === epgGen;
      // Le guide passe après les catalogues de films : il attend la fin de leur lecture.
      while (activeIngests > 0 && current()) await new Promise((r) => setTimeout(r, 1000));
      if (!current()) return { channels: 0, programmes: 0, errors: [] };
      const list = [...new Set(urls)];
      const [from, to] = guideWindow();
      // Guide repris du cache : relu seulement si un guide a changé, s'il expire ou s'il date.
      const cached = restored ?? (await readGuide().catch(() => null));
      if (!force && cached && sameUrls(cached.urls, list) && cached.to > now() + 12 * 3600 && Date.now() - cached.at < GUIDE_MAX_AGE) {
        const prints = await Promise.all(list.map(headPrint));
        if (prints.every((p, i) => p && p === cached.prints[i])) {
          if (restored !== cached) {
            w.clearEpg();
            w.epgImport(cached.data);
            restored = cached;
          }
          return { channels: 0, programmes: cached.programmes, errors: [] };
        }
      }
      // Un guide déjà affiché le reste pendant la lecture du nouveau ; sinon affichage guide par guide.
      const staged = !!restored;
      if (staged) w.epgBegin();
      else w.clearEpg();
      // Seuls les identifiants et noms servent à retenir les chaînes du guide : bien moins à
      // transmettre au cœur que les chaînes entières.
      const ids: string[] = [];
      const names: string[] = [];
      for (const ch of loaded.values())
        for (const c of ch) {
          if (c.tvgId) ids.push(c.tvgId);
          names.push(c.name);
          if (c.tvgName) names.push(c.tvgName);
        }
      w.epgFilter(ids, names, from, to);
      const errors: string[] = [];
      const missing: string[] = [];
      const prints: string[] = [];
      let programmes = 0;
      for (const url of list) {
        if (!current()) break;
        try {
          const r = await fetch(url);
          if (r.status === 404 || r.status === 410) {
            missing.push(url);
            prints.push("");
            continue;
          }
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          prints.push(printOf(r.headers));
          // Guide lu et analysé par petits morceaux : sur le fil de l'interface, en rendant la
          // main entre deux (d'un seul tenant, un guide de pays bloquait la TV 10 à 25 s).
          const feed = async (bytes: Uint8Array) => {
            for (let i = 0; i < bytes.length; i += EPG_FEED) {
              if (!current()) throw new Error("abandon");
              w.epgFeed(bytes.subarray(i, i + EPG_FEED));
              await pause();
            }
          };
          const reader = r.body && typeof r.body.getReader === "function" ? r.body.getReader() : null;
          if (reader) for (let n = await reader.read(); !n.done && n.value; n = await reader.read()) await feed(n.value);
          else await feed(new Uint8Array(await r.arrayBuffer()));
          if (!current()) throw new Error("abandon");
          programmes += w.epgEnd();
          if (!staged) onProgress?.({ channels: 0, programmes, errors });
        } catch (e) {
          w.epgAbort();
          prints.push("");
          // fetch rejette sans détail quand le serveur n'autorise pas les autres sites (CORS).
          const msg = e instanceof TypeError ? t("le serveur de ce guide n'autorise pas la lecture depuis un navigateur (il fonctionne dans l'application de bureau et sur TV)") : e instanceof Error ? e.message : String(e);
          errors.push(`${url} : ${msg}`);
        }
      }
      if (!current()) {
        // Remplacée par une lecture plus récente : celle-ci n'écrit rien.
        w.epgAbort();
        return { channels: 0, programmes, errors, missing } as EpgStats;
      }
      if (staged) w.epgCommit();
      restored = null;
      // Rangé pour le lancement suivant ; sans les résumés s'il est trop gros, ou pas du tout
      // si la place manque (les sources passent avant le guide).
      if (programmes) {
        try {
          // TV : rangé sans les résumés (la place y est comptée) ; ils reviennent à l'actualisation.
          let data = w.epgExport(from, to, !env.tv);
          if (data.byteLength > GUIDE_MAX_BYTES) data = w.epgExport(from, to, false);
          const entry: GuideEntry = { urls: list, prints, at: Date.now(), from, to, programmes, data };
          if (data.byteLength <= 2 * GUIDE_MAX_BYTES && storedTotal() + data.byteLength <= budget && (await putGuide(entry))) restored = entry;
          else void deleteGuide();
        } catch {
          void deleteGuide();
        }
      }
      return { channels: 0, programmes, errors, missing } as EpgStats;
    },
    async programmes(channels, from, to) {
      return w.programmesJson(JSON.stringify(channels), from, to);
    },
    async catchupUrl(channel, start, stop) {
      return w.catchupUrl(channel, start, stop, now()) ?? null;
    },
    async searchProgrammes() {
      // Recherche dans le guide non disponible en version TV (mémoire limitée).
      return [];
    },
    async vodByTmdb(ids) {
      await flushVod();
      return [...w.vodByTmdb(ids), ...catalog.byTmdb(ids)];
    },
    async vodQuery(q) {
      await flushVod();
      return catalog.query(q);
    },
    async vodFacets(kind, prefs, adult) {
      await flushVod();
      return catalog.facets(kind, prefs, adult);
    },
    async vodSearch(text, field, prefs, adult, perKind) {
      await flushVod();
      const res = w.vodSearch(text, field, prefs, adult, perKind);
      // Films et séries des comptes Xtream compacts : même recherche, fusionnée.
      for (const kind of ["movie", "series"] as const) {
        const page = catalog.query({ kind, text, field, preferLanguages: prefs, includeAdult: adult, limit: perKind });
        if (page.total) res[kind] = page;
      }
      return res;
    },
    onCatalog(cb) {
      catalogListeners.push(cb);
    },
    async vodDetail(id, keys) {
      await flushVod();
      const cached = details.get(id);
      if (cached) return cached;
      const item = w.vodItem(id) ?? catalog.item(id);
      if (!item) throw new Error(t("Contenu introuvable (source désactivée ?)"));
      // Plusieurs sources pour ce contenu : si la première ne répond pas, la suivante prend le relais.
      let d: VodDetail | null = null;
      let firstError: unknown;
      for (const copy of [item, ...(item.alternates ?? [])]) {
        try {
          // Une source qui tarde ne bloque pas la fiche quand d'autres copies existent.
          d = item.alternates?.length
            ? await Promise.race([sourceDetail(copy), new Promise<never>((_, no) => setTimeout(() => no(new Error(t("La source ne répond pas."))), 8000))])
            : await sourceDetail(copy);
          if (copy !== item) d = { ...d, item: { ...item, url: d.item.url ?? item.url } };
          break;
        } catch (e) {
          firstError ??= e;
        }
      }
      if (!d) throw firstError instanceof Error ? firstError : new Error(String(firstError));
      const kind = item.kind;
      const lang = keys.language ?? "fr-FR";
      const tmdb = keys.tmdb?.trim();
      if (tmdb && (kind === "movie" || kind === "series" || kind === "show")) {
        const bearer = w.tmdbIsBearer(tmdb) ? tmdb : undefined;
        let tmdbId = d.item.tmdbId;
        if (!tmdbId) tmdbId = w.tmdbPick(await metaJson(w.tmdbSearchUrl(kind, d.item.title, d.item.year, tmdb, lang), bearer).catch(() => "{}"), d.item.title);
        if (tmdbId) {
          const text = await metaJson(w.tmdbDetailsUrl(kind, tmdbId, tmdb, lang), bearer).catch(() => null);
          if (text) d = w.tmdbApply(d, text);
        }
      }
      const omdb = keys.omdb?.trim();
      if (omdb && d.item.imdbId) {
        const text = await metaJson(w.omdbUrl(d.item.imdbId, omdb)).catch(() => null);
        if (text) d = w.omdbApply(d, text);
      }
      w.vodEnrich(item.id, d);
      if (details.size > 300) details.clear();
      details.set(id, d);
      return d;
    },
    async person(name, tmdbId, keys) {
      await flushVod();
      const items = w.vodWithPerson(name);
      const view: Awaited<ReturnType<Backend["person"]>> = { name, items, credits: [] };
      const tmdb = keys.tmdb?.trim();
      if (!tmdb) return view;
      const lang = keys.language ?? "fr-FR";
      const bearer = w.tmdbIsBearer(tmdb) ? tmdb : undefined;
      let pid = tmdbId;
      if (!pid) {
        const text = await metaJson(w.tmdbPersonSearchUrl(name, tmdb, lang), bearer).catch(() => null);
        pid = text ? (JSON.parse(text).results?.[0]?.id as number | undefined) : undefined;
      }
      if (!pid) return view;
      const text = await metaJson(w.tmdbPersonUrl(pid, tmdb, lang), bearer).catch(() => null);
      if (!text) return view;
      const info = w.tmdbPersonInfo(text);
      for (const c of info.credits) {
        const hit = w.vodMatchCredit(c.title, c.year, c.tmdbId, c.kind);
        if (hit && !items.some((i) => i.id === hit.id)) items.push(hit);
        view.credits.push({ ...c, availableId: hit?.id });
      }
      return { ...view, photo: info.photo, biography: info.biography, birthday: info.birthday, knownFor: info.knownFor, items };
    },
    async jellyfinLogin(server, username, password) {
      const base = server.trim().replace(/\/+$/, "");
      const r = await fetch(`${base}/Users/AuthenticateByName`, {
        method: "POST",
        headers: { Authorization: w.jellyfinAuthHeader(), "Content-Type": "application/json" },
        body: JSON.stringify({ Username: username, Pw: password }),
      }).catch(() => {
        throw new Error(t("Serveur injoignable depuis le navigateur (vérifiez l'adresse et l'autorisation CORS du serveur)."));
      });
      if (r.status === 401) throw new Error("Identifiant ou mot de passe incorrect.");
      if (!r.ok) throw new Error(t("Le serveur a répondu {status}", { status: r.status }));
      const j = await r.json().catch(() => {
        throw new Error("Ce serveur ne semble pas être Jellyfin ou Emby.");
      });
      return { server: base, userId: j.User?.Id, token: j.AccessToken, serverName: j.ServerName ?? j.User?.ServerName };
    },
    // Enregistrement impossible depuis un navigateur ou une TV (pas d'accès disque).
    async recList() {
      return [];
    },
    async recSchedule() {
      throw new Error("L'enregistrement n'est disponible que sur l'application de bureau ou Android.");
    },
    async recCancel() {},
    async probeStream(s, timeoutMs) {
      // Le navigateur ne fixe ni User-Agent ni Referer : le test reflète ce que le lecteur obtiendra.
      // Pas d'en-tête Range (requête préliminaire CORS refusée par bien des serveurs) : seul le premier bloc est lu.
      const started = performance.now();
      // Chromium < 66 (TV Samsung 2018) : pas d'AbortController, le délai est tenu par une course.
      const ctrl = typeof AbortController === "function" ? new AbortController() : null;
      let late = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          late = true;
          ctrl?.abort();
          reject(new Error("timeout"));
        }, timeoutMs);
      });
      deadline.catch(() => undefined);
      try {
        const r = await Promise.race([fetch(s.url, { signal: ctrl?.signal, cache: "no-store" }), deadline]);
        if (!r.ok) return { ok: false, ms: performance.now() - started, error: `HTTP ${r.status}` };
        const reader = r.body?.getReader();
        const first = reader ? (await Promise.race([reader.read(), deadline])).value : new Uint8Array(await Promise.race([r.arrayBuffer(), deadline]));
        reader?.cancel().catch(() => undefined);
        const ms = performance.now() - started;
        const playlist = (r.headers.get("content-type") ?? "").includes("mpegurl") || /\.m3u8($|\?)/i.test(s.url);
        if (!first?.length) return { ok: false, ms, error: "réponse vide" };
        if (playlist && !new TextDecoder().decode(first.slice(0, 512)).includes("#EXTM3U")) return { ok: false, ms, error: "réponse qui n'est pas une playlist" };
        return { ok: true, ms };
      } catch (e) {
        return { ok: false, ms: performance.now() - started, error: late ? "trop lent" : "inaccessible depuis le navigateur" };
      } finally {
        clearTimeout(timer);
      }
    },
    // Reprise entre appareils : la TV ne peut pas écouter, elle envoie et interroge un appareil natif.
    async handoffSend(code, host, port, payload) {
      const nonce = new Uint8Array(12);
      crypto.getRandomValues(nonce);
      const body = w.handoffSeal(code, JSON.stringify(payload), nonce);
      const r = await fetch(`${handoffBase(host, port)}/myiptv-handoff/play`, { method: "POST", body, headers: { "Content-Type": "application/octet-stream" } }).catch(() => {
        throw new Error(t("Appareil injoignable : vérifiez l'adresse et que les deux appareils sont sur le même réseau."));
      });
      if (r.status === 403) throw new Error(t("Code du foyer différent sur cet appareil."));
      if (r.status === 503) throw new Error(t("Réception désactivée sur cet appareil."));
      if (!r.ok) throw new Error(t("L'appareil a répondu {status}.", { status: r.status }));
    },
    async handoffFetch(code, host, port) {
      const r = await fetch(`${handoffBase(host, port)}/myiptv-handoff/now`, { cache: "no-store" }).catch(() => {
        throw new Error(t("Appareil injoignable : vérifiez l'adresse et que les deux appareils sont sur le même réseau."));
      });
      if (r.status === 204) return null;
      if (r.status === 503) throw new Error(t("Réception désactivée sur cet appareil."));
      if (!r.ok) throw new Error(t("L'appareil a répondu {status}.", { status: r.status }));
      return w.handoffReceive(code, new Uint8Array(await r.arrayBuffer()), Math.floor(Date.now() / 1000));
    },
    async shareFetch(address, code) {
      let base = address.trim().replace(/\/+$/, "");
      if (!/^https?:\/\//.test(base)) base = `http://${base}`;
      if (!/:\d+$/.test(base)) base += `:${SHARE_PORT}`;
      const r = await fetch(`${base}/myiptv-share/${w.shareId(code)}`, { cache: "no-store" }).catch(() => {
        throw new Error(
          location.protocol === "https:"
            ? t("Le navigateur bloque l'accès aux appareils du réseau depuis une page sécurisée : utilisez l'application ou la version TV.")
            : t("Appareil injoignable : vérifiez l'adresse et que les deux appareils sont sur le même réseau."),
        );
      });
      if (r.status === 404) throw new Error("Code incorrect.");
      if (r.status === 410) throw new Error(t("Ce partage est terminé ou a expiré."));
      if (!r.ok) throw new Error(t("L'appareil a répondu {status}.", { status: r.status }));
      return w.shareOpen(code, new Uint8Array(await r.arrayBuffer()));
    },
    async recInfo() {
      return null;
    },
    async play(req): Promise<PlayInfo> {
      // Directs YouTube : lecteur intégré quand l'identifiant est dans l'adresse,
      // sinon lien d'ouverture (la version web ne peut pas lire la page de la chaîne).
      if (w.isYoutube(req.url)) return { url: w.youtubeEmbed(req.url) ?? req.url, kind: "youtube", timeshift: false };
      return { url: req.url, kind: guessKind(req.url), timeshift: false };
    },
    async openStream(s): Promise<PlayInfo> {
      if (w.isYoutube(s.url)) throw new Error("Les directs YouTube ne s'affichent pas en multivue.");
      return { url: s.url, kind: guessKind(s.url), timeshift: false };
    },
    async stop() {},
  };
}

function handoffBase(host: string, port: number): string {
  return host.includes(":") && !host.startsWith("[") ? `http://[${host}]:${port}` : `http://${host}:${port}`;
}
