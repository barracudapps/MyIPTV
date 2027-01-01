import type { Backend } from ".";
import { isTvDevice } from "../lib/compat";
import { uiLanguage } from "../lib/t";
import type { Call, Init, NativeChunk, Reply } from "./workerProtocol";
import { nativeGet, nativeHttpAvailable } from "./tizenHttp";
// Script du Worker, construit à part (format classique : la TV n'a pas les modules ES).
import workerUrl from "./web.worker?worker&url";

/**
 * Version web / smart TV : le cœur tourne dans un Web Worker et l'interface ne reçoit que des
 * résultats prêts (chaînes d'une source, page de films, programmes d'un lot de chaînes). Sans
 * Worker utilisable, le même cœur tourne sur le fil principal, découpé en tranches.
 */
const wasmUrls = import.meta.glob("../wasm/iptv_core_bg.wasm", { query: "?url", import: "default", eager: true }) as Record<string, string>;

/** Délai au-delà duquel un Worker muet est abandonné pour le cœur sur le fil principal. */
const READY_TIMEOUT = 45_000;

/** Méthodes du cœur appelables ; les autres propriétés (nom, sous-objets) sont fixes. */
const METHODS = [
  "loadSource",
  "previewSource",
  "cacheLoad",
  "epgRestore",
  "cacheUsage",
  "diag",
  "forgetSource",
  "clearCache",
  "removeSource",
  "loadEpg",
  "programmes",
  "catchupUrl",
  "searchProgrammes",
  "vodQuery",
  "vodFacets",
  "vodSearch",
  "vodDetail",
  "vodByTmdb",
  "person",
  "jellyfinLogin",
  "recList",
  "recSchedule",
  "recCancel",
  "recInfo",
  "handoffSend",
  "handoffFetch",
  "shareFetch",
  "probeStream",
  "play",
  "openStream",
  "stop",
] as const;

function absolute(url: string): string {
  try {
    return new URL(url, location.href).href;
  } catch {
    return url;
  }
}

/** Worker depuis son fichier ; sinon (adresse refusée) depuis son texte, par une adresse blob:. */
function spawn(): Worker {
  try {
    return new Worker(workerUrl);
  } catch {
    const x = new XMLHttpRequest();
    x.open("GET", workerUrl, false);
    x.send();
    return new Worker(URL.createObjectURL(new Blob([x.responseText], { type: "text/javascript" })));
  }
}

function workerBackend(): Promise<Backend> {
  return new Promise((resolve, reject) => {
    const worker = spawn();
    let seq = 0;
    const pending = new Map<number, { ok: (v: unknown) => void; ko: (e: Error) => void; cbs: ((v: unknown) => void)[] }>();
    const timer = setTimeout(() => (worker.terminate(), reject(new Error("Worker muet"))), READY_TIMEOUT);
    worker.onerror = (e) => {
      // Erreur au chargement du script : le cœur passera sur le fil principal.
      clearTimeout(timer);
      e.preventDefault?.();
      reject(new Error(e.message || "Worker"));
    };
    const catalogListeners: ((sid: string, counts: Record<string, number>, done: boolean, error?: string) => void)[] = [];
    /**
     * Requêtes natives demandées par le Worker (TV Samsung) : un morceau à la fois, le suivant
     * seulement quand le Worker l'a traité (pas de dizaines de Mo en attente dans les messages).
     */
    const waiting = new Map<number, { next: () => void; stop: (e: Error) => void }>();
    const onNative = (d: Extract<Reply, { ev: "nget" | "nnext" }>) => {
      if (d.ev === "nnext") {
        const w = waiting.get(Math.abs(d.rid));
        waiting.delete(Math.abs(d.rid));
        if (w) d.rid > 0 ? w.next() : w.stop(new Error("arrêt"));
        return;
      }
      const rid = d.rid;
      const send = (m: NativeChunk) => worker.postMessage(m);
      nativeGet(d.url, d.headers, (chunk) => new Promise<void>((next, stop) => (waiting.set(rid, { next, stop }), send({ nget: rid, chunk })))).then(
        () => send({ nget: rid, done: true }),
        (e) => send({ nget: rid, error: e instanceof Error ? e.message : String(e) }),
      );
    };
    worker.onmessage = (ev: MessageEvent<Reply>) => {
      const d = ev.data;
      if ("ev" in d) {
        if (d.ev === "nget" || d.ev === "nnext") return onNative(d);
        if (d.ev === "log") {
          // Journal du cœur, lisible à distance (débogage d'une TV) : window.__myiptvLog.
          const w = window as unknown as { __myiptvLog?: string[] };
          (w.__myiptvLog ??= []).push(d.m);
          if (w.__myiptvLog.length > 100) w.__myiptvLog.shift();
        } else catalogListeners.forEach((f) => f(d.sid, d.counts, d.done, d.error));
        return;
      }
      if ("ready" in d) {
        clearTimeout(timer);
        resolve(proxy as unknown as Backend);
        return;
      }
      if ("fatal" in d) {
        clearTimeout(timer);
        worker.terminate();
        reject(new Error(d.fatal));
        return;
      }
      const p = pending.get(d.id);
      if (!p) return;
      if ("cb" in d) p.cbs[d.cb]?.(d.v);
      else if ("e" in d) (pending.delete(d.id), p.ko(new Error(d.e)));
      else (pending.delete(d.id), p.ok(d.r));
    };
    const call =
      (m: string) =>
      (...args: unknown[]): Promise<unknown> =>
        new Promise((ok, ko) => {
          const id = ++seq;
          const cbs: ((v: unknown) => void)[] = [];
          // Les fonctions (progression) restent ici ; le Worker les rappelle par leur numéro.
          const a = args.map((v) => (typeof v === "function" ? { __cb: cbs.push(v as (x: unknown) => void) - 1 } : v));
          pending.set(id, { ok, ko, cbs });
          worker.postMessage({ id, m, a } as Call);
        });
    const proxy: Record<string, unknown> = { name: "web", diskTimeshift: false, offThread: true };
    for (const m of METHODS) proxy[m] = call(m);
    proxy.onCatalog = (cb: (sid: string, counts: Record<string, number>, done: boolean, error?: string) => void) => catalogListeners.push(cb);
    const wasm = Object.values(wasmUrls)[0];
    worker.postMessage({ init: true, wasmUrl: wasm ? absolute(wasm) : undefined, tv: isTvDevice, lang: uiLanguage(), native: nativeHttpAvailable() } as Init);
  }) as Promise<Backend>;
}

async function inThread(): Promise<Backend> {
  const { createWebCore, loadWasm } = await import("./webCore");
  return createWebCore(await loadWasm(), { tv: isTvDevice, worker: false, nativeGet: nativeHttpAvailable() ? nativeGet : undefined });
}

export async function createWebBackend(): Promise<Backend> {
  if (typeof Worker === "function")
    try {
      return await workerBackend();
    } catch (e) {
      console.warn("Cœur sans Worker :", e);
    }
  return inThread();
}
