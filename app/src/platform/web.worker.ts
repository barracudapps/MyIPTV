/// <reference lib="webworker" />
/**
 * Cœur de la version web et TV dans un Web Worker : téléchargements, analyses (M3U, XMLTV,
 * catalogues), index des films et cache IndexedDB tournent ici, jamais sur le fil de
 * l'interface. Sur une TV de 2018 (cœur en JavaScript), une liste de 2,6 Mo ou un guide de
 * pays occupaient le fil de l'interface des secondes entières : chaque touche attendait.
 */
import "./workerPolyfills";
import { createWebCore, loadWasm } from "./webCore";
import { setUiLanguageQuiet } from "../lib/t";
import { isCallbackRef, type Call, type Init, type NativeChunk, type Reply } from "./workerProtocol";
import type { Backend } from ".";

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (msg: Reply) => scope.postMessage(msg);
let core: Promise<Backend> | null = null;
const queue: Call[] = [];

function lookup(b: Backend, path: string): ((...a: unknown[]) => unknown) | undefined {
  let owner: unknown = b;
  const parts = path.split(".");
  for (const p of parts.slice(0, -1)) owner = (owner as Record<string, unknown> | undefined)?.[p];
  const fn = (owner as Record<string, unknown> | undefined)?.[parts[parts.length - 1]];
  return typeof fn === "function" ? (fn as (...a: unknown[]) => unknown).bind(owner) : undefined;
}

async function run(c: Call) {
  try {
    const b = await core!;
    const fn = lookup(b, c.m);
    if (!fn) throw new Error(`${c.m} : indisponible`);
    const args = c.a.map((a) => (isCallbackRef(a) ? (v: unknown) => post({ id: c.id, cb: a.__cb, v }) : a));
    post({ id: c.id, r: await fn(...args) });
  } catch (e) {
    post({ id: c.id, e: e instanceof Error ? e.message : String(e) });
  }
}

/** Requêtes natives en cours (fil principal) : morceau reçu -> traitement puis demande du suivant. */
const natives = new Map<number, { chunk: (t: string) => Promise<void> | void; ok: () => void; ko: (e: Error) => void }>();
let nativeSeq = 0;
function nativeGet(url: string, headers: Record<string, string>, onChunk: (t: string) => Promise<void> | void): Promise<void> {
  return new Promise((ok, ko) => {
    const rid = ++nativeSeq;
    natives.set(rid, { chunk: onChunk, ok, ko });
    post({ ev: "nget", rid, url, headers });
  });
}
function onNative(d: NativeChunk) {
  const n = natives.get(d.nget);
  if (!n) return;
  if (d.error != null) (natives.delete(d.nget), n.ko(new Error(d.error)));
  else if (d.done) (natives.delete(d.nget), n.ok());
  else
    void Promise.resolve(n.chunk(d.chunk ?? "")).then(
      () => post({ ev: "nnext", rid: d.nget }),
      (e) => (natives.delete(d.nget), n.ko(e instanceof Error ? e : new Error(String(e))), post({ ev: "nnext", rid: -d.nget })),
    );
}

scope.onmessage = (ev: MessageEvent<Init | Call | NativeChunk>) => {
  const d = ev.data;
  if ("nget" in d) return onNative(d);
  if ("init" in d) {
    setUiLanguageQuiet(d.lang);
    core = loadWasm(d.wasmUrl).then((w) => createWebCore(w, { tv: d.tv, worker: true, emit: (sid, counts, done, error) => post({ ev: "catalog", sid, counts, done, error }), log: (m) => post({ ev: "log", m }), nativeGet: d.native ? nativeGet : undefined }));
    core.then(
      () => post({ ready: true }),
      (e) => post({ fatal: e instanceof Error ? e.message : String(e) }),
    );
    for (const c of queue.splice(0)) void run(c);
    return;
  }
  if (!core) queue.push(d);
  else void run(d);
};
