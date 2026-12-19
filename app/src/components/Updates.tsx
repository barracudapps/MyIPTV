import { useEffect, useState } from "react";
import { autoCheckEnabled, setAutoCheck, tvPlatform, updateMode, useUpdates } from "../lib/updater";
import { Toggle } from "./ThemeEditor";
import { Icon } from "./Icon";
import { t } from "../lib/t";

/** Marche à suivre quand l'application ne peut pas se remplacer seule (TV, navigateur). */
export function manualSteps(): string {
  switch (tvPlatform()) {
    case "tizen":
      return t("Samsung (Tizen) : installez le paquet .wgt de la nouvelle version depuis un ordinateur (Tizen Studio ou « tizen install »), signé avec le même certificat : vos réglages sont conservés.");
    case "webos":
      return t("LG (webOS) : installez le paquet .ipk de la nouvelle version depuis un ordinateur (« ares-install »), en mode développeur : vos réglages sont conservés.");
    default:
      return t("Rechargez la page pour obtenir la dernière version publiée par votre serveur.");
  }
}

/** Vérification discrète au démarrage, puis bandeau si une version est disponible. */
export function UpdateBanner() {
  const { status, version, progress, install, page } = useUpdates();
  const [hidden, setHidden] = useState(false);
  const [steps, setSteps] = useState(false);
  useEffect(() => {
    if (!autoCheckEnabled()) return;
    // Après le démarrage, pour ne pas ralentir le chargement des sources.
    const timer = setTimeout(() => void useUpdates.getState().check(), 8000);
    return () => clearTimeout(timer);
  }, []);
  if (hidden || !["available", "downloading", "ready", "permission"].includes(status)) return null;
  return (
    <div className="update-banner" role="status">
      <Icon name="download" />
      <span>
        {status === "available" && <>{t("MyIPTV {version} est disponible.", { version: version ?? "" })}</>}
        {status === "available" && steps && <span className="dim small"> {manualSteps()}</span>}
        {status === "downloading" && <>{t("Téléchargement de la mise à jour… {pct} %", { pct: Math.round(progress * 100) })}</>}
        {status === "ready" && <>{updateMode === "android" ? t("Confirmez l'installation dans la fenêtre d'Android.") : t("Mise à jour installée, redémarrage…")}</>}
        {status === "permission" && <>{t("Autorisez MyIPTV à installer des applications, puis revenez et touchez « Mettre à jour ».")}</>}
      </span>
      {(status === "available" || status === "permission") && (
        <>
          {updateMode === "notify" ? (
            <button className="btn btn-primary" onClick={() => setSteps(!steps)}>{t("Comment mettre à jour")}</button>
          ) : (
            <button className="btn btn-primary" onClick={install}>{t("Mettre à jour")}</button>
          )}
          {updateMode === "notify" && tvPlatform() === "browser" && <a className="btn" href={page} target="_blank" rel="noreferrer">{t("Notes de version")}</a>}
          <button className="icon-btn" title={t("Plus tard")} onClick={() => setHidden(true)}>
            <Icon name="close" />
          </button>
        </>
      )}
    </div>
  );
}

/** Carte « Mises à jour » de la page À propos. */
export function UpdateCard() {
  const { status, version, notes, progress, error, check, install } = useUpdates();
  const [auto, setAuto] = useState(autoCheckEnabled);
  const hint =
    updateMode === "desktop"
      ? t("Depuis les versions publiées de MyIPTV, signées.")
      : updateMode === "android"
        ? t("Depuis les versions publiées sur GitHub : l'APK est vérifié (même application, même signature) avant l'installation.")
        : t("Une application de téléviseur ne peut pas se mettre à jour seule : MyIPTV vous prévient et indique la marche à suivre.");
  return (
    <div className="card">
      <h3><Icon name="download" /> {t("Mises à jour")}</h3>
      <Toggle label={t("Rechercher au démarrage")} hint={hint} checked={auto} onChange={(v) => (setAuto(v), setAutoCheck(v))} />
      <div className="row">
        {status === "available" && updateMode !== "notify" ? (
          <button className="btn btn-primary" onClick={install}>{t("Installer la version {version}", { version: version ?? "" })}</button>
        ) : (
          <button className="btn" disabled={status === "checking" || status === "downloading"} onClick={check}>
            {status === "checking" ? t("Recherche…") : t("Rechercher maintenant")}
          </button>
        )}
        {status === "none" && <span className="dim small">{t("Vous avez la dernière version.")}</span>}
        {status === "downloading" && <span className="dim small">{t("Téléchargement… {pct} %", { pct: Math.round(progress * 100) })}</span>}
      </div>
      {status === "available" && updateMode === "notify" && <p className="small">{t("MyIPTV {version} est disponible.", { version: version ?? "" })} {manualSteps()}</p>}
      {status === "available" && notes && <p className="dim small update-notes">{notes}</p>}
      {status === "permission" && <p className="warn-text small">{t("Autorisez MyIPTV à installer des applications, puis revenez et touchez « Mettre à jour ».")}</p>}
      {status === "error" && <p className="error-text small">{t("Recherche impossible : {error}", { error: error ?? "" })}</p>}
    </div>
  );
}
