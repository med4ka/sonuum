export type RenderSettings = {
  start_frame: number;
  end_frame: number;
  target_peak_dbfs: number;
};

export type Preset = { id: number; name: string; target_peak_dbfs: number; trim_edges: boolean };
export type SpeechLanguage = "auto" | "id" | "en";

async function checked(result: Response): Promise<Response> {
  if (result.ok) return result;
  const detail: { error?: { message?: string } } = await result.json().catch(() => ({}));
  throw new Error(detail.error?.message ?? "Sonuum could not complete the request.");
}

function jsonRequest(body: object, signal?: AbortSignal): RequestInit {
  return {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    signal,
  };
}

function analysisPath(id: string, action: string): string {
  return `/api/analyses/${encodeURIComponent(id)}/${action}`;
}

export async function renderWav(
  id: string,
  mode: "preview" | "export",
  settings: RenderSettings,
  signal: AbortSignal,
) {
  const result = await checked(await fetch(analysisPath(id, mode), jsonRequest(settings, signal)));
  const peak = result.headers.get("x-sonuum-peak-dbfs");
  return {
    audio: await result.blob(),
    peak: peak === null ? null : Number(peak),
    limited: result.headers.get("x-sonuum-gain-limited") === "true",
  };
}

export async function getPresets(signal: AbortSignal): Promise<Preset[]> {
  return (await checked(await fetch("/api/presets", { signal }))).json() as Promise<Preset[]>;
}

export async function createPreset(input: Omit<Preset, "id">, signal: AbortSignal): Promise<Preset> {
  return (await checked(await fetch("/api/presets", jsonRequest(input, signal)))).json() as Promise<Preset>;
}

export async function deletePreset(id: number, signal: AbortSignal): Promise<void> {
  await checked(await fetch(`/api/presets/${id}`, { method: "DELETE", signal }));
}

export async function speechIsAvailable(signal: AbortSignal): Promise<boolean> {
  const result: { enabled: boolean } = await (await checked(await fetch("/api/transcription", { signal }))).json();
  return result.enabled;
}

export async function transcribeAudio(id: string, language: SpeechLanguage, signal: AbortSignal): Promise<string> {
  const result: { text: string } = await (await checked(await fetch(analysisPath(id, "transcript"), jsonRequest({ language }, signal)))).json();
  return result.text;
}

export type HistoryEntry = {
  id: string;
  created_at_ms: number;
  duration_seconds: number;
  sample_peak_dbfs: number | null;
  near_full_scale_samples: number;
};

export async function getHistory(signal: AbortSignal): Promise<HistoryEntry[]> {
  return (await checked(await fetch("/api/history", { signal }))).json() as Promise<HistoryEntry[]>;
}

export async function clearHistory(): Promise<void> {
  await checked(await fetch("/api/history", { method: "DELETE" }));
}
