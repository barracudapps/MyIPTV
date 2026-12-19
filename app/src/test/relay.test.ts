import { describe, expect, it } from "vitest";
import { b64url, mqttConnect, mqttParse, mqttPublish, mqttSubscribe, newPairing, open, pairingUrl, seal, unb64url } from "../lib/relay";

describe("télécommande par relais", () => {
  it("encode et relit les paquets MQTT", () => {
    const payload = new Uint8Array(300).map((_, i) => i & 255);
    const stream = new Uint8Array([...mqttConnect("x"), ...mqttSubscribe("t/1"), ...mqttPublish("a/b", payload)]);
    const { packets, rest } = mqttParse(stream);
    expect(packets.map((p) => p.type)).toEqual([1, 8, 3]);
    expect(packets[2].topic).toBe("a/b");
    expect([...packets[2].payload!]).toEqual([...payload]);
    expect(rest.length).toBe(0);
    // Paquet coupé en deux : gardé pour la suite.
    expect(mqttParse(mqttPublish("a", payload).subarray(0, 100)).packets.length).toBe(0);
  });

  it("chiffre de bout en bout avec la clé du QR code", async () => {
    const p = newPairing();
    expect(unb64url(p.key).length).toBe(16);
    expect(b64url(unb64url(p.id))).toBe(p.id);
    expect(pairingUrl(p)).toMatch(/#1\.[\w-]{22}\.[\w-]{22}$/);
    const key = await crypto.subtle.importKey("raw", unb64url(p.key), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    const sealed = await seal(key, { type: "key", value: "Enter" });
    expect(await open(key, sealed)).toEqual({ type: "key", value: "Enter" });
    const other = await crypto.subtle.importKey("raw", unb64url(newPairing().key), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    await expect(open(other, sealed)).rejects.toBeTruthy();
  });
});
