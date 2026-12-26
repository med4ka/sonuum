import Timeline from "./timeline";
import { emptyArrangement } from "../lib/arrangement";
import { useEffect, useRef, useState } from "react";
import { emptyLane, emptyPattern, loadSample, packKit, padKeys, sampleRate, type Kit, type Pad } from "../lib/kit";
import { projectId } from "../lib/project-store";
import { validTitle } from "../lib/project";
import Sequencer from "./sequencer";
import PadEditor from "./pad-editor";
import { useMicrophone } from "./use-microphone";
import { usePads } from "./use-pads";

type Props = {
  kit: Kit | null;
  status: string;
  change: (next: Kit | null) => void;
  download: (file: File) => void;
  studio: { file: File; start: number; end: number } | null;
};

const emptyPads: Kit["pads"] = Array(padKeys.length).fill(null);

export default function Sampler({ kit, status, change, download, studio }: Props) {
  const pads = kit?.pads ?? emptyPads;
  const [view, setView] = useState<"Pads" | "Sequencer" | "Mixer" | "Timeline">("Pads");
  const sequence = view !== "Pads";
  const [index, setIndex] = useState(() => Math.max(0, pads.findIndex(Boolean)));
  const [name, setName] = useState(kit?.title ?? "Untitled kit");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const active = useRef(false);
  const { playing, play, adjust, stop, audioContext } = usePads(setError);
  const mic = useMicrophone((audio) => void load(audio), setError);
  const busy = loading || mic.elapsed !== null;
  const pad = pads[index];
  const title = name.trim();
  const count = pads.filter(Boolean).length;
  const valid = validTitle(title);

  useEffect(() => {
    active.current = true;
    heading.current?.focus({ preventScroll: true });
    return () => { active.current = false; };
  }, []);

  function replace(next: Pad | null) {
    stop(index);
    const updated = pads.slice();
    updated[index] = next;
    const pattern = kit?.pattern ?? emptyPattern();
    const lanes = pattern.lanes.slice();
    const arrangement = kit?.arrangement ?? emptyArrangement();
    const bank = next ? arrangement.bank : arrangement.bank.map((row) =>
      row && row.map((mask, i) => i === index ? 0 : mask));
    if (!next) lanes[index] = emptyLane();
    change({ id: kit?.id ?? projectId() + ".kit", title: valid ? title : kit?.title ?? "Untitled kit",
      pads: updated, arrangement: { ...arrangement, bank }, pattern: { ...pattern, lanes } });
  }

  function trigger(key: number) {
    if (busy) return;
    setError("");
    setIndex(key);
    const sample = pads[key];
    if (sample) play(key, sample);
  }

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (sequence || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      if (event.key === "Escape") {
        stop();
        mic.cancel();
        return;
      }
      if (event.target instanceof HTMLElement &&
        (event.target.isContentEditable || event.target.matches("input:not([type=range]), textarea, select"))) return;
      if (event.key.length !== 1) return;
      const key = padKeys.indexOf(event.key.toUpperCase());
      if (key < 0 || busy) return;
      event.preventDefault();
      trigger(key);
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });

  async function load(source: Blob, range?: Props["studio"]) {
    setLoading(true);
    setError("");
    try {
      const sample = await loadSample(source, range ?? undefined);
      if (active.current) replace(sample);
    } catch (reason) {
      if (active.current) setError(reason instanceof Error ? reason.message : "Unable to load this audio.");
    } finally {
      if (active.current) setLoading(false);
    }
  }

  return <section className="sampler">
    <div className="page-heading">
      <h1 tabIndex={-1} ref={heading}>Sampler</h1>
      <div className="kit-row">
        {kit && <button className="text-button" disabled={busy} onClick={() => {
          stop();
          change(null);
        }}>Close kit</button>}
        <button className="primary-button" disabled={busy || !kit || !valid || !count}
          onClick={() => kit && download(packKit(kit))}>Save kit</button>
      </div>
    </div>
    <div className="kit-switch">
      <div role="group" aria-label="Create view">
        <button aria-pressed={!sequence} onClick={() => setView("Pads")}>Pads</button>
        <button aria-pressed={view === "Sequencer"} disabled={busy || !count} title={!count ? "Load a sample to start a pattern" : undefined}
          onClick={() => { stop(); setView("Sequencer"); }}>Sequencer</button>
        <button aria-pressed={view === "Mixer"} disabled={busy || !count}
          onClick={() => { stop(); setView("Mixer"); }}>Mixer</button>
        <button aria-pressed={view === "Timeline"} disabled={busy || !count}
          onClick={() => { stop(); setView("Timeline"); }}>Timeline</button>
      </div>
      {!count && <span className="settings-help">Add a sample to start building a pattern.</span>}
      {sequence && <span className="settings-help" role="status">{status}</span>}
    </div>
    {view === "Timeline" && kit ? <Timeline kit={kit} change={change} audioContext={audioContext} download={download}
      edit={(next) => { change(next); setView("Sequencer"); }} /> :
    sequence && kit ? <Sequencer mixer={view === "Mixer"} download={download} kit={kit} change={change} audioContext={audioContext} /> :
    <div className="kit-layout">
      <section className="panel kit-bank" aria-label="Kit">
        <div className="kit-row">
          <input aria-label="Kit name" value={name} maxLength={80} disabled={busy} aria-invalid={!valid}
            onChange={(event) => {
              const value = event.target.value;
              setName(value);
              if (kit && validTitle(value.trim())) change({ ...kit, title: value.trim() });
            }} />
          <button className="secondary-button" disabled={!playing.length} onClick={() => stop()}>Stop all</button>
        </div>
        {!valid && <p className="settings-error">Enter a kit name without special filename characters or a trailing period.</p>}
        <div className="pad-grid" role="group" aria-label="Sample pads">
          {pads.map((sample, i) => {
            const seconds = sample ? (sample.end - sample.start) / sampleRate / 2 ** (sample.pitch / 12) : 0;
            const duration = seconds.toFixed(2) + " s";
            return <button key={i} aria-pressed={i === index} data-playing={playing.includes(i) || undefined}
              aria-label={"Pad " + padKeys[i] + (sample ? " " + duration + (sample.loop ? ", looping" : "") : ", empty")}
              aria-keyshortcuts={padKeys[i]} disabled={busy} data-loaded={!!sample} onClick={() => trigger(i)}>
              <b>{padKeys[i]}</b>{" "}<span>{sample ? duration : "+"}</span>
            </button>;
          })}
        </div>
        <div className="kit-row kit-status">
          <span>{count} / 16 pads</span><span role="status">{valid && status}</span>
        </div>
        <p className="settings-help">Tap a pad or press its key to play. Tap a loop again to stop it. Esc stops all pads.</p>
      </section>
      <section className="panel kit-editor" aria-labelledby="pad-title">
        <div className="kit-row">
          <div className="kit-row">
            <h2 id="pad-title">Pad {padKeys[index]}</h2>
            {pad && <button className="play-button" disabled={busy} aria-label={playing.includes(index) ? "Stop pad" : "Play pad"}
              onClick={() => playing.includes(index) ? stop(index) : play(index, pad)}>
              <span className={playing.includes(index) ? "stop-glyph" : "play-glyph"} aria-hidden="true" />
            </button>}
          </div>
          {pad && <button className="text-button" disabled={busy} onClick={() => {
            setError("");
            replace(null);
          }}>Clear pad</button>}
        </div>
        <input hidden type="file" ref={picker} aria-label="Sample file" accept="audio/*,.wav,.mp3,.flac,.ogg,.m4a,.webm"
          disabled={busy} onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void load(file);
          }} />
        {error && <p className="error-notice" role="alert">{error}</p>}
        {mic.elapsed !== null ? <div className="kit-row">
          <span role="status">{mic.elapsed < 0 ? "Waiting for permission..." : "Recording " + mic.elapsed + " / 30 s"}</span>
          {mic.elapsed >= 0 && <button className="primary-button" onClick={mic.stop}>Stop recording</button>}
          <button className="text-button" onClick={mic.cancel}>Cancel</button>
        </div> : <>
          {!pad && <div className="sample-empty">
            <h3>{count ? "Add a sound to this pad" : "Add your first sound"}</h3>
            <p className="settings-help">Load a short clip or record with your microphone. Trim and tune it here.</p>
          </div>}
          <div className="kit-row kit-sources">
            <button className={pad ? "secondary-button" : "primary-button"} disabled={loading}
              onClick={() => picker.current?.click()}>{pad ? "Replace file" : "Load file"}</button>
            <button className="secondary-button" disabled={loading} onClick={() => {
              stop();
              setError("");
              void mic.start();
            }}>Record</button>
            {studio && <button className="text-button" disabled={loading}
              onClick={() => void load(studio.file, studio)}>Use Studio trim</button>}
          </div>
          <p className="settings-help" role="status">{loading ? "Loading sample..." :
            "Mono or stereo, up to 30 seconds and 128 MiB." + (studio ? " Studio uses the original audio before effects." : "")}</p>
          {pad && !loading && <PadEditor key={index} pad={pad} update={(patch) => {
            if (!kit) return;
            const next = { ...pad, ...patch };
            if ("pitch" in patch || "volume" in patch || "effects" in patch) adjust(index, next);
            else stop(index);
            const updated = pads.slice();
            updated[index] = next;
            change({ ...kit, pads: updated });
          }} />}
        </>}
      </section>
    </div>}
  </section>;
}
