/**
 * Messages entre l'interface et le cœur dans son Web Worker (version web et TV).
 * Appel : `{ id, m, a }` ; les fonctions passées en argument (progression d'un chargement)
 * deviennent `{ __cb: n }` et le Worker les rappelle par `{ id, cb: n, v }`.
 * Réponse : `{ id, r }` ou `{ id, e }` (message d'erreur).
 */
export interface Init {
  init: true;
  wasmUrl?: string;
  tv: boolean;
  lang: "fr" | "en";
  /** Requêtes HTTP natives possibles sur le fil principal (TV Samsung, voir tizenHttp.ts). */
  native?: boolean;
}

export interface Call {
  id: number;
  m: string;
  a: unknown[];
}

/**
 * Requête HTTP native demandée par le Worker au fil principal (`nget`), dont le corps revient
 * par morceaux : le Worker réclame le suivant (`nnext`) une fois le précédent traité.
 */
export interface NativeChunk {
  nget: number;
  chunk?: string;
  done?: true;
  error?: string;
}
export type Reply = { ev: "nget"; rid: number; url: string; headers: Record<string, string> } | { ev: "nnext"; rid: number } | { ev: "catalog"; sid: string; counts: Record<string, number>; done: boolean; error?: string } | { ev: "log"; m: string } | { id: number; r: unknown } | { id: number; e: string } | { id: number; cb: number; v: unknown } | { ready: true } | { fatal: string };

export interface CallbackRef {
  __cb: number;
}

export const isCallbackRef = (v: unknown): v is CallbackRef => !!v && typeof v === "object" && typeof (v as CallbackRef).__cb === "number";
