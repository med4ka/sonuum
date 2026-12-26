import { useId, useLayoutEffect, useRef, useState } from "react";

type Props = { value: number; change: (next: number) => void };
const presets = [0.75, 1, 1.25, 1.5, 2];

export default function PlaybackSpeed({ value, change }: Props) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const fraction = (value - 0.5) / 1.5;

  useLayoutEffect(() => {
    const button = trigger.current;
    const popover = panel.current;
    if (!open || !button || !popover) return;

    // The top layer escapes the editor's stacking context. Keep the ruler inside
    // the viewport when the toolbar wraps or the available space changes.
    function place() {
      if (!button || !popover) return;
      const box = button.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = popover;
      if (box.bottom < 0 || box.top > window.innerHeight) {
        popover.hidePopover();
        return;
      }
      const beside = box.right + 12 + width <= window.innerWidth - 12;
      const below = box.bottom + 8;
      const top = beside ? box.bottom - height
        : below + height + 6 <= window.innerHeight ? below : box.top - height - 8;
      const left = beside ? box.right + 12 : box.right - width;
      popover.style.left = Math.max(12, Math.min(left, window.innerWidth - width - 12)) + "px";
      popover.style.top = Math.max(12, Math.min(top, window.innerHeight - height - 6)) + "px";
    }
    place();
    popover.querySelector("input")?.focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(popover);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  return (
    <>
      <button type="button" ref={trigger} className="speed-button" popoverTarget={id}
        title="Playback speed" aria-label={`Playback speed, ${value} times`} aria-expanded={open}
        aria-haspopup="dialog" data-adjusted={value !== 1}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M4 19a10 10 0 1 1 16 0M4.5 13h1M18.5 13h1M12 5v1M6.5 7.5l.8.8m9.4 0 .8-.8" />
          <path d="M12 14V9" transform={`rotate(${fraction * 160 - 80} 12 14)`} />
          <circle cx="12" cy="14" r="1.2" fill="currentColor" />
        </svg>
        {value}&times;
      </button>
      <div id={id} ref={panel} role="dialog" aria-label="Playback speed" popover="auto"
        className="speed-panel" data-ready={open}
        onToggle={(event) => setOpen(event.currentTarget.matches(":popover-open"))}
        onBlur={(event) => {
          if (event.relatedTarget && event.relatedTarget !== trigger.current
            && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.hidePopover();
        }}>
        <div className="speed-title">
          <label htmlFor={id + "-range"}>Playback speed</label>
          <strong>{value}&times;</strong>
        </div>
        <div className="speed-ruler">
          <div aria-hidden="true">
            {Array.from({ length: 31 }, (_, i) => (
              <i key={i} className={i % 5 === 0 ? "major" : undefined} data-filled={i <= Math.round(fraction * 30)} />
            ))}
          </div>
          <input type="range" id={id + "-range"} min="0.5" max="2" step="0.05" value={value}
            aria-valuetext={value + " times"} aria-describedby={id + "-hint"}
            onChange={(event) => change(event.currentTarget.valueAsNumber)} />
        </div>
        <div className="speed-presets">
          {presets.map((rate) => (
            <button type="button" key={rate} aria-pressed={value === rate} onClick={() => change(rate)}>
              {rate}&times;
            </button>
          ))}
        </div>
        <p id={id + "-hint"}>Export keeps the original speed.</p>
      </div>
    </>
  );
}
