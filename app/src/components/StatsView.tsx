import { useEffect, useMemo, useState } from "react";
import { getBackend } from "../platform";
import { dayKey, useStats, type ItemStat, type ProfileStats } from "../lib/stats";
import { useActiveProfile, useSettings } from "../store/settings";
import { useUi } from "../store/ui";
import { ConfirmButton } from "./VodView";
import { Icon } from "./Icon";
import { locale, t } from "../lib/t";

/** Durée lisible : « 2 h 05 », « 14 min ». */
export function fmtDuration(seconds: number): string {
  const m = Math.round(seconds / 60);
  if (m < 60) return t("{n} min", { n: m });
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
}

function fmtBytes(n: number): string {
  if (n < 1e6) return `${Math.round(n / 1e3)} ${t("Ko")}`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} ${t("Mo")}`;
  return `${(n / 1e9).toFixed(1)} ${t("Go")}`;
}

const EMPTY: ProfileStats = { days: {}, items: {}, groups: {} };

/**
 * Tableau de bord des statistiques, calculées sur l'appareil. Contrôle parental : un profil
 * enfant ne voit jamais de titre adulte ; un adulte seulement après saisie du code.
 */
export function StatsView() {
  const active = useActiveProfile()!;
  const profiles = useSettings((s) => s.profiles);
  const sources = useSettings((s) => s.sources);
  const data = useStats((s) => s.data);
  const unlocked = useUi((s) => s.adultUnlocked);
  // Un administrateur consulte tous les profils ; les autres, seulement le leur.
  const visibleProfiles = active.kind === "admin" ? profiles : [active];
  const [profileId, setProfileId] = useState(active.id);
  const viewed = visibleProfiles.find((p) => p.id === profileId) ?? active;
  const showAdult = viewed.kind !== "child" && active.kind !== "child" && unlocked;
  const p = data.profiles[viewed.id] ?? EMPTY;

  const days = useMemo(() => {
    const out: { key: string; label: string; seconds: number }[] = [];
    for (let i = 13; i >= 0; i--) {
      const at = Date.now() - i * 86_400_000;
      const d = p.days[dayKey(at)];
      out.push({ key: dayKey(at), label: new Date(at).toLocaleDateString(locale(), { weekday: "short", day: "numeric" }), seconds: d ? d.live + d.vod : 0 });
    }
    return out;
  }, [p]);
  const sum = (n: number) => Object.entries(p.days).filter(([k]) => k >= dayKey(Date.now() - (n - 1) * 86_400_000)).reduce((s, [, d]) => s + d.live + d.vod, 0);
  const items = Object.values(p.items).filter((i) => showAdult || !i.adult);
  const top = (kind: ItemStat["kind"]) => items.filter((i) => i.kind === kind).sort((a, b) => b.seconds - a.seconds).slice(0, 8);
  const groups = Object.entries(p.groups)
    .filter(([, g]) => showAdult || !g.adult)
    .sort((a, b) => b[1].seconds - a[1].seconds)
    .slice(0, 8)
    .map(([name, g]) => ({ title: name, seconds: g.seconds }));

  const health = Object.entries(data.sources)
    .map(([id, h]) => ({ id, name: sources.find((s) => s.id === id)?.name ?? id, ...h }))
    .filter((h) => sources.some((s) => s.id === h.id))
    .sort((a, b) => b.starts + b.failures - (a.starts + a.failures));
  const dead = Object.values(data.channels)
    .filter((c) => c.fail > 0 && c.ok === 0 && (showAdult || !c.adult))
    .sort((a, b) => b.fail - a.fail)
    .slice(0, 10);

  return (
    <div className="stats">
      <div className="card">
        <h3>
          <Icon name="chart" /> {t("Statistiques")}
        </h3>
        <p className="dim small">{t("Calculées et gardées sur cet appareil : rien n'est envoyé. Depuis le {date}.", { date: new Date(data.since).toLocaleDateString(locale()) })}</p>
        {visibleProfiles.length > 1 && (
          <div className="segmented" role="tablist" aria-label={t("Profil")}>
            {visibleProfiles.map((x) => (
              <button key={x.id} role="tab" aria-selected={x.id === viewed.id} className={x.id === viewed.id ? "active" : ""} onClick={() => setProfileId(x.id)}>
                {x.avatar} {x.name}
              </button>
            ))}
          </div>
        )}
        <div className="stat-tiles">
          <StatTile label={t("Aujourd'hui")} value={fmtDuration(sum(1))} />
          <StatTile label={t("7 derniers jours")} value={fmtDuration(sum(7))} />
          <StatTile label={t("30 derniers jours")} value={fmtDuration(sum(30))} />
        </div>
        <DayChart days={days} />
      </div>

      <div className="stats-grid">
        <TopList title={t("Chaînes les plus regardées")} icon="live" rows={top("live")} />
        <TopList title={t("Films, séries et autres contenus")} icon="film" rows={top("vod")} />
        <TopList title={t("Catégories")} icon="list" rows={groups} />
      </div>

      <div className="card">
        <h3>
          <Icon name="shield" /> {t("Santé des sources")}
        </h3>
        {health.length === 0 ? (
          <p className="dim small">{t("Aucune lecture mesurée pour l'instant.")}</p>
        ) : (
          <table className="stats-table">
            <thead>
              <tr>
                <th>{t("Source")}</th>
                <th>{t("Démarrages")}</th>
                <th>{t("Démarrage moyen")}</th>
                <th>{t("Échecs")}</th>
                <th>{t("Bascules")}</th>
              </tr>
            </thead>
            <tbody>
              {health.map((h) => (
                <tr key={h.id}>
                  <td>{h.name}</td>
                  <td>{h.starts}</td>
                  <td>{h.starts ? `${(h.startMs / h.starts / 1000).toFixed(1)} s` : "—"}</td>
                  <td className={h.failures > h.starts ? "warn-text" : ""}>{h.failures}</td>
                  <td>{h.switches}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {dead.length > 0 && (
          <>
            <h4>{t("Chaînes qui n'ont jamais démarré")}</h4>
            <ul className="dead-list">
              {dead.map((c) => (
                <li key={c.name}>
                  {c.name} <span className="dim small">{t("{n} échec(s)", { n: c.fail })}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <StorageCard />

      <div className="row">
        <ConfirmButton className="btn" label={t("Effacer les statistiques de {name}", { name: viewed.name })} confirm={t("Confirmer l'effacement ?")} onConfirm={() => useStats.getState().clear(viewed.id)} />
        {active.kind === "admin" && <ConfirmButton className="btn" label={t("Tout effacer")} confirm={t("Confirmer l'effacement ?")} onConfirm={() => useStats.getState().clear()} />}
      </div>
    </div>
  );
}

function StatTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat-tile">
      <span className="dim small">{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

/** Temps de visionnage des 14 derniers jours : barres simples, valeur au survol ou au focus. */
function DayChart({ days }: { days: { key: string; label: string; seconds: number }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(3600, ...days.map((d) => d.seconds));
  // Graduation en heures rondes.
  const stepH = Math.max(1, Math.ceil(max / 3600 / 4));
  const top = Math.ceil(max / 3600 / stepH) * stepH * 3600;
  const W = 560;
  const H = 160;
  const pad = { l: 34, b: 22, t: 8 };
  const bw = (W - pad.l) / days.length;
  const y = (s: number) => pad.t + (H - pad.t - pad.b) * (1 - s / top);
  return (
    <figure className="day-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("Temps de visionnage par jour, 14 derniers jours")} onMouseLeave={() => setHover(null)}>
        {Array.from({ length: top / 3600 / stepH + 1 }, (_, i) => i * stepH * 3600).map((s) => (
          <g key={s}>
            <line x1={pad.l} x2={W} y1={y(s)} y2={y(s)} className="grid" />
            <text x={pad.l - 6} y={y(s) + 4} textAnchor="end" className="axis">
              {s / 3600} h
            </text>
          </g>
        ))}
        {days.map((d, i) => {
          const h = Math.max(0, y(0) - y(d.seconds));
          const x = pad.l + i * bw + 2;
          const w = bw - 4;
          return (
            <g key={d.key} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0} aria-label={`${d.label} : ${fmtDuration(d.seconds)}`}>
              <rect x={pad.l + i * bw} y={pad.t} width={bw} height={H - pad.t - pad.b} className="hit" />
              {h > 0 && <path className={`bar ${hover === i ? "on" : ""}`} d={`M${x},${y(0)} v${-Math.max(0, h - 4)} q0,-4 4,-4 h${w - 8} q4,0 4,4 v${Math.max(0, h - 4)} z`} />}
              {(i % 2 === 1 || days.length <= 7) && (
                <text x={x + w / 2} y={H - 6} textAnchor="middle" className="axis">
                  {d.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hover != null && (
        <figcaption className="chart-tip" style={{ left: `${((pad.l + (hover + 0.5) * bw) / W) * 100}%` }}>
          <strong>{days[hover].label}</strong> {fmtDuration(days[hover].seconds)}
        </figcaption>
      )}
    </figure>
  );
}

function TopList({ title, icon, rows }: { title: string; icon: string; rows: { title: string; seconds: number }[] }) {
  const max = rows[0]?.seconds ?? 1;
  return (
    <div className="card">
      <h3>
        <Icon name={icon} /> {title}
      </h3>
      {rows.length === 0 ? (
        <p className="dim small">{t("Rien pour l'instant.")}</p>
      ) : (
        <ol className="top-list">
          {rows.map((r) => (
            <li key={r.title} title={`${r.title} · ${fmtDuration(r.seconds)}`}>
              <span className="top-name">{r.title}</span>
              <span className="top-bar">
                <span style={{ width: `${(r.seconds / max) * 100}%` }} />
              </span>
              <span className="top-value">{fmtDuration(r.seconds)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** Place occupée : cache des sources et des guides, pause du direct, enregistrements. */
function StorageCard() {
  const [usage, setUsage] = useState<{ label: string; bytes: number }[] | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      const b = await getBackend();
      if (b.storageUsage) {
        const u = await b.storageUsage();
        const rows = [
          { label: t("Sources (cache)"), bytes: u.sources },
          { label: t("Guides des programmes"), bytes: u.guides },
          { label: t("Fiches et images"), bytes: u.metadata },
          { label: t("Pause du direct"), bytes: u.timeshift },
          { label: t("Mises à jour téléchargées"), bytes: u.updates },
          { label: t("Enregistrements"), bytes: u.recordings },
        ];
        if (alive) setUsage(rows);
      } else if (navigator.storage?.estimate) {
        const e = await navigator.storage.estimate();
        if (alive) setUsage([{ label: t("Données de l'application"), bytes: e.usage ?? 0 }]);
      } else if (alive) setUsage([]);
    })().catch(() => alive && setUsage([]));
    return () => void (alive = false);
  }, []);
  const max = Math.max(1, ...(usage ?? []).map((u) => u.bytes));
  return (
    <div className="card">
      <h3>
        <Icon name="download" /> {t("Stockage utilisé")}
      </h3>
      {usage === null ? (
        <p className="dim small row">
          <span className="spinner tiny" /> {t("Calcul…")}
        </p>
      ) : usage.length === 0 ? (
        <p className="dim small">{t("Non disponible sur cet appareil.")}</p>
      ) : (
        <ol className="top-list">
          {usage.map((u) => (
            <li key={u.label}>
              <span className="top-name">{u.label}</span>
              <span className="top-bar">
                <span style={{ width: `${(u.bytes / max) * 100}%` }} />
              </span>
              <span className="top-value">{fmtBytes(u.bytes)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
