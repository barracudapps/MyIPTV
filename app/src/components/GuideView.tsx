import { displayName } from "../lib/variants";
import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useLibrary } from "../store/library";
import { usePlayer } from "../store/player";
import { useActiveProfile } from "../store/settings";
import { useUi } from "../store/ui";
import { useNow, useVisibleChannels } from "../lib/hooks";
import { fmtDay, fmtTime, nowSec } from "../lib/util";
import { programmeAccess } from "../lib/parental";
import type { Channel, Programme } from "../types";
import { ChannelLogo } from "./ChannelLogo";
import { Modal } from "./Dialogs";
import { Icon } from "./Icon";
import { ReminderButton } from "./Reminders";
import { useRecordings } from "../store/recordings";
import { ReplayBadge } from "./Catchup";
import { t } from "../lib/t";

const PX_PER_MIN = 4;
const ROW_H = 64;
const CH_COL = 190;
const HOURS = 24;

export function GuideView() {
  const all = useVisibleChannels({ adult: "exclude" });
  const epgStats = useLibrary((s) => s.epgStats);
  const epgLoading = useLibrary((s) => s.epgLoading);
  const ensure = useLibrary((s) => s.ensureProgrammes);
  const programmes = useLibrary((s) => s.programmes);
  const setView = useUi((s) => s.setView);
  const now = useNow(30_000);
  const [dayOffset, setDayOffset] = useState(0);
  const [onlyWithGuide, setOnlyWithGuide] = useState(true);
  const [replayOnly, setReplayOnly] = useState(false);
  const [selected, setSelected] = useState<{ ch: Channel; p: Programme } | null>(null);
  const recordings = useRecordings((s) => s.list);
  const recorded = useMemo(() => new Set(recordings.filter((r) => r.status !== "cancelled" && r.status !== "failed").map((r) => `${r.channel.id}@${r.start}`)), [recordings]);
  const scrollRef = useRef<HTMLDivElement>(null);

  const dayStart = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return Math.floor(d.getTime() / 1000) + dayOffset * 86400;
  }, [dayOffset]);
  const dayEnd = dayStart + HOURS * 3600;

  // Sans guide, une chaîne n'apporte rien à la grille : masquée par défaut quand on la sait vide.
  const channels = useMemo(
    () => all.filter((c) => (!onlyWithGuide || !programmes[c.id] || programmes[c.id].length > 0) && (!replayOnly || !!c.catchup)),
    [all, programmes, onlyWithGuide, replayOnly],
  );

  const v = useVirtualizer({ count: channels.length, getScrollElement: () => scrollRef.current, estimateSize: () => ROW_H, overscan: 6 });
  const items = v.getVirtualItems();
  const first = items[0]?.index ?? 0;
  const last = items[items.length - 1]?.index ?? 0;

  useEffect(() => {
    const slice = channels.slice(first, last + 1);
    const t = setTimeout(() => ensure(slice, dayStart, dayEnd), 100);
    return () => clearTimeout(t);
  }, [first, last, channels, dayStart, dayEnd, ensure]);

  // Centre la vue sur l'heure actuelle à l'ouverture.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && dayOffset === 0) el.scrollLeft = Math.max(0, ((nowSec() - dayStart) / 60) * PX_PER_MIN - 200);
    else if (el) el.scrollLeft = 18 * 60 * PX_PER_MIN - 200; // autre jour : début de soirée
  }, [dayStart, dayOffset]);

  if (!epgStats && !epgLoading) {
    return (
      <div className="empty-state">
        <Icon name="guide" size={56} />
        <h2>{t("Aucun guide des programmes")}</h2>
        <p>{t("Ajoutez une URL de guide XMLTV à l'une de vos sources (les comptes Xtream fournissent le leur automatiquement).")}</p>
        <button className="btn btn-primary" onClick={() => setView("sources")}>
          {t("Gérer les sources")}
        </button>
      </div>
    );
  }

  const width = HOURS * 60 * PX_PER_MIN;
  const nowX = ((now - dayStart) / 60) * PX_PER_MIN;

  return (
    <div className="guide">
      <div className="toolbar">
        {(replayOnly ? [-7, -6, -5, -4, -3, -2, -1, 0] : [-3, -2, -1, 0, 1, 2]).map((o) => (
          <button key={o} className={`chip ${dayOffset === o ? "active" : ""}`} onClick={() => setDayOffset(o)}>
            {o === 0 ? t("Aujourd'hui") : o === -1 ? t("Hier") : o === 1 ? t("Demain") : fmtDay(nowSec() + o * 86400)}
          </button>
        ))}
        <div className="spacer" />
        <button className={`chip replay-chip ${replayOnly ? "active" : ""}`} onClick={() => setReplayOnly(!replayOnly)}>
          <Icon name="replay" size={14} /> {t("Avec replay")}
        </button>
        <label className="check">
          <input type="checkbox" checked={onlyWithGuide} onChange={(e) => setOnlyWithGuide(e.target.checked)} /> {t("Chaînes avec programmes")}
        </label>
        {epgLoading && <span className="dim">{t("Mise à jour du guide…")}</span>}
      </div>
      <div className="guide-scroll" ref={scrollRef}>
        <div style={{ width: width + CH_COL, height: v.getTotalSize() + 36, position: "relative" }}>
          <div className="guide-hours" style={{ width, left: CH_COL }}>
            {Array.from({ length: HOURS * 2 }, (_, i) => (
              <span key={i} style={{ left: i * 30 * PX_PER_MIN }}>
                {fmtTime(dayStart + i * 1800)}
              </span>
            ))}
          </div>
          {nowX > 0 && nowX < width && <div className="guide-now" style={{ left: CH_COL + nowX, height: v.getTotalSize() + 36 }} />}
          {items.map((row) => {
            const ch = channels[row.index];
            const progs = (programmes[ch.id] ?? []).filter((p) => p.stop > dayStart && p.start < dayEnd);
            return (
              <div key={row.key} className="guide-row" style={{ transform: `translateY(${row.start + 36}px)`, height: ROW_H }}>
                <button className="guide-channel" style={{ width: CH_COL }} onClick={() => usePlayer.getState().play(ch, { zapList: channels })} title={t("Regarder {name}", { name: ch.name })}>
                  <ChannelLogo channel={ch} size={36} />
                  <span>{displayName(ch)}</span>
                  <ReplayBadge channel={ch} compact />
                </button>
                <div className="guide-progs" style={{ left: CH_COL, width }}>
                  {progs.map((p) => {
                    const left = Math.max(0, ((p.start - dayStart) / 60) * PX_PER_MIN);
                    const right = Math.min(width, ((p.stop - dayStart) / 60) * PX_PER_MIN);
                    const state = p.stop <= now ? "past" : p.start <= now ? "now" : "future";
                    return (
                      <button
                        key={p.start}
                        className={`guide-prog ${state} ${state === "past" && ch.catchup && p.start >= now - (ch.catchup?.days ?? 0) * 86400 ? "replayable" : ""}`}
                        style={{ left, width: Math.max(2, right - left - 2) }}
                        onClick={() => setSelected({ ch, p })}
                        title={`${fmtTime(p.start)} ${p.title}`}
                      >
                        <strong>
                          {recorded.has(`${ch.id}@${p.start}`) && <span className="rec-dot" title={t("Enregistrement programmé")} />}
                          {p.title}
                        </strong>
                        <span>
                          {fmtTime(p.start)}
                          {state === "past" && ch.catchup ? ` · ${t("replay")}` : ""}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {selected && <ProgrammeDialog {...selected} onClose={() => setSelected(null)} />}
    </div>
  );
}

function ProgrammeDialog({ ch, p, onClose }: { ch: Channel; p: Programme; onClose(): void }) {
  const profile = useActiveProfile()!;
  const now = nowSec();
  const access = programmeAccess(profile, ch, p);
  const canReplay = p.stop <= now || p.start <= now ? !!ch.catchup : false;
  const days = ch.catchup?.days ?? 0;
  const inWindow = p.start >= now - days * 86400;
  return (
    <Modal title={p.title} onClose={onClose}>
      <div className="prog-dialog">
        {p.icon && <img className="prog-image" src={p.icon} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => (e.currentTarget.style.display = "none")} />}
        <div className="row">
          <ChannelLogo channel={ch} size={40} />
          <div>
            <strong>{displayName(ch)}</strong>
            <div className="dim">
              {fmtDay(p.start)} · {fmtTime(p.start)} – {fmtTime(p.stop)}
              {p.category ? ` · ${p.category}` : ""}
              {p.age ? ` · ${t("déconseillé aux moins de {age} ans", { age: p.age })}` : ""}
            </div>
          </div>
        </div>
        {p.subtitle && <p className="subtitle">{p.subtitle}</p>}
        {p.desc && <p>{p.desc}</p>}
        {!access.ok && access.reason === "blocked" && <p className="error-text">{access.message}</p>}
        <div className="actions">
          {p.start <= now && p.stop > now && (
            <button className="btn btn-primary" disabled={!access.ok} onClick={() => (usePlayer.getState().play(ch), onClose())}>
              <Icon name="play" /> {t("Regarder en direct")}
            </button>
          )}
          {canReplay && inWindow && (
            <button className="btn" disabled={!access.ok} onClick={() => (usePlayer.getState().playCatchup(ch, p), onClose())}>
              <Icon name="replay" /> {p.stop <= now ? t("Revoir") : t("Depuis le début")}
            </button>
          )}
          {p.stop > now && <RecordButton ch={ch} p={p} />}
          {p.start > now && <ReminderButton ch={ch} p={p} />}
          {p.stop <= now && !ch.catchup && <span className="dim">{t("Cette chaîne ne propose pas de replay.")}</span>}
        </div>
      </div>
    </Modal>
  );
}

function RecordButton({ ch, p }: { ch: Channel; p: Programme }) {
  const rec = useRecordings((s) => s.find(ch.id, p.start));
  if (rec) {
    return (
      <button className="btn" onClick={() => useRecordings.getState().cancel(rec.id, false)}>
        <span className="rec-dot" /> {rec.status === "recording" ? t("Arrêter l'enregistrement") : t("Annuler l'enregistrement")}
      </button>
    );
  }
  return (
    <button className="btn" onClick={() => useRecordings.getState().record(ch, p)}>
      <span className="rec-dot" /> {t("Enregistrer|record")}
    </button>
  );
}
