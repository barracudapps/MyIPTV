import { create } from "zustand";
import { getBackend, isTauri } from "../platform";
import type { Channel, Handoff, HandoffPeer, VodItem } from "../types";
import { useLibrary } from "../store/library";
import { usePlayer } from "../store/player";
import { metaKeys } from "../store/settings";
import { useUi } from "../store/ui";
import { channelIds } from "./variants";
import { normalize } from "./util";
import { t } from "./t";

/**
 * « Continuer sur… » : reprise d'une chaîne, d'un film ou d'un épisode (avec sa position) sur
 * un autre appareil MyIPTV du réseau. Les appareils partagent un code du foyer qui chiffre
 * chaque message. Le récepteur retrouve le contenu dans ses propres sources et applique son
 * contrôle parental : aucune adresse de flux ne circule.
 */

const KEY = "myiptv-handoff";
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/** Appareil saisi à la main (TV, réseau sans découverte). */
export interface ManualDevice {
  host: string;
  port: number;
  name: string;
}

interface Prefs {
  /** Réception active (appareils natifs : écoute sur le réseau local). */
  enabled: boolean;
  /** Vrai quand l'utilisateur a lui-même activé ou coupé la réception (sinon : réglage par défaut). */
  enabledChosen?: boolean;
  code: string;
  name: string;
  deviceId: string;
  manual: ManualDevice[];
}

function randomCode(): string {
  const r = new Uint8Array(8);
  crypto.getRandomValues(r);
  const raw = [...r].map((b) => ALPHABET[b % ALPHABET.length]).join("");
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function defaultName(): string {
  const ua = navigator.userAgent;
  if (/tizen/i.test(ua)) return "TV Samsung";
  if (/web0s|webos/i.test(ua)) return "TV LG";
  if (/android/i.test(ua)) return /tv|aft|bravia|shield/i.test(ua) ? "Android TV" : "Android";
  if (/mac os/i.test(ua)) return "Mac";
  if (/windows/i.test(ua)) return "PC Windows";
  return "MyIPTV";
}

function load(): Prefs {
  let saved: Partial<Prefs> = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    /* préférences absentes */
  }
  const p: Prefs = { code: saved.code || randomCode(), name: saved.name || defaultName(), deviceId: saved.deviceId || randomCode().replace("-", ""), manual: saved.manual ?? [], ...saved } as Prefs;
  // Réception active par défaut (choix du propriétaire, 0.7.1). Les installations 0.7.0 avaient
  // enregistré « désactivé » sans que l'utilisateur l'ait choisi : seul un choix explicite est conservé.
  p.enabled = saved.enabledChosen ? saved.enabled !== false : true;
  if (!saved.code) save(p);
  return p;
}

function save(p: Prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* stockage indisponible */
  }
}

interface HandoffState extends Prefs {
  /** Port d'écoute (0 : réception inactive). */
  port: number;
  error?: string;
  set(patch: Partial<Prefs>): Promise<void>;
  apply(): Promise<void>;
}

export const useHandoff = create<HandoffState>((set, get) => ({
  ...load(),
  port: 0,
  async set(patch) {
    const next = { ...get(), ...patch };
    const { enabled, code, name, deviceId, manual } = next;
    const enabledChosen = "enabled" in patch || next.enabledChosen;
    save({ enabled, enabledChosen, code, name, deviceId, manual });
    if ("enabled" in patch) patch = { ...patch, enabledChosen: true };
    set(patch);
    if ("enabled" in patch || "code" in patch || "name" in patch) await get().apply();
  },
  /** Démarre ou arrête l'écoute selon les préférences (appareils natifs). */
  async apply() {
    const b = await getBackend();
    if (!b.handoff) return;
    const { enabled, code, name, deviceId } = get();
    try {
      if (enabled) set({ port: await b.handoff.start(code, name, deviceId), error: undefined });
      else {
        await b.handoff.stop();
        set({ port: 0 });
      }
    } catch (e) {
      set({ port: 0, error: e instanceof Error ? e.message : String(e) });
    }
  },
}));

export const canReceiveHandoff = isTauri;

/** Ce qui est en lecture ici, ou `null`. */
export function currentHandoff(): Handoff | null {
  const { channel, media, catchup } = usePlayer.getState();
  const from = useHandoff.getState().name;
  const at = Math.floor(Date.now() / 1000);
  const video = document.querySelector(".player video") as HTMLVideoElement | null;
  if (media) {
    const ids = [media.item.id, ...(media.item.alternates ?? []).map((a) => a.id)];
    return { kind: "vod", from, at, ids, name: media.item.title, episodeId: media.episode?.id, position: video?.currentTime ?? media.resumeAt };
  }
  // Un replay reprend sur le direct de la chaîne (le programme passé n'est pas transmis).
  void catchup;
  if (channel) return { kind: "live", from, at, ids: channelIds(channel), name: channel.name, tvgId: channel.tvgId };
  return null;
}

/** Chaîne correspondante dans les sources de cet appareil : identifiant, guide, puis nom. */
export function findChannel(h: Handoff, channels: Channel[], byId: Map<string, Channel>): Channel | undefined {
  for (const id of h.ids ?? []) {
    const c = byId.get(id);
    if (c) return c;
  }
  if (h.tvgId) {
    const c = channels.find((x) => x.tvgId === h.tvgId || x.variants?.some((v) => v.tvgId === h.tvgId));
    if (c) return c;
  }
  const n = h.name ? normalize(h.name) : "";
  return n ? channels.find((x) => normalize(x.name) === n) : undefined;
}

