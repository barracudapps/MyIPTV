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
import { isCallbackRef, type Call, type Init, type Reply } from "./workerProtocol";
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

scope.onmessage = (ev: MessageEvent<Init | Call>) => {
  const d = ev.data;
  if ("init" in d) {
    setUiLanguageQuiet(d.lang);
    core = loadWasm(d.wasmUrl).then((w) => createWebCore(w, { tv: d.tv, worker: true, emit: (sid, counts, done) => post({ ev: "catalog", sid, counts, done }), log: (m) => post({ ev: "log", m }) }));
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
