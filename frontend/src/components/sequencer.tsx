import { patternKeys, selectSlot } from "../lib/arrangement";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { emptyPattern, padKeys, stepCount, validTempo, type Kit, type Lane, type Pattern } from "../lib/kit";
import Mixer from "./mixer";
import { hasSound, inMix, runPattern } from "../lib/pad-audio";

type Props = {
  kit: Kit;
  mixer: boolean;
  download: (file: File) => void;
  change: (next: Kit) => void;
  audioContext: () => AudioContext;
};

export default function Sequencer({ kit, change, audioContext, mixer, download }: Props) {
  const { pattern, pads } = kit;
  const [tempo, setTempo] = useState(String(pattern.bpm));
  const [position, setPosition] = useState<number | null>(null);
  const [error, setError] = useState("");
  const transport = useRef<ReturnType<typeof runPattern> | null>(null);
  const [focusedStep, setFocusedStep] = useState(0);
  const grid = useRef<HTMLDivElement>(null);
  const valid = validTempo(Number(tempo));
  const running = position !== null;
  const hasSteps = pattern.lanes.some((lane) => lane.steps.some(Boolean));
  const audible = hasSound(kit);
  const { selected, bank, sections } = kit.arrangement;
  const freeSlot = bank.findIndex((row, i) => row && !row.some(Boolean) && !sections.some((section) => section.slot === i));

  function choosePattern(slot: number, duplicate = false) {
    if (slot === selected) return;
    stop();
    change(selectSlot(kit, slot, duplicate));
  }

  function stop() {
    transport.current?.stop();
    transport.current = null;
    setPosition(null);
  }

  useEffect(() => {
    function key(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") stop();
    }
    function hide() {
      if (document.hidden) stop();
    }
    window.addEventListener("keydown", key);
    window.addEventListener("pagehide", stop);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", hide);
      stop();
    };
  }, []);

  function start() {
    setError("");
    function fail() {
      stop();
      setError("Playback failed. Check your audio output and try again.");
    }
    try {
      const ctx = audioContext();
      const current = runPattern(ctx, kit, setPosition, fail);
      transport.current = current;
      setPosition(0);
      if (ctx.state === "suspended") void ctx.resume().catch(() => {
        if (current === transport.current) fail();
      });
    } catch {
      fail();
    }
  }

  function updateKit(next: Kit) {
    if (!hasSound(next)) stop();
    else transport.current?.update(next);
    change(next);
  }

  function update(next: Pattern) {
    updateKit({ ...kit, pattern: next });
  }

  function editLane(index: number, lane: Lane) {
    const lanes = pattern.lanes.slice();
    lanes[index] = lane;
    update({ ...pattern, lanes });
  }

  function move(event: KeyboardEvent<HTMLButtonElement>) {
    const buttons = Array.from(grid.current!.querySelectorAll<HTMLButtonElement>(".sequence-step"));
    const at = buttons.indexOf(event.currentTarget);
    const width = window.matchMedia("(max-width: 740px)").matches ? stepCount / 2 : stepCount;
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -width, ArrowDown: width };
    if (!(event.key in offsets)) return;
    event.preventDefault();
    buttons[at + offsets[event.key]]?.focus();
  }

  return <section className="panel sequence" aria-labelledby="sequence-title">
    <div className="sequence-header">
      <div>
        <h2 id="sequence-title">{mixer ? "Mixer" : "Beat sequencer"}</h2>
        <p className="settings-help">{mixer ? "Pattern " + patternKeys[selected] + " plays here. Mixer settings apply to all patterns." : "Tap steps to place each sample. The bar repeats after step 16."}</p>
      </div>
      <div className="kit-row">
        <label className="tempo">Tempo (BPM)
          <input type="number" min={40} max={240} step={1} value={tempo} aria-invalid={!valid}
            onBlur={() => setTempo(String(pattern.bpm))}
            onChange={(event) => {
              const bpm = event.currentTarget.valueAsNumber;
              setTempo(event.currentTarget.value);
              if (validTempo(bpm)) update({ ...pattern, bpm });
            }} />
        </label>
        <button className="primary-button" disabled={!running && (!valid || !audible)} onClick={running ? stop : start}>
          <span className={running ? "stop-glyph" : "play-glyph"} aria-hidden="true" />
          {running ? "Stop pattern" : "Play pattern"}
        </button>
      </div>
    </div>
    {!valid && <p className="settings-error">Use a whole number from 40 to 240 BPM.</p>}
    {error && <p role="alert" className="error-notice">{error}</p>}
    {mixer ? <Mixer kit={kit} change={updateKit} download={download} /> : <>
      <div className="pattern-bank">
        <div className="pattern-slots" role="group" aria-label="Patterns">
          {Array.from(patternKeys, (key, i) => (
            <button key={key} aria-label={"Pattern " + key} aria-pressed={selected === i}
              data-filled={bank[i]?.some(Boolean) ?? hasSteps} onClick={() => choosePattern(i)}>{key}</button>
          ))}
        </div>
        <button className="secondary-button" disabled={!hasSteps || freeSlot < 0}
          onClick={() => choosePattern(freeSlot, true)}>Duplicate pattern</button>
      </div>
      <div ref={grid} className="sequence-grid">
        {pads.map((pad, index) => {
          if (!pad) return null;
          const lane = pattern.lanes[index];
          const key = padKeys[index];
          return <div className="sequence-lane" role="group" aria-label={"Pad " + key} key={index} data-muted={!inMix(pattern, index)}>
            <div className="lane-title">
              <strong>Pad {key}{lane.solo && <small className="solo-mark"> S</small>}</strong>
              <button className="lane-mute" aria-label={"Mute pad " + key} aria-pressed={lane.muted}
                onClick={() => editLane(index, { ...lane, muted: !lane.muted })}>Mute</button>
            </div>
            <div className="sequence-cells">
              {lane.steps.map((on, step) => (
                <button key={step} className="sequence-step" aria-label={"Pad " + key + ", step " + (step + 1)}
                  tabIndex={focusedStep === step ? 0 : -1} onFocus={() => setFocusedStep(step)}
                  aria-pressed={on} aria-current={position === step ? "step" : undefined} onKeyDown={move}
                  onClick={() => {
                    const steps = lane.steps.slice();
                    steps[step] = !on;
                    editLane(index, { ...lane, steps });
                  }}>{step + 1}</button>
              ))}
            </div>
          </div>;
        })}
      </div>
      <div className="sequence-footer">
        <span>{running ? "Step " + (position + 1) + " / 16" : hasSteps && !audible ? "Check mixer levels, mute and solo" : "4 beats \u00b7 16 steps"}</span>
        <button className="text-button" disabled={!hasSteps} onClick={() => {
          if (window.confirm("Clear all steps in pattern " + patternKeys[selected] + "? Other patterns and mixer settings will stay.")) {
            const cleared = emptyPattern(pattern.bpm);
            update({ ...pattern, lanes: cleared.lanes.map((lane, i) => ({ ...pattern.lanes[i], steps: lane.steps })) });
          }
        }}>Clear pattern</button>
      </div>
      <p className="settings-help">Each step plays the pad once, using its trim, pitch, volume and reverse settings. Esc stops playback.</p>
    </>}
  </section>;
}
