import { useCallback, useEffect, useState } from "react";
import { getBackend, type CacheUsage } from "../platform";
import { Modal } from "./Dialogs";
import { Icon } from "./Icon";
import { t } from "../lib/t";
import { useUi } from "../store/ui";

function fmtBytes(n: number): string {
  if (n < 1e6) return `${Math.round(n / 1e3)} ${t("Ko")}`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} ${t("Mo")}`;
  return `${(n / 1e9).toFixed(1)} ${t("Go")}`;
}

/** Quota du stockage de l'application (navigateurs Chromium, dont les TV Samsung). */
function quota(): Promise<{ usage: number; quota: number } | null> {
  const s = (navigator as unknown as { webkitTemporaryStorage?: { queryUsageAndQuota(ok: (u: number, q: number) => void, ko: () => void): void } }).webkitTemporaryStorage;
  if (!s) return Promise.resolve(null);
  return new Promise((resolve) => s.queryUsageAndQuota((usage, q) => resolve({ usage, quota: q }), () => resolve(null)));
}

/**
 * Réglages › Stockage : place occupée par les données retéléchargeables (listes analysées, guide,
 * métadonnées) et « Vider le cache ». La configuration, les sources, les profils et la
 * progression de lecture sont rangés ailleurs et ne sont jamais effacés ici.
 */
export function CacheSettings() {
  const [usage, setUsage] = useState<CacheUsage | null | undefined>(undefined);
  const [store, setStore] = useState<{ usage: number; quota: number } | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(() => {
    void getBackend()
      .then((b) => (b.cacheUsage ? b.cacheUsage() : null))
      .then(setUsage, () => setUsage(null));
    void quota().then(setStore);
  }, []);
  useEffect(refresh, [refresh]);

  const clear = async () => {
    setBusy(true);
    try {
      const b = await getBackend();
      await b.clearCache?.();
      useUi.getState().toast(t("Cache vidé : les listes et le guide seront retéléchargés au prochain lancement."), "success");
    } catch (e) {
      useUi.getState().toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
      setAsking(false);
      refresh();
    }
  };

  const total = usage ? usage.sources + usage.guides + usage.other : 0;
  return (
    <div className="card">
      <h2>{t("Stockage")}</h2>
      <p className="dim small">{t("Listes déjà analysées, guide des programmes et fiches gardés pour démarrer vite. Tout se retélécharge au besoin.")}</p>
      {usage === undefined ? (
        <p className="dim">{t("Calcul…")}</p>
      ) : usage === null ? (
        <p className="dim">{t("Non disponible sur cet appareil.")}</p>
      ) : (
        <ul className="plain">
          <li>
            {t("Sources analysées")} : <strong>{fmtBytes(usage.sources)}</strong>
          </li>
          <li>
            {t("Guide des programmes")} : <strong>{fmtBytes(usage.guides)}</strong>
          </li>
          {usage.other > 0 && (
            <li>
              {t("Métadonnées et mises à jour")} : <strong>{fmtBytes(usage.other)}</strong>
            </li>
          )}
          <li>
            {t("Total")} : <strong>{fmtBytes(total)}</strong>
            {store && store.quota > 0 && <span className="dim"> · {t("{used} utilisés sur {quota} permis à l'application", { used: fmtBytes(store.usage), quota: fmtBytes(store.quota) })}</span>}
          </li>
        </ul>
      )}
      <div className="row wrap">
        <button className="btn btn-danger" disabled={!usage || busy} onClick={() => setAsking(true)}>
          <Icon name="trash" /> {t("Vider le cache")}
        </button>
      </div>
      {asking && (
        <Modal title={t("Vider le cache ?")} onClose={() => !busy && setAsking(false)}>
          <p>{t("Les listes analysées et le guide des programmes seront effacés, puis retéléchargés : le prochain lancement sera plus lent.")}</p>
          <p className="dim small">{t("Restent intacts : la configuration, les sources, les profils, les favoris et la progression de lecture.")}</p>
          <div className="row wrap">
            <button className="btn" data-autofocus onClick={() => setAsking(false)} disabled={busy}>
              {t("Annuler")}
            </button>
            <button className="btn btn-danger" onClick={() => void clear()} disabled={busy}>
              <Icon name="trash" /> {busy ? t("Calcul…") : t("Vider le cache")}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
