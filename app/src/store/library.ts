import { adoptBaseNames, channelIds, groupChannels, warmBaseNames } from "../lib/variants";
import { startTask } from "./activity";
import { t, plural } from "../lib/t";
import { withContent } from "../lib/playlists";
import { create } from "zustand";
import { getBackend, isTauri, type CachedLoad } from "../platform";
import type { Channel, EpgStats, Programme, Source } from "../types";
import { errorMessage, nowSec } from "../lib/util";
import { useSettings } from "./settings";
import { autoGuideUrls, filterEpgUrls } from "../lib/languages";
import { isIptvOrgList, isIptvOrgSubList } from "../lib/m3uStream";
import { whenIdle } from "../lib/sched";
import { isTvDevice } from "../lib/compat";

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
  /** Incrémenté quand un catalogue Xtream lu en arrière-plan grandit (total des films). */
  catalogVersion: number;
  /** Chaînes par source, y compris celles fournies par une autre liste (sous-listes iptv-org). */
  sourceCounts: Record<string, number>;

  loadAll(force?: boolean): Promise<void>;
  /** Relit une seule source tout de suite (bouton « Recharger cette source »). */
  reloadSource(id: string): Promise<void>;
  loadEpg(force?: boolean): Promise<void>;
  ensureProgrammes(channels: Channel[], from: number, to: number): Promise<void>;
}

/** Chaînes dont les programmes restent en mémoire (le guide et les vignettes en redemandent au besoin). */
const MAX_GUIDE_CHANNELS = 1500;
/** Sources chargées en parallèle : peu sur TV (processeur et réseau modestes). */
const LOAD_CONCURRENCY = isTvDevice ? 3 : 6;
/** Calme demandé avant chaque étape de fond : rien ne se charge pendant que l'on navigue. */
const QUIET_MS = isTvDevice ? 2000 : 400;
/** Âge au-delà duquel une source reprise du cache est actualisée en arrière-plan (version web). */
const REFRESH_AFTER_MS = 12 * 3600 * 1000;
/** Catalogues (Internet Archive, radios, podcasts, LibriVox) : ils changent peu, leur analyse coûte. */
const CATALOG_REFRESH_AFTER_MS = 7 * 86400 * 1000;
const isCatalog = (s: Source) => s.kind === "archive" || s.kind === "radioBrowser" || s.kind === "podcasts" || s.kind === "librivox" || s.kind === "jellyfin";
/**
 * Âge d'actualisation d'une source reprise du cache. Une sous-liste iptv-org dont toutes les
 * chaînes sont déjà dans l'index n'apporte rien de plus que lui : sur TV, actualisée au même
 * rythme que les catalogues (des centaines de sous-listes à retélécharger sinon).
 */
const refreshAge = (s: Source) =>
  s.kind !== "jellyfin" && isCatalog(s) ? CATALOG_REFRESH_AFTER_MS : isTvDevice && iptvSub(s) && !loaded.get(s.id)?.channels.length ? CATALOG_REFRESH_AFTER_MS : REFRESH_AFTER_MS;
/**
 * Ordre des chargements : films, séries et autres catalogues d'abord, puis les chaînes (listes
 * iptv-org principales avant leurs sous-listes, qui en reprennent les entrées). Le guide passe
 * en tout dernier, une fois le reste chargé.
 */
const loadRank = (s: Source) => (isCatalog(s) || s.kind === "xtream" ? 0 : iptvSub(s) ? 2 : 1);
let loadGeneration = 0;

/** Résultat brut par source, gardé pour ne recharger que les sources nouvelles ou modifiées. */
interface LoadedSource {
  signature: string;
  /** Chaînes propres à la source. */
  channels: Channel[];
  /** Adresses fournies par une autre liste iptv-org (chaînes identiques, non dupliquées). */
  shared: string[];
  epgUrls: string[];
  vodCounts: Record<string, number>;
  fetchedAt: number;
  hash?: string;
  error?: string;
  /** Mémo de l'assemblage (publish) : chaînes retenues et alias, refaits seulement si besoin. */
  own?: { unverified: boolean; list: Channel[] };
  alias?: { version: number; pairs: [string, string][]; count: number };
}

