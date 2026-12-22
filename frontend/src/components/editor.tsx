"use client";

import { useEffect, useRef, useState } from "react";
import { formatTime, type Analysis } from "../lib/audio";
import { renderWav, type Preset, type RenderSettings } from "../lib/adjustments";
import Presets from "./presets";
import Transcript from "./transcript";
import Waveform from "./waveform";

type Recording = { analysis: Analysis; name: string; url: string };
type Props = { recording: Recording; locked: boolean; close: () => void };

type Preview = { url: string; peak: number | null; limited: boolean; settings: RenderSettings };
type Draft = { start: string; end: string; target: string };

export default function Editor({ recording, locked, close }: Props) {
  const { analysis, name, url } = recording;
  const full = { start: 0, end: analysis.frame_count };
  const rate = analysis.sample_rate;
  const [draft, setDraft] = useState<Draft>({ start: "0", end: String(analysis.duration_seconds), target: "-1" });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mode, setMode] = useState<"original" | "preview">("original");
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [pending, setPending] = useState<"preview" | "export" | null>(null);
  const [notice, setNotice] = useState("");
  const [status, setStatus] = useState("");
  const audio = useRef<HTMLAudioElement>(null);
  const request = useRef<AbortController | null>(null);
  const previewUrl = useRef<string | null>(null);
  const seekOnLoad = useRef<number | null>(null);

  const startFrame = Math.round(Number(draft.start) * rate);
  const endFrame = Math.round(Number(draft.end) * rate);
  const peak = Number(draft.target);
  const validRange = draft.start !== "" && draft.end !== ""
    && Number.isFinite(startFrame) && Number.isFinite(endFrame)
    && startFrame >= 0 && startFrame < endFrame && endFrame <= full.end;
  const validTarget = draft.target !== "" && Number.isFinite(peak) && peak >= -12 && peak <= -0.5;
  const settings = validRange && validTarget
    ? { start_frame: startFrame, end_frame: endFrame, target_peak_dbfs: peak }
    : null;
  const suggested = analysis.suggested_frames;
  const usesSuggestion = Boolean(suggested && validRange && suggested.start === startFrame && suggested.end === endFrame);
  const chosen = mode === "preview" ? preview : null;
  const offset = chosen ? chosen.settings.start_frame / rate : 0;
  const end = chosen ? chosen.settings.end_frame / rate : analysis.duration_seconds;
  const playingUrl = chosen?.url ?? url;
  const lockedControls = locked || pending !== null;

  useEffect(() => () => {
    request.current?.abort();
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
  }, []);

  function clamp(time: number, first: number, last: number) {
    return Math.max(first, Math.min(last, time));
  }

  function switchAudio(next: "original" | "preview", selected: Preview | null) {
    if (next === "preview" && !selected) return;
    const first = selected ? selected.settings.start_frame / rate : 0;
    const last = selected ? selected.settings.end_frame / rate : analysis.duration_seconds;
    const destination = clamp(position, first, last);
    audio.current?.pause();
    seekOnLoad.current = destination - first;
    setPosition(destination);
    setPlaying(false);
    setMode(next);
  }

  function updateDraft(next: Draft) {
    if (mode === "preview") switchAudio("original", null);
    if (previewUrl.current) {
      URL.revokeObjectURL(previewUrl.current);
      previewUrl.current = null;
    }
    setPreview(null);
    setDraft(next);
    setNotice("");
    setStatus("");
  }

  function selectRange(range: { start: number; end: number }, target = draft.target) {
    updateDraft({ start: String(range.start / rate), end: String(range.end / rate), target });
  }

  function applyPreset(preset: Preset) {
    selectRange(preset.trim_edges && suggested ? suggested : full, String(preset.target_peak_dbfs));
  }

  function seek(next: number) {
    const player = audio.current;
    if (!player) return;
    const source = clamp(next, offset, end);
    player.currentTime = source - offset;
    setPosition(source);
  }

  async function togglePlayback() {
    const player = audio.current;
    if (!player) return;
    if (!player.paused) {
      player.pause();
      return;
    }
    try {
      await player.play();
    } catch {
      setNotice("Sonuum could not play this recording.");
    }
  }

  async function render(output: "preview" | "export") {
    if (!settings || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(output);
    setNotice("");
    setStatus("");
    try {
      const result = await renderWav(analysis.id, output, settings, controller.signal);
      if (controller.signal.aborted) return;
      const generated = URL.createObjectURL(result.audio);
      if (output === "preview") {
        const updated = { url: generated, peak: result.peak, limited: result.limited, settings };
        if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
        previewUrl.current = generated;
        setPreview(updated);
        switchAudio("preview", updated);
        setStatus("Preview ready.");
      } else {
        const anchor = document.createElement("a");
        anchor.href = generated;
        anchor.download = "sonuum-edit.wav";
        anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(generated), 2000);
        setStatus("WAV download started.");
      }
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : "Could not render WAV.");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(null);
    }
  }

  const suggestedDescription = suggested
    ? `Suggested keep range: ${(suggested.start / rate).toFixed(2)} to ${(suggested.end / rate).toFixed(2)} s.`
    : null;

  return (
    <>
      {notice && <p className="error-notice" role="alert">{notice}</p>}
      <div className="recording-grid">
        <section className="panel editor" aria-labelledby="recording-title">
          <div className="recording-header">
            <div>
              <h2 id="recording-title">{name}</h2>
              <p>PCM WAV &middot; {analysis.channels === 2 ? "Stereo" : "Mono"} &middot; {rate / 1000} kHz</p>
            </div>
            <button className="text-button close-button" type="button" disabled={locked} onClick={close}>Close recording</button>
          </div>

          <Waveform
            analysis={analysis}
            position={position}
            range={validRange ? { start: startFrame, end: endFrame } : null}
            seek={seek}
          />
          <audio
            key={playingUrl}
            ref={audio}
            src={playingUrl}
            preload="metadata"
            onLoadedMetadata={(event) => {
              if (seekOnLoad.current !== null) {
                event.currentTarget.currentTime = seekOnLoad.current;
                seekOnLoad.current = null;
              }
            }}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onTimeUpdate={(event) => setPosition(clamp(offset + event.currentTarget.currentTime, offset, end))}
            onError={() => setNotice("Playback is unavailable for this recording.")}
          />
          <div className="transport">
            <button type="button" className="play-button" aria-label={playing ? "Pause recording" : "Play recording"} onClick={() => void togglePlayback()}>
              <span className={playing ? "pause-glyph" : "play-glyph"} aria-hidden="true" />
            </button>
            <span className="elapsed">{formatTime(position)} / {formatTime(analysis.duration_seconds)}</span>
            <input type="range" min={offset} max={end} step="any"
              value={clamp(position, offset, end)}
              aria-label="Playback position"
              aria-valuetext={`${formatTime(position)} of ${formatTime(analysis.duration_seconds)}`}
              onChange={(event) => seek(event.currentTarget.valueAsNumber)}
            />
          </div>
          <div className="comparison">
            <div className="audio-modes" role="group" aria-label="Playback version">
              <button type="button" aria-pressed={mode === "original"} disabled={locked || mode === "original"} onClick={() => switchAudio("original", null)}>Original</button>
              <button type="button" aria-pressed={mode === "preview"} disabled={locked || !preview || mode === "preview"} onClick={() => switchAudio("preview", preview)}>Preview</button>
            </div>
            <p className="status-line" role="status">{pending === "preview" ? "Preparing preview..." : pending === "export" ? "Preparing WAV..." : status}</p>
          </div>
        </section>

        <aside className="panel findings" aria-labelledby="findings-title">
          <h2 id="findings-title">Findings</h2>
          <dl>
            <div><dt>Sample peak</dt><dd>{analysis.sample_peak_dbfs === null ? "Silence" : `${analysis.sample_peak_dbfs.toFixed(2)} dBFS`}</dd></div>
            <div><dt>Duration</dt><dd>{analysis.duration_seconds.toFixed(3)} s</dd></div>
            <div><dt>Near full scale</dt><dd>{analysis.near_full_scale_samples.toLocaleString("en-US")}{analysis.near_full_scale_samples ? " samples" : ""}</dd></div>
            {preview && <div><dt>Preview peak</dt><dd>{preview.peak === null ? "Silence" : `${preview.peak.toFixed(2)} dBFS`}</dd></div>}
          </dl>
          {analysis.near_full_scale_samples > 0 && <p className="finding-note"><strong>Possible clipping</strong></p>}
          {suggestedDescription && <div className="finding-note"><strong>Quiet edges detected</strong><p>{suggestedDescription}</p></div>}
          {preview?.limited && <p className="finding-note">Gain is capped at +12 dB.</p>}
        </aside>
      </div>

      <section className="panel settings-panel" aria-labelledby="adjust-title">
        <h2 id="adjust-title">Adjust recording</h2>
        <div className="settings-fields">
          <label>Trim start (s)
            <input type="number" min="0" max={analysis.duration_seconds} step="any" value={draft.start} disabled={lockedControls}
              aria-invalid={!validRange} aria-describedby={validRange ? undefined : "trim-error"}
              onChange={(event) => updateDraft({ ...draft, start: event.currentTarget.value })} />
          </label>
          <label>Trim end (s)
            <input type="number" min="0" max={analysis.duration_seconds} step="any" value={draft.end} disabled={lockedControls}
              aria-invalid={!validRange} aria-describedby={validRange ? undefined : "trim-error"}
              onChange={(event) => updateDraft({ ...draft, end: event.currentTarget.value })} />
          </label>
          <label>Target peak (dBFS)
            <input type="number" min="-12" max="-0.5" step="0.1" value={draft.target} disabled={lockedControls}
              aria-invalid={!validTarget} aria-describedby={validTarget ? undefined : "peak-error"}
              onChange={(event) => updateDraft({ ...draft, target: event.currentTarget.value })} />
          </label>
        </div>
        {!validRange && <p className="settings-error" id="trim-error">Choose a start before the end within the recording.</p>}
        {!validTarget && <p className="settings-error" id="peak-error">Choose a target from -12 to -0.5 dBFS.</p>}
        <div className="settings-actions">
          {suggested && <button type="button" className="text-button" disabled={lockedControls || usesSuggestion} onClick={() => selectRange(suggested)}>Use suggested trim</button>}
          {validRange && (startFrame !== 0 || endFrame !== full.end) && <button type="button" className="text-button" disabled={lockedControls} onClick={() => selectRange(full)}>Reset trim</button>}
          <button type="button" className="secondary-button" disabled={lockedControls || !settings} onClick={() => void render("preview")}>Prepare preview</button>
          <button type="button" className="primary-button export-button" disabled={lockedControls || !settings} onClick={() => void render("export")}>Export WAV</button>
        </div>
      </section>
      <div className="workbench-secondary">
        <Presets target={validTarget ? peak : null} trimEdges={usesSuggestion} disabled={lockedControls} apply={applyPreset} />
        <Transcript id={analysis.id} />
      </div>
    </>
  );
}
