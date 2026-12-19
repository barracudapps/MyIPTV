import { newAbortController } from "./compat";
/** Releases GitHub de MyIPTV : comparaison de versions et lecture de la dernière publiée. */

export const RELEASES_PAGE = "https://github.com/barracudapps/MyIPTV/releases/latest";
const LATEST_API = "https://api.github.com/repos/barracudapps/MyIPTV/releases/latest";

export interface ReleaseInfo {
  version: string;
  notes?: string;
  page: string;
  apk?: { name: string; url: string; size: number };
}

/** Compare deux versions SemVer (« 0.10.0 » > « 0.9.3 ») ; préfixe « v » toléré. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => v.replace(/^v/, "").split(/[.+-]/).slice(0, 3).map((x) => parseInt(x, 10) || 0);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

interface GithubRelease {
  tag_name: string;
  body?: string;
  html_url?: string;
  assets?: { name: string; browser_download_url: string; size: number }[];
}

export function fromGithub(r: GithubRelease): ReleaseInfo {
  const apk = r.assets?.find((a) => /^MyIPTV.*\.apk$/.test(a.name));
  return {
    version: r.tag_name.replace(/^v/, ""),
    notes: r.body ?? undefined,
    page: r.html_url ?? RELEASES_PAGE,
    apk: apk && { name: apk.name, url: apk.browser_download_url, size: apk.size },
  };
}

/** Lecture directe de l'API GitHub (version web et TV : GitHub autorise CORS). */
export async function fetchLatestRelease(): Promise<ReleaseInfo> {
  const ctrl = newAbortController();
  const timer = setTimeout(() => ctrl?.abort(), 15_000);
  try {
    const r = await fetch(LATEST_API, { signal: ctrl?.signal, headers: { Accept: "application/vnd.github+json" } });
    if (!r.ok) throw new Error(`GitHub : HTTP ${r.status}`);
    return fromGithub(await r.json());
  } finally {
    clearTimeout(timer);
  }
}
