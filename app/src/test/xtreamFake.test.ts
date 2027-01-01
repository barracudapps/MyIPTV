// @vitest-environment node
/**
 * Client Xtream contre un faux serveur local (jamais un vrai fournisseur) : il reproduit ce que
 * la TV du propriétaire a mesuré le 01/01/2027 (page 403 de nginx pour le navigateur Tizen),
 * les identifiants refusés, les réponses vides et les pannes passagères.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_XTREAM_UA, XtreamError, xtreamClient, type NativeGet, type XtreamSource } from "../platform/xtreamHttp";
import { readJsonText } from "../platform/jsonStream";

const TV_UA = "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 TV Safari/537.36";
const NGINX_403 = "<html>\r\n<head><title>403 Forbidden</title></head>\r\n<body>\r\n<center><h1>403 Forbidden</h1></center>\r\n<hr><center>nginx</center>\r\n</body>\r\n</html>\r\n";
const films = Array.from({ length: 2500 }, (_, i) => ({ stream_id: i + 1, name: `Film ${i + 1} (2020)`, category_id: "1", stream_icon: `http://img.test/${i}.jpg` }));

/* Types de Node absents du projet (code pour navigateur) : le serveur est typé à minima. */
type Req = { url?: string; headers: Record<string, string | string[] | undefined> };
type Res = { writeHead(status: number, headers?: Record<string, string>): Res; end(body?: string): void };
let server: { listen(port: number, host: string, cb: () => void): void; address(): { port: number }; close(cb: () => void): void };
let base = "";
/** Requêtes reçues : action, User-Agent, en-tête Origin. */
const seen: { action: string; ua: string; origin?: string }[] = [];
/** Pannes programmées : réponses 503 avant la bonne. */
let failNext = 0;

