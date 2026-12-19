/**
 * Télécommande sur téléphone pour les versions web et TV (une app web de téléviseur ne peut
 * pas ouvrir de serveur) : le téléphone et la TV se retrouvent sur un relais MQTT public par
 * WebSocket chiffré (wss), sans compte. Les messages sont chiffrés de bout en bout (AES-GCM)
 * avec une clé qui ne quitte que le QR code (fragment `#` de l'adresse, jamais envoyé au
 * serveur de la page) ; le relais ne voit qu'un sujet aléatoire et des octets chiffrés.
 *
 * Pourquoi pas l'API « channels » des TV Samsung (ws://<TV>:8001) : une page https ne peut
 * pas ouvrir de ws:// (contenu mixte) et aucune page http n'est disponible sans serveur local.
 * La page du téléphone est remote/index.html, publiée sur GitHub Pages (même protocole).
 */

/** Relais publics essayés ensemble : le premier qui répond suffit, les doublons sont ignorés. */
export const RELAYS = ["wss://broker.emqx.io:8084/mqtt", "wss://broker.hivemq.com:8884/mqtt"];
export const REMOTE_PAGE = "https://barracudapps.github.io/MyIPTV/remote/";

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64url(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64url(text: string): Uint8Array {
  const s = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export interface Pairing {
  /** Sujet aléatoire (16 octets). */
  id: string;
  /** Clé AES-128 (16 octets). */
  key: string;
}

export function newPairing(): Pairing {
  const id = new Uint8Array(16);
  const key = new Uint8Array(16);
  crypto.getRandomValues(id);
  crypto.getRandomValues(key);
  return { id: b64url(id), key: b64url(key) };
}

export const pairingUrl = (p: Pairing) => `${REMOTE_PAGE}#1.${p.id}.${p.key}`;

// ---------------------------------------------------------------------------------------------
// MQTT 3.1.1 minimal : CONNECT, SUBSCRIBE, PUBLISH QoS 0, PINGREQ.

function varint(n: number): number[] {
  const out: number[] = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 128;
    out.push(b);
  } while (n > 0);
  return out;
}

function str(s: string): number[] {
  const b = enc.encode(s);
  return [b.length >> 8, b.length & 255, ...Array.from(b)];
}

function packet(type: number, body: number[] | Uint8Array): Uint8Array {
  const head = [type, ...varint(body.length)];
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body as ArrayLike<number>, head.length);
  return out;
}

export function mqttConnect(clientId: string, keepAlive = 50): Uint8Array {
  return packet(0x10, [...str("MQTT"), 4, 0x02, keepAlive >> 8, keepAlive & 255, ...str(clientId)]);
}

export function mqttSubscribe(topic: string, packetId = 1): Uint8Array {
  return packet(0x82, [packetId >> 8, packetId & 255, ...str(topic), 0]);
}

export function mqttPublish(topic: string, payload: Uint8Array, retain = false): Uint8Array {
  const t = str(topic);
  const body = new Uint8Array(t.length + payload.length);
  body.set(t);
  body.set(payload, t.length);
  return packet(retain ? 0x31 : 0x30, body);
}

/** Découpe un flux d'octets en paquets ; renvoie les PUBLISH reçus et le reste non lu. */
export function mqttParse(buf: Uint8Array): { packets: { type: number; topic?: string; payload?: Uint8Array }[]; rest: Uint8Array } {
  const packets: { type: number; topic?: string; payload?: Uint8Array }[] = [];
  let i = 0;
  while (i < buf.length) {
    let len = 0;
    let mul = 1;
    let j = i + 1;
    let complete = false;
    for (; j < buf.length && j < i + 5; j++) {
      len += (buf[j] & 127) * mul;
      mul *= 128;
      if (!(buf[j] & 128)) {
        complete = true;
        j++;
        break;
      }
    }
    if (!complete || j + len > buf.length) break;
    const type = buf[i] >> 4;
    const body = buf.subarray(j, j + len);
    if (type === 3) {
      const tl = (body[0] << 8) | body[1];
      const qos = (buf[i] >> 1) & 3;
      const start = 2 + tl + (qos ? 2 : 0);
      packets.push({ type, topic: dec.decode(body.subarray(2, 2 + tl)), payload: body.subarray(start) });
    } else packets.push({ type });
    i = j + len;
  }
  return { packets, rest: buf.subarray(i) };
}

// ---------------------------------------------------------------------------------------------
// Chiffrement : 12 octets d'IV + AES-GCM(JSON).

