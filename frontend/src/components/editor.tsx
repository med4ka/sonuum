"use client";

import { motion } from "framer-motion";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { formatTime } from "../lib/audio";
import { renderWav, type Preset, type RenderSettings } from "../lib/adjustments";
import { curves, dry, hasSpace, monitor, renderEffects, type Curve } from "../lib/equalizer";
import ProjectTools from "./project-tools";
import { initialEdit, type Draft, type Edit, type Recording } from "../lib/project";
import MiniPlayer from "./mini-player";
import PlaybackSpeed from "./playback-speed";
import Spectrum from "./spectrum";
import Equalizer, { RoomControls } from "./equalizer";
import Presets from "./presets";
import Transcript from "./transcript";
import Waveform from "./waveform";

type Props = { recording: Recording; visible: boolean; locked: boolean; onRange: (value: { start: number; end: number } | null) => void; close: () => void };

type Preview = { url: string; peak: number | null; limited: boolean; settings: RenderSettings };

export default function Editor({ recording, visible, locked, onRange, close }: Props) {
  const { analysis, url } = recording;
  const full = { start: 0, end: analysis.frame_count };
  const rate = analysis.sample_rate;
  const [title, setTitle] = useState(recording.project?.title ?? "");
  const name = title || recording.name;
  const [edit, setEdit] = useState(() => recording.project?.edit ?? initialEdit(analysis));
  const { draft, curve, bypass, space, speed } = edit;
  const [past, setPast] = useState<Edit[]>([]);
  const [future, setFuture] = useState<Edit[]>([]);
  const gesture = useRef<symbol | null>(null);
  const typing = useRef<symbol | null>(null);
  const lastGroup = useRef<symbol | null>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mode, setMode] = useState<"original" | "preview">("original");
  const [position, setPosition] = useState(0);
  const latestPosition = useRef(0);
  const [volume, setVolume] = useState(100);
  const [muted, setMuted] = useState(false);
  const [focused, setFocused] = useState(false);
  const focusButton = useRef<HTMLButtonElement>(null);
  const transport = useRef<HTMLDivElement>(null);
  const [spectrum, setSpectrum] = useState(false);
  const activeCurve = bypass ? curves.Flat : curve;
  const hasEq = activeCurve.some(Boolean);
  const context = useRef<AudioContext | null>(null);
  const live = useRef<ReturnType<typeof monitor> | null>(null);
  const resumeOnLoad = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [pending, setPending] = useState<"preview" | "export" | null>(null);
  const [playbackError, setPlaybackError] = useState("");
  const [renderError, setRenderError] = useState("");
  const [status, setStatus] = useState("");
  const audio = useRef<HTMLAudioElement>(null);
  const errorMessage = useRef<HTMLParagraphElement>(null);
  const recordingTitle = useRef<HTMLHeadingElement>(null);
  const trimStartInput = useRef<HTMLInputElement>(null);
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
  useEffect(() => {
    onRange(validRange ? { start: startFrame / rate, end: endFrame / rate } : null);
  }, [onRange, validRange, startFrame, endFrame, rate]);
  const outputDuration = validRange ? (endFrame - startFrame) / rate : null;
  const removedDuration = validRange ? (full.end - (endFrame - startFrame)) / rate : null;
  const canResetTrim = !validRange || startFrame !== full.start || endFrame !== full.end;
  const suggested = analysis.suggested_frames;
  const usesSuggestion = Boolean(suggested && validRange && suggested.start === startFrame && suggested.end === endFrame);
  const chosen = mode === "preview" ? preview : null;
  const offset = chosen ? chosen.settings.start_frame / rate : 0;
  const end = chosen ? chosen.settings.end_frame / rate : analysis.duration_seconds;
  // The waveform uses source time, while the transport describes the audible clip.
  const clipTime = clamp(position, offset, end) - offset;
  const liveLabel = hasSpace(space) ? "Live mix" : hasEq ? "Live EQ" : "Original";
  const elapsed = formatTime(clipTime);
  const duration = formatTime(chosen
    ? (chosen.settings.end_frame - chosen.settings.start_frame) / rate
    : analysis.duration_seconds);
  const playingUrl = chosen?.url ?? url;
  const lockedControls = locked || pending !== null;

  useLayoutEffect(() => {
    // On a narrow screen the actions can wrap below the visible error region.
    if (renderError) errorMessage.current?.scrollIntoView({ block: "nearest" });
  }, [renderError]);

  useLayoutEffect(() => {
    recordingTitle.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => () => {
    request.current?.abort();
    void context.current?.close();
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
  }, []);

  function clamp(time: number, first: number, last: number) {
    return Math.max(first, Math.min(last, time));
  }

  function movePlayhead(time: number) {
    latestPosition.current = time;
    setPosition(time);
  }

  function switchAudio(next: "original" | "preview", selected: Preview | null) {
    if (next === "preview" && !selected) return;
    const first = selected ? selected.settings.start_frame / rate : 0;
    const last = selected ? selected.settings.end_frame / rate : analysis.duration_seconds;
    // Rendering can finish after another seek or after playback has advanced.
    const destination = clamp(latestPosition.current, first, last);
    audio.current?.pause();
    seekOnLoad.current = destination - first;
    movePlayhead(destination);
    setPlaying(false);
    setPlaybackError("");
    setMode(next);
  }

  function invalidatePreview() {
    if (mode === "preview") switchAudio("original", null);
    if (previewUrl.current) {
      URL.revokeObjectURL(previewUrl.current);
      previewUrl.current = null;
    }
    setPreview(null);
    setRenderError("");
    setStatus("");
  }

  function applyEdit(next: Edit, action: "change" | "undo" | "redo" = "change") {
    if (next.draft !== draft || next.curve !== curve || next.bypass !== bypass || next.space !== space) {
      if (next.draft === draft) {
        if (((!next.bypass && next.curve.some(Boolean)) || hasSpace(next.space)) && !prepareMonitor()) return;
        resumeOnLoad.current = mode === "preview" && playing;
      }
      invalidatePreview();
    }
    const editGroup = gesture.current ?? typing.current;
    if (action === "undo") {
      setPast(past.slice(0, -1));
      setFuture([...future, edit]);
    } else if (action === "redo") {
      setFuture(future.slice(0, -1));
      setPast([...past, edit]);
    } else {
      // A drag or a run of typing in one numeric field is a single undo step.
      if (!editGroup || editGroup !== lastGroup.current) setPast([...past.slice(-49), edit]);
      setFuture([]);
    }
    lastGroup.current = action === "change" ? editGroup : null;
    setEdit(next);
  }

  const undo = past.length ? () => applyEdit(past[past.length - 1], "undo") : undefined;
  const redo = future.length ? () => applyEdit(future[future.length - 1], "redo") : undefined;

  function updateDraft(next: Draft) {
    if (next.start === draft.start && next.end === draft.end && next.target === draft.target) return;
    applyEdit({ ...edit, draft: next });
  }

  function prepareMonitor() {
    if (!audio.current) return false;
    try {
      context.current ??= new AudioContext({ sampleRate: rate });
      live.current ??= monitor(context.current, audio.current, analysis.channels);
      if (context.current.state === "suspended") {
        void context.current.resume().catch(() => setPlaybackError("Press Play to resume audio."));
      }
      return true;
    } catch {
      setPlaybackError("Audio effects and spectrum require Web Audio support.");
      return false;
    }
  }

  function changeMix(next: Curve, disabled: boolean, mix = space) {
    if (mix === space && disabled === bypass && next.every((value, index) => value === curve[index])) return;
    applyEdit({ ...edit, curve: next, bypass: disabled, space: mix });
  }

  useLayoutEffect(() => () => {
    live.current?.disconnect();
    live.current = null;
  }, [playingUrl]);

  function syncMonitor() {
    if (!audio.current || audio.current.paused || audio.current.seeking || muted) {
      live.current?.stop();
      return;
    }
    // A prepared WAV already contains the effects. Only analyse its playback.
    if (mode === "preview") live.current?.update(curves.Flat, dry, null);
    else live.current?.update(activeCurve, space, analysis.sample_peak_dbfs);
  }

  const refreshMonitor = useEffectEvent(syncMonitor);
  useLayoutEffect(() => {
    refreshMonitor();
  }, [activeCurve, space, playingUrl, playing, muted, spectrum]);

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
    if (player.readyState === HTMLMediaElement.HAVE_NOTHING) {
      // A seek before metadata arrives replaces the position queued by the switch.
      seekOnLoad.current = source - offset;
    } else {
      seekOnLoad.current = null;
      player.currentTime = source - offset;
    }
    movePlayhead(source);
  }

  useLayoutEffect(() => {
    // A pending switch back to the source must not resume sound in another workspace.
    if (!visible) {
      resumeOnLoad.current = false;
      audio.current?.pause();
    }
  }, [visible]);

  async function togglePlayback() {
    resumeOnLoad.current = false;
    const player = audio.current;
    if (!visible || !player) return;
    if (!player.paused) {
      player.pause();
      return;
    }
    try {
      if ((spectrum || hasEq || hasSpace(space) || live.current) && !prepareMonitor()) return;
      await player.play();
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (audio.current === player) setPlaybackError("Sonuum could not play this recording.");
    }
  }

  useLayoutEffect(() => {
    // Switching versions replaces the media element, including its native volume.
    if (!audio.current) return;
    audio.current.volume = volume / 100;
    audio.current.muted = muted;
  }, [playingUrl, volume, muted]);

  useLayoutEffect(() => {
    const player = audio.current;
    if (!player) return;
    player.preservesPitch = true;
    player.defaultPlaybackRate = speed;
    player.playbackRate = speed;
  }, [playingUrl, speed]);

  function changeFocus(next: boolean) {
    setFocused(next);
    focusButton.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (locked || !visible || event.defaultPrevented || event.isComposing
      || event.altKey || document.querySelector("dialog[open]")) return;
    const target = event.target;
    if (event.ctrlKey || event.metaKey) {
      if (!(target instanceof HTMLElement) || target.isContentEditable
        || target.closest('textarea, input:not([type="range"]):not([type="number"])')) return;
      const key = event.key.toLowerCase();
      if (!["s", "z", "y"].includes(key)) return;
      event.preventDefault();
      if (lockedControls || event.repeat) return;
      if (key === "s") saveButton.current?.click();
      else if (key === "y" || event.shiftKey) redo?.();
      else undo?.();
      return;
    }
    if (event.shiftKey) return;
    if (event.key === "Escape" && focused && !document.querySelector(":popover-open")) {
      changeFocus(false);
      event.preventDefault();
      return;
    }
    if (!(target instanceof HTMLElement) || target.isContentEditable
      || target.closest('input, textarea, select, [popover], [role="slider"], [role="textbox"]')) return;
    switch (event.key.toLowerCase()) {
      case " ":
        if (target.closest("button, summary, a")) return;
        if (!event.repeat) void togglePlayback();
        break;
      case "m":
        if (!event.repeat) setMuted((value) => !value);
        break;
      case "arrowleft": seek(latestPosition.current - 5); break;
      case "arrowright": seek(latestPosition.current + 5); break;
      default: return;
    }
    event.preventDefault();
  });

  useEffect(() => {
    function onKey(event: KeyboardEvent) { shortcut(event); }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  function download(url: string) {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "sonuum-edit.wav";
    anchor.click();
    setStatus("WAV download started.");
  }

  async function render(output: "preview" | "export") {
    if (!settings || request.current) return;
    // Every edit invalidates the preview. Reusing it avoids a second render and
    // preserves the exact PCM samples the listener approved, including reverb.
    if (output === "export" && preview) {
      setRenderError("");
      download(preview.url);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setPending(output);
    setRenderError("");
    setStatus("");
    try {
      const rendered = await renderWav(analysis.id, output, settings, controller.signal);
      if (controller.signal.aborted) return;
      const result = await renderEffects(rendered, activeCurve, space, rate, analysis.channels, endFrame - startFrame, controller.signal);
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
        download(generated);
        window.setTimeout(() => URL.revokeObjectURL(generated), 2000);
      }
    } catch (error) {
      if (!controller.signal.aborted) setRenderError(error instanceof Error ? error.message : "Could not render WAV.");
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
      <div className="recording-grid" data-focus={focused}
        onPointerDownCapture={(event) => {
          const target = event.target;
          gesture.current = target instanceof Element && target.closest('input[type="range"], [role="slider"]')
            ? Symbol() : null;
        }}
        onPointerUpCapture={() => { gesture.current = null; }}
        onPointerCancelCapture={() => { gesture.current = null; }}
        onFocusCapture={(event) => {
          if (event.target.matches('input[type="number"]')) typing.current = Symbol();
        }}
        onBlurCapture={(event) => {
          if (event.target.matches('input[type="number"]')) typing.current = null;
        }}>
        <section className="panel editor" aria-labelledby="recording-title">
          <div className="recording-header">
            <div>
              <h2 id="recording-title" ref={recordingTitle} tabIndex={-1}>{name}</h2>
              <p>PCM WAV &middot; {analysis.channels === 2 ? "Stereo" : "Mono"} &middot; {rate / 1000} kHz</p>
            </div>
            <div className="recording-actions">
              <button className="focus-toggle" ref={focusButton} type="button" aria-label={focused ? "Exit focus mode" : "Focus mode"}
                aria-pressed={focused} title={focused ? "Exit focus mode (Esc)" : "Expand the waveform and hide secondary panels"}
                onClick={() => changeFocus(!focused)}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={focused
                    ? "M3 8h5V3m8 0v5h5M3 16h5v5m8 0v-5h5"
                    : "M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5"} />
                </svg>
                {focused ? "Exit focus" : "Focus"}
              </button>
              <button className="close-button" type="button" aria-label="Close recording" title="Close recording"
                disabled={locked} onClick={close}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6" /></svg>
              </button>
            </div>
          </div>

          <ProjectTools recording={recording} edit={edit} title={title || "Untitled project"}
            rename={setTitle} valid={!!settings} busy={lockedControls} saveButton={saveButton} undo={undo} redo={redo} />
          <Waveform
            analysis={analysis}
            position={position}
            audio={audio}
            playing={playing}
            offset={offset}
            range={validRange ? { start: startFrame, end: endFrame } : null}
            seek={seek}
            select={selectRange}
            disabled={lockedControls}
          />
          <audio
            key={playingUrl}
            ref={audio}
            src={playingUrl}
            preload="metadata"
            onLoadedMetadata={(event) => {
              if (event.currentTarget !== audio.current) return;
              if (seekOnLoad.current !== null) {
                event.currentTarget.currentTime = seekOnLoad.current;
                seekOnLoad.current = null;
              }
              if (resumeOnLoad.current && event.currentTarget.paused) void togglePlayback();
            }}
            onSeeking={() => live.current?.stop()}
            onSeeked={syncMonitor}
            onPlay={() => { syncMonitor(); setPlaying(true); setPlaybackError(""); }}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onTimeUpdate={(event) => {
              if (event.currentTarget === audio.current) {
                movePlayhead(clamp(offset + event.currentTarget.currentTime, offset, end));
              }
            }}
            onError={() => setPlaybackError("Playback is unavailable for this recording.")}
          />
          <div className="transport" ref={transport}>
            <button type="button" className="play-button" aria-label={playing ? "Pause recording" : "Play recording"} onClick={() => void togglePlayback()}>
              <span key={String(playing)} className={playing ? "pause-glyph" : "play-glyph"} aria-hidden="true" />
            </button>
            <span className="elapsed">{elapsed} / {duration}</span>
            <input type="range" min={offset} max={end} step="any"
              value={clamp(position, offset, end)}
              style={{ "--progress": (100 * clipTime / (end - offset)) + "%" } as React.CSSProperties}
              aria-label="Playback position"
              aria-valuetext={`${elapsed} of ${duration}`}
              onChange={(event) => seek(event.currentTarget.valueAsNumber)}
            />
            <div className="volume">
              <button type="button" aria-label={muted ? "Unmute" : "Mute"} onClick={() => setMuted(!muted)}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 9h4l5-4v14l-5-4H3z" />
                  {muted ? <path d="m16 10 5 5m0-5-5 5" /> : <>
                    <path d="M16 9a5 5 0 0 1 0 6" />
                    {volume > 50 && <path d="M19 6a9 9 0 0 1 0 12" />}
                  </>}
                </svg>
              </button>
              <input aria-label="Playback volume" type="range" min="0" max="100"
                style={{ "--progress": (muted ? 0 : volume) + "%" } as React.CSSProperties}
                value={muted ? 0 : volume} aria-valuetext={muted ? "Muted" : volume + "%"}
                onChange={(event) => {
                  const next = event.currentTarget.valueAsNumber;
                  if (next > 0) setVolume(next);
                  setMuted(next === 0);
                }} />
              <span aria-hidden="true">{muted ? 0 : volume}%</span>
            </div>
          </div>
          {playbackError && <p className="settings-error" role="alert">{playbackError}</p>}
          <div className="comparison">
            <div className="audio-modes" role="group" aria-label="Playback version">
              <button type="button" aria-pressed={mode === "original"} disabled={locked || mode === "original"} onClick={() => switchAudio("original", null)}>
                {mode === "original" && <motion.span className="selection" layoutId="version" />}{liveLabel}
              </button>
              <button type="button" aria-pressed={mode === "preview"} disabled={locked || !preview || mode === "preview"} onClick={() => switchAudio("preview", preview)}>
                {mode === "preview" && <motion.span className="selection" layoutId="version" />}Preview
              </button>
            </div>
            <div className="listening">
              <button type="button" aria-pressed={spectrum} onClick={() => {
                if (spectrum || prepareMonitor()) setSpectrum(!spectrum);
              }}>
                <svg viewBox="0 0 20 20" aria-hidden="true" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M2 8v4m4-8v12m4-14v16m4-12v8m4-6v4" />
                </svg>
                Spectrum
              </button>
              <PlaybackSpeed value={speed} change={(next) => { if (next !== speed) applyEdit({ ...edit, speed: next }); }} />
            </div>
          </div>
          {spectrum && <Spectrum playing={playing && !muted} rate={rate} read={() => live.current?.analyser} />}
          <Equalizer curve={curve} bypass={bypass} disabled={lockedControls} change={changeMix} />
          <RoomControls space={space} stereo={analysis.channels === 2} disabled={lockedControls}
            change={(next) => changeMix(curve, bypass, next)} />
          <details className="shortcuts">
            <summary>Keyboard shortcuts</summary>
            <p>Ctrl or Cmd + S saves a project. Use Ctrl or Cmd + Z to undo and Shift + Ctrl or Cmd + Z to redo.</p>
            <p><kbd>Esc</kbd> Leave focus mode</p>
            <p><kbd>Space</kbd> Play or pause &middot; <kbd>M</kbd> Mute or restore volume</p>
            <p><kbd>&larr;</kbd> <kbd>&rarr;</kbd> Seek 5 seconds. On a trim handle, move 10 ms or hold Shift to move one frame.</p>
            <p>Shortcuts leave typing and native controls alone. Volume only affects playback.</p>
          </details>
        </section>

        <section className="panel settings-panel" aria-labelledby="adjust-title">
          <h2 id="adjust-title">Adjust recording</h2>
          <div className="settings-fields">
            <label>Trim start (s)
              <input ref={trimStartInput} type="number" min="0" max={analysis.duration_seconds} step="any" value={draft.start} disabled={lockedControls}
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
          {settings && outputDuration !== null && removedDuration !== null && (
            <dl className="export-summary" aria-label="Export summary">
              <div><dt>Original</dt><dd>{analysis.duration_seconds.toFixed(3)} s</dd></div>
              <div><dt>Export duration</dt><dd>{outputDuration.toFixed(3)} s</dd></div>
              {removedDuration > 0 && <div><dt>Removed</dt><dd>{removedDuration.toFixed(3)} s</dd></div>}
              <div><dt>Target peak</dt><dd>{settings.target_peak_dbfs} dBFS</dd></div>
            </dl>
          )}
          {renderError && <p ref={errorMessage} className="settings-error" role="alert">{renderError}</p>}
          <div className="settings-actions">
            {suggested && <button type="button" className="text-button" disabled={lockedControls || usesSuggestion} onClick={() => selectRange(suggested)}>Use suggested trim</button>}
            {canResetTrim && <button type="button" className="text-button" disabled={lockedControls} onClick={() => {
              selectRange(full);
              trimStartInput.current?.focus();
            }}>Reset trim</button>}
            <button type="button" className="secondary-button" disabled={lockedControls || !settings} onClick={() => void render("preview")}>Prepare preview</button>
            <button type="button" className="primary-button export-button" disabled={lockedControls || !settings} onClick={() => void render("export")}>Export WAV</button>
            <p className="status-line" role="status">
              {!pending && status === "WAV download started." && <span className="check" aria-hidden="true" />}
              {pending === "preview" ? "Preparing preview..." : pending === "export" ? "Preparing WAV..." : status}
            </p>
          </div>
        </section>

        <aside hidden={focused} className="panel findings" aria-labelledby="findings-title">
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
      <div className="workbench-secondary" hidden={focused}>
        <Presets target={validTarget ? peak : null} trimEdges={usesSuggestion} disabled={lockedControls} apply={applyPreset} />
        <Transcript id={analysis.id} />
      </div>
      <MiniPlayer transport={transport} name={name} version={chosen ? "Preview" : liveLabel}
        playing={playing} elapsed={elapsed} duration={duration} length={end - offset} time={clipTime}
        toggle={() => void togglePlayback()} seek={(time) => seek(offset + time)}
        returnToWaveform={() => {
          recordingTitle.current?.focus({ preventScroll: true });
          recordingTitle.current?.scrollIntoView({ block: "start" });
        }} />
    </>
  );
}
