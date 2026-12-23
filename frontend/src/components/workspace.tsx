"use client";

import { useEffect, useRef, useState } from "react";
import { createDemo, maxWavBytes, releaseAnalysis, uploadWav, type Analysis } from "../lib/audio";
import StudioBar from "./studio-bar";
import { MotionConfig } from "framer-motion";
import Editor from "./editor";
import History from "./history";

type Recording = { analysis: Analysis; name: string; url: string };

export default function Workspace() {
  const [history, setHistory] = useState(false);
  const studio = useRef<HTMLDivElement>(null);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [pending, setPending] = useState<"open" | "close" | null>(null);
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const restoreOpenFocus = useRef(false);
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

  useEffect(() => {
    if (!recording && restoreOpenFocus.current) {
      restoreOpenFocus.current = false;
      openButton.current?.focus();
    }
  }, [recording]);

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
      restoreOpenFocus.current = true;
      setRecording(null);
    } catch {
      setNotice("Sonuum could not close the recording. Try again.");
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  }

  return (
    <MotionConfig reducedMotion="user">
      <StudioBar history={history} busy={pending !== null} navigate={(next) => {
        if (next) studio.current?.querySelector("audio")?.pause();
        setHistory(next);
        window.scrollTo(0, 0);
      }} />
      <main className="workspace">
        <div ref={studio} hidden={history}>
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

          <div className="page-heading" hidden={!recording}>
            <h1>Inspect a recording</h1>
            {recording && (
              <button className="secondary-button" type="button" disabled={pending !== null} onClick={() => input.current?.click()}>
                Open WAV
              </button>
            )}
          </div>

          {notice && <p className="error-notice" role="alert">{notice}</p>}
          <p className="status-line" role="status">
            {pending === "open" ? "Analyzing recording..." : pending === "close" ? "Closing recording..." : ""}
          </p>

          {!recording ? (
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
              <div className="dropzone-content">
                <svg className="signal" viewBox="0 0 312 80" aria-hidden="true">
                  {Array.from({ length: 61 }, (_, i) => {
                    const envelope = Math.exp(-(((i - 23) / 9) ** 2)) + .62 * Math.exp(-(((i - 42) / 6) ** 2));
                    const amplitude = Math.round(2 + 36 * envelope * (.34 + .66 * Math.cos(i * 1.29) ** 2));
                    return <path key={i} d={`M${6 + i * 5} ${40 - amplitude}v${2 * amplitude}`} />;
                  })}
                </svg>
                <h1 id="dropzone-title">Drop a WAV here</h1>
                <p>16-bit PCM, mono or stereo. Up to 128 MiB or 10 minutes.</p>
                <div className="open-actions">
                  <button ref={openButton} className="primary-button" type="button" disabled={pending !== null} onClick={() => input.current?.click()}>
                    Open WAV
                  </button>
                  <button className="text-button" type="button" disabled={pending !== null} onClick={() => void openWav(createDemo())}>
                    Try demo
                  </button>
                </div>
              </div>
            </section>
          ) : (
            <Editor key={recording.analysis.id} recording={recording} locked={pending !== null} close={() => void closeRecording()} />
          )}
        </div>
        {history && <History />}
        <footer className="privacy-note">Your audio stays on this device.</footer>
      </main>
    </MotionConfig>
  );
}