/** Change à chaque modification des listes iptv-org fournisseuses : les alias sont à refaire. */
let ownersVersion = 0;

/** Flux servi depuis une adresse IP brute (`http://1.2.3.4:8080/…`), sans expression régulière. */
function rawIpUrl(url: string): boolean {
  const start = url.startsWith("http://") ? 7 : url.startsWith("https://") ? 8 : -1;
  if (start < 0) return false;
  let dots = 0;
  let digits = 0;
  for (let i = start; i < url.length; i++) {
    const c = url.charCodeAt(i);
    if (c >= 48 && c <= 57) {
      if (++digits > 3) return false;
    } else if (c === 46) {
      if (!digits || ++dots > 3) return false;
      digits = 0;
    } else return (c === 58 || c === 47) && dots === 3 && digits > 0;
  }
  return false;
}
const loaded = new Map<string, LoadedSource>();
/**
 * Listes iptv-org : adresse -> chaîne de la liste qui la fournit. Les centaines de sous-listes
 * (catégories, pays, langues, régions, villes) reprennent les entrées de l'index : chacune n'y
 * est analysée et gardée qu'une fois, les autres listes y renvoient.
 */
const owners = new Map<string, Channel>();
/** Chaînes déjà reçues d'une source encore en chargement (affichées au fur et à mesure). */
const partials = new Map<string, Channel[]>();
/** Intervalle minimal entre deux affichages intermédiaires (regroupement des copies compris). */
const PARTIAL_PUBLISH_MS = 1000;
/** Guides du dernier chargement du guide : inutile de le relire s'ils n'ont pas changé. */
let lastEpgKey = "";
/** Cache des résultats déjà relu (une fois par lancement). */
let cacheRead = false;
/** Suivi des catalogues Xtream lus en arrière-plan, branché une fois. */
let catalogHooked = false;
/**
 * Nombres de contenus des catalogues Xtream lus en arrière-plan, par source : ils priment sur
 * ceux du chargement (la lecture des films commence avant la fin de celle des directs).
 */
const catalogCounts = new Map<string, Record<string, number>>();
/** Catalogues Xtream en échec (lus en arrière-plan), avec leur message. */
const catalogErrors = new Map<string, string>();
/**
 * Sources en échec relues plus tard, une à la fois : 1, 5, 15 puis 60 min. Un échec ne se fige
 * pas (la source est retentée), et un serveur qui refuse n'est pas relancé en rafale.
 */
const RETRY_MIN = [1, 5, 15, 60];
const retries = new Map<string, { attempt: number; timer?: ReturnType<typeof setTimeout> }>();
/** Message d'un refus du serveur (code HTTP 401/403 ou identifiants), en français comme en anglais. */
const refusal = (m: string) => /HTTP 40[13]\b|\b40[13]\b/.test(m) || m === t("Identifiants Xtream refusés ou abonnement expiré.");
function scheduleRetry(id: string, reload: () => void) {
  const st = retries.get(id) ?? { attempt: 0 };
  if (st.timer || st.attempt >= RETRY_MIN.length) return;
  const min = RETRY_MIN[st.attempt++];
  st.timer = setTimeout(() => {
    st.timer = undefined;
    const r = loaded.get(id);
    if (r?.error) loaded.delete(id);
    reload();
  }, min * 60_000);
  retries.set(id, st);
}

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

/** Langues des directs Xtream gardés sur TV : réglage, sinon langues des profils. */
function liveLanguages(): string[] {
  const st = useSettings.getState();
  return st.playback.liveLanguages?.length ? st.playback.liveLanguages : [...new Set(st.profiles.flatMap((p) => p.languages))];
}

/** Recharge les comptes Xtream (langues des directs changées) ; les autres sources restent. */
export function reloadXtream() {
  const ids = new Set(useSettings.getState().sources.filter((s) => s.kind === "xtream").map((s) => s.id));
  for (const id of ids) {
    const r = loaded.get(id);
    if (r) (loaded.delete(id), release(r));
  }
  void useLibrary.getState().loadAll();
}

const iptvOrg = (s: Source) => s.kind === "m3uUrl" && isIptvOrgList(s.url);
const iptvSub = (s: Source) => s.kind === "m3uUrl" && isIptvOrgSubList(s.url);

