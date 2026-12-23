import { useRef, type CSSProperties } from "react";
import type { FrameRange } from "../lib/audio";

type Props = {
  edge: keyof FrameRange;
  range: FrameRange;
  frames: number;
  rate: number;
  disabled: boolean;
  select: (range: FrameRange) => void;
};

export default function TrimHandle({ edge, range, frames, rate, disabled, select }: Props) {
  const drag = useRef<{ id: number; x: number; frame: number; width: number } | null>(null);
  const start = edge === "start";
  const value = range[edge];
  const min = start ? 0 : range.start + 1;
  const max = start ? range.end - 1 : frames;
  const seconds = (value / rate).toFixed(3);

  function change(frame: number) {
    const next = Math.max(min, Math.min(max, frame));
    if (!disabled && next !== value) select({ ...range, [edge]: next });
  }

  return (
    <div className={`trim-edge ${edge}`} style={{ "--edge": `${value / frames * 100}%` } as CSSProperties}>
      <div role="slider" tabIndex={disabled ? -1 : 0} className="trim-grip"
        aria-label={start ? "Start handle" : "End handle"}
        aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
        aria-valuetext={`${seconds} seconds, frame ${value}`} aria-disabled={disabled}
        onPointerDown={(event) => {
          if (disabled || !event.isPrimary || event.button !== 0) return;
          const plot = event.currentTarget.closest(".plot");
          if (!plot) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          // Measure displacement from the grab point to avoid snapping on touch.
          drag.current = { id: event.pointerId, x: event.clientX, frame: value, width: plot.getBoundingClientRect().width };
        }}
        onPointerMove={(event) => {
          const origin = drag.current;
          if (origin?.id !== event.pointerId) return;
          change(origin.frame + Math.round((event.clientX - origin.x) * frames / origin.width));
        }}
        onLostPointerCapture={() => { drag.current = null; }}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 1 : Math.max(1, Math.round(rate / 100));
          switch (event.key) {
            case "ArrowLeft": case "ArrowDown": change(value - step); break;
            case "ArrowRight": case "ArrowUp": change(value + step); break;
            case "Home": change(min); break;
            case "End": change(max); break;
            default: return;
          }
          event.preventDefault();
          const grip = event.currentTarget;
          requestAnimationFrame(() => grip.scrollIntoView({ block: "nearest", inline: "nearest" }));
        }}
      />
      <span aria-hidden="true">{seconds} s</span>
    </div>
  );
}
