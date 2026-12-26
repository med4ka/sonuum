import { lookaheadFrames } from "./pad-effects";
import type { Bar } from "./arrangement";
import { encodePcm } from "./audio";
import { sampleRate, stepCount, type Kit } from "./kit";
import { arrangementHasSound, createMix, hasSound, inMix, startPad, stepSeconds } from "./pad-audio";

export function exportBar(kit: Kit, signal: AbortSignal) {
  return exportMix(kit, signal);
}

/** Schedule from absolute step positions so fractional frame lengths never accumulate across bars. */
export async function exportMix(kit: Kit, signal: AbortSignal, bars?: Bar[]) {
  signal.throwIfAborted();
  if (!(bars ? arrangementHasSound(kit, bars) : hasSound(kit))) throw new Error("Enable a step on an audible pad before exporting.");
  const interval = stepSeconds(kit.pattern);
  const rows = bars ? bars.map((bar) => bar.rows) : [kit.pattern.lanes.map((lane) => lane.steps)];
  const length = Math.round(rows.length * stepCount * interval * sampleRate);
  // Offline time cannot be negative. Give the earliest detector a head start and omit this prefix from PCM.
  const offsets = kit.pads.map((pad) => pad ? lookaheadFrames(pad.effects, sampleRate) : 0);
  const prefix = Math.max(...offsets);
  const ctx = new OfflineAudioContext(2, length + prefix, sampleRate);
  const mix = createMix(ctx, kit);
  let audio: AudioBuffer;
  try {
    kit.pads.forEach((pad, index) => {
      if (!pad || !pad.volume || !inMix(kit.pattern, index)) return;
      let previous: AudioBufferSourceNode | undefined;
      rows.forEach((lanes, bar) => {
        lanes[index].forEach((enabled, step) => {
          if (!enabled) return;
          const at = (bar * stepCount + step) * interval + (prefix - offsets[index]) / sampleRate;
          previous?.stop(at);
          previous = startPad(ctx, pad, at, false, mix.inputs[index]);
        });
      });
    });
    audio = await ctx.startRendering();
  } finally {
    mix.disconnect();
  }
  signal.throwIfAborted();
  let peak = 0;
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const samples = audio.getChannelData(channel);
    for (let frame = prefix; frame < samples.length; frame++) peak = Math.max(peak, Math.abs(samples[frame]));
  }
  // Preserve the stereo balance and leave quieter mixes at their chosen level.
  const gain = peak > 32767 / 32768 ? (32767 / 32768) / peak : 1;
  const blob = await encodePcm(audio, gain, signal, prefix);
  signal.throwIfAborted();
  return { file: new File([blob], kit.title + (bars ? "-arrangement.wav" : "-mix.wav"), { type: "audio/wav" }), peak, gain };
}
