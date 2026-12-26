import { useEffect, useMemo, useRef, useState } from "react";
import { maxBars, maxLabel, maxRepeats, maxSections, patternKeys, patternRows, selectSlot, timelineBars, type Section } from "../lib/arrangement";
import { stepCount, type Kit } from "../lib/kit";
import { exportMix } from "../lib/mix-export";
import { arrangementHasSound, runPattern, stepSeconds } from "../lib/pad-audio";

type Props = {
  kit: Kit;
  change: (kit: Kit) => void;
  edit: (kit: Kit) => void;
  audioContext: () => AudioContext;
  download: (file: File) => void;
};

export default function Timeline({ kit, change, edit, audioContext, download }: Props) {
  const { sections, selected } = kit.arrangement;
  const bars = useMemo(() => timelineBars(kit), [kit]);
  const populated = useMemo(() => Array.from(patternKeys, (_, i) =>
    patternRows(kit, i).some((row) => row.some(Boolean))), [kit]);
  const [barIndex, setBarIndex] = useState(-1);
  const [rendering, setRendering] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [removed, setRemoved] = useState<Section[] | null>(null);
  const transport = useRef<ReturnType<typeof runPattern> | null>(null);
  const request = useRef<AbortController | null>(null);
  const running = barIndex >= 0;
  const locked = running || rendering;
  const audible = arrangementHasSound(kit, bars);
  const maxed = sections.length >= maxSections || bars.length >= maxBars;
  const tenths = Math.round(stepSeconds(kit.pattern) * stepCount * bars.length * 10);
  const time = Math.floor(tenths / 600) + ":" + ((tenths % 600) / 10).toFixed(1).padStart(4, "0");

  function stop() {
    transport.current?.stop();
    transport.current = null;
    setBarIndex(-1);
  }

  useEffect(() => {
    function cancel() {
      stop();
      request.current?.abort();
    }
    function hide() { if (document.hidden) stop(); }
    function escape(event: KeyboardEvent) { if (event.key === "Escape") cancel(); }
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("keydown", escape);
    window.addEventListener("pagehide", cancel);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("pagehide", cancel);
      cancel();
    };
  }, []);

  function play() {
    setError("");
    setNotice("");
    function fail() {
      stop();
      setError("Playback failed. Check your audio output and try again.");
    }
    try {
      const ctx = audioContext();
      const current = runPattern(ctx, kit, (step) => setBarIndex(Math.floor(step / stepCount)), fail, { bars, finish: stop });
      transport.current = current;
      setBarIndex(0);
      if (ctx.state === "suspended") void ctx.resume().catch(() => {
        if (transport.current === current) fail();
      });
    } catch {
      fail();
    }
  }

  function update(next: Section[], undo: Section[] | null = null) {
    setNotice("");
    setError("");
    setRemoved(undo);
    change({ ...kit, arrangement: { ...kit.arrangement, sections: next } });
  }

  function modify(index: number, patch: Partial<Section>) {
    update(sections.map((section, i) => i === index ? { ...section, ...patch } : section));
  }

  function move(index: number, to: number) {
    const next = sections.slice();
    [next[index], next[to]] = [next[to], next[index]];
    update(next);
  }

  async function save() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setRendering(true);
    setNotice("");
    setError("");
    try {
      const { file, gain } = await exportMix(kit, controller.signal, bars);
      if (controller.signal.aborted) return;
      download(file);
      setNotice("Arrangement download started." + (gain < 1 ?
        " Peak protection reduced the mix by " + (-20 * Math.log10(gain)).toFixed(1) + " dB." : ""));
    } catch {
      if (!controller.signal.aborted) setError("Could not export this arrangement. Try fewer bars.");
    } finally {
      request.current = null;
      setRendering(false);
    }
  }

  return <section className="panel arrangement" aria-labelledby="arrange-title">
    <div className="sequence-header">
      <div>
        <h2 id="arrange-title">Arrangement</h2>
        <p className="settings-help">{kit.pattern.bpm} BPM &middot; {bars.length} / {maxBars} bars &middot; {time}</p>
      </div>
      <button className="primary-button" disabled={!audible || rendering} onClick={running ? stop : play}>
        <span className={running ? "stop-glyph" : "play-glyph"} aria-hidden="true" />
        {running ? "Stop arrangement" : "Play arrangement"}
      </button>
    </div>
    {bars.length > 0 ? <>
      <ol className="bar-strip" aria-label="Arrangement bars">
        {bars.map(({ slot, section }, i) => <li key={i} data-bar={i + 1} data-empty={!populated[slot]}
          aria-current={barIndex === i ? "step" : undefined} title={sections[section].name || "Section " + (section + 1)}>
          <span>{i + 1}</span><strong>{patternKeys[slot]}</strong>
        </li>)}
      </ol>
      <p className="settings-help">{barIndex >= 0 ?
        (sections[bars[barIndex].section].name || "Section " + (bars[barIndex].section + 1)) + " / Bar " + (barIndex + 1) + " of " + bars.length :
        "Each block is one bar. Editing a pattern updates every section that uses it."}</p>
    </> : <div className="arrange-empty">
      <h3>Start with pattern {patternKeys[selected]}</h3>
      <p className="settings-help">Add a section, give it a name and choose how many bars it plays.</p>
    </div>}
    <div className="arrange-list">
      {sections.map((section, i) => {
        const label = "Section " + (i + 1);
        return <fieldset className="section-row" key={i} aria-label={label} disabled={locked}
          data-current={bars[barIndex]?.section === i}>
          <span className="section-index">{String(i + 1).padStart(2, "0")}</span>
          <label className="section-name">Name
            <input value={section.name} aria-label={label + " name"} maxLength={maxLabel} placeholder={label}
              onChange={(event) => modify(i, { name: event.target.value.replace(/[\u0000-\u001f]/g, "") })} />
          </label>
          <label>Pattern
            <select aria-label={label + " pattern"} value={section.slot}
              onChange={(event) => modify(i, { slot: Number(event.target.value) })}>
              {Array.from(patternKeys, (key, j) => <option key={key} value={j}>{key}{!populated[j] ? " (empty)" : ""}</option>)}
            </select>
          </label>
          <label>Bars
            <select aria-label={label + " bars"} value={section.bars}
              onChange={(event) => modify(i, { bars: Number(event.target.value) })}>
              {Array.from({ length: Math.min(maxRepeats, maxBars - bars.length + section.bars) }, (_, n) =>
                <option key={n} value={n + 1}>{n + 1}</option>)}
            </select>
          </label>
          <div className="section-actions">
            <button className="text-button" onClick={() => edit(selectSlot(kit, section.slot))}>Edit pattern {patternKeys[section.slot]}</button>
            <button aria-label={"Move section " + (i + 1) + " up"} disabled={i === 0} onClick={() => move(i, i - 1)}>&uarr;</button>
            <button aria-label={"Move section " + (i + 1) + " down"} disabled={i === sections.length - 1} onClick={() => move(i, i + 1)}>&darr;</button>
            <button aria-label={"Remove section " + (i + 1)} onClick={() => update(sections.filter((_, j) => j !== i), sections)}>&times;</button>
          </div>
        </fieldset>;
      })}
    </div>
    <div className="kit-row arrangement-actions">
      <button className="secondary-button" disabled={maxed || locked} onClick={() =>
        update([...sections, { name: "", slot: selected, bars: 1 }])}>Add section</button>
      {removed && <button className="text-button" disabled={locked} onClick={() => update(removed)}>Undo removal</button>}
      {maxed && <span className="settings-help">Limit reached ({maxSections} sections or {maxBars} bars).</span>}
    </div>
    <div className="arrangement-export">
      <div className="mix-format">
        <strong>Full arrangement</strong>
        <span>Stereo WAV &middot; 48 kHz &middot; 16-bit</span>
      </div>
      <button className="primary-button" disabled={!audible || locked} onClick={() => void save()}>
        {rendering ? "Rendering..." : "Export arrangement"}
      </button>
    </div>
    <p className="settings-help" role="status">{rendering ? "Preparing the full arrangement. Press Esc to cancel the download." : notice || (bars.length > 0 && !audible ?
      "Choose a pattern with active steps and check the Mixer levels." : "")}</p>
    {error && <p className="error-notice" role="alert">{error}</p>}
  </section>;
}
