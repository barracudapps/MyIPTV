import { useEffect, useRef, useState } from "react";
import { getBackend } from "../platform";
import { attachSecondary, loadEngines } from "../lib/engines";
import { usePreview } from "../lib/preview";
import { streamsOf } from "../lib/variants";
import type { Channel } from "../types";

/** Fenêtre d'aperçu posée sur l'élément survolé (une seule à la fois). */
export function PreviewLayer() {
  const { target, rect, key } = usePreview();
  if (!target || !rect) return null;
  // Tuile assez grande : l'aperçu la recouvre ; sinon (ligne de liste) une vignette 16:9 à côté.
  const big = rect.width >= 160 && rect.height >= 90;
  const width = big ? rect.width : 256;
  const height = big ? rect.height : 144;
  const left = big ? rect.left : Math.min(rect.right + 8, innerWidth - width - 8);
  const top = big ? rect.top : Math.max(8, Math.min(rect.top, innerHeight - height - 8));
  return (
    <div className="preview-layer" style={{ left, top, width, height }} aria-hidden="true" key={key ?? ""}>
      {target.kind === "channel" ? (
        <ChannelPreview channel={target.channel} />
      ) : (
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(target.youtubeKey)}?autoplay=1&mute=1&controls=0&rel=0&modestbranding=1&playsinline=1`}
          title=""
          allow="autoplay; encrypted-media"
          tabIndex={-1}
        />
      )}
    </div>
  );
}

function ChannelPreview({ channel }: { channel: Channel }) {
  const video = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    let destroy: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      const s = streamsOf(channel)[0];
      const info = await (await getBackend()).openStream({ url: s.url, userAgent: s.userAgent, referrer: s.referrer });
      await loadEngines(info);
      if (cancelled) return;
      destroy = attachSecondary(v, info, () => undefined, "");
      v.muted = true;
      v.play().catch(() => undefined);
    })().catch(() => undefined);
    return () => {
      cancelled = true;
      destroy?.();
    };
  }, [channel]);
  return <video ref={video} muted playsInline className={ready ? "ready" : ""} onPlaying={() => setReady(true)} />;
}
