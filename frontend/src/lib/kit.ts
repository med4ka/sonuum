import { dryEffects, readEffects, type PadEffects } from "./pad-effects";
import { readArrangement, type Arrangement } from "./arrangement";
import { encodePcm, maxWavBytes, type FrameRange } from "./audio";
import { checkSource } from "./convert";
import { validTitle } from "./project";

export const sampleRate = 48000;
export const padKeys = "1234QWERASDFZXCV";
export const sampleLimit = 30;
const maxFrames = sampleLimit * sampleRate;
const magic = "SONKIT1\n";
const invalid = "This sampler kit is incomplete or invalid.";

type Settings = FrameRange & { pitch: number; volume: number; reverse: boolean; loop: boolean; effects: PadEffects };
type Descriptor = Settings & { frames: number; channels: number };
export type Pad = Settings & { buffer: AudioBuffer; pcm: Blob };
export const stepCount = 16;
export type Lane = { steps: boolean[]; muted: boolean; pan: number; solo: boolean };
export type Pattern = { bpm: number; lanes: Lane[]; master: number };
export type Kit = { id: string; title: string; pads: (Pad | null)[]; pattern: Pattern; arrangement: Arrangement };

export function emptyLane(): Lane {
  return { steps: Array(stepCount).fill(false), muted: false, pan: 0, solo: false };
}

export function emptyPattern(bpm = 120): Pattern {
  return { bpm, lanes: Array.from({ length: padKeys.length }, emptyLane), master: 100 };
}

export function validTempo(bpm: number) {
  return bounded(bpm, 40, 240);
}

/** Kits saved before the sequencer have no pattern field. Empty slots cannot contain events. */
function readPattern(value: unknown, pads: (Descriptor | null)[]): Pattern {
  if (value === undefined) return emptyPattern();
  if (!value || typeof value !== "object" || !("bpm" in value) || typeof value.bpm !== "number" ||
    !validTempo(value.bpm) || !("lanes" in value) || !Array.isArray(value.lanes) ||
    value.lanes.length !== padKeys.length) throw new Error(invalid);
  const master = "master" in value ? value.master : 100;
  if (typeof master !== "number" || !bounded(master, 0, 100)) throw new Error(invalid);
  const lanes = value.lanes.map((lane, index) => {
    if (typeof lane?.muted !== "boolean" || !Array.isArray(lane.steps) || lane.steps.length !== stepCount ||
      !lane.steps.every((step: unknown) => typeof step === "boolean") ||
      (!pads[index] && (lane.muted || lane.steps.some(Boolean)))) throw new Error(invalid);
    const { pan = 0, solo = false } = lane;
    if (!bounded(pan, -100, 100) || typeof solo !== "boolean" || (!pads[index] && (pan || solo))) throw new Error(invalid);
    return { steps: lane.steps, muted: lane.muted, pan, solo };
  });
  return { bpm: value.bpm, lanes, master };
}

/** Ranges from Studio use seconds. Pad edits use integer frames at the kit sample rate. */
export async function loadSample(source: Blob, selection?: FrameRange): Promise<Pad> {
  if (!source.size || source.size > maxWavBytes) throw new Error("Choose a nonempty audio file up to 128 MiB.");
  if (selection && selection.end - selection.start > sampleLimit + 1e-8) {
    throw new Error("Trim the recording to 30 seconds or less in Studio.");
  }
  if (!selection && source instanceof File) await checkSource(source, sampleLimit);
  const decoder = new OfflineAudioContext(2, 1, sampleRate);
  const decoded = await decoder.decodeAudioData(await source.arrayBuffer()).catch(() => {
    throw new Error("Could not decode this sample. Try a supported audio file.");
  });
  const channels = decoded.numberOfChannels;
  if (channels > 2) throw new Error("Choose mono or stereo audio.");
  const first = selection ? Math.round(selection.start * sampleRate) : 0;
  const last = selection ? Math.min(decoded.length, Math.round(selection.end * sampleRate)) : decoded.length;
  // A recorder may append a partial codec packet after the automatic stop.
  if (source instanceof File && last - first > maxFrames) throw new Error("Choose a sample up to 30 seconds.");
  const length = Math.min(maxFrames, last - first);
  if (length <= 0) throw new Error("Choose a longer sample.");
  let buffer = decoded;
  if (length !== decoded.length) {
    buffer = new AudioBuffer({ numberOfChannels: channels, sampleRate, length });
    for (let i = 0; i < channels; i++) buffer.copyToChannel(decoded.getChannelData(i).subarray(first, first + length), i);
  }
  const pcm = (await encodePcm(buffer)).slice(44);
  return { buffer, pcm, start: 0, end: length, pitch: 0, volume: 80, reverse: false, loop: false, effects: { ...dryEffects } };
}

