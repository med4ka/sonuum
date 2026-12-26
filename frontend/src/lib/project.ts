import { maxWavBytes, type Analysis } from "./audio";
import { bands, curves, dry, type Curve, type Space } from "./equalizer";

export type Draft = { start: string; end: string; target: string };
export type Edit = { draft: Draft; curve: Curve; bypass: boolean; space: Space; speed: number };
export type Project = {
  title: string;
  rate: number;
  frames: number;
  channels: number;
  bytes: number;
  edit: Edit;
};
export type ProjectSource = { file: File; project: Project; id?: string };
export type Recording = {
  analysis: Analysis;
  file: File;
  name: string;
  url: string;
  id: string;
  project?: Project;
  local: boolean;
};

export function initialEdit(analysis: Analysis): Edit {
  return {
    draft: { start: "0", end: String(analysis.duration_seconds), target: "-1" },
    space: dry, curve: curves.Flat, bypass: false, speed: 1,
  };
}

export function describeProject(recording: Recording, title: string, edit: Edit): Project {
  const { sample_rate, frame_count, channels } = recording.analysis;
  return { title, rate: sample_rate, frames: frame_count, channels, bytes: recording.file.size, edit };
}

export function projectMatches(project: Project, analysis: Analysis) {
  return project.rate === analysis.sample_rate && project.frames === analysis.frame_count
    && project.channels === analysis.channels;
}

const magic = "SONUUM1\n";
const maxMetadata = 8192;
const invalid = "This Sonuum project is damaged or unsupported. Choose a valid .sonuum file.";

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function numeric(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value)
    && Number.isFinite(Number(value));
}

export function validTitle(title: string) {
  return title.length > 0 && title.length <= 80 && title.trim() === title
    && !/[\\/:*?"<>|\u0000-\u001f]/.test(title) && !title.endsWith(".");
}

/** Rebuild only the supported fields before passing imported data to the editor. */
export function validateProject(value: unknown): Project {
  if (!object(value) || !object(value.edit)) throw new Error(invalid);
  const { title, rate, frames, channels, bytes } = value;
  const { draft, curve, bypass, space, speed } = value.edit;
  if (typeof title !== "string" || !validTitle(title)
    || !integer(rate, 1, 384000) || !integer(frames, 1, maxWavBytes / 2)
    || !integer(channels, 1, 2) || !integer(bytes, 44, maxWavBytes)
    || !object(draft) || !numeric(draft.start) || !numeric(draft.end) || !numeric(draft.target)
    || !Array.isArray(curve) || curve.length !== bands.length || !curve.every((db) => integer(db, -9, 9))
    || typeof bypass !== "boolean" || !object(space) || !integer(space.reverb, 0, 40)
    || !integer(space.width, 0, 150) || space.width % 5 !== 0 || (channels === 1 && space.width !== 100)
    || typeof speed !== "number" || !integer(speed * 20, 10, 40)) throw new Error(invalid);

  const { start, end, target } = draft;
  const first = Math.round(Number(start) * rate);
  const last = Math.round(Number(end) * rate);
  if (first < 0 || last <= first || last > frames || Number(target) < -12 || Number(target) > -0.5) {
    throw new Error(invalid);
  }
  return { title, rate, frames, channels, bytes, edit: {
    draft: { start, end, target }, curve, bypass, speed,
    space: { width: space.width, reverb: space.reverb },
  } };
}

/** Version 1 stores an eight-byte signature, a little-endian JSON byte count, UTF-8 JSON and the original WAV. */
export function packProject(project: Project, source: File) {
  const json = new TextEncoder().encode(JSON.stringify(validateProject(project)));
  const header = new Uint8Array(12);
  header.set(new TextEncoder().encode(magic));
  new DataView(header.buffer).setUint32(8, json.length, true);
  return new Blob([header, json, source], { type: "application/octet-stream" });
}

export async function unpackProject(file: File): Promise<ProjectSource> {
  if (file.size < 12 || file.size > 12 + maxMetadata + maxWavBytes) throw new Error(invalid);
  const header = await file.slice(0, 12).arrayBuffer();
  if (new TextDecoder().decode(header.slice(0, 8)) !== magic) throw new Error(invalid);
  const size = new DataView(header).getUint32(8, true);
  if (!size || size > maxMetadata || 12 + size >= file.size) throw new Error(invalid);
  try {
    const project = validateProject(JSON.parse(await file.slice(12, 12 + size).text()));
    const wav = file.slice(12 + size);
    if (wav.size !== project.bytes) throw new Error(invalid);
    return { project, file: new File([wav], "source.wav", { type: "audio/wav" }) };
  } catch {
    throw new Error(invalid);
  }
}