/** Enregistre les chaînes d'une liste iptv-org comme fournisseuses de leurs adresses. */
function claim(r: LoadedSource) {
  ownersVersion++;
  for (const c of r.channels) if (!owners.has(c.url)) owners.set(c.url, c);
}

/** Oublie les adresses fournies par une source (retirée, désactivée ou rechargée). */
function release(r: LoadedSource | undefined) {
  if (r) ownersVersion++;
  if (r) for (const c of r.channels) if (owners.get(c.url) === c) owners.delete(c.url);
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
  const sourceCounts: Record<string, number> = {};
  const aliases: [string, string][] = [];
  for (const s of sources) {
    const partial = partials.get(s.id);
    const r = loaded.get(s.id) ?? (partial ? { channels: partial, shared: [] as string[], epgUrls: [] as string[], vodCounts: {} as Record<string, number>, error: undefined } : undefined);
    if (!r) continue;
    if (r.error) errors[s.id] = r.error;
    else if (catalogErrors.has(s.id)) errors[s.id] = catalogErrors.get(s.id)!;
    // Listes intégrées : un flux servi depuis une adresse IP brute est le plus souvent un relais
    // non officiel d'une chaîne ; écarté sauf choix contraire de l'utilisateur. Résultat gardé
    // par source : des milliers de chaînes à refiltrer à chaque affichage coûtaient sur TV.
    const unverified = !s.builtin || !!includeUnverified;
    let own: Channel[];
    if (!loaded.has(s.id)) own = unverified ? r.channels : r.channels.filter((c) => !rawIpUrl(c.url));
    else {
      const e = r as LoadedSource;
      const memo = e.own && e.own.unverified === unverified ? e.own : { unverified, list: unverified ? e.channels : e.channels.filter((c) => !rawIpUrl(c.url)) };
      e.own = memo;
      own = memo.list;
    }
    for (const c of own) all.push(c);
    let count = own.length;
    // Chaîne fournie par une autre liste : son identifiant dans cette liste (favoris, listes
    // parentales enregistrés avec) reste reconnu. Même clé, seul le préfixe de la source change.
    if (r.shared.length) {
      const e = r as LoadedSource;
      if (!e.alias || e.alias.version !== ownersVersion) {
        const pairs: [string, string][] = [];
        for (const url of r.shared) {
          const o = owners.get(url);
          if (o) pairs.push([`${s.id}:${o.id.slice(o.id.indexOf(":") + 1)}`, o.id]);
        }
        e.alias = { version: ownersVersion, pairs, count: pairs.length };
      }
      count += e.alias.count;
      for (const p of e.alias.pairs) aliases.push(p);
    }
    sourceCounts[s.id] = count;
    for (const u of r.epgUrls) epgUrls.push(u);
    for (const [k, n] of Object.entries(catalogCounts.get(s.id) ?? r.vodCounts)) vodCounts[k] = (vodCounts[k] ?? 0) + n;
  }
  // Catalogue Xtream lu avant la fin du chargement de sa source : compté quand même.
  for (const src of sources)
    if (!loaded.has(src.id) && !partials.has(src.id)) for (const [k, n] of Object.entries(catalogCounts.get(src.id) ?? {})) vodCounts[k] = (vodCounts[k] ?? 0) + n;
  // Guides limités aux pays des langues favorites de tous les profils.
  const langs = [...new Set(useSettings.getState().profiles.flatMap((p) => p.languages))];
  // Guides par pays : seulement là où ils sont lisibles (le navigateur seul est bloqué par CORS).
  const autoGuide = useSettings.getState().playback.autoEpg !== false && canFetchGuides() && all.some((c) => c.tvgId);
  // Copies d'une même chaîne (sources, qualités) regroupées sous une seule entrée.
  const grouped = groupChannels(all);
  const byId = new Map<string, Channel>();
  for (const c of grouped) for (const id of channelIds(c)) byId.set(id, c);
  for (const [alias, id] of aliases) {
    const c = byId.get(id);
    if (c && !byId.has(alias)) byId.set(alias, c);
  }
  set((st) => ({
    channels: grouped,
    byId,
    errors,
    loading: intermediate,
    vodCounts,
    sourceCounts,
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
  catalogVersion: 0,
  sourceCounts: {},

  async loadAll(force = false) {
    // Un nouveau chargement remplace le précédent : celui-ci s'arrête. Les sources déjà
    // chargées restent acquises, le suivant ne refait que ce qui manque.
    const gen = ++loadGeneration;
    const current = () => gen === loadGeneration;
    const all_sources = useSettings.getState().sources;
    const sources = all_sources.filter((s) => s.enabled);
    const wanted = new Set(sources.map((s) => s.id));
    const web = !isTauri;

    const backend = await getBackend();
    if (!current()) return;
    if (backend.onCatalog && !catalogHooked) {
      catalogHooked = true;
      // Catalogue Xtream qui grandit : seuls les nombres changent, la liste des chaînes n'est pas refaite.
      backend.onCatalog((id, counts, done, error) => {
        catalogCounts.set(id, counts);
        if (done) {
          const had = catalogErrors.get(id);
          if (error) catalogErrors.set(id, error);
          else catalogErrors.delete(id);
          if (had !== error)
            set((st) => {
              const errors = { ...st.errors };
              if (error) errors[id] = error;
              else if (!loaded.get(id)?.error) delete errors[id];
              return { errors };
            });
        }
        const on = new Set(useSettings.getState().sources.filter((x) => x.enabled).map((x) => x.id));
        const vodCounts: Record<string, number> = {};
        const add = (c: Record<string, number>) => Object.entries(c).forEach(([k, n]) => (vodCounts[k] = (vodCounts[k] ?? 0) + n));
        for (const [sid, r] of loaded) if (on.has(sid) && !catalogCounts.has(sid)) add(r.vodCounts);
        for (const [sid, c] of catalogCounts) if (on.has(sid)) add(c);
        set((st) => ({ vodCounts, catalogVersion: st.catalogVersion + 1 }));
      });
    }
    // Version web et TV : affichage immédiat depuis le cache des résultats analysés (relu par le
    // cœur, hors du fil de l'interface) ; les sources sont actualisées ensuite, en arrière-plan.
    if (web && !cacheRead && backend.cacheLoad) {
      cacheRead = true;
      const got: CachedLoad[] = [];
      await backend
        .cacheLoad(
          sources.filter((s) => !loaded.has(s.id)).map((s) => ({ id: s.id, signature: sourceSignature(s), iptvOrg: iptvOrg(s), kind: s.kind, source: s.kind === "xtream" ? s : undefined })),
          all_sources.map((s) => s.id),
          (c) => (adoptBaseNames(c.channels), got.push(c)),
        )
        .catch(() => undefined);
      if (!current()) return;
      const byId = new Map(sources.map((s) => [s.id, s]));
      for (const c of got) {
        const s = byId.get(c.id);
        if (!s || loaded.has(c.id)) continue;
        const r: LoadedSource = { signature: sourceSignature(s), channels: c.channels, shared: c.shared, epgUrls: c.epgUrls, vodCounts: c.vodCounts, fetchedAt: c.fetchedAt, hash: c.hash };
        loaded.set(c.id, r);
        if (iptvOrg(s)) claim(r);
      }
      for (const r of loaded.values()) await warmBaseNames(r.channels);
      if (!current()) return;
      if (loaded.size) publish(set, sources);
      // Guide du lancement précédent, aussitôt consultable ; son actualisation passe en dernier.
      const urls = get().epgUrls;
      if (urls.length && backend.epgRestore) {
        const stats = await backend.epgRestore([...new Set(urls)]).catch(() => null);
        if (stats && current()) set((st) => ({ epgStats: stats, programmes: {}, loadedRange: {}, epgVersion: st.epgVersion + 1 }));
      }
    }

    // Sources retirées ou désactivées : libérées du backend (le cache disque est conservé).
    for (const [id, r] of [...loaded]) if (!wanted.has(id)) (loaded.delete(id), release(r));
    await Promise.all(all_sources.filter((s) => !s.enabled).map((s) => backend.removeSource(s.id, false).catch(() => undefined)));
    // Une liste qui renvoie à une adresse dont la source fournisseuse a disparu est rechargée.
    for (const [id, r] of [...loaded]) if (r.shared.some((u) => !owners.has(u))) (loaded.delete(id), release(r));

    // Seules les sources nouvelles ou dont la configuration a changé sont (re)chargées.
    const pending = sources.filter((s) => force || loaded.get(s.id)?.signature !== sourceSignature(s));
    // Version web : sources reprises du cache depuis trop longtemps, actualisées sans urgence.
    const stale = web && !force ? sources.filter((s) => !pending.includes(s) && Date.now() - (loaded.get(s.id)?.fetchedAt ?? 0) > refreshAge(s)) : [];
    if (!pending.length && !stale.length) {
      publish(set, sources);
      if (get().epgUrls.join() !== lastEpgKey) {
        await whenIdle(QUIET_MS);
        if (current()) await get().loadEpg();
      }
      return;
    }

    /**
     * Charge une série de sources, quelques-unes à la fois, en rendant la main entre deux et
     * jamais pendant que l'utilisateur navigue. Les sous-listes iptv-org attendent l'index
     * (et les autres listes iptv-org) : elles n'ont alors presque plus rien à analyser.
     * Renvoie vrai si des chaînes ont changé.
     */
    const run = async (list: Source[], refresh: boolean, task: ReturnType<typeof startTask>): Promise<boolean> => {
      let changed = false;
      const ordered = [0, 1, 2].flatMap((rank) => list.filter((s) => loadRank(s) === rank));
      const firsts = ordered.filter((s) => iptvOrg(s) && !iptvSub(s));
      let firstsLeft = firsts.length;
      let firstsDone: () => void = () => undefined;
      const firstsReady = firstsLeft ? new Promise<void>((r) => (firstsDone = r)) : Promise.resolve();
      const queue = [...ordered];
      // Affichage au fur et à mesure : au plus toutes les secondes, plus espacé si le
      // regroupement coûte cher, et seulement quand l'utilisateur ne navigue pas.
      let lastPublish = 0;
      let publishCost = 0;
      let publishTimer: ReturnType<typeof setTimeout> | undefined;
      const publishSoon = () => {
        if (publishTimer || refresh) return;
        const wait = Math.max(0, lastPublish + Math.max(PARTIAL_PUBLISH_MS, publishCost * 8) - Date.now());
        publishTimer = setTimeout(async () => {
          await whenIdle(QUIET_MS);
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
          if (iptvSub(src)) await firstsReady;
          // Cœur hors du fil de l'interface : rien à espacer, seul l'affichage attend le calme.
          if (!backend.offThread) await whenIdle(QUIET_MS);
          if (!current()) return;
          const before = loaded.get(src.id);
          try {
            task.update({ detail: src.name });
            // Application native : doublons retirés ici ; version web : par le cœur, qui range
            // aussi le résultat dans son cache.
            const known =
              iptvOrg(src) && !web
                ? (url: string) => {
                    const o = owners.get(url);
                    return !!o && o.sourceId !== src.id;
                  }
                : undefined;
            const r = await backend.loadSource(
              await withContent(src),
              force,
              refresh
                ? undefined
                : (p) => {
                    if (!current()) return;
                    adoptBaseNames(p.channels);
                    const list = partials.get(src.id) ?? [];
                    for (const c of p.channels) list.push(c);
                    partials.set(src.id, list);
                    task.update({ detail: `${src.name} · ${plural(list.length, "{n} chaîne", "{n} chaînes")}${p.total ? ` (${Math.round((p.done / p.total) * 100)} %)` : ""}` });
                    publishSoon();
                  },
              web ? { iptvOrg: iptvOrg(src), signature: sourceSignature(src), hash: refresh ? before?.hash : undefined, languages: liveLanguages() } : { known, hash: refresh ? before?.hash : undefined },
            );
            if (!current()) return;
            adoptBaseNames(r.channels);
            if (r.unchanged && before) {
              before.fetchedAt = Date.now();
              continue;
            }
            // Application native : les sous-listes arrivent entières, les doublons sont retirés ici.
            let own = r.channels;
            const shared = r.shared ?? [];
            if (known && !r.shared) {
              own = [];
              for (const c of r.channels) if (known(c.url)) shared.push(c.url);
              else own.push(c);
            }
            const entry: LoadedSource = { signature: sourceSignature(src), channels: own, shared, epgUrls: r.epgUrls, vodCounts: r.vodCounts ?? {}, fetchedAt: Date.now(), hash: r.hash, error: r.staleError };
            release(before);
            loaded.set(src.id, entry);
            const rt = retries.get(src.id);
            if (rt) (clearTimeout(rt.timer), retries.delete(src.id));
            if (iptvOrg(src)) claim(entry);
            changed = true;
          } catch (e) {
            // Une actualisation en échec garde les chaînes déjà connues.
            if (!before || !refresh) {
              loaded.set(src.id, { signature: sourceSignature(src), channels: [], shared: [], epgUrls: [], vodCounts: {}, fetchedAt: Date.now(), error: errorMessage(e) });
              release(before);
              changed = true;
              // Nouvel essai plus tard, avec un recul progressif (pas de rafale).
              // Un refus (401, 403, identifiants) n'est pas retenté tout seul : insister auprès d'un
              // serveur qui bloque prolonge souvent le blocage. « Recharger cette source » reste possible.
              if ((src.kind === "xtream" || src.kind === "m3uUrl") && !refusal(errorMessage(e))) scheduleRetry(src.id, () => void get().loadAll());
            }
          } finally {
            partials.delete(src.id);
            task.step();
            if (firsts.includes(src) && --firstsLeft === 0) firstsDone();
            if (changed && (queue.length || pendingWorkers > 1) && loaded.get(src.id)?.channels.length) publishSoon();
          }
        }
      };
      let pendingWorkers = Math.min(LOAD_CONCURRENCY, queue.length);
      await Promise.all(Array.from({ length: pendingWorkers }, () => worker().finally(() => pendingWorkers--)));
      // Un arrêt anticipé ne doit pas laisser des sous-listes en attente de l'index.
      firstsDone();
      clearTimeout(publishTimer);
      return changed;
    };

    if (pending.length) {
      set({ loading: true });
      const task = startTask(pending.length === sources.length ? t("Chargement des sources") : t("Chargement des nouvelles sources"), { done: 0, total: pending.length });
      try {
        await run(pending, false, task);
      } finally {
        task.end();
      }
      if (!current()) return;
      publish(set, sources);
    }
    // Le guide n'est relu que si ses adresses ont changé ou si de nouvelles chaînes peuvent s'y
    // rattacher. Version web : relu à chaque lancement (le cœur garde le guide en cache et ne le
    // retélécharge que si un guide a changé), en tout dernier.
    const newChannels = pending.some((p) => loaded.get(p.id)?.channels.length || loaded.get(p.id)?.shared.length);
    let guideDue = force || newChannels || get().epgUrls.join() !== lastEpgKey;
    if (stale.length && current()) {
      const task = startTask(t("Actualisation des sources"), { done: 0, total: stale.length });
      let refreshed = false;
      try {
        refreshed = await run(stale, true, task);
      } finally {
        task.end();
      }
      if (!current()) return;
      if (refreshed) {
        await whenIdle(QUIET_MS);
        if (!current()) return;
        publish(set, sources);
        guideDue ||= get().epgUrls.join() !== lastEpgKey;
      }
    }
    if (guideDue) {
      await whenIdle(QUIET_MS);
      if (current()) await get().loadEpg(force);
    }
  },

  async reloadSource(id: string) {
    const rt = retries.get(id);
    if (rt) (clearTimeout(rt.timer), retries.delete(id));
    catalogErrors.delete(id);
    const r = loaded.get(id);
    if (r) (loaded.delete(id), release(r));
    const backend = await getBackend();
    // Catalogue Xtream relu lui aussi (le cœur oublie sa dernière lecture de cette source).
    await backend.forgetSource?.(id).catch(() => undefined);
    await get().loadAll();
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
      // Guide par guide (premier chargement) : le guide se remplit au fur et à mesure.
      const stats = await backend.loadEpg(urls, force, (partial) => set((s) => ({ epgStats: partial, programmes: {}, loadedRange: {}, epgVersion: s.epgVersion + 1 })));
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
