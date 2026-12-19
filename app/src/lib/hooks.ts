import { visibleInterval } from "./visible";
import { useEffect, useMemo, useState } from "react";
import { useLibrary } from "../store/library";
import { useActiveProfile, useSettings } from "../store/settings";
import { adultAllowed, channelVisible } from "./parental";
import { askPin, useUi } from "../store/ui";
import { t } from "./t";
import type { Channel } from "../types";
import { nowSec } from "./util";
import { sortByLanguage } from "./languages";

/**
 * Chaînes visibles pour le profil actif (contrôle parental appliqué). Les chaînes pour adultes
 * n'en font partie qu'après saisie du code parental ; `adult: "exclude"` les écarte toujours
 * (vitrines, mosaïques, recommandations).
 */
export function useVisibleChannels(opts?: { adult?: "exclude" }): Channel[] {
  const channels = useLibrary((s) => s.channels);
  const profile = useActiveProfile();
  const adultEnabled = useSettings((s) => s.parental.adultEnabled);
  const unlocked = useUi((s) => s.adultUnlocked) && opts?.adult !== "exclude";
  return useMemo(() => {
    if (!profile) return [];
    return sortByLanguage(
      channels.filter((c) => channelVisible(profile, c, adultEnabled, unlocked)),
      profile.languages,
    );
  }, [channels, profile, adultEnabled, unlocked]);
}

/** Nombre de chaînes de la catégorie « Adultes » proposées à ce profil (0 : catégorie absente). */
export function useAdultChannelCount(): number {
  const channels = useLibrary((s) => s.channels);
  const profile = useActiveProfile();
  const adultEnabled = useSettings((s) => s.parental.adultEnabled);
  return useMemo(() => (profile && adultAllowed(profile, adultEnabled) ? channels.reduce((n, c) => n + (c.adult ? 1 : 0), 0) : 0), [channels, profile, adultEnabled]);
}

/** Demande le code parental pour la session ; vrai si les contenus adultes sont déverrouillés. */
export async function unlockAdult(): Promise<boolean> {
  if (useUi.getState().adultUnlocked) return true;
  const ok = await askPin(t("Contenu réservé aux adultes"), t("La catégorie « Adultes » est protégée par le code parental."));
  if (ok) useUi.setState({ adultUnlocked: true });
  return ok;
}

/** Horloge partagée, rafraîchie toutes les `ms`. */
export function useNow(ms = 30_000) {
  const [now, setNow] = useState(nowSec);
  useEffect(() => {
    return visibleInterval(() => setNow(nowSec()), ms);
  }, [ms]);
  return now;
}

export function useMediaQuery(q: string) {
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const mq = matchMedia(q);
    const h = () => setM(mq.matches);
    mq.addEventListener("change", h);
    return () => mq.removeEventListener("change", h);
  }, [q]);
  return m;
}
