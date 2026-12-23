"use client";

import { useEffect, useRef, useState } from "react";
import { speechIsAvailable, transcribeAudio, type SpeechLanguage } from "../lib/adjustments";

export default function Transcript({ id }: { id: string }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [language, setLanguage] = useState<SpeechLanguage>("auto");
  const [text, setText] = useState<string | null>(null);
  const [checked, setChecked] = useState(0);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [status, setStatus] = useState("");
  const [opened, setOpened] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    void speechIsAvailable(controller.signal).then((available) => {
      if (!controller.signal.aborted) setEnabled(available);
    }).catch(() => {
      if (!controller.signal.aborted) {
        setEnabled(false);
        setNotice("Could not check the local speech engine.");
      }
    });
    return () => {
      controller.abort();
      request.current?.abort();
    };
  }, [checked, opened]);

  async function run() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setNotice("");
    setStatus("");
    try {
      const result = await transcribeAudio(id, language, controller.signal);
      if (!controller.signal.aborted) setText(result);
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : "Transcription failed.");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  async function copyTranscript(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("Transcript copied.");
    } catch {
      setStatus("Select and copy the text from the transcript box.");
    }
  }

  return (
    <details className="panel settings-panel" onToggle={(event) => {
      if (event.currentTarget.open) setOpened(true);
    }}>
      <summary>Transcript</summary>
      <p className="settings-help">Transcribe the original recording without sending it off this device.</p>
      {enabled === null && <p role="status">Checking the local speech engine...</p>}
      {enabled === false && !notice && <p className="settings-help">Set SONUUM_WHISPER_BIN and SONUUM_WHISPER_MODEL to enable offline transcription.</p>}
      {enabled && (
        <div className="preset-row">
          <label>Spoken language
            <select value={language} disabled={pending} onChange={(event) => setLanguage(event.currentTarget.value as SpeechLanguage)}>
              <option value="auto">Detect automatically</option>
              <option value="id">Indonesian</option>
              <option value="en">English</option>
            </select>
          </label>
          <button type="button" className="secondary-button" disabled={pending} onClick={() => void run()}>Transcribe</button>
        </div>
      )}
      {notice && <p className="error-notice" role="alert">{notice}</p>}
      {enabled === false && notice && (
        <button type="button" className="text-button" onClick={() => {
          setNotice("");
          setEnabled(null);
          setChecked((attempt) => attempt + 1);
        }}>Retry speech engine check</button>
      )}
      {text === "" && <p>No speech was detected.</p>}
      {text && (
        <div className="transcript-output">
          <label>Transcribed text<textarea readOnly rows={7} value={text} /></label>
          <button type="button" className="text-button" onClick={() => void copyTranscript(text)}>Copy transcript</button>
        </div>
      )}
      <p className="status-line" role="status">{pending ? "Transcribing locally..." : status}</p>
    </details>
  );
}
