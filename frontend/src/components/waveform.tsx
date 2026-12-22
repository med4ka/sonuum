"use client";

import { useEffect, useRef } from "react";
import { formatTime, type Analysis, type FrameRange } from "../lib/audio";

type Props = {
  analysis: Analysis;
  position: number;
  range: FrameRange | null;
  seek: (seconds: number) => void;
};

export default function Waveform({ analysis, position, range, seek }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const startFrame = range?.start;
  const endFrame = range?.end;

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

      if (startFrame !== undefined && endFrame !== undefined) {
        const start = width * startFrame / analysis.frame_count;
        const end = width * endFrame / analysis.frame_count;
        context.fillStyle = color("--quiet");
        context.fillRect(0, 0, start, height);
        context.fillRect(end, 0, width - end, height);
      }

      context.strokeStyle = color("--grid");
      context.lineWidth = 1;
      context.beginPath();
      for (let tick = 1; tick < 8; tick += 1) {
        const x = Math.round(tick * width / 8) + 0.5;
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
    return () => observer.disconnect();
  }, [analysis, startFrame, endFrame]);

  return (
    <div className="timeline">
      <div className="lane-labels" aria-hidden="true">
        {analysis.channels === 2 ? <><span>L</span><span>R</span></> : <span>M</span>}
      </div>
      <div className="timeline-content">
        <div className="plot" onPointerUp={(event) => {
          if (event.button !== 0) return;
          const bounds = event.currentTarget.getBoundingClientRect();
          seek((event.clientX - bounds.left) / bounds.width * analysis.duration_seconds);
        }}>
          <canvas ref={canvas} aria-hidden="true" />
          <span className="playhead" style={{ left: `${Math.min(100, position / analysis.duration_seconds * 100)}%` }} aria-hidden="true" />
        </div>
        <div className="axis" aria-hidden="true">
          {[0, 1, 2, 3, 4].map((tick) => (
            <span key={tick}>{formatTime(tick * analysis.duration_seconds / 4)}</span>
          ))}
        </div>
      </div>
    </div>
  );
}
