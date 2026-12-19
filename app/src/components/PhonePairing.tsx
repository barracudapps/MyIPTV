import { useEffect, useState } from "react";
import { create } from "zustand";
import { Modal } from "./Dialogs";
import { Icon } from "./Icon";
import { isTauri } from "../platform";
import { disablePhoneRemote, enablePhoneRemote, loadPairing, relayStatus } from "../lib/remote";
import { pairingUrl, type Pairing } from "../lib/relay";
import { isTvDevice } from "../lib/compat";
import { t } from "../lib/t";

const usePairing = create<{ open: boolean }>(() => ({ open: false }));
const SEEN_KEY = "myiptv.phoneRemoteOffered";

/** Ouvre la boîte d'appairage (touche jaune, menu, premier lancement). */
export function openPhonePairing() {
  if (isTauri) return;
  usePairing.setState({ open: true });
}

/** Premier lancement sur une TV : la télécommande du téléphone est proposée une fois. */
export function offerPhonePairingOnce() {
  if (isTauri || !isTvDevice) return;
  try {
    if (localStorage.getItem(SEEN_KEY)) return;
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    return;
  }
  openPhonePairing();
}

/** QR code en SVG, généré sur l'appareil (bibliothèque chargée à la demande). */
async function qrSvg(text: string): Promise<string> {
  const { default: qrcode } = await import("qrcode-generator");
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 6, margin: 3, scalable: true });
}

export function PhonePairing() {
  const open = usePairing((s) => s.open);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [svg, setSvg] = useState("");
  const [relays, setRelays] = useState(relayStatus.count());
  useEffect(() => relayStatus.subscribe(() => setRelays(relayStatus.count())), []);
  useEffect(() => {
    if (open) setPairing(enablePhoneRemote());
  }, [open]);
  useEffect(() => {
    if (!pairing) return;
    let live = true;
    qrSvg(pairingUrl(pairing))
      .then((s) => live && setSvg(s))
      .catch(() => live && setSvg(""));
    return () => {
      live = false;
    };
  }, [pairing]);
  if (!open || !pairing) return null;
  const close = () => usePairing.setState({ open: false });
  const enabled = !!loadPairing()?.on;
  return (
    <Modal title={t("Télécommande sur téléphone")} onClose={close} wide>
      <div className="pairing">
        <div className="pairing-qr" dangerouslySetInnerHTML={{ __html: svg }} />
        <div className="pairing-text">
          <h3>
            <Icon name="phone" /> {t("Scannez avec l'appareil photo du téléphone")}
          </h3>
          <p>{t("Flèches, OK, Retour, chaînes, lecture et un clavier pour rechercher. Gardez la page ouverte ; ajoutez-la à l'écran d'accueil pour la retrouver.")}</p>
          <p className="dim small">
            {t("Le téléphone a besoin d'Internet : les commandes passent par un relais public, chiffrées de bout en bout avec la clé du QR code.")}
          </p>
          <p className="small">
            <span className={`pairing-dot ${relays ? "on" : ""}`} /> {relays ? t("Prêt : en attente du téléphone.") : t("Connexion au relais…")}
          </p>
          <div className="row">
            <button className="btn btn-primary" data-autofocus onClick={close}>
              {t("Terminé")}
            </button>
            <button className="btn" onClick={() => setPairing(enablePhoneRemote(true))}>
              {t("Nouveau QR code")}
            </button>
            {enabled && (
              <button
                className="btn"
                onClick={() => {
                  disablePhoneRemote();
                  close();
                }}
              >
                {t("Désactiver")}
              </button>
            )}
          </div>
          <p className="dim small">{t("Raccourci : touche jaune de la télécommande.")}</p>
        </div>
      </div>
    </Modal>
  );
}
