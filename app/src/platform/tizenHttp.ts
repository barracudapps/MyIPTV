/**
 * Requêtes HTTP natives d'une TV Samsung (Tizen), hors du moteur web : le module de
 * téléchargement du système (tizen.download) envoie les en-têtes choisis par l'application,
 * dont le User-Agent, et aucun en-tête Origin. Le navigateur, lui, impose son User-Agent
 * (« SMART-TV; LINUX; Tizen 4.0 … ») et ne laisse pas le changer : certains serveurs Xtream le
 * refusent (HTTP 403 de nginx mesuré le 01/01/2027, alors que le Mac et d'autres applications
 * passent depuis le même réseau).
 *
 * Le fichier reçu est écrit dans le dossier temporaire de l'application, lu par morceaux
 * (jamais en entier en mémoire), puis supprimé. Disponible seulement sur le fil principal.
 */

type TizenFile = {
  fullPath: string;
  openStream(mode: string, ok: (s: TizenStream) => void, ko: (e: Error) => void, encoding?: string): void;
  resolve(path: string): TizenFile;
  deleteFile(path: string, ok?: () => void, ko?: (e: Error) => void): void;
};
type TizenStream = { eof: boolean; readString(n: number): string; close(): void };
type TizenApi = {
  download?: {
    start(req: unknown, cb: { oncompleted?(id: number, path: string): void; onfailed?(id: number, e: Error): void; oncanceled?(id: number): void }): number;
    cancel?(id: number): void;
  };
  DownloadRequest?: new (url: string, destination?: string, fileName?: string, networkType?: string, httpHeader?: Record<string, string>) => unknown;
  filesystem?: { resolve(path: string, ok: (f: TizenFile) => void, ko: (e: Error) => void, mode?: string): void };
};

const tizenApi = (): TizenApi | undefined => (typeof window !== "undefined" ? (window as unknown as { tizen?: TizenApi }).tizen : undefined);

/** Téléchargement natif possible (TV Samsung avec les privilèges download et filesystem). */
export function nativeHttpAvailable(): boolean {
  const z = tizenApi();
  return !!(z && z.download && z.DownloadRequest && z.filesystem);
}

/** Dossier de l'application pour les fichiers temporaires (aucun privilège de stockage partagé). */
const FOLDER = "wgt-private-tmp";
/** Caractères lus d'un seul tenant (fil de l'interface : des lectures courtes). */
const READ_CHARS = 128 * 1024;
let seq = 0;

/** Erreur d'une requête native : le système ne donne pas le code HTTP, seulement son message. */
export class NativeHttpError extends Error {}

function download(z: TizenApi, url: string, headers: Record<string, string>, name: string): Promise<string> {
  return new Promise((ok, ko) => {
    try {
      const req = new z.DownloadRequest!(url, FOLDER, name, "ALL", headers);
      z.download!.start(req, {
        oncompleted: (_id, path) => ok(path),
        onfailed: (_id, e) => ko(new NativeHttpError((e && (e.message || e.name)) || "download failed")),
        oncanceled: () => ko(new NativeHttpError("canceled")),
      });
    } catch (e) {
      ko(new NativeHttpError(e instanceof Error ? e.message : String(e)));
    }
  });
}

function folder(z: TizenApi): Promise<TizenFile> {
  return new Promise((ok, ko) => z.filesystem!.resolve(FOLDER, ok, ko, "rw"));
}

/**
 * GET natif : `onChunk` reçoit le corps de la réponse morceau par morceau (texte UTF-8) et
 * n'est rappelé qu'une fois le morceau précédent traité. Le fichier temporaire est toujours
 * supprimé, même après une erreur.
 */
export async function nativeGet(url: string, headers: Record<string, string>, onChunk: (text: string) => Promise<void> | void): Promise<void> {
  const z = tizenApi();
  if (!z || !nativeHttpAvailable()) throw new NativeHttpError("unavailable");
  const name = `myiptv-${Date.now()}-${++seq}.json`;
  const path = await download(z, url, headers, name);
  const dir = await folder(z);
  let file: TizenFile | null = null;
  try {
    // Nom réel rendu par le système (il peut en ajouter un numéro si le fichier existait).
    file = dir.resolve(path.split("/").pop() || name);
    const stream = await new Promise<TizenStream>((ok, ko) => file!.openStream("r", ok, ko, "UTF-8"));
    try {
      while (!stream.eof) {
        const text = stream.readString(READ_CHARS);
        if (!text) break;
        await onChunk(text);
      }
    } finally {
      stream.close();
    }
  } finally {
    const full = file ? file.fullPath : "";
    if (full) await new Promise<void>((done) => dir.deleteFile(full, done, () => done()));
  }
}
