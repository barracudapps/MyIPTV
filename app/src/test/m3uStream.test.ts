import { describe, expect, it } from "vitest";
import { IdDeduper, completePrefix, dropKnownEntries, headerLine, isIptvOrgList, isIptvOrgSubList, readM3uProgressive } from "../lib/m3uStream";

function list(n: number): string {
  let s = '#EXTM3U url-tvg="g.xml"\n';
  for (let i = 0; i < n; i++) s += '#EXTINF:-1 group-title="G",Chaîne ' + i + "\nhttp://x/" + i + ".m3u8\n";
  return s;
}

/** Réponse servie par petits morceaux, comme sur le réseau. */
function streamed(text: string, size: number): Response {
  const bytes = new TextEncoder().encode(text);
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (i >= bytes.length) return c.close();
      c.enqueue(bytes.slice(i, (i += size)));
    },
  });
  return new Response(body, { headers: { "content-length": String(bytes.length) } });
}

describe("chargement progressif M3U", () => {
  it("coupe après une adresse complète et garde l'en-tête", () => {
    const t = '#EXTM3U x="1"\n#EXTINF:-1,A\nhttp://a\n#EXTINF:-1,B\n';
    expect(t.slice(0, completePrefix(t))).toBe('#EXTM3U x="1"\n#EXTINF:-1,A\nhttp://a\n');
    expect(headerLine(t)).toBe('#EXTM3U x="1"');
  });
  it("transmet des morceaux d'entrées complètes et rend le texte entier", async () => {
    const text = list(2000);
    const chunks: string[] = [];
    const full = await readM3uProgressive(streamed(text, 997), (c) => chunks.push(c), 10_000);
    expect(full).toBe(text);
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) {
      expect(c.startsWith("#EXTM3U")).toBe(true);
      expect(c.trimEnd().endsWith(".m3u8")).toBe(true);
    }
  });
});

describe("sous-listes iptv-org", () => {
  it("reconnaît l'index et les sous-listes", () => {
    expect(isIptvOrgList("https://iptv-org.github.io/iptv/index.m3u")).toBe(true);
    expect(isIptvOrgSubList("https://iptv-org.github.io/iptv/index.m3u")).toBe(false);
    expect(isIptvOrgSubList("https://iptv-org.github.io/iptv/countries/fr.m3u")).toBe(true);
    expect(isIptvOrgSubList("https://iptv-org.github.io/iptv/cities/frpar.m3u")).toBe(true);
    expect(isIptvOrgList("https://example.com/iptv/countries/fr.m3u")).toBe(false);
  });
  it("écarte les entrées déjà connues avec leurs options, garde l'en-tête", () => {
    const text = '#EXTM3U x-tvg-url="g.xml"\n#EXTINF:-1,A\n#EXTVLCOPT:http-user-agent=X\nhttp://a\n#EXTINF:-1,B\nhttp://b\n#EXTINF:-1,C\nhttp://c|Referer=r\n';
    const r = dropKnownEntries(text, (u) => u === "http://a" || u === "http://c");
    expect(r.shared).toEqual(["http://a"]);
    expect(r.text).toBe('#EXTM3U x-tvg-url="g.xml"\n#EXTINF:-1,B\nhttp://b\n#EXTINF:-1,C\nhttp://c|Referer=r\n');
    expect(dropKnownEntries(text, () => false).text).toBe(text);
  });
  it("numérote les identifiants en double d'un morceau à l'autre comme une analyse entière", () => {
    const d = new IdDeduper();
    expect(d.fix([{ id: "s:a" }, { id: "s:a~1" }, { id: "s:b" }]).map((c) => c.id)).toEqual(["s:a", "s:a~1", "s:b"]);
    expect(d.fix([{ id: "s:a" }, { id: "s:c" }, { id: "s:c~1" }]).map((c) => c.id)).toEqual(["s:a~2", "s:c", "s:c~1"]);
  });
});
