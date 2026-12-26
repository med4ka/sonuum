import EffectRack, { RackButton } from "./effect-rack";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { padKeys, stepCount, type Kit, type Lane } from "../lib/kit";
import { hasSound, inMix, stepSeconds } from "../lib/pad-audio";
import { exportBar } from "../lib/mix-export";

type Props = {
  kit: Kit;
  change: (next: Kit) => void;
  download: (file: File) => void;
};

type SliderProps = { label: string; value: number; pan?: boolean; change: (value: number) => void };

function Fader({ label, value, pan = false, change }: SliderProps) {
  const display = pan ? value === 0 ? "Center" : Math.abs(value) + (value < 0 ? " L" : " R") : value + "%";
  return <label className="pad-slider mix-fader">
    {pan ? "Pan" : label === "Master volume" ? "Master volume" : "Volume"} <span>{display}</span>
    <input type="range" data-pan={pan || undefined} min={pan ? -100 : 0} max={100} step={1} value={value}
      style={{ "--progress": (pan ? (100 + value) / 2 : value) + "%" } as CSSProperties}
      aria-label={label} aria-valuetext={display}
      onDoubleClick={pan ? () => change(0) : undefined}
      onChange={(event) => change(event.currentTarget.valueAsNumber)} />
  </label>;
}

export default function Mixer({ kit, change, download }: Props) {
  const { pattern, pads } = kit;
  const [rack, setRack] = useState<number | null>(null);
  const [rendering, setRendering] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const hasSteps = pattern.lanes.some((lane) => lane.steps.some(Boolean));
  const enabled = hasSound(kit);

  useLayoutEffect(() => {
    function cancel() { request.current?.abort(); }
    window.addEventListener("pagehide", cancel);
    return () => {
      window.removeEventListener("pagehide", cancel);
      cancel();
    };
  }, []);

  useLayoutEffect(() => {
    // Offline rendering uses a snapshot. Never download it after the user edits the mix.
    const pending = request.current;
    pending?.abort();
    setNotice(pending ? "Mix changed. Export again to use the new settings." : "");
    setError("");
  }, [kit]);

  function edit(index: number, patch: Partial<Lane>) {
    const lanes = pattern.lanes.slice();
    lanes[index] = { ...lanes[index], ...patch };
    change({ ...kit, pattern: { ...pattern, lanes } });
  }

  async function save() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setRendering(true);
    setError("");
    setNotice("");
    try {
      const { file, gain, peak } = await exportBar(kit, controller.signal);
      if (controller.signal.aborted) return;
      download(file);
      const level = peak === 0 ? "Silent mix." : "Peak " + Number((20 * Math.log10(peak * gain)).toFixed(1)) + " dBFS.";
      setNotice("WAV download started. " + (gain < 1 ?
        "Peak protection reduced the mix by " + (-20 * Math.log10(gain)).toFixed(1) + " dB." : level));
    } catch {
      if (!controller.signal.aborted) setError("Could not export this mix. Try again or save the kit first.");
    } finally {
      request.current = null;
      setRendering(false);
    }
  }

  return <>
    <div className="mix-channels">
      {pads.map((pad, index) => {
        if (!pad) return null;
        const key = padKeys[index];
        const lane = pattern.lanes[index];
        const steps = lane.steps.filter(Boolean).length;
        return <div className="mix-strip" key={key} role="group" aria-label={"Mix pad " + key}>
          <div className="strip-name">
            <strong>Pad {key}</strong>
            <span>{!steps ? "No steps" : !inMix(pattern, index) ? "Muted" : steps === 1 ? "1 step" : steps + " steps"}</span>
          </div>
          <Fader label={"Pad " + key + " volume"} value={pad.volume} change={(volume) => {
            const updated = pads.slice();
            updated[index] = { ...pad, volume };
            change({ ...kit, pads: updated });
          }} />
          <Fader label={"Pad " + key + " pan"} pan value={lane.pan} change={(pan) => edit(index, { pan })} />
          <div className="kit-row strip-actions">
            <RackButton effects={pad.effects} padKey={key} open={rack === index}
              toggle={() => setRack(rack === index ? null : index)} />
            <button className="lane-mute" aria-label={"Mute pad " + key} aria-pressed={lane.muted}
              onClick={() => edit(index, { muted: !lane.muted })}>Mute</button>
            <button className="lane-mute lane-solo" aria-label={"Solo pad " + key} aria-pressed={lane.solo}
              onClick={() => edit(index, { solo: !lane.solo })}>Solo</button>
          </div>
          {rack === index && <EffectRack effects={pad.effects} change={(effects) => {
            const updated = pads.slice();
            updated[index] = { ...pad, effects };
            change({ ...kit, pads: updated });
          }} />}
        </div>;
      })}
    </div>
    <div className="mix-output">
      <Fader label="Master volume" value={pattern.master}
        change={(master) => change({ ...kit, pattern: { ...pattern, master } })} />
      <div className="mix-format">
        <strong>1 bar &middot; {(stepSeconds(pattern) * stepCount).toFixed(2)} s</strong>
        <span>Stereo WAV &middot; 48 kHz &middot; 16-bit</span>
      </div>
      <button className="primary-button" disabled={!enabled || rendering} onClick={() => void save()}>
        {rendering ? "Rendering..." : "Export WAV"}
      </button>
    </div>
    <p className="settings-help" role="status">{!hasSteps ? "Add steps in Sequencer before exporting." :
      !enabled ? "Check volume, mute and solo to enable the mix." :
      notice || "Export starts at step 1 and cuts off sounds at the end of the bar."}</p>
    {error && <p className="error-notice" role="alert">{error}</p>}
  </>;
}