export async function isKit(file: Blob) {
  return await file.slice(0, 8).text() === magic;
}

/** The manifest is followed by interleaved signed 16-bit PCM, in pad order. */
export function packKit(kit: Kit) {
  if (!validTitle(kit.title)) throw new Error("Invalid kit name.");
  const audio: Blob[] = [];
  const pads = kit.pads.map((pad) => {
    if (!pad) return null;
    const { buffer, pcm, ...settings } = pad;
    audio.push(pcm);
    return { ...settings, frames: buffer.length, channels: buffer.numberOfChannels };
  });
  const json = new TextEncoder().encode(JSON.stringify({ title: kit.title, pads, pattern: kit.pattern, arrangement: kit.arrangement }));
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, json.length, true);
  return new File([magic, size.buffer, json, ...audio], kit.title + ".sonuum", { type: "application/octet-stream" });
}

function bounded(value: number, min: number, max: number) {
  return Number.isInteger(value) && value >= min && value <= max;
}

/** Reject inconsistent lengths before allocating any sample buffers. */
export async function kitHeader(file: File) {
  if (file.size < 12 || !(await isKit(file))) throw new Error(invalid);
  const size = new DataView(await file.slice(8, 12).arrayBuffer()).getUint32(0, true);
  if (size > 16384 || size + 12 > file.size) throw new Error(invalid);
  const data = JSON.parse(await file.slice(12, 12 + size).text());
  if (typeof data?.title !== "string" || !validTitle(data.title) ||
    !Array.isArray(data.pads) || data.pads.length !== padKeys.length) throw new Error(invalid);
  let bytes = 12 + size;
  const pads = data.pads.map((item: Descriptor | null) => {
    if (item === null) return null;
    const { frames, channels, start, end, pitch, volume, reverse, loop } = item;
    if (!bounded(frames, 1, maxFrames) || !bounded(channels, 1, 2) ||
      !bounded(start, 0, frames - 1) || !bounded(end, start + 1, frames) ||
      !bounded(pitch, -12, 12) || !bounded(volume, 0, 100) ||
      typeof reverse !== "boolean" || typeof loop !== "boolean") throw new Error(invalid);
    bytes += frames * channels * 2;
    return { frames, channels, start, end, pitch, volume, reverse, loop, effects: readEffects(item.effects) };
  }) as (Descriptor | null)[];
  if (bytes !== file.size) throw new Error(invalid);
  return { title: data.title as string, pads, pattern: readPattern(data.pattern, pads),
    arrangement: readArrangement(data.arrangement, pads), offset: 12 + size };
}

export async function unpackKit(file: File, id: string): Promise<Kit> {
  const header = await kitHeader(file);
  let offset = header.offset;
  const pads: Kit["pads"] = [];
  for (const item of header.pads) {
    if (!item) {
      pads.push(null);
      continue;
    }
    const { channels, frames, ...settings } = item;
    const next = offset + channels * frames * 2;
    const bytes = await file.slice(offset, next).arrayBuffer();
    const view = new DataView(bytes);
    const buffer = new AudioBuffer({ numberOfChannels: channels, length: frames, sampleRate });
    for (let c = 0; c < channels; c++) {
      const samples = buffer.getChannelData(c);
      for (let i = 0; i < frames; i++) samples[i] = view.getInt16((i * channels + c) * 2, true) / 32768;
    }
    // Detach from the storage handle before the next atomic replacement.
    pads.push({ ...settings, buffer, pcm: new Blob([bytes]) });
    offset = next;
  }
  return { title: header.title, id, pads, pattern: header.pattern, arrangement: header.arrangement };
}
