/**
 * Réponses des serveurs Xtream (version web et TV) : lecture en flux, classement des échecs en
 * messages lisibles (refus, identifiants, réseau, serveur) avec le code HTTP, et repérage des
 * réponses qui ne sont pas la liste attendue (`{"user_info":{"auth":0}}`, page HTML).
 */
import { t } from "../lib/t";
import type { SourceKind } from "../types";

export type XtreamSource = Extract<SourceKind, { kind: "xtream" }>;
export type XtreamFailure = "refused" | "credentials" | "network" | "server" | "empty" | "unexpected";
type Feed = (onText: (text: string) => Promise<void> | void) => Promise<void>;

/** Échec d'un serveur Xtream, avec sa nature et son code HTTP (0 : pas de réponse). */
export class XtreamError extends Error {
  constructor(
    message: string,
    readonly failure: XtreamFailure,
    readonly status = 0,
  ) {
    super(message);
  }
}

/** Message lisible pour un code HTTP (0 : réseau). */
export function xtreamHttpError(status: number): XtreamError {
  if (status === 0) return new XtreamError(t("Serveur Xtream injoignable (réseau, adresse ou port)."), "network", 0);
  if (status === 401) return new XtreamError(t("Identifiants Xtream refusés (HTTP {status}).", { status }), "credentials", status);
  if (status === 403) return new XtreamError(t("Le serveur Xtream refuse l'accès (HTTP {status}) : il bloque peut-être cet appareil ou son navigateur.", { status }), "refused", status);
  if (status >= 500) return new XtreamError(t("Le serveur Xtream est indisponible (HTTP {status}).", { status }), "server", status);
  return new XtreamError(t("Le serveur a répondu {status}", { status }), "server", status);
}

/** Nouvel essai utile : panne du réseau ou du serveur, jamais un refus. */
export const retryable = (e: unknown): boolean => e instanceof XtreamError && (e.failure === "network" || e.failure === "server" || e.failure === "empty");

/** Clé d'un serveur (les comptes d'un même serveur partagent son refus du navigateur). */
export function hostKey(server: string): string {
  return server.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
}

/**
 * User-Agent par défaut des requêtes natives : le même que l'application de bureau et Android
 * (timeshift.rs DEFAULT_UA), que le serveur du propriétaire accepte depuis le Mac.
 */
export const DEFAULT_XTREAM_UA = "VLC/3.0.21 LibVLC/3.0.21";

/** User-Agent des requêtes natives : celui de la source, sinon celui par défaut. */
export function xtreamUserAgent(source: { userAgent?: string }): string {
  return source.userAgent?.trim() || DEFAULT_XTREAM_UA;
}

/** Corps d'une réponse Xtream, en entier ou par morceaux. */
export interface XtreamBody {
  text(): Promise<string>;
  feed(onText: (text: string) => Promise<void> | void): Promise<void>;
}

/** Corps d'une réponse `fetch`, lu en flux quand le navigateur le permet. */
export function responseFeed(r: Response): Feed {
  return async (onText) => {
    const reader = r.body && typeof r.body.getReader === "function" ? r.body.getReader() : null;
    if (!reader || typeof TextDecoder === "undefined") return void (await onText(await r.text()));
    const decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      const s = decoder.decode(value, { stream: true });
      if (s) await onText(s);
    }
    const end = decoder.decode();
    if (end) await onText(end);
  };
}

/** Réponse qui n'est pas un tableau : compte refusé, page d'erreur, ou objet sans contenu. */
function classify(head: string): XtreamError | null {
  const s = head.trim();
  if (s[0] === "<") return new XtreamError(t("Réponse inattendue du serveur Xtream (page web au lieu des données)."), "unexpected");
  try {
    const o = JSON.parse(s) as { user_info?: { auth?: number | string; status?: string } };
    if (o && o.user_info && (String(o.user_info.auth) === "0" || /expired|banned|disabled/i.test(o.user_info.status ?? "")))
      return new XtreamError(t("Identifiants Xtream refusés ou abonnement expiré."), "credentials");
  } catch {
    return new XtreamError(t("Réponse inattendue du serveur Xtream (données illisibles)."), "unexpected");
  }
  return null;
}

/**
 * Corps vérifié : une liste attendue (`array`) doit commencer par `[` ; un objet est examiné
 * (compte refusé) puis traité comme une liste vide ; une réponse vide est une erreur.
 * Une fiche (`array` faux) est un objet, lu en entier : seuls le compte refusé et une page web
 * sont des erreurs.
 */