beforeAll(async () => {
  const http = (await import("node:" + "http")) as { createServer(h: (req: Req, res: Res) => void): typeof server };
  server = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const action = u.searchParams.get("action") ?? "";
    const ua = String(req.headers["user-agent"] ?? "");
    seen.push({ action, ua, origin: req.headers.origin as string | undefined });
    // Filtre du fournisseur : le navigateur de la TV est refusé par nginx.
    if (/SMART-TV|Tizen/.test(ua)) return void res.writeHead(403, { "Content-Type": "text/html", Server: "nginx" }).end(NGINX_403);
    if (failNext > 0) return (failNext--, void res.writeHead(503).end("busy"));
    const user = u.searchParams.get("username");
    if (user === "expired") return void res.writeHead(200, { "Content-Type": "application/json" }).end('{"user_info":{"auth":0}}');
    if (user === "locked") return void res.writeHead(401).end("");
    if (user === "mute") return void res.writeHead(200).end("");
    res.writeHead(200, { "Content-Type": "application/json" });
    if (action === "get_vod_categories") return void res.end('[{"category_id":"1","category_name":"FR | Films"}]');
    if (action === "get_vod_streams") return void res.end(JSON.stringify(films));
    res.end("[]");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const source = (username = "u", userAgent?: string): XtreamSource => ({ kind: "xtream", server: base, username, password: "p", userAgent });
const urlOf = (s: XtreamSource, action?: string) => `${s.server}/player_api.php?username=${s.username}&password=${s.password}${action ? `&action=${action}` : ""}`;
/** Navigateur de la TV : son User-Agent, qu'une page ne peut pas changer. */
const tvFetch = ((url: string) => fetch(url, { headers: { "User-Agent": TV_UA } })) as typeof fetch;
/** Connexion native simulée : User-Agent choisi, pas d'Origin, corps rendu par morceaux. */
const native: NativeGet = async (url, headers, onChunk) => {
  const r = await fetch(url, { headers });
  // Message du service de téléchargement de Tizen (mesuré sur la TV le 01/01/2027).
  if (!r.ok) throw new Error(`Error with HTTP status: ${r.status}`);
  const text = await r.text();
  for (let i = 0; i < text.length; i += 40_000) await onChunk(text.slice(i, i + 40_000));
};
const noSleep = () => Promise.resolve();

describe("client Xtream sur un faux serveur", () => {
  it("passe par la connexion native quand le serveur refuse le navigateur de la TV", async () => {
    seen.length = 0;
    const notes: string[] = [];
    const c = xtreamClient({ urlOf, fetch: tvFetch, nativeGet: native, note: (m) => notes.push(m), sleep: noSleep });
    const cats = await (await c.get(source(), "get_vod_categories")).text();
    expect(JSON.parse(cats)).toHaveLength(1);
    // Un seul refus, puis le serveur est lu directement par la connexion native.
    const body = await c.get(source(), "get_vod_streams");
    let n = 0;
    await readJsonText(body.feed, (batch) => void (n += JSON.parse(batch).length));
    expect(n).toBe(films.length);
    expect(seen.map((s) => s.action)).toEqual(["get_vod_categories", "get_vod_categories", "get_vod_streams"]);
    expect(seen[1].ua).toBe(DEFAULT_XTREAM_UA);
    expect(seen[1].origin).toBeUndefined();
    expect(notes.join()).toMatch(/403/);
  });

  it("envoie le User-Agent choisi pour la source", async () => {
    seen.length = 0;
    const c = xtreamClient({ urlOf, fetch: tvFetch, nativeGet: native, sleep: noSleep });
    await (await c.get(source("u", "MonLecteur/2.0"), "get_vod_categories")).text();
    expect(seen.map((s) => s.ua)).toEqual([TV_UA, "MonLecteur/2.0"]);
  });

  it("sans connexion native (navigateur) : refus lisible avec le code HTTP, sans nouvel essai", async () => {
    seen.length = 0;
    const c = xtreamClient({ urlOf, fetch: tvFetch, sleep: noSleep });
    const e = await c.get(source(), "get_live_categories").catch((x) => x);
    expect(e).toBeInstanceOf(XtreamError);
    expect((e as XtreamError).failure).toBe("refused");
    expect((e as XtreamError).status).toBe(403);
    expect((e as Error).message).toMatch(/403/);
    expect(seen).toHaveLength(1);
  });

  it("identifiants refusés : auth=0 et HTTP 401", async () => {
    const c = xtreamClient({ urlOf, sleep: noSleep });
    const expired = await (await c.get(source("expired"), "get_vod_streams")).text().catch((x) => x);
    expect((expired as XtreamError).failure).toBe("credentials");
    seen.length = 0;
    const locked = await c.get(source("locked"), "get_vod_streams").catch((x) => x);
    expect((locked as XtreamError).failure).toBe("credentials");
    expect((locked as XtreamError).status).toBe(401);
    expect(seen).toHaveLength(1);
  });

  it("réponse vide : erreur, pas une liste vide silencieuse", async () => {
    const c = xtreamClient({ urlOf, sleep: noSleep });
    const e = await (await c.get(source("mute"), "get_vod_streams")).text().catch((x) => x);
    expect((e as XtreamError).failure).toBe("empty");
  });

  it("panne passagère : deux nouveaux essais espacés, puis la réponse", async () => {
    seen.length = 0;
    failNext = 2;
    const waits: number[] = [];
    const c = xtreamClient({ urlOf, sleep: (ms) => (waits.push(ms), Promise.resolve()) });
    const cats = await (await c.get(source(), "get_vod_categories")).text();
    expect(JSON.parse(cats)).toHaveLength(1);
    expect(seen).toHaveLength(3);
    expect(waits).toEqual([2000, 8000]);
  });

  it("refus aussi par la connexion native : blocage de l'adresse, pas du navigateur", async () => {
    seen.length = 0;
    const blockAll = (async () => new Response(NGINX_403, { status: 403 })) as unknown as typeof fetch;
    const nativeBlocked: NativeGet = async () => {
      throw new Error("Error with HTTP status: 403");
    };
    const c = xtreamClient({ urlOf, fetch: blockAll, nativeGet: nativeBlocked, sleep: noSleep });
    const e = await (await c.get(source(), "get_vod_streams")).text().catch((x) => x);
    expect((e as XtreamError).failure).toBe("refused");
    expect((e as XtreamError).status).toBe(403);
    expect((e as Error).message).toMatch(/adresse IP/);
  });

  it("panne durable : trois requêtes au plus, puis l'erreur du serveur", async () => {
    seen.length = 0;
    failNext = 10;
    const c = xtreamClient({ urlOf, sleep: noSleep });
    const e = await c.get(source(), "get_vod_categories").catch((x) => x);
    expect((e as XtreamError).failure).toBe("server");
    expect((e as XtreamError).status).toBe(503);
    expect(seen).toHaveLength(3);
    failNext = 0;
  });
});
