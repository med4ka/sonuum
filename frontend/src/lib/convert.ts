import { encodePcm, maxWavBytes } from "./audio";

const rate = 48_000;
const maxSeconds = 600;
const unsupported = "Could not read this audio. Choose an audio file supported by this browser.";
const tooLong = "Choose a recording of 10 minutes or less.";

export type Converted = { file: File; duration: number; channels: number };

/** Probe the bytes without trusting a filename or a browser-supplied MIME type. */
export async function checkSource(file: File, limit = maxSeconds) {
  const media = document.createElement("video");
  const url = URL.createObjectURL(file.slice());
  let timeout: number | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      media.preload = "metadata";
      media.onloadedmetadata = () => resolve();
      media.onerror = () => reject(new Error(unsupported));
      timeout = window.setTimeout(() => reject(new Error(unsupported)), 15000);
      media.src = url;
    });
    if (media.videoWidth || media.videoHeight) throw new Error("Choose an audio-only file. Video is not supported.");
    if (!Number.isFinite(media.duration) || media.duration <= 0) throw new Error("Could not determine the audio length.");
    if (media.duration > limit) throw new Error(limit === maxSeconds ? tooLong : "Choose a sample up to " + limit + " seconds.");
  } finally {
    window.clearTimeout(timeout);
    media.onloadedmetadata = null;
    media.onerror = null;
    media.removeAttribute("src");
    media.load();
    URL.revokeObjectURL(url);
  }
}

export async function convertAudio(file: File): Promise<Converted> {
  if (!file.size || file.size > maxWavBytes) throw new Error("Choose a nonempty audio file up to 128 MiB.");
  await checkSource(file);

  let decoded: AudioBuffer;
  try {
    const context = new OfflineAudioContext(2, 1, rate);
    decoded = await context.decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error(unsupported);
  }

  const { length, numberOfChannels: channels, duration } = decoded;
  if (length > rate * maxSeconds) throw new Error(tooLong);
  if (!length || channels < 1 || channels > 2) throw new Error("Choose a mono or stereo recording.");

  const audio = await encodePcm(decoded);
  const stem = file.name.replace(/\.[^.]+$/, "") || "audio";
  const wav = new File([audio], stem + "-converted.wav", { type: "audio/wav" });
  return { file: wav, duration, channels };
}