/** Lance ici la lecture décrite par `h` ; le contrôle parental de ce profil s'applique (code demandé au besoin). */
export async function resumeHandoff(h: Handoff): Promise<boolean> {
  const ui = useUi.getState();
  if (h.kind === "live") {
    const { channels, byId } = useLibrary.getState();
    const ch = findChannel(h, channels, byId);
    if (!ch) {
      ui.toast(t("« {name} » n'est dans aucune source de cet appareil.", { name: h.name ?? "" }), "error");
      return false;
    }
    await usePlayer.getState().play(ch);
    return true;
  }
  if (h.kind === "vod") {
    const b = await getBackend();
    let item: VodItem | undefined = h.ids?.length ? (await b.vodQuery({ ids: h.ids, preferLanguages: [], includeAdult: true, limit: 1 })).items[0] : undefined;
    if (!item && h.name) item = (await b.vodQuery({ text: h.name, field: "title", preferLanguages: [], limit: 1 })).items[0];
    if (!item) {
      ui.toast(t("« {name} » n'est dans aucune source de cet appareil.", { name: h.name ?? "" }), "error");
      return false;
    }
    const resumeAt = Math.max(0, (h.position ?? 0) - 3);
    if (h.episodeId) {
      const detail = await b.vodDetail(item.id, metaKeys());
      const all = detail.seasons.flatMap((s) => s.episodes);
      const ep = all.find((e) => e.id === h.episodeId);
      if (ep) {
        await usePlayer.getState().playMedia(detail.item, { episode: ep, queue: all.slice(all.indexOf(ep) + 1), resumeAt, age: detail.age });
        return true;
      }
    }
    await usePlayer.getState().playMedia(item, { resumeAt });
    return true;
  }
  ui.toast(t("Rien n'est en lecture sur cet appareil."), "info");
  return false;
}

/** Appareils proposés : découverts (même foyer d'abord) puis saisis à la main. */
export async function listPeers(): Promise<HandoffPeer[]> {
  const { code, deviceId, manual } = useHandoff.getState();
  const b = await getBackend();
  const found = b.handoff ? await b.handoff.discover(code, deviceId).catch(() => []) : [];
  const out = [...found].sort((a, b) => Number(b.sameHousehold) - Number(a.sameHousehold));
  for (const m of manual) if (!out.some((p) => p.host === m.host && p.port === m.port)) out.push({ id: `${m.host}:${m.port}`, name: m.name || m.host, host: m.host, port: m.port, sameHousehold: true });
  return out;
}

/** Envoie la lecture en cours à un autre appareil ; la lecture locale s'arrête si elle y reprend. */
export async function sendTo(peer: HandoffPeer, stopHere = true): Promise<void> {
  const h = currentHandoff();
  if (!h) throw new Error(t("Rien n'est en lecture."));
  const b = await getBackend();
  await b.handoffSend(useHandoff.getState().code, peer.host, peer.port, h);
  useUi.getState().toast(t("Lecture reprise sur {name}.", { name: peer.name }), "success");
  if (stopHere) await usePlayer.getState().stop();
}

/** Reprend ici ce qui est en lecture sur un autre appareil. */
export async function takeFrom(peer: HandoffPeer): Promise<boolean> {
  const b = await getBackend();
  const h = await b.handoffFetch(useHandoff.getState().code, peer.host, peer.port);
  if (!h) {
    useUi.getState().toast(t("Rien n'est en lecture sur {name}.", { name: peer.name }), "info");
    return false;
  }
  return resumeHandoff(h);
}

/**
 * Démarrage : écoute si elle est activée, réception des demandes de reprise, et publication
 * de la lecture en cours (pour qu'une TV puisse la reprendre). Renvoie la fonction d'arrêt.
 */
export function installHandoff(): () => void {
  if (!isTauri) return () => undefined;
  let stopped = false;
  const cleanups: (() => void)[] = [];
  void useHandoff.getState().apply();
  void import("@tauri-apps/api/event").then(({ listen }) =>
    listen<Handoff>("handoff-received", (e) => {
      if (!useHandoff.getState().enabled) return;
      useUi.getState().toast(t("Reprise depuis {name}…", { name: e.payload.from }), "info");
      void resumeHandoff(e.payload);
    }).then((un) => (stopped ? un() : cleanups.push(un))),
  );
  // Publication de la lecture en cours : à chaque changement, et toutes les 15 s pour la position.
  let last = "";
  const publish = () => {
    if (!useHandoff.getState().enabled) return;
    const h = currentHandoff();
    const key = JSON.stringify(h && { ...h, at: 0, position: Math.round((h.position ?? 0) / 15) });
    if (key === last) return;
    last = key;
    void getBackend().then((b) => b.handoff?.publish(h));
  };
  cleanups.push(usePlayer.subscribe(publish));
  const timer = setInterval(publish, 15_000);
  cleanups.push(() => clearInterval(timer));
  return () => {
    stopped = true;
    cleanups.forEach((f) => f());
  };
}
