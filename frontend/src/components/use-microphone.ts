import { useEffect, useRef, useState } from "react";
import { sampleLimit } from "../lib/kit";

type Session = {
  recorder?: MediaRecorder;
  stream?: MediaStream;
  interval?: number;
  timeout?: number;
};

function release(session: Session) {
  clearInterval(session.interval);
  clearTimeout(session.timeout);
  session.stream?.getTracks().forEach((track) => track.stop());
}

/** Every capture owns its permission request, recorder, tracks and timers until cancellation or stop. */
export function useMicrophone(receive: (audio: Blob) => void, report: (message: string) => void) {
  const current = useRef<Session | null>(null);
  const [elapsed, setElapsed] = useState<number | null>(null);

  function cancel() {
    const session = current.current;
    if (!session) return;
    current.current = null;
    if (session.recorder?.state === "recording") session.recorder.stop();
    release(session);
    setElapsed(null);
  }

  useEffect(() => {
    window.addEventListener("pagehide", cancel);
    return () => {
      window.removeEventListener("pagehide", cancel);
      cancel();
    };
  }, []);

  function stop() {
    const session = current.current;
    if (session?.recorder?.state === "recording") {
      session.recorder.stop();
      release(session);
    }
  }

  async function start() {
    if (current.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      report("Recording needs a supported browser on localhost or HTTPS.");
      return;
    }
    const session: Session = {};
    current.current = session;
    setElapsed(-1);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      session.stream = stream;
      if (current.current !== session) {
        release(session);
        return;
      }
      const recorder = new MediaRecorder(stream);
      session.recorder = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onerror = () => {
        if (current.current !== session) return;
        cancel();
        report("Recording failed. Check your microphone and try again.");
      };
      recorder.onstop = () => {
        if (current.current !== session) return;
        current.current = null;
        release(session);
        setElapsed(null);
        if (chunks.length) receive(new Blob(chunks, { type: recorder.mimeType }));
        else report("No audio was captured. Try recording again.");
      };
      recorder.start();
      const began = performance.now();
      setElapsed(0);
      session.interval = window.setInterval(() => setElapsed(Math.floor((performance.now() - began) / 1000)), 250);
      session.timeout = window.setTimeout(stop, sampleLimit * 1000);
    } catch {
      if (current.current !== session) return;
      cancel();
      report("Microphone unavailable. Check your device and browser permission.");
    }
  }

  return { start, stop, cancel, elapsed };
}
