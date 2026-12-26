import { useEffect, useRef, useState } from "react";
import type { Pad } from "../lib/kit";
import { startPad } from "../lib/pad-audio";
import { createRack } from "../lib/pad-effects";

type Voice = { source: AudioBufferSourceNode; rack: ReturnType<typeof createRack>; timer?: number };

export function usePads(report: (message: string) => void) {
  const context = useRef<AudioContext | null>(null);
  const voices = useRef(new Map<number, Voice>());
  const [playing, setPlaying] = useState<number[]>([]);

  function stop(index?: number) {
    for (const [key, voice] of voices.current) {
      if (index !== undefined && key !== index) continue;
      voice.source.onended = null;
      voice.source.stop();
      voice.source.disconnect();
      window.clearTimeout(voice.timer);
      voice.rack.disconnect();
      voices.current.delete(key);
    }
    setPlaying([...voices.current.keys()]);
  }

  useEffect(() => {
    function close() {
      stop();
      void context.current?.close();
      context.current = null;
    }
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      close();
    };
  }, []);

  function adjust(index: number, pad: Pad) {
    const voice = voices.current.get(index);
    if (!voice) return;
    voice.rack.update(pad.effects, pad.volume);
    voice.source.playbackRate.value = 2 ** (pad.pitch / 12);
  }

  function audioContext() {
    return context.current ??= new AudioContext({ latencyHint: "interactive" });
  }

  function play(index: number, pad: Pad) {
    const toggleOff = pad.loop && voices.current.has(index);
    stop(index);
    if (toggleOff) return;
    try {
      const ctx = audioContext();
      const rack = createRack(ctx, ctx.destination, pad.buffer.numberOfChannels, pad.effects, pad.volume);
      const source = startPad(ctx, pad, 0, pad.loop, rack.input);
      const voice: Voice = { source, rack };
      voices.current.set(index, voice);
      source.onended = () => {
        if (voices.current.get(index) !== voice) return;
        const tail = rack.tailMs();
        if (!tail) stop(index);
        else voice.timer = window.setTimeout(() => {
          if (voices.current.get(index) === voice) stop(index);
        }, tail);
      };
      if (ctx.state === "suspended") void ctx.resume().catch(() => {
        if (voices.current.get(index)?.source !== source) return;
        stop(index);
        report("Audio playback is unavailable. Check your output device.");
      });
      setPlaying([...voices.current.keys()]);
    } catch {
      stop(index);
      report("Could not play this pad. Check your audio output.");
    }
  }

  return { play, stop, adjust, playing, audioContext };
}
