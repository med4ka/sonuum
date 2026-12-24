import { encodePcm } from "./audio";

export const bands = [
  { name: "Bass", frequency: 130, type: "lowshelf" },
  { name: "Warmth", frequency: 320, type: "peaking" },
  { name: "Mids", frequency: 1000, type: "peaking" },
  { name: "Presence", frequency: 3500, type: "peaking" },
  { name: "Treble", frequency: 8500, type: "highshelf" },
] as const;

export type Curve = readonly number[];
export const curves: Record<string, Curve> = {
  Flat: [0, 0, 0, 0, 0],
  "Bass Boost": [6, 1, 0, 0, 0],
  Vocal: [-2, -1, 2, 3, 1],
  Warm: [2, 3, 0, -1, -2],
  Bright: [-1, -1, 0, 2, 4],
};

export function curveName(curve: Curve) {
  return Object.keys(curves).find((key) => curves[key].every((db, index) => db === curve[index])) ?? "Custom";
}

export type Space = { width: number; reverb: number };
export const dry: Space = { width: 100, reverb: 0 };

export function hasSpace(space: Space) {
  return space.width !== 100 || space.reverb !== 0;
}

/** Build the same signal path for live monitoring and fixed-length WAV renders. */
function connectEffects(context: BaseAudioContext, source: AudioNode, destination: AudioNode,
  channels: number, initial: Curve, space: Space, realtime: boolean) {
  const nodes: AudioNode[] = [];
  function track<T extends AudioNode>(node: T) {
    nodes.push(node);
    return node;
  }
  let tail = source;
  const filters = bands.map(({ type, frequency }) => {
    const filter = track(context.createBiquadFilter());
    filter.type = type;
    filter.frequency.value = frequency;
    filter.Q.value = 1;
    tail.connect(filter);
    tail = filter;
    return filter;
  });

  // Mix the mid channel unchanged and scale only the difference between L and R.
  const matrix: GainNode[] = [];
  if (channels === 2) {
    const split = track(context.createChannelSplitter(2));
    const merge = track(context.createChannelMerger(2));
    tail.connect(split);
    for (const input of [0, 1]) {
      for (const output of [0, 1]) {
        const gain = track(context.createGain());
        split.connect(gain, input);
        gain.connect(merge, 0, output);
        matrix.push(gain);
      }
    }
    tail = merge;
  }

  const direct = track(context.createGain());
  const wet = track(context.createGain());
  const output = track(context.createGain());
  tail.connect(direct).connect(output);
  wet.connect(output);
  output.connect(destination);

  // Short, unequal reflections lose high frequencies on each pass. Feedback stays
  // below unity, and the offline context cuts the decay at the selected end frame.
  const times = [0.0297, 0.0371, 0.0411, 0.0437];
  let roomConnected = false;
  function connectRoom() {
    for (const time of times) {
      const delay = track(context.createDelay(0.05));
      const damping = track(context.createBiquadFilter());
      const feedback = track(context.createGain());
      delay.delayTime.value = time;
      damping.type = "lowpass";
      damping.frequency.value = Math.min(5200, context.sampleRate * 0.42);
      damping.Q.value = -3;
      feedback.gain.value = 0.55;
      tail.connect(delay).connect(damping);
      damping.connect(feedback).connect(delay);
      damping.connect(wet);
    }
    roomConnected = true;
  }

  function update(curve: Curve, mix: Space, peak: number | null, smooth = true) {
    function set(parameter: AudioParam, value: number) {
      if (smooth) parameter.setTargetAtTime(value, context.currentTime, 0.015);
      else parameter.value = value;
    }
    filters.forEach((filter, i) => set(filter.gain, curve[i]));
    const width = mix.width / 100;
    matrix.forEach((node, i) => set(node.gain, (1 + (i === 0 || i === 3 ? width : -width)) / 2));
    const amount = mix.reverb / 100;
    if (amount && !roomConnected) connectRoom();
    set(direct.gain, 1 - amount);
    set(wet.gain, amount / times.length);
    // Allow for boosts during playback. Offline rendering measures the actual peak.
    const boost = Math.max(0, ...curve) + 20 * Math.log10(Math.max(1, width) * (1 + amount * 1.25));
    set(output.gain, realtime ? 10 ** (-Math.max(0, boost + (peak ?? 0)) / 20) : 1);
  }
  update(initial, space, null, false);
  return {
    update,
    disconnect() {
      source.disconnect();
      nodes.forEach((node) => node.disconnect());
    },
  };
}

/** Reuse the media source across pauses, discarding delay buffers on pause or seek. */
export function monitor(context: AudioContext, audio: HTMLAudioElement, channels: number) {
  const source = context.createMediaElementSource(audio);
  const analyser = context.createAnalyser();
  analyser.fftSize = 4096;
  analyser.smoothingTimeConstant = 0.72;
  analyser.minDecibels = -85;
  analyser.maxDecibels = -10;
  analyser.connect(context.destination);
  let chain: ReturnType<typeof connectEffects> | undefined;
  function stop() {
    chain?.disconnect();
    chain = undefined;
  }
  return {
    analyser,
    update(curve: Curve, space: Space, peak: number | null) {
      if (!chain) chain = connectEffects(context, source, analyser, channels, curve, space, true);
      chain.update(curve, space, peak);
    },
    stop,
    disconnect() {
      stop();
      analyser.disconnect();
    },
  };
}

/** Apply effects to Rust's trimmed PCM, then match its peak across all channels. */
export async function renderEffects(
  rendered: { audio: Blob; peak: number | null; limited: boolean },
  curve: Curve,
  space: Space,
  rate: number,
  channels: number,
  frames: number,
  signal: AbortSignal,
) {
  if (rendered.peak === null || (!curve.some(Boolean) && !hasSpace(space))) return rendered;
  const context = new OfflineAudioContext(channels, frames, rate);
  const source = context.createBufferSource();
  source.buffer = await context.decodeAudioData(await rendered.audio.arrayBuffer());
  signal.throwIfAborted();
  connectEffects(context, source, context.destination, channels, curve, space, false);
  source.start();
  const filtered = await context.startRendering();
  signal.throwIfAborted();

  let peak = 0;
  for (let channel = 0; channel < channels; channel++) {
    const samples = filtered.getChannelData(channel);
    for (let i = 0; i < frames; i++) peak = Math.max(peak, Math.abs(samples[i]));
  }
  const target = 10 ** (rendered.peak / 20);
  const gain = peak > 0 ? target / peak : 1;
  const audio = await encodePcm(filtered, gain, signal);
  return { ...rendered, audio, peak: peak > 0 ? rendered.peak : null };
}
