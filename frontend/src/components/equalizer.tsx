import { bands, curveName, curves, dry, hasSpace, type Curve, type Space } from "../lib/equalizer";

const descriptions: Record<string, string> = {
  Flat: "No EQ applied. Try Bass Boost for more punch or Vocal for clearer speech.",
  "Bass Boost": "Adds weight to bass and kick drums.",
  Vocal: "Brings voices forward and lowers rumble.",
  Warm: "Adds body to thin recordings and softens sharp highs.",
  Bright: "Adds detail to dull recordings.",
  Custom: "Your own mix. Choose Flat to reset all five sliders.",
};

type Props = {
  curve: Curve;
  bypass: boolean;
  disabled: boolean;
  change: (curve: Curve, bypass: boolean) => void;
};

export default function Equalizer({ curve, bypass, disabled, change }: Props) {
  const current = curveName(curve);
  return (
    <details className="equalizer">
      <summary>
        <span>Equalizer</span>
        <span className="eq-current">{bypass ? "Bypassed" : current}</span>
      </summary>
      <div className="eq-actions" role="group" aria-label="Equalizer presets">
        {Object.entries(curves).map(([name, values]) => (
          <button type="button" key={name} aria-pressed={!bypass && name === current}
            disabled={disabled} onClick={() => change(values, false)}>{name}</button>
        ))}
        <button type="button" aria-pressed={bypass} disabled={disabled || current === "Flat"}
          onClick={() => change(curve, !bypass)}>Bypass</button>
      </div>
      <p className="eq-description">{bypass ? "EQ is off for playback and export. Press Bypass again to restore your mix." : descriptions[current]}</p>
      <div className="eq-bands">
        {bands.map(({ name, frequency }, index) => {
          const value = curve[index];
          const level = (value > 0 ? "+" : "") + value + " dB";
          return (
            <label key={name}>
              <span>{name} <small>{frequency >= 1000 ? frequency / 1000 + " kHz" : frequency + " Hz"}</small></span>
              <input type="range" min="-9" max="9" step="1" value={value} aria-label={name}
                style={{ "--progress": ((value + 9) / 18 * 100) + "%" } as React.CSSProperties}
                aria-valuetext={level} disabled={disabled} onChange={(event) => {
                  const next = [...curve];
                  next[index] = event.currentTarget.valueAsNumber;
                  change(next, false);
                }} />
              <span className="eq-level">{level}</span>
            </label>
          );
        })}
      </div>
      {!bypass && <p className="settings-help">Adjust while playing. Bypass lets you compare. Active EQ is included in Preview and Export WAV.</p>}
    </details>
  );
}

type RoomProps = {
  space: Space;
  stereo: boolean;
  disabled: boolean;
  change: (space: Space) => void;
};

export function RoomControls({ space, stereo, disabled, change }: RoomProps) {
  const active = hasSpace(space);
  return (
    <details className="room">
      <summary>
        <span>Room &amp; stereo</span>
        <span className="eq-current">{active ? "On" : "Off"}</span>
      </summary>
      <div className="eq-bands">
        <label>
          <span>Reverb</span>
          <input type="range" min="0" max="40" step="1" aria-label="Reverb" aria-valuetext={space.reverb + "%"}
            style={{ "--progress": (space.reverb / 40 * 100) + "%" } as React.CSSProperties}
            value={space.reverb} disabled={disabled}
            onChange={(event) => change({ ...space, reverb: event.currentTarget.valueAsNumber })} />
          <span className="eq-level">{space.reverb}%</span>
        </label>
        <label>
          <span>Stereo width</span>
          <input type="range" min="0" max="150" step="5" aria-label="Stereo width"
            style={{ "--progress": (space.width / 150 * 100) + "%" } as React.CSSProperties}
            aria-valuetext={space.width + "%"} value={space.width} disabled={disabled || !stereo}
            onChange={(event) => change({ ...space, width: event.currentTarget.valueAsNumber })} />
          <span className="eq-level">{stereo ? space.width + "%" : "Mono"}</span>
        </label>
      </div>
      <p className="settings-help">
        Try 10% reverb for a small room. {stereo
          ? "Width starts at 100%. Slide left to center the sound or right to widen it."
          : "Stereo width requires a two-channel recording."}
      </p>
      <div className="room-footer">
        <span>Preview and export keep the selected duration.</span>
        <button className="text-button" type="button" disabled={disabled || !active}
          onClick={() => change(dry)}>Reset effects</button>
      </div>
    </details>
  );
}
