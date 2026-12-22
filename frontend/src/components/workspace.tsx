"use client";

import { useEffect, useRef, useState } from "react";
import { createDemo, maxWavBytes, releaseAnalysis, uploadWav, type Analysis } from "../lib/audio";
import Editor from "./editor";

type Recording = { analysis: Analysis; name: string; url: string };

export default function Workspace() {
  const [recording, setRecording] = useState<Recording | null>(null);
  const [pending, setPending] = useState<"open" | "close" | null>(null);
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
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
    } catch {
      setNotice("Sonuum could not close the recording. Try again.");
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  }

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
        <Editor key={recording.analysis.id} recording={recording} locked={pending !== null} close={() => void closeRecording()} />
      )}

      <footer className="privacy-note">Your audio stays on this device.</footer>
    </main>
  );
}
