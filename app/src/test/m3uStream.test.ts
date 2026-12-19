import { describe, expect, it } from "vitest";
import { completePrefix, headerLine, readM3uProgressive } from "../lib/m3uStream";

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
