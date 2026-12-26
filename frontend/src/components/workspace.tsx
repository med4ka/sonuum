"use client";

import { useEffect, useRef, useState } from "react";
import { createDemo, maxWavBytes, releaseAnalysis, UnsupportedWav, uploadWav, type Analysis } from "../lib/audio";
import { convertAudio, type Converted } from "../lib/convert";
import Projects from "./projects";
import Sampler from "./sampler";
import { isKit, unpackKit, type Kit } from "../lib/kit";
import { projectId, readLocal, readLocalKit, saveLocalKit } from "../lib/project-store";
import { unpackProject, projectMatches, type ProjectSource, type Recording } from "../lib/project";
import StudioBar, { type View } from "./studio-bar";
import { MotionConfig } from "framer-motion";
import Editor from "./editor";
import History from "./history";

export default function Workspace() {
  const [view, setView] = useState<View>("Studio");
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [kit, setKit] = useState<Kit | null>(null);
  const [kitStatus, setKitStatus] = useState("");
  const pendingSave = useRef<number | undefined>(undefined);
  const revision = useRef(0);

  function persistKit(next: Kit) {
    window.clearTimeout(pendingSave.current);
    pendingSave.current = undefined;
    const version = ++revision.current;
    void saveLocalKit(next).then(() => {
      if (version === revision.current) setKitStatus("Saved locally");
    }).catch(() => {
      if (version === revision.current) setKitStatus("Local save failed. Download a copy with Save kit.");
    });
  }

  function updateKit(next: Kit | null) {
    if (!next && !canReplaceKit()) return;
    window.clearTimeout(pendingSave.current);
    pendingSave.current = undefined;
    ++revision.current;
    setKit(next);
    setKitStatus(next ? "Saving..." : "");
    if (next) pendingSave.current = window.setTimeout(() => persistKit(next), 300);
  }

  function canReplaceKit() {
    return !kit || kitStatus === "Saved locally" ||
      window.confirm("Your kit has unsaved changes. Continue without a local copy?");
  }

  useEffect(() => {
    if (!kit || kitStatus === "Saved locally") return;
    function flush() {
      if (document.hidden && kit && pendingSave.current !== undefined) persistKit(kit);
    }
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    document.addEventListener("visibilitychange", flush);
    window.addEventListener("beforeunload", warn);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      window.removeEventListener("beforeunload", warn);
    };
  }, [kit, kitStatus]);

  const projectInput = useRef<HTMLInputElement>(null);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [pending, setPending] = useState<"open" | "convert" | "close" | null>(null);
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);
  const ConvertedHeading = recording ? "h2" : "h1";
  const [converted, setConverted] = useState<Converted | null>(null);
  const converter = useRef<HTMLInputElement>(null);
  const downloadButton = useRef<HTMLButtonElement>(null);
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

  useEffect(() => {
    if (converted) downloadButton.current?.focus();
  }, [converted]);

  function downloadFile(file: File) {
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.download = file.name;
    link.href = url;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  async function openAudio(source: File | string, forceConversion = false, portable = false) {
    if (inFlight.current) return;
    const controller = new AbortController();
    request.current = controller;
    inFlight.current = true;
    setNotice("");
    setPending(forceConversion ? "convert" : "open");

    try {
      const localKit = typeof source === "string" && source.endsWith(".kit");
      const portableKit = typeof source !== "string" && !forceConversion &&
        (portable || /\.sonuum$/i.test(source.name)) && await isKit(source);
      if (localKit || portableKit) {
        if (!canReplaceKit()) return;
        try {
          const next = typeof source === "string" ? await readLocalKit(source) :
            await unpackKit(source, projectId() + ".kit");
          updateKit(next);
          setView("Create");
          window.scrollTo(0, 0);
          return;
        } catch {
          throw new Error("Could not read this sampler kit. Try another copy.");
        }
      }
      let opened: ProjectSource | undefined;
      if (typeof source === "string") {
        try {
          opened = await readLocal(source);
        } catch {
          throw new Error("Could not read this local project. Try opening a downloaded copy.");
        }
      } else if (portable || (!forceConversion && /\.sonuum$/i.test(source.name))) {
        opened = await unpackProject(source);
      }
      const file = opened?.file ?? source;
      if (typeof file === "string" || !file.size || file.size > maxWavBytes) {
        throw new Error("Choose a nonempty audio file up to 128 MiB.");
      }
      const header = await file.slice(0, 12).text();
      const wav = header.startsWith("RIFF") && header.endsWith("WAVE");
      if (opened && !wav) throw new Error("The project has no readable WAV.");
      if (forceConversion || !wav) {
        setPending("convert");
        setConverted(await convertAudio(file));
        return;
      }

      let analysis: Analysis;
      try {
        analysis = await uploadWav(file, controller.signal);
      } catch (error) {
        if (opened || !(error instanceof UnsupportedWav) || converted?.file === file) throw error;
        setPending("convert");
        setConverted(await convertAudio(file));
        return;
      }
      if (opened && !projectMatches(opened.project, analysis)) {
        await releaseAnalysis(analysis.id).catch(() => {});
        throw new Error("The project settings do not match its recording.");
      }
      setConverted(null);
      const current: Recording = {
        id: opened?.id ?? projectId(), analysis, file, name: opened?.project.title ?? file.name,
        url: URL.createObjectURL(file), project: opened?.project, local: !!opened?.id,
      };
      setView("Studio");
      window.scrollTo(0, 0);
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
      <StudioBar view={view} busy={pending !== null} navigate={(next) => {
        if (kit && pendingSave.current !== undefined) persistKit(kit);
        setNotice("");
        setView(next);
        window.scrollTo(0, 0);
      }} />
      <main className="workspace">
        <input type="file" ref={projectInput} aria-label="Sonuum project file" accept=".sonuum" hidden
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void openAudio(file, false, true);
          }} />
        <div hidden={view !== "Studio"}>
          <input
            ref={input}
            type="file"
            aria-label="WAV file"
            accept=".wav,audio/wav,audio/x-wav"
            hidden
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void openAudio(file);
            }}
          />

          <input
            ref={converter}
            type="file"
            aria-label="Audio file to convert"
            accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.oga,.opus,.flac,.webm,.aif,.aiff"
            hidden
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void openAudio(file, true);
            }}
          />

          <div className="page-heading" hidden={!recording}>
            <h1>Inspect a recording</h1>
            {recording && (
              <div className="open-actions">
                <button ref={openButton} className="secondary-button" type="button" disabled={pending !== null} onClick={() => input.current?.click()}>Open WAV</button>
                <button className="secondary-button" type="button" disabled={pending !== null} onClick={() => converter.current?.click()}>Convert to WAV</button>
              </div>
            )}
          </div>

          {notice && <p className="error-notice" role="alert">{notice}</p>}
          <p className="status-line" role="status">
            {pending === "convert" ? "Converting audio on this device..." : pending === "open" ? "Analyzing recording..." : pending === "close" ? "Closing recording..." : ""}
          </p>

          {converted && (
            <section className="panel conversion" data-standalone={!recording || undefined} aria-labelledby="converted-name">
              <div>
                <p className="converted-label">Conversion complete</p>
                <ConvertedHeading id="converted-name">{converted.file.name}</ConvertedHeading>
                <p>16-bit PCM WAV &middot; 48 kHz &middot; {converted.channels === 1 ? "Mono" : "Stereo"} &middot; {converted.duration.toFixed(2)} s</p>
              </div>
              <div className="open-actions">
                <button type="button" ref={downloadButton} className="primary-button" onClick={() => downloadFile(converted.file)}>Download WAV</button>
                <button type="button" className="secondary-button" disabled={pending !== null} onClick={() => void openAudio(converted.file)}>Open in Studio</button>
                <button type="button" className="text-button" disabled={pending !== null} onClick={() => {
                  setConverted(null);
                  setNotice("");
                  requestAnimationFrame(() => openButton.current?.focus());
                }}>Dismiss</button>
              </div>
            </section>
          )}

          {!recording && !converted && (
            <section
              className="dropzone"
              data-dragging={dragging || undefined}
              aria-labelledby="dropzone-title"
              aria-busy={pending !== null}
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
                  setNotice("Drop one audio file at a time.");
                  return;
                }
                void openAudio(event.dataTransfer.files[0]);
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
                <h1 id="dropzone-title">Drop audio here</h1>
                <p>Open a WAV, drop a .sonuum project or convert other audio.</p>
                <div className="open-actions">
                  <button ref={openButton} className="primary-button" type="button" disabled={pending !== null} onClick={() => input.current?.click()}>
                    Open WAV
                  </button>
                  <button className="secondary-button" type="button" disabled={pending !== null} onClick={() => converter.current?.click()}>
                    Convert to WAV
                  </button>
                  <button className="text-button" type="button" disabled={pending !== null} onClick={() => void openAudio(createDemo())}>
                    Try demo
                  </button>
                </div>
                <small className="conversion-help">
                  MP3, M4A, FLAC, OGG, WebM and other audio your browser supports.
                  <br />Mono or stereo, up to 128 MiB and 10 minutes. Converts to 16-bit WAV at 48 kHz.
                </small>
              </div>
            </section>
          )}
          {recording && (
            <Editor visible={view === "Studio"} onRange={setSelection} key={recording.url} recording={recording} locked={pending !== null} close={() => void closeRecording()} />
          )}
        </div>
        {view === "Create" && <Sampler key={kit ? "loaded" : "empty"} kit={kit} status={kitStatus} change={updateKit}
          download={downloadFile} studio={recording && selection ? { file: recording.file, ...selection } : null} />}
        {view === "History" && <History />}
        {view === "Projects" && <Projects currentKit={kit?.id} toKit={() => { setNotice(""); setView("Create"); window.scrollTo(0, 0); }} current={recording?.id} busy={pending !== null} notice={notice}
          openFile={() => projectInput.current?.click()} openRecent={(id) => void openAudio(id)}
          back={() => { setNotice(""); setView("Studio"); window.scrollTo(0, 0); }} />}
        <footer className="privacy-note">Your audio stays on this device. Edits save a local copy in Projects.</footer>
      </main>
    </MotionConfig>
  );
}