async function importKey(key: string) {
  return crypto.subtle.importKey("raw", unb64url(key), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function seal(key: CryptoKey, data: unknown): Promise<Uint8Array> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(data))));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return out;
}

export async function open<T>(key: CryptoKey, bytes: Uint8Array): Promise<T> {
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12) }, key, bytes.subarray(12));
  return JSON.parse(dec.decode(new Uint8Array(plain))) as T;
}

// ---------------------------------------------------------------------------------------------

export interface RelayLink {
  /** Publie l'état (ce qui est en lecture), gardé par le relais pour le prochain téléphone. */
  publishState(state: unknown): void;
  /** Nombre de relais connectés. */
  connected(): number;
  close(): void;
}

/**
 * Côté TV : écoute les commandes du téléphone sur tous les relais. Reconnexion automatique
 * (délai croissant), sans effet tant que l'application est cachée.
 */
export function listenRelay(p: Pairing, onCommand: (cmd: { type: string; value: string }) => void, onStatus?: (n: number) => void): RelayLink {
  const cmdTopic = `myiptv/${p.id}/cmd`;
  const stateTopic = `myiptv/${p.id}/state`;
  const seen: string[] = [];
  const sockets: (WebSocket | null)[] = RELAYS.map(() => null);
  const up = RELAYS.map(() => false);
  const delays = RELAYS.map(() => 2000);
  let closed = false;
  let lastState: unknown = null;
  const keyP = importKey(p.key);
  const status = () => onStatus?.(up.filter(Boolean).length);

  const sendState = (i: number) => {
    const ws = sockets[i];
    if (lastState == null || !ws || !up[i]) return;
    void keyP.then((k) => seal(k, lastState)).then((b) => ws.readyState === 1 && ws.send(mqttPublish(stateTopic, b, true)));
  };

  const connect = (i: number) => {
    if (closed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(RELAYS[i], "mqtt");
    } catch {
      return;
    }
    ws.binaryType = "arraybuffer";
    sockets[i] = ws;
    let buf = new Uint8Array(0);
    let ping = 0;
    ws.onopen = () => {
      ws.send(mqttConnect(`myiptv-tv-${Math.random().toString(36).slice(2, 10)}`));
      ws.send(mqttSubscribe(cmdTopic));
      ping = window.setInterval(() => ws.readyState === 1 && ws.send(new Uint8Array([0xc0, 0])), 40_000);
    };
    ws.onmessage = (e) => {
      const data = new Uint8Array(e.data as ArrayBuffer);
      const all = new Uint8Array(buf.length + data.length);
      all.set(buf);
      all.set(data, buf.length);
      const { packets, rest } = mqttParse(all);
      buf = rest.slice();
      for (const pk of packets) {
        if (pk.type === 2) {
          up[i] = true;
          delays[i] = 2000;
          status();
          sendState(i);
        }
        if (pk.type !== 3 || pk.topic !== cmdTopic || !pk.payload || pk.payload.length < 13) continue;
        const iv = b64url(pk.payload.subarray(0, 12));
        // Même commande reçue par deux relais : une seule fois.
        if (seen.indexOf(iv) >= 0) continue;
        seen.push(iv);
        if (seen.length > 64) seen.shift();
        const bytes = pk.payload.slice();
        void keyP
          .then((k) => open<{ type: string; value: string; ts?: number }>(k, bytes))
          .then((cmd) => {
            // Commande rejouée longtemps après : ignorée.
            if (cmd.ts && Math.abs(Date.now() - cmd.ts) > 5 * 60_000) return;
            if (cmd.type === "hello") RELAYS.forEach((_, j) => sendState(j));
            else onCommand(cmd);
          })
          .catch(() => undefined);
      }
    };
    ws.onclose = () => {
      window.clearInterval(ping);
      up[i] = false;
      status();
      sockets[i] = null;
      if (closed) return;
      const retry = () => {
        if (closed) return;
        if (document.hidden) window.setTimeout(retry, 5000);
        else connect(i);
      };
      window.setTimeout(retry, delays[i]);
      delays[i] = Math.min(delays[i] * 2, 60_000);
    };
    ws.onerror = () => undefined;
  };

  RELAYS.forEach((_, i) => connect(i));
  return {
    publishState(state) {
      lastState = state;
      RELAYS.forEach((_, i) => sendState(i));
    },
    connected: () => up.filter(Boolean).length,
    close() {
      closed = true;
      sockets.forEach((ws) => ws?.close());
    },
  };
}
