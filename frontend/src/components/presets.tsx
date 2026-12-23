"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPreset, deletePreset, getPresets, type Preset } from "../lib/adjustments";

type Props = {
  target: number | null;
  trimEdges: boolean;
  disabled: boolean;
  apply: (preset: Preset) => void;
};

export default function Presets({ target, trimEdges, disabled, apply }: Props) {
  const [items, setItems] = useState<Preset[]>([]);
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState("");
  const [status, setStatus] = useState("");
  const [opened, setOpened] = useState(false);
  const request = useRef<AbortController | null>(null);

  async function load(signal: AbortSignal) {
    try {
      setItems(await getPresets(signal));
      setReady(true);
    } catch (error) {
      if (!signal.aborted) setNotice(error instanceof Error ? error.message : "Could not load presets.");
    }
  }

  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => {
      controller.abort();
      request.current?.abort();
    };
  }, [opened]);

  async function update(operation: (signal: AbortSignal) => Promise<void>) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setNotice("");
    setStatus("");
    try {
      await operation(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : "Could not update presets.");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || target === null) return;
    void update(async (signal) => {
      const preset = await createPreset({ name: name.trim(), target_peak_dbfs: target, trim_edges: trimEdges }, signal);
      setItems((previous) => [...previous, preset].sort((a, b) => a.name.localeCompare(b.name)));
      setName("");
      setStatus(`Saved ${preset.name}.`);
    });
  }

  return (
    <details className="panel settings-panel" onToggle={(event) => {
      if (event.currentTarget.open) setOpened(true);
    }}>
      <summary>Presets</summary>
      <p className="settings-help">A preset stores the target peak and whether to use the suggested quiet-edge trim.</p>
      {!ready && !notice && <p role="status">Loading presets...</p>}
      {notice && <p className="error-notice" role="alert">{notice}</p>}
      {!ready && notice && <button className="text-button" type="button" disabled={pending} onClick={() => void update(load)}>Retry presets</button>}
      {ready && (
        <>
          <div className="preset-row">
            <label>Saved preset
              <select aria-label="Saved preset" value={selected} disabled={disabled || pending || items.length === 0} onChange={(event) => setSelected(event.currentTarget.value)}>
                <option value="">{items.length ? "Choose a preset" : "No saved presets"}</option>
                {items.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
              </select>
            </label>
            {selected && (
              <div className="settings-actions">
                <button type="button" className="secondary-button" disabled={disabled || pending} onClick={() => {
                  const preset = items.find((item) => String(item.id) === selected);
                  if (preset) {
                    apply(preset);
                    setStatus(`Applied ${preset.name}.`);
                  }
                }}>Apply preset</button>
                <button type="button" className="text-button" disabled={disabled || pending} onClick={() => {
                  const id = Number(selected);
                  void update(async (signal) => {
                    await deletePreset(id, signal);
                    setItems((previous) => previous.filter((item) => item.id !== id));
                    setSelected("");
                    setStatus("Preset deleted.");
                  });
                }}>Delete preset</button>
              </div>
            )}
          </div>
          <form className="preset-row" onSubmit={save}>
            <label>Preset name
              <input value={name} onChange={(event) => setName(event.currentTarget.value)} maxLength={80} required />
            </label>
            <button type="submit" className="secondary-button" disabled={disabled || pending || !name.trim() || target === null}>Save preset</button>
          </form>
        </>
      )}
      <p className="status-line" role="status">{status}</p>
    </details>
  );
}
