export type PadEffects = {
  bypass: boolean;
  filter: boolean;
  mode: "lowpass" | "highpass";
  cutoff: number;
  compressor: boolean;
  threshold: number;
  ratio: number;
  delay: boolean;
  time: number;
  mix: number;
  repeats: number;
};

export const dryEffects: Readonly<PadEffects> = {
  bypass: false, filter: false, mode: "lowpass", cutoff: 4000,
  compressor: false, threshold: -18, ratio: 4,
  delay: false, time: 250, mix: 30, repeats: 2,
};

/** The native compressor delays its output by six milliseconds for peak detection. */
export function lookaheadFrames(fx: PadEffects, rate: number) {
  return fx.compressor && !fx.bypass ? Math.floor(rate * .006) : 0;
}

export function effectCount(fx: PadEffects) {
  return Number(fx.filter) + Number(fx.compressor) + Number(fx.delay);
}

function integer(value: number, min: number, max: number) {
  return Number.isInteger(value) && value >= min && value <= max;
}

/** Rebuild the supported settings only. Older kits have no effects field. */
export function readEffects(value: unknown): PadEffects {
  if (value === undefined) return { ...dryEffects };
  const invalid = "Invalid pad effects.";
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(invalid);
  const { bypass, filter, mode, cutoff, compressor, threshold, ratio, delay, time, mix, repeats } = value as PadEffects;
  if ([bypass, filter, compressor, delay].some((flag) => typeof flag !== "boolean") ||
    (mode !== "lowpass" && mode !== "highpass") || !integer(cutoff, 40, 18000) ||
    !integer(threshold, -48, 0) || !integer(ratio, 1, 12) ||
    !integer(time, 40, 750) || !integer(mix, 0, 60) || !integer(repeats, 1, 3)) {
    throw new Error(invalid);
  }
  return { bypass, filter, mode, cutoff, compressor, threshold, ratio, delay, time, mix, repeats };
}

/** Share one processor chain across all triggers of a pad, including its echo tails. */
export function createRack(ctx: BaseAudioContext, output: AudioNode, channels: number,
  effects: PadEffects, volume: number) {
  const input = ctx.createGain();

  // Stateful nodes must retain the original stereo layout after the last voice disconnects.
  function preserveChannels<T extends AudioNode>(node: T): T {
    node.channelCount = channels;
    node.channelCountMode = "explicit";
    return node;
  }
  const level = ctx.createGain();
  level.gain.value = volume / 100;
  level.connect(output);
  let nodes: AudioNode[] = [];
  let shape = "";
  let filter: BiquadFilterNode | undefined;
  let compressor: DynamicsCompressorNode | undefined;
  let dry: GainNode | undefined;
  let taps: { echo: DelayNode; wet: GainNode }[] = [];

  function clear() {
    input.disconnect();
    nodes.forEach((node) => node.disconnect());
    nodes = [];
    taps = [];
    filter = undefined;
    compressor = undefined;
    dry = undefined;
  }

  function connect(fx: PadEffects) {
    clear();
    let tail: AudioNode = input;
    if (!fx.bypass && fx.filter) {
      filter = preserveChannels(ctx.createBiquadFilter());
      filter.type = fx.mode;
      filter.Q.value = -3;
      nodes.push(filter);
      tail = tail.connect(filter);
    }
    if (!fx.bypass && fx.compressor) {
      compressor = preserveChannels(ctx.createDynamicsCompressor());
      compressor.knee.value = 8;
      compressor.attack.value = .003;
      compressor.release.value = .15;
      nodes.push(compressor);
      tail = tail.connect(compressor);
    }
    if (fx.bypass || !fx.delay) {
      tail.connect(level);
      return;
    }
    dry = ctx.createGain();
    nodes.push(dry);
    tail.connect(dry).connect(level);
    // Independent taps give a finite decay and avoid a feedback loop after playback stops.
    for (let i = 1; i <= fx.repeats; i++) {
      const echo = preserveChannels(ctx.createDelay(.75 * i + .01));
      const wet = ctx.createGain();
      nodes.push(echo, wet);
      tail.connect(echo).connect(wet).connect(level);
      taps.push({ echo, wet });
    }
  }

  function update(fx: PadEffects, volume: number, reset = false) {
    const next = fx.bypass ? "dry" : [fx.filter && fx.mode, fx.compressor, fx.delay && fx.repeats].join("/");
    const rebuild = reset || shape !== next;
    if (rebuild) connect(fx);
    shape = next;
    function set(param: AudioParam, value: number) {
      if (rebuild) {
        param.cancelScheduledValues(ctx.currentTime);
        param.value = value;
      }
      else param.setTargetAtTime(value, ctx.currentTime, .008);
    }
    set(level.gain, volume / 100);
    if (filter) set(filter.frequency, Math.min(fx.cutoff, ctx.sampleRate * .48));
    if (compressor) {
      set(compressor.threshold, fx.threshold);
      set(compressor.ratio, fx.ratio);
    }
    if (dry) {
      const wet = fx.mix / 100;
      const weight = 2 * (1 - .5 ** taps.length);
      set(dry.gain, 1 - wet);
      taps.forEach((tap, i) => {
        set(tap.echo.delayTime, fx.time * (i + 1) / 1000);
        set(tap.wet.gain, wet * .5 ** i / weight);
      });
    }
    effects = fx;
  }

  update(effects, volume);
  return {
    input,
    update,
    tailMs() {
      if (effects.bypass) return 0;
      return (effects.compressor ? 15 : 0) + (effects.filter ? 60 : 0) +
        (effects.delay && effects.mix ? effects.time * effects.repeats : 0);
    },
    disconnect() {
      clear();
      level.disconnect();
    },
  };
}
