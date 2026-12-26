import { createRack, lookaheadFrames } from "./pad-effects";
import type { Bar } from "./arrangement";
import { sampleRate, stepCount, type Kit, type Pad, type Pattern } from "./kit";

const reversed = new WeakMap<Pad, AudioBuffer>();

/** Cache the reversed selection for repeated triggers of the same immutable pad. */
function reverseSelection(pad: Pad) {
  const cached = reversed.get(pad);
  if (cached) return cached;
  const channels = pad.buffer.numberOfChannels;
  const output = new AudioBuffer({ length: pad.end - pad.start, numberOfChannels: channels, sampleRate });
  for (let i = 0; i < channels; i++) {
    pad.buffer.copyFromChannel(output.getChannelData(i), i, pad.start);
    output.getChannelData(i).reverse();
  }
  reversed.set(pad, output);
  return output;
}

export function startPad(ctx: BaseAudioContext, pad: Pad, when: number, loop: boolean, output: AudioNode) {
  const source = ctx.createBufferSource();
  source.buffer = pad.reverse ? reverseSelection(pad) : pad.buffer;
  source.loop = loop;
  const start = pad.reverse ? 0 : pad.start / sampleRate;
  const duration = (pad.end - pad.start) / sampleRate;
  source.loopStart = start;
  source.loopEnd = start + duration;
  source.connect(output);
  source.playbackRate.value = 2 ** (pad.pitch / 12);
  if (loop) source.start(when, start);
  else source.start(when, start, duration);
  return source;
}

/** Solo filters the whole mix. Mute takes precedence on a soloed row. */
export function inMix(pattern: Pattern, index: number) {
  const lane = pattern.lanes[index];
  return !lane.muted && (lane.solo || !pattern.lanes.some((other) => other.solo));
}

export function hasSound(kit: Kit) {
  return kit.pattern.master > 0 && kit.pads.some((pad, i) =>
    pad && pad.volume > 0 && inMix(kit.pattern, i) && kit.pattern.lanes[i].steps.some(Boolean));
}

export function arrangementHasSound(kit: Kit, bars: Bar[]) {
  return kit.pattern.master > 0 && kit.pads.some((pad, i) =>
    pad && pad.volume > 0 && inMix(kit.pattern, i) && bars.some((bar) => bar.rows[i].some(Boolean)));
}

export function stepSeconds(pattern: Pattern) {
  return 15 / pattern.bpm;
}

/** Both the real-time clock and the offline renderer use the same stereo routing. */
export function createMix(ctx: BaseAudioContext, kit: Kit) {
  const { pattern } = kit;
  const master = ctx.createGain();
  master.gain.value = pattern.master / 100;
  master.connect(ctx.destination);
  const channels = pattern.lanes.map((lane) => {
    const channel = ctx.createStereoPanner();
    channel.pan.value = lane.pan / 100;
    channel.connect(master);
    return channel;
  });
  const racks = kit.pads.map((pad, i) => pad && createRack(ctx, channels[i], pad.buffer.numberOfChannels, pad.effects, pad.volume));
  return {
    inputs: channels.map((channel, i) => racks[i]?.input ?? channel),
    update(nextKit: Kit) {
      const next = nextKit.pattern;
      nextKit.pads.forEach((pad, i) => {
        if (!pad) return;
        const muted = !inMix(next, i) || !next.lanes[i].steps.some(Boolean);
        const wasAudible = inMix(kit.pattern, i) && kit.pattern.lanes[i].steps.some(Boolean);
        const flush = muted && wasAudible;
        if (flush || pad !== kit.pads[i]) racks[i]?.update(pad.effects, pad.volume, flush);
      });
      kit = nextKit;
      master.gain.setTargetAtTime(next.master / 100, ctx.currentTime, .005);
      channels.forEach((channel, i) => channel.pan.setTargetAtTime(next.lanes[i].pan / 100, ctx.currentTime, .005));
    },
    disconnect() {
      racks.forEach((rack) => rack?.disconnect());
      channels.forEach((channel) => channel.disconnect());
      master.disconnect();
    },
  };
}

/** Use the Web Audio clock for playback. The timer only fills the next scheduling window. */
export function runPattern(ctx: AudioContext, kit: Kit, display: (step: number) => void, fail: () => void,
  timeline?: { bars: Bar[]; finish: () => void }) {
  let pattern = kit.pattern;
  const mix = createMix(ctx, kit);
  let step = 0;
  let next = ctx.currentTime + .04;
  const limit = timeline ? timeline.bars.length * stepCount : Infinity;
  const end = next + limit * stepSeconds(pattern);
  const pending: { step: number; at: number }[] = [];
  const active = kit.pads.map(() => new Set<AudioBufferSourceNode>());

  function silence(index: number) {
    for (const source of active[index]) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    active[index].clear();
  }

  function schedule(index: number, pad: Pad, time: number) {
    // Feed the detector early so the audible attack lands on the same beat as a dry pad.
    const when = time - lookaheadFrames(pad.effects, ctx.sampleRate) / ctx.sampleRate;
    for (const voice of active[index]) voice.stop(when);
    const voice = startPad(ctx, pad, when, false, mix.inputs[index]);
    if (timeline) voice.stop(end);
    active[index].add(voice);
    voice.onended = () => {
      active[index].delete(voice);
      voice.disconnect();
    };
  }

  function tick() {
    const now = ctx.currentTime;
    if (timeline && now >= end) {
      timeline.finish();
      return;
    }
    const interval = stepSeconds(pattern);
    // Skip missed steps after a main-thread stall instead of playing a burst of late hits.
    if (next < now) {
      const skipped = Math.ceil((now - next) / interval);
      next += skipped * interval;
      step += skipped;
    }
    while (step < limit && next < now + .06) {
      const rows = timeline?.bars[Math.floor(step / stepCount)].rows;
      kit.pads.forEach((pad, index) => {
        const lane = pattern.lanes[index];
        if (pad && (rows ? rows[index] : lane.steps)[step % stepCount] && inMix(pattern, index)) schedule(index, pad, next);
      });
      pending.push({ step: timeline ? step : step % stepCount, at: next });
      next += interval;
      step++;
    }
    while (pending.length && pending[0].at <= now) display(pending.shift()!.step);
  }

  // Schedule the first beat synchronously so a delayed first timer cannot skip it.
  try {
    tick();
  } catch (error) {
    active.forEach((_, index) => silence(index));
    mix.disconnect();
    throw error;
  }
  const timer = window.setInterval(() => {
    try { tick(); } catch { fail(); }
  }, 20);
  return {
    update(nextKit: Kit) {
      kit = nextKit;
      pattern = kit.pattern;
      mix.update(nextKit);
      pattern.lanes.forEach((lane, index) => {
        const pad = kit.pads[index];
        if (!pad || !inMix(pattern, index) || !lane.steps.some(Boolean)) silence(index);
      });
    },
    stop() {
      window.clearInterval(timer);
      mix.disconnect();
      active.forEach((_, index) => silence(index));
    },
  };
}
