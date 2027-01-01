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
