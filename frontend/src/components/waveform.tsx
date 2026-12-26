"use client";

import TrimHandle from "./trim-handle";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { formatTime, type Analysis, type FrameRange } from "../lib/audio";

type Props = {
  analysis: Analysis;
  position: number;
  audio: RefObject<HTMLAudioElement | null>;
  playing: boolean;
  offset: number;
  range: FrameRange | null;
  select: (range: FrameRange) => void;
  disabled: boolean;
  seek: (seconds: number) => void;
};

export default function Waveform({ analysis, position, audio, playing, offset, range, seek, select, disabled }: Props) {
  const plot = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [hover, setHover] = useState<number | null>(null);
  const previousZoom = useRef(1);
  const fraction = position / analysis.duration_seconds;

  // The audio clock drives the mask and playhead between timeupdate events.
  // Keep frame updates outside React and reuse the existing waveform bitmap.
  useEffect(() => {
    const surface = plot.current;
    const player = audio.current;
    if (!surface || !player || !playing) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let visible = false;
    function paint() {
      if (!player || !surface || !visible || reduced.matches || player.paused) return;
      const progress = (offset + player.currentTime) / analysis.duration_seconds;
      surface.style.setProperty("--played", Math.min(100, progress * 100) + "%");
      frame = requestAnimationFrame(paint);
    }
    function refresh() {
      cancelAnimationFrame(frame);
      paint();
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      refresh();
    });
    observer.observe(surface);
    reduced.addEventListener("change", refresh);
    return () => {
      cancelAnimationFrame(frame);
      reduced.removeEventListener("change", refresh);
      observer.disconnect();
    };
  }, [analysis.duration_seconds, audio, offset, playing]);

  useLayoutEffect(() => {
    const view = viewport.current;
    if (!view || !view.clientWidth) return;
    const x = fraction * view.scrollWidth;
    if (previousZoom.current !== zoom || x < view.scrollLeft || x > view.scrollLeft + view.clientWidth) {
      view.scrollLeft = x - view.clientWidth / 2;
    }
    previousZoom.current = zoom;
  }, [fraction, zoom]);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;

    function draw() {
      if (!element || !context) return;
      const { width, height } = element.getBoundingClientRect();
      if (!width || !height) return;
      const density = Math.min(window.devicePixelRatio || 1, 2);
      element.width = Math.round(width * density);
      element.height = Math.round(height * density);
      context.setTransform(density, 0, 0, density, 0, 0);
      const palette = getComputedStyle(element);
      const color = (name: string) => palette.getPropertyValue(name).trim();

      context.strokeStyle = color("--grid");
      context.lineWidth = 1;
      context.beginPath();
      for (let tick = 1; tick < 8 * zoom; tick += 1) {
        const x = Math.round(tick * width / (8 * zoom)) + 0.5;
        context.moveTo(x, 0);
        context.lineTo(x, height);
      }
      context.stroke();

      const laneHeight = height / analysis.channels;
      for (const [channel, pairs] of analysis.waveform.entries()) {
        const center = (channel + 0.5) * laneHeight;
        context.strokeStyle = color("--grid");
        context.beginPath();
        context.moveTo(0, center);
        context.lineTo(width, center);
        context.stroke();

        // Group neighboring server buckets at narrow widths to preserve peaks.
        const columns = Math.max(1, Math.min(pairs.length, Math.floor(width / 3)));
        const columnWidth = width / columns;
        const amplitude = laneHeight * 0.43;
        context.fillStyle = color("--accent");
        for (let column = 0; column < columns; column += 1) {
          const first = Math.floor(column * pairs.length / columns);
          const last = Math.floor((column + 1) * pairs.length / columns);
          let low = 32767;
          let high = -32768;
          for (let index = first; index < last; index += 1) {
            low = Math.min(low, pairs[index][0]);
            high = Math.max(high, pairs[index][1]);
          }
          const top = center - amplitude * high / 32768;
          const bottom = center - amplitude * low / 32768;
          context.fillRect((column + 0.2) * columnWidth, top, Math.max(1, columnWidth * 0.5), Math.max(1, bottom - top));
        }
      }
    }

    const observer = new ResizeObserver(draw);
    observer.observe(element);
    draw();
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      observer.disconnect();
      theme.disconnect();
    };
  }, [analysis, zoom]);

  const ticks = 4 * zoom;
  const { duration_seconds: duration, sample_rate: rate, frame_count: frames } = analysis;
  function pointerFraction(element: HTMLCanvasElement, x: number) {
    const bounds = element.getBoundingClientRect();
    return Math.min(1, Math.max(0, (x - bounds.left) / bounds.width));
  }

  return (
    <>
      <div className="wave-tools">
        <span>Drag the handles to trim</span>
        <div className="zoom-tools" role="group" aria-label="Waveform zoom">
          <button type="button" aria-label="Zoom out" disabled={zoom === 1} onClick={() => setZoom(zoom / 2)}>&minus;</button>
          <span>{zoom}&times;</span>
          <button type="button" aria-label="Zoom in" disabled={zoom === 4} onClick={() => setZoom(zoom * 2)}>+</button>
        </div>
      </div>
      <div className="timeline">
        <div className="lane-labels" aria-hidden="true">
          {analysis.channels === 2 ? <><span>L</span><span>R</span></> : <span>M</span>}
        </div>
        <div ref={viewport} className="timeline-content" onScroll={() => setHover(null)}>
          <div style={{ width: `${100 * zoom}%` }}>
            <div className="plot" ref={plot} style={{
              "--played": fraction * 100 + "%",
              "--clip-start": offset / duration * 100 + "%",
            } as React.CSSProperties}>
              <canvas ref={canvas} aria-hidden="true"
                onClick={(event) => seek(pointerFraction(event.currentTarget, event.clientX) * duration)}
                onPointerMove={(event) => {
                  if (event.pointerType === "mouse") setHover(pointerFraction(event.currentTarget, event.clientX));
                }}
                onPointerLeave={() => setHover(null)}
              />
              {range && (
                <>
                  <div className="trim-mask" style={{ width: `${range.start / frames * 100}%` }} />
                  <div className="trim-mask" style={{ right: 0, width: `${(1 - range.end / frames) * 100}%` }} />
                  {(["start", "end"] as const).map((edge) => (
                    <TrimHandle key={edge} edge={edge} range={range} frames={frames} rate={rate} disabled={disabled} select={select} />
                  ))}
                </>
              )}
              <span className="playhead" aria-hidden="true" />
              {hover !== null && <span className="time-tip" aria-hidden="true"
                style={{ left: `clamp(0px, ${hover * 100}% - 38px, 100% - 76px)` }}>
                {(hover * duration).toFixed(3)} s
              </span>}
            </div>
            <div className="axis" aria-hidden="true">
              {Array.from({ length: ticks + 1 }, (_, i) => {
                const seconds = i * duration / ticks;
                return <span key={i}>{duration < ticks ? seconds.toFixed(duration < 1 ? 3 : 2) : formatTime(seconds)}</span>;
              })}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
