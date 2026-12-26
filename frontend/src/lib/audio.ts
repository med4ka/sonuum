export type FrameRange = { start: number; end: number };
type PeakPair = [min: number, max: number];

export type Analysis = {
  id: string;
  channels: number;
  sample_rate: number;
  frame_count: number;
  duration_seconds: number;
  sample_peak_dbfs: number | null;
  near_full_scale_samples: number;
  suggested_frames: FrameRange | null;
  waveform: PeakPair[][];
};

export const maxWavBytes = 128 * 1024 * 1024;

export class UnsupportedWav extends Error {}

export async function uploadWav(file: File, signal: AbortSignal): Promise<Analysis> {
  const result = await fetch("/api/analyses", {
    method: "POST",
    headers: { "Content-Type": "audio/wav" },
    body: file,
    signal,
  });
  if (!result.ok) {
    const payload: { error?: { message?: string; code?: string } } = await result.json().catch(() => ({}));
    if (payload.error?.code === "unsupported_wav") throw new UnsupportedWav(payload.error.message);
    throw new Error(payload.error?.message ?? "Sonuum could not analyze this recording.");
  }
  return result.json() as Promise<Analysis>;
}

export async function releaseAnalysis(id: string): Promise<void> {
  const result = await fetch(`/api/analyses/${encodeURIComponent(id)}`, {
    method: "DELETE",
    keepalive: true,
  });
  if (!result.ok) throw new Error("Sonuum could not release the recording.");
}

export function formatTime(seconds: number): string {
  const wholeSeconds = Math.floor(Math.max(0, seconds));
  const minutes = Math.floor(wholeSeconds / 60);
  return `${minutes}:${String(wholeSeconds % 60).padStart(2, "0")}`;
}

/** Allocate a canonical RIFF header and interleaved 16-bit PCM payload. */
function pcmWav(frames: number, channels: number, sampleRate: number) {
  const pcmBytes = frames * channels * 2;
  const wav = new ArrayBuffer(44 + pcmBytes);
  const view = new DataView(wav);
  const tag = (offset: number, text: string) => {
    for (let n = 0; n < text.length; n += 1) view.setUint8(offset + n, text.charCodeAt(n));
  };

  tag(0, "RIFF");
  view.setUint32(4, pcmBytes + 36, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, pcmBytes, true);

  return view;
}

/** Interleave one or two decoded channels without blocking the UI for long clips. */
export async function encodePcm(decoded: AudioBuffer, gain = 1, signal?: AbortSignal, leadingFrames = 0) {
  const { numberOfChannels: channels, sampleRate: rate } = decoded;
  const length = decoded.length - leadingFrames;
  const view = pcmWav(length, channels, rate);
  const samples = Array.from({ length: channels }, (_, index) => decoded.getChannelData(index).subarray(leadingFrames));
  let offset = 44;
  let lastYield = performance.now();
  for (let frame = 0; frame < length; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      const value = Math.round(samples[channel][frame] * gain * 32768);
      view.setInt16(offset, Math.max(-32768, Math.min(32767, value)), true);
      offset += 2;
    }
    // Give the browser a chance to paint while encoding long recordings.
    if (frame % 65536 === 0 && performance.now() - lastYield > 12) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      signal?.throwIfAborted();
      lastYield = performance.now();
    }
  }
  return new Blob([view.buffer], { type: "audio/wav" });
}

export function createDemo(): File {
  const sampleRate = 48_000;
  const frames = sampleRate * 16;
  const view = pcmWav(frames, 2, sampleRate);

  // Shaped tone phrases and quiet edges exercise the real analyzer without
  // requiring a recording, network connection, or precomputed measurements.
  const spans = [[0.8, 3.5], [4.0, 6.8], [7.2, 9.1], [9.5, 12.4], [12.8, 15.25]];
  const tau = Math.PI * 2;
  let phase = 0;
  // A new buffer already contains silence. Only synthesize the active phrases.
  for (const [start, end] of spans) {
    const last = Math.round(end * sampleRate);
    for (let frame = Math.round(start * sampleRate); frame < last; frame += 1) {
      const t = frame / sampleRate;
      const position = t - start;
      const edge = Math.min(1, position * 15, (end - t) * 14);
      const syllables = 0.32 + 0.68 * (0.5 + 0.5 * Math.sin(tau * 2.6 * position)) ** 2;
      const phrase = 0.74 + 0.26 * Math.sin(tau * 0.46 * t + 0.35);
      phase += tau * (122 + 24 * Math.sin(tau * 0.7 * t)) / sampleRate;
      const sample = oscillate(phase) * edge * syllables * phrase * 16_000;
      view.setInt16(44 + frame * 4, Math.round(sample), true);
      view.setInt16(46 + frame * 4, Math.round(sample * 0.77), true);
    }
  }
  return new File([view.buffer], "Sonuum demo.wav", { type: "audio/wav" });
}

function oscillate(phase: number): number {
  return 0.73 * Math.sin(phase) + 0.19 * Math.sin(phase * 2) + 0.08 * Math.sin(phase * 3);
}
