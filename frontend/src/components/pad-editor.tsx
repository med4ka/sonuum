import EffectRack, { RackButton } from "./effect-rack";
import { useMemo, useState, type CSSProperties } from "react";
import { sampleRate, type Pad } from "../lib/kit";
import type { FrameRange } from "../lib/audio";
import TrimHandle from "./trim-handle";

function Peaks({ buffer }: { buffer: AudioBuffer }) {
  const path = useMemo(() => {
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
    const step = buffer.length / 160;
    return Array.from({ length: 160 }, (_, i) => {
      let peak = 0;
      for (const channel of channels) {
        for (let j = Math.floor(i * step); j < (i + 1) * step && j < buffer.length; j++) {
          peak = Math.max(peak, Math.abs(channel[j]));
        }
      }
      const height = Math.min(45, Math.max(.7, peak * 45));
      return "M" + (i * 3 + 1) + " " + (50 - height) + "v" + (2 * height);
    }).join("");
  }, [buffer]);
  return <svg viewBox="0 0 480 100" preserveAspectRatio="none" aria-hidden="true">
    <path d={path} stroke="currentColor" strokeWidth="2" />
  </svg>;
}

type Props = { pad: Pad; update: (settings: Partial<Omit<Pad, "buffer" | "pcm">>) => void };

export default function PadEditor({ pad, update }: Props) {
  const [showEffects, setShowEffects] = useState(false);
  const [draft, setDraft] = useState<{ edge: keyof FrameRange; text: string } | null>(null);
  const { start, end, buffer, pitch, volume } = pad;
  const edges = ["start", "end"] as const;
  const frame = Math.round(Number(draft?.text) * sampleRate);
  const valid = !draft || (draft.text !== "" && (draft.edge === "start" ?
    frame >= 0 && frame < end : frame > start && frame <= buffer.length));

  return <>
    <div className="plot sample-plot">
      <Peaks buffer={buffer} />
      <i style={{ width: start / buffer.length * 100 + "%" }} />
      <i style={{ left: end / buffer.length * 100 + "%", right: 0 }} />
      {edges.map((edge) => <TrimHandle key={edge} edge={edge} range={{ start, end }} frames={buffer.length}
        rate={sampleRate} disabled={false} select={update} />)}
    </div>
    <div className="sample-edges">
      {edges.map((edge) => <label key={edge}>Sample {edge} (s)
        <input type="number" min="0" max={buffer.duration} step="any"
          value={draft?.edge === edge ? draft.text : Number((pad[edge] / sampleRate).toFixed(6))}
          aria-invalid={draft?.edge === edge && !valid}
          onBlur={() => setDraft(null)}
          onChange={(event) => {
            const text = event.target.value;
            setDraft({ edge, text });
            const next = Math.round(Number(text) * sampleRate);
            if (text && (edge === "start" ? next >= 0 && next < end : next > start && next <= buffer.length)) {
              update({ [edge]: next });
            }
          }} />
      </label>)}
    </div>
    {!valid && <p className="settings-error">Choose a start before the end within the sample.</p>}
    <label className="pad-slider">Pitch <span>{pitch > 0 ? "+" : ""}{pitch} st</span>
      <input type="range" min="-12" max="12" aria-label="Pitch" value={pitch}
        style={{ "--progress": ((pitch + 12) / 24 * 100) + "%" } as CSSProperties}
        aria-valuetext={pitch + " semitones"} onChange={(event) => update({ pitch: Number(event.target.value) })} />
    </label>
    <label className="pad-slider">Pad volume <span>{volume}%</span>
      <input type="range" min="0" max="100" aria-label="Pad volume" value={volume}
        style={{ "--progress": volume + "%" } as CSSProperties}
        aria-valuetext={volume + "%"} onChange={(event) => update({ volume: Number(event.target.value) })} />
    </label>
    <div className="kit-row">
      <button className="secondary-button" aria-pressed={pad.reverse} onClick={() => update({ reverse: !pad.reverse })}>Reverse</button>
      <button className="secondary-button" aria-pressed={pad.loop} onClick={() => update({ loop: !pad.loop })}>Loop</button>
      <RackButton effects={pad.effects} open={showEffects} toggle={() => setShowEffects(!showEffects)} />
    </div>
    {showEffects && <EffectRack effects={pad.effects} change={(effects) => update({ effects })} />}
  </>;
}
