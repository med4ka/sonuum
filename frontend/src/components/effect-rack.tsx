import type { CSSProperties } from "react";
import { dryEffects, effectCount, type PadEffects } from "../lib/pad-effects";

type RackProps = { effects: PadEffects; change: (effects: PadEffects) => void };
type ControlProps = {
  label: string; min: number; max: number; value: number;
  unit?: string; change: (value: number) => void;
};

function Control({ label, min, max, value, unit = "", change }: ControlProps) {
  const display = value + unit;
  return <label className="pad-slider fx-slider">{label}<span>{display}</span>
    <input type="range" min={min} max={max} value={value} aria-label={label}
      aria-valuetext={display} style={{ "--progress": (value - min) / (max - min) * 100 + "%" } as CSSProperties}
      onChange={(event) => change(event.currentTarget.valueAsNumber)} />
  </label>;
}

export function RackButton({ effects, padKey, open, toggle }: {
  effects: PadEffects; padKey?: string; open: boolean; toggle: () => void;
}) {
  const count = effectCount(effects);
  return <button className={padKey ? "lane-mute rack-toggle" : "secondary-button rack-toggle"}
    onClick={toggle} aria-expanded={open} aria-label={padKey ? "Effects for pad " + padKey : "Effects"}
    data-enabled={count > 0 && !effects.bypass} title={effects.bypass ? "Effects bypassed" : count + " active effects"}>
    Effects
  </button>;
}

export default function EffectRack({ effects: fx, change }: RackProps) {
  const count = effectCount(fx);
  function update(patch: Partial<PadEffects>) {
    change({ ...fx, ...patch });
  }

  return <section className="effect-rack" aria-label="Pad effects">
    <div className="rack-head">
      <strong>{fx.bypass ? "Bypassed" : count ? count + " active" : "Effects off"}</strong>
      <button className="lane-mute" disabled={!count && !fx.bypass} aria-pressed={fx.bypass}
        onClick={() => update({ bypass: !fx.bypass })}>Bypass effects</button>
      <button className="text-button" onClick={() => change({ ...dryEffects })}>Reset effects</button>
    </div>
    <div className="rack-modules">
      <div className="rack-module">
        <button className="fx-switch" aria-pressed={fx.filter} onClick={() => update({ filter: !fx.filter })}>Filter</button>
        <p className="settings-help">{fx.mode === "lowpass" ? "Soften high frequencies." : "Reduce low rumble."}</p>
        {fx.filter && <>
          <label className="fx-mode">Filter mode
            <select value={fx.mode} onChange={(event) => update({ mode: event.target.value === "lowpass" ? "lowpass" : "highpass" })}>
              <option value="lowpass">Low-pass</option>
              <option value="highpass">High-pass</option>
            </select>
          </label>
          <Control label="Cutoff" min={40} max={18000} unit=" Hz" value={fx.cutoff} change={(cutoff) => update({ cutoff })} />
        </>}
      </div>
      <div className="rack-module">
        <button className="fx-switch" aria-pressed={fx.compressor} onClick={() => update({ compressor: !fx.compressor })}>Compressor</button>
        <p className="settings-help">Even out loud peaks.</p>
        {fx.compressor && <>
          <Control label="Threshold" min={-48} max={0} unit=" dB" value={fx.threshold} change={(threshold) => update({ threshold })} />
          <Control label="Ratio" min={1} max={12} unit=":1" value={fx.ratio} change={(ratio) => update({ ratio })} />
        </>}
      </div>
      <div className="rack-module">
        <button className="fx-switch" aria-pressed={fx.delay} onClick={() => update({ delay: !fx.delay })}>Delay</button>
        <p className="settings-help">Add fading echoes.</p>
        {fx.delay && <>
          <Control label="Delay time" min={40} max={750} unit=" ms" value={fx.time} change={(time) => update({ time })} />
          <Control label="Delay mix" min={0} max={60} unit="%" value={fx.mix} change={(mix) => update({ mix })} />
          <Control label="Repeats" min={1} max={3} value={fx.repeats} change={(repeats) => update({ repeats })} />
        </>}
      </div>
    </div>
  </section>;
}