export function checkedBody(raw: Feed, array = true): XtreamBody {
  const feed: Feed = async (onText) => {
    let head = "";
    let kind: "" | "array" | "other" = "";
    await raw(async (text) => {
      if (!kind) {
        const c = text.replace(/^[\s\uFEFF]+/, "");
        if (!c) return;
        kind = array && c[0] === "[" ? "array" : "other";
      }
      if (kind === "other") {
        if (array && head.length >= 65536) return;
        head += text;
        if (!array) await onText(text);
        return;
      }
      await onText(text);
    });
    if (!kind) throw new XtreamError(t("Réponse vide du serveur Xtream."), "empty");
    if (kind === "array") return;
    const s = head.trim();
    const refused = array || s[0] === "<" || /"user_info"/.test(s.slice(0, 4096)) ? classify(s.slice(0, 65536)) : null;
    if (refused && (array || refused.failure === "credentials" || s[0] === "<")) throw refused;
    if (array) await onText("[]");
  };
  return {
    feed,
    async text() {
      const parts: string[] = [];
      await feed((s) => void parts.push(s));
      return parts.join("");
    },
  };
}

export type NativeGet = (url: string, headers: Record<string, string>, onChunk: (text: string) => Promise<void> | void) => Promise<void>;

const urlHost = (url: string) => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return "";
  }
};

/**
 * Client Xtream : `GET` ordinaire, ou requête native de la TV (User-Agent de la source, sans
 * en-tête Origin) quand le serveur refuse le navigateur (HTTP 403) ; le serveur est ensuite lu
 * ainsi pour le reste de la session. Nouveaux essais seulement sur une panne du réseau ou du
 * serveur (2 puis 8 s) ; jamais sur un refus (401, 403, 404) : pas de relance en boucle.
 */
export function xtreamClient(o: {
  urlOf(source: XtreamSource, action?: string): string;
  nativeGet?: NativeGet;
  note?(m: string): void;
  fetch?: typeof fetch;
  sleep?(ms: number): Promise<void>;
}) {
  const doFetch = o.fetch ?? ((u: string) => fetch(u));
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  /** Serveurs qui refusent le navigateur, avec le User-Agent natif retenu. */
  const nativeUa = new Map<string, string>();

  function nativeBody(url: string, ua: string, array = true): XtreamBody {
    const feed = (onText: (t: string) => Promise<void> | void) =>
      o.nativeGet!(url, { "User-Agent": ua, Accept: "*/*" }, onText).catch((e) => {
        if (e instanceof XtreamError) throw e;
        // Le système ne rend qu'un message (« Error with HTTP status: 403 ») : le code en est tiré.
        const m = e instanceof Error ? e.message : String(e);
        const code = Number((/HTTP status:?\s*(\d{3})/i.exec(m) ?? [])[1] ?? 0);
        if (code === 403)
          throw new XtreamError(t("Le serveur Xtream refuse l'accès (HTTP 403), même par la connexion native de la TV avec un autre User-Agent : le blocage ne vient pas du navigateur. Le fournisseur bloque probablement l'adresse IP de votre connexion ; contactez-le, puis utilisez « Recharger cette source »."), "refused", 403);
        if (code) throw xtreamHttpError(code);
        throw new XtreamError(t("Connexion native de la TV en échec ({detail}).", { detail: m.replace(/[a-z]+:\/\/\S+/gi, "…").slice(0, 60) }), "network", 0);
      });
    return checkedBody(feed, array);
  }

  async function get(source: XtreamSource, action?: string): Promise<XtreamBody> {
    const url = o.urlOf(source, action);
    const host = urlHost(url) || hostKey(source.server);
    const ua = xtreamUserAgent(source);
    if (o.nativeGet && nativeUa.has(host)) return nativeBody(url, ua);
    let wait = 2000;
    for (let attempt = 0; ; attempt++) {
      let status = 0;
      try {
        const r = await doFetch(url);
        if (r.ok) return checkedBody(responseFeed(r));
        status = r.status;
      } catch {
        status = 0;
      }
      if (status === 403 && o.nativeGet) {
        o.note?.(`${action ?? "compte"}: HTTP 403 du navigateur, essai par la connexion native`);
        nativeUa.set(host, ua);
        return nativeBody(url, ua);
      }
      const retry = status === 0 || status >= 500;
      if (!retry || attempt >= 2) throw xtreamHttpError(status);
      await sleep(wait);
      wait *= 4;
    }
  }

  return {
    get,
    /** Fiche d'un serveur lu par la connexion native (sinon `null` : lecture ordinaire). */
    native(url: string): XtreamBody | null {
      const ua = o.nativeGet ? nativeUa.get(urlHost(url)) : undefined;
      return ua ? nativeBody(url, ua, false) : null;
    },
    /** Corps brut (guide XMLTV) d'un serveur lu par la connexion native, sinon `null`. */
    nativeRaw(url: string): Feed | null {
      const ua = o.nativeGet ? nativeUa.get(urlHost(url)) : undefined;
      return ua ? (onText) => o.nativeGet!(url, { "User-Agent": ua, Accept: "*/*" }, onText) : null;
    },
  };
}
