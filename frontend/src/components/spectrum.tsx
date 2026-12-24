import { useEffect, useEffectEvent, useRef } from "react";

type Props = {
  playing: boolean;
  rate: number;
  read: () => AnalyserNode | undefined;
};

/** Display peak energy per logarithmic frequency band, up to the Nyquist limit. */
export default function Spectrum({ playing, rate, read }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const analyser = useEffectEvent(read);
  const upper = Math.min(20000, rate / 2);
  const lower = 40;
  const ticks = [lower, 200, 1000, 5000].filter((hz) => hz < upper / 2);
  ticks.push(upper);

  useEffect(() => {
    const element = canvas.current;
    const plot = element?.getContext("2d");
    const node = analyser();
    if (!element || !plot || !node || !playing) return;
    const bins = new Uint8Array(node.frequencyBinCount);
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let last = -Infinity;
    let visible = false;

    function draw(time: number) {
      if (!visible || document.hidden || !element || !plot || !node) return;
      frame = requestAnimationFrame(draw);
      if (time - last < (motion.matches ? 250 : 32)) return;
      last = time;
      const width = element.clientWidth;
      const height = element.clientHeight;
      const scale = Math.min(window.devicePixelRatio, 2);
      if (!width || !height) return;
      if (element.width !== Math.round(width * scale) || element.height !== Math.round(height * scale)) {
        element.width = Math.round(width * scale);
        element.height = Math.round(height * scale);
        plot.setTransform(scale, 0, 0, scale, 0, 0);
      }
      plot.clearRect(0, 0, width, height);
      plot.fillStyle = getComputedStyle(element).color;
      node.getByteFrequencyData(bins);
      const count = Math.min(96, Math.floor(width / 6));
      const step = width / count;
      const bin = (index: number) => Math.floor(lower * (upper / lower) ** (index / count) * node.fftSize / rate);
      for (let i = 0; i < count; i++) {
        const first = bin(i);
        const end = Math.min(bins.length, Math.max(first + 1, bin(i + 1)));
        let level = 0;
        for (let j = first; j < end; j++) level = Math.max(level, bins[j]);
        if (!level) continue;
        const h = height * level / 255;
        plot.fillRect(i * step + 1, height - h, step - 2, h);
      }
    }

    function schedule() {
      cancelAnimationFrame(frame);
      if (visible && !document.hidden) frame = requestAnimationFrame(draw);
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      schedule();
    });
    observer.observe(element);
    document.addEventListener("visibilitychange", schedule);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", schedule);
      cancelAnimationFrame(frame);
      plot.clearRect(0, 0, element.width, element.height);
    };
  }, [playing, rate, upper]);

  return (
    <div className="spectrum">
      <div className="spectrum-plot">
        <canvas ref={canvas} role="img" aria-label="Playback spectrum from low to high frequencies" />
        {!playing && <span>Play with sound to see the spectrum</span>}
      </div>
      <div className="spectrum-scale" aria-hidden="true">
        {ticks.map((hz) => (
          <span key={hz} style={{ left: (100 * Math.log(hz / lower) / Math.log(upper / lower)) + "%" }}>
            {hz >= 1000 ? Number((hz / 1000).toFixed(1)) + "k" : hz}{hz === upper ? " Hz" : ""}
          </span>
        ))}
      </div>
    </div>
  );
}
