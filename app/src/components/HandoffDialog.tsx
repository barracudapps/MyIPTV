import { useEffect, useState } from "react";
import type { HandoffPeer } from "../types";
import { canReceiveHandoff, listPeers, sendTo, takeFrom, useHandoff } from "../lib/handoff";
import { usePlayer } from "../store/player";
import { useUi } from "../store/ui";
import { Modal } from "./Dialogs";
import { Icon } from "./Icon";
import { Toggle } from "./ThemeEditor";
import { t } from "../lib/t";

/** « Continuer sur… » : envoyer la lecture à un autre appareil, ou reprendre ici la sienne. */
export function HandoffDialog({ onClose }: { onClose(): void }) {
  const [peers, setPeers] = useState<HandoffPeer[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const playing = usePlayer((s) => !!(s.channel || s.media));
  const enabled = useHandoff((s) => s.enabled);

  const scan = async () => {
    setPeers(null);
    setPeers(await listPeers());
  };
  useEffect(() => void scan(), []);

  const run = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await fn();
      onClose();
    } catch (e) {
      useUi.getState().toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal title={playing ? t("Continuer sur un autre appareil") : t("Reprendre depuis un autre appareil")} onClose={onClose}>
      <div className="cast-list">
        {peers === null && (
          <p className="dim row">
            <span className="spinner tiny" /> {t("Recherche des appareils MyIPTV du réseau…")}
          </p>
        )}
        {peers?.map((p) => (
          <div key={p.id} className="cast-device handoff-peer">
            <Icon name="tv" />
            <span>
              <strong>{p.name}</strong>
              <span className="dim small">{p.sameHousehold ? `${p.host}:${p.port}` : t("Code du foyer différent : saisissez le même code sur les deux appareils.")}</span>
            </span>
            {playing && (
              <button className="btn btn-primary" disabled={!!busy || !p.sameHousehold} onClick={() => void run(`s${p.id}`, () => sendTo(p))}>
                {busy === `s${p.id}` ? <span className="spinner tiny" /> : <Icon name="play" />} {t("Continuer là-bas")}
              </button>
            )}
            <button className="btn" disabled={!!busy || !p.sameHousehold} onClick={() => void run(`t${p.id}`, () => takeFrom(p))}>
              {busy === `t${p.id}` ? <span className="spinner tiny" /> : <Icon name="download" />} {t("Reprendre ici")}
            </button>
          </div>
        ))}
        {peers && peers.length === 0 && (
          <p className="dim small">
            {canReceiveHandoff
              ? t("Aucun appareil trouvé. Activez « Reprise entre appareils » sur l'autre appareil (Réglages › Réseau), avec le même code du foyer, ou ajoutez son adresse.")
              : t("Ajoutez l'adresse d'un appareil MyIPTV (ordinateur ou Android) dans Réglages › Réseau : un téléviseur ne peut pas découvrir les appareils seul.")}
          </p>
        )}
        {canReceiveHandoff && !enabled && <p className="warn-text small">{t("La réception est désactivée sur cet appareil : les autres ne peuvent pas lui envoyer de lecture.")}</p>}
        {peers !== null && (
          <button className="btn" onClick={() => void scan()}>
            <Icon name="refresh" /> {t("Relancer la recherche")}
          </button>
        )}
      </div>
    </Modal>
  );
}

/** Réglages › Réseau : code du foyer, nom de l'appareil, réception et appareils ajoutés à la main. */
export function HandoffSettings() {
  const h = useHandoff();
  const [code, setCode] = useState(h.code);
  const [address, setAddress] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => setCode(h.code), [h.code]);
  const addDevice = () => {
    const m = address.trim().match(/^\[?([^\]\s]+?)\]?(?::(\d+))?$/);
    if (!m) return;
    const device = { host: m[1], port: m[2] ? +m[2] : 47821, name: m[1] };
    void h.set({ manual: [...h.manual.filter((d) => d.host !== device.host || d.port !== device.port), device] });
    setAddress("");
  };
  return (
    <div className="card">
      <h3>
        <Icon name="cast" /> {t("Reprise entre appareils")}
      </h3>
      <p className="dim small">
        {t("« Continuer sur… » dans le lecteur : la chaîne, le film ou l'épisode reprend sur un autre appareil MyIPTV du réseau, à la même position. Les messages sont chiffrés avec le code du foyer ; chaque appareil applique son propre contrôle parental.")}
      </p>
      {canReceiveHandoff && (
        <Toggle
          label={t("Recevoir les lectures des autres appareils")}
          hint={h.port ? t("Actif sur le port {port}.", { port: h.port }) : t("L'appareil écoute alors sur le réseau local (port 47821) et s'y annonce.")}
          checked={h.enabled}
          onChange={(v) => void h.set({ enabled: v })}
        />
      )}
      {h.error && <p className="error-text small">{h.error}</p>}
      <label className="field">
        <span>{t("Nom de cet appareil")}</span>
        <input value={h.name} maxLength={40} onChange={(e) => void useHandoff.setState({ name: e.target.value })} onBlur={(e) => void h.set({ name: e.target.value.trim() || "MyIPTV" })} />
      </label>
      <label className="field">
        <span>{t("Code du foyer (le même sur tous vos appareils)")}</span>
        <div className="row">
          <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={9} spellCheck={false} aria-label={t("Code du foyer")} />
          <button className="btn" disabled={code.replace(/[^A-Z0-9]/g, "").length !== 8 || code === h.code} onClick={() => void h.set({ code })}>
            {t("Enregistrer")}
          </button>
        </div>
      </label>
      <div className="row">
        <input value={address} onChange={(e) => setAddress(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addDevice()} placeholder={t("Adresse d'un appareil (192.168.1.20)")} aria-label={t("Adresse d'un appareil")} />
        <button className="btn" onClick={addDevice} disabled={!address.trim()}>
          <Icon name="plus" /> {t("Ajouter")}
        </button>
      </div>
      {h.manual.map((d) => (
        <div key={`${d.host}:${d.port}`} className="row small">
          <span>{d.name} · {d.host}:{d.port}</span>
          <button className="icon-btn" title={t("Retirer")} onClick={() => void h.set({ manual: h.manual.filter((x) => x !== d) })}>
            <Icon name="close" />
          </button>
        </div>
      ))}
      <button className="btn" onClick={() => setOpen(true)}>
        <Icon name="download" /> {t("Reprendre depuis un autre appareil")}
      </button>
      {open && <HandoffDialog onClose={() => setOpen(false)} />}
    </div>
  );
}
