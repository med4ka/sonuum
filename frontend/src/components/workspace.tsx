"use client";

import { useEffect, useRef, useState } from "react";
import { createDemo, formatTime, maxWavBytes, releaseAnalysis, uploadWav, type Analysis } from "../lib/audio";
import Waveform from "./waveform";

type Recording = { analysis: Analysis; name: string; url: string };

export default function Workspace() {
  const [recording, setRecording] = useState<Recording | null>(null);
  const [pending, setPending] = useState<"open" | "close" | null>(null);
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const active = useRef<Recording | null>(null);
  const request = useRef<AbortController | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    function leave(event: PageTransitionEvent) {
      if (event.persisted) return;
      request.current?.abort();
      const current = active.current;
      if (current) {
        URL.revokeObjectURL(current.url);
        void releaseAnalysis(current.analysis.id).catch(() => {});
      }
    }

    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, []);

  async function openWav(file: File) {
    if (inFlight.current) return;
    if (!file.name.toLowerCase().endsWith(".wav")) {
      setNotice("Choose a WAV recording.");
      return;
    }
    if (file.size === 0 || file.size > maxWavBytes) {
      setNotice("Choose a nonempty WAV up to 128 MiB.");
      return;
    }

    const controller = new AbortController();
    request.current = controller;
    inFlight.current = true;
    setNotice("");
    setPending("open");

    try {
      const analysis = await uploadWav(file, controller.signal);
      const current = { analysis, name: file.name, url: URL.createObjectURL(file) };
      const previous = active.current;
      active.current = current;
      setRecording(current);
      setPosition(0);
      setPlaying(false);
      if (previous) {
        URL.revokeObjectURL(previous.url);
        void releaseAnalysis(previous.analysis.id).catch(() => {
          setNotice("The previous session could not be released.");
        });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setNotice(error instanceof Error ? error.message : "Sonuum could not open the recording.");
      }
    } finally {
      request.current = null;
      inFlight.current = false;
      setPending(null);
    }
  }

  async function closeRecording() {
    const current = active.current;
    if (!current || inFlight.current) return;
    inFlight.current = true;
    setPending("close");
    setNotice("");
    try {
      await releaseAnalysis(current.analysis.id);
      URL.revokeObjectURL(current.url);
      active.current = null;
      setRecording(null);
      setPosition(0);
      setPlaying(false);
    } catch {
      setNotice("Sonuum could not close the recording. Try again.");
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  }

  function seek(next: number) {
    const player = audio.current;
    if (!player || !recording) return;
    const end = recording.analysis.duration_seconds;
    player.currentTime = Math.max(0, Math.min(end, next));
    setPosition(player.currentTime);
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

  const analysis = recording?.analysis;
  const keep = analysis?.suggested_frames;
  const quietWarning = analysis && keep
    ? `Suggested keep range: ${(keep.start / analysis.sample_rate).toFixed(2)} to ${(keep.end / analysis.sample_rate).toFixed(2)} s.`
    : null;

  return (
    <main className="workspace">
      <input
        ref={input}
        type="file"
        aria-label="WAV file"
        accept=".wav,audio/wav,audio/x-wav"
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void openWav(file);
        }}
      />

      <div className="page-heading">
        <div>
          <h1>Inspect a recording</h1>
          <p>Check levels and quiet edges before you share.</p>
        </div>
        {recording && (
          <button className="primary-button" type="button" disabled={pending !== null} onClick={() => input.current?.click()}>
            Open WAV
          </button>
        )}
      </div>

      {notice && <p className="error-notice" role="alert">{notice}</p>}
      <p className="status-line" role="status">
        {pending === "open" ? "Analyzing recording..." : pending === "close" ? "Closing recording..." : ""}
      </p>

      {!recording || !analysis ? (
        <section
          className="dropzone"
          data-dragging={dragging || undefined}
          aria-labelledby="dropzone-title"
          aria-busy={pending === "open"}
          onDragOver={(event) => {
            event.preventDefault();
            if (!inFlight.current && event.dataTransfer.types.includes("Files")) {
              event.dataTransfer.dropEffect = "copy";
              setDragging(true);
            }
          }}
          onDragLeave={(event) => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
              setDragging(false);
            }
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            if (event.dataTransfer.files.length !== 1) {
              setNotice("Drop one WAV recording at a time.");
              return;
            }
            void openWav(event.dataTransfer.files[0]);
          }}
        >
          <div className="empty-timeline" aria-hidden="true">
            <span /><span /><span /><span /><span /><span /><span />
          </div>
          <div className="dropzone-content">
            <h2 id="dropzone-title">Drop a WAV here</h2>
            <p>16-bit PCM &middot; Mono or stereo &middot; Up to 128 MiB or 10 minutes</p>
            <div className="open-actions">
              <button className="primary-button" type="button" disabled={pending !== null} onClick={() => input.current?.click()}>
                Open WAV
              </button>
              <button className="text-button" type="button" disabled={pending !== null} onClick={() => void openWav(createDemo())}>
                Try demo
              </button>
            </div>
          </div>
        </section>
      ) : (
        <div className="recording-grid">
          <section className="panel editor" aria-labelledby="recording-title">
            <div className="recording-header">
              <div>
                <h2 id="recording-title">{recording.name}</h2>
                <p>PCM WAV &middot; {analysis.channels === 2 ? "Stereo" : "Mono"} &middot; {analysis.sample_rate / 1000} kHz</p>
              </div>
              <button className="text-button close-button" type="button" disabled={pending !== null} onClick={() => void closeRecording()}>
                Close recording
              </button>
            </div>

            <Waveform analysis={analysis} position={position} seek={seek} />
            <audio
              key={analysis.id}
              ref={audio}
              src={recording.url}
              preload="metadata"
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
              onError={() => setNotice("Playback is unavailable for this recording.")}
            />
            <div className="transport">
              <button
                type="button"
                className="play-button"
                aria-label={playing ? "Pause recording" : "Play recording"}
                onClick={() => void togglePlayback()}
              >
                <span className={playing ? "pause-glyph" : "play-glyph"} aria-hidden="true" />
              </button>
              <span className="elapsed">{formatTime(position)} / {formatTime(analysis.duration_seconds)}</span>
              <input
                type="range"
                min="0"
                max={analysis.duration_seconds}
                step="0.01"
                value={Math.min(position, analysis.duration_seconds)}
                aria-label="Playback position"
                aria-valuetext={`${formatTime(position)} of ${formatTime(analysis.duration_seconds)}`}
                onChange={(event) => seek(event.currentTarget.valueAsNumber)}
              />
            </div>
          </section>

          <aside className="panel findings" aria-labelledby="findings-title">
            <h2 id="findings-title">Findings</h2>
            <dl>
              <div><dt>Sample peak</dt><dd>{analysis.sample_peak_dbfs === null ? "Silence" : `${analysis.sample_peak_dbfs.toFixed(2)} dBFS`}</dd></div>
              <div><dt>Duration</dt><dd>{analysis.duration_seconds.toFixed(3)} s</dd></div>
              <div><dt>Near full scale</dt><dd>{analysis.near_full_scale_samples.toLocaleString("en-US")}{analysis.near_full_scale_samples ? " samples" : ""}</dd></div>
            </dl>
            {analysis.near_full_scale_samples > 0 && <p className="finding-note"><strong>Possible clipping</strong></p>}
            {quietWarning && <div className="finding-note"><strong>Quiet edges detected</strong><p>{quietWarning}</p></div>}
          </aside>
        </div>
      )}

      <footer className="privacy-note">Your audio stays on this device.</footer>
    </main>
  );
}
