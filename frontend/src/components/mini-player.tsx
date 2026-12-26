import { useEffect, useState, type CSSProperties, type RefObject } from "react";

type Props = {
  transport: RefObject<HTMLDivElement | null>;
  name: string;
  version: string;
  playing: boolean;
  elapsed: string;
  duration: string;
  length: number;
  time: number;
  toggle: () => void;
  seek: (time: number) => void;
  returnToWaveform: () => void;
};

/** Mirror the active clip without creating a second media element or audio graph. */
export default function MiniPlayer({ transport, name, version, playing, elapsed, duration,
  length, time, toggle, seek, returnToWaveform }: Props) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const controls = transport.current;
    if (!controls) return;
    // Only show the compact controls after scrolling past the player. On a
    // short screen the main player can also start below the viewport.
    const observer = new IntersectionObserver(([entry]) => {
      const box = entry.boundingClientRect;
      setVisible(box.height > 0 && !entry.isIntersecting && box.bottom <= (entry.rootBounds?.top ?? 0));
    }, { rootMargin: "-76px 0px 100% 0px" });
    observer.observe(controls);
    return () => observer.disconnect();
  }, [transport]);

  if (!visible) return null;
  return (
    <section className="mini-player" aria-label="Mini player">
      <button type="button" className="play-button" aria-label={playing ? "Pause" : "Play"} onClick={toggle}>
        <span className={playing ? "pause-glyph" : "play-glyph"} aria-hidden="true" />
      </button>
      <div className="mini-info">
        <strong title={name}>{name}</strong>
        <span>{version} &middot; {elapsed} / {duration}</span>
      </div>
      <input type="range" min="0" max={length} step="any" value={time}
        style={{ "--progress": (time / length * 100) + "%" } as CSSProperties}
        aria-label="Mini player position" aria-valuetext={`${elapsed} of ${duration}`}
        onChange={(event) => seek(event.currentTarget.valueAsNumber)} />
      <button type="button" className="mini-return" aria-label="Back to waveform"
        title="Back to waveform" onClick={returnToWaveform}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m7 9 5-5 5 5M12 4v16M4 15v2m4-4v6m8-6v6m4-4v2" />
        </svg>
      </button>
    </section>
  );
}
