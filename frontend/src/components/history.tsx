"use client";

import { useEffect, useRef, useState } from "react";
import { clearHistory, getHistory, type HistoryEntry } from "../lib/adjustments";

const visibleEntryLimit = 20;
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

type HistoryResult = { entries: HistoryEntry[]; notice: string };

export default function History() {
  const [current, setResult] = useState<HistoryResult | null>(null);
  const [retry, setRetry] = useState(0);
  const [clearing, setClearing] = useState(false);
  const [clearNotice, setClearNotice] = useState("");
  const clearPending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (clearing) return;
    const request = new AbortController();
    void getHistory(request.signal).then((entries) => {
      if (!request.signal.aborted) setResult({ entries, notice: "" });
    }).catch((error: unknown) => {
      if (!request.signal.aborted) {
        setResult({
          entries: [],
          notice: error instanceof Error ? error.message : "Could not load analysis history.",
        });
      }
    });
    return () => request.abort();
  }, [clearing, retry]);

  async function removeHistory() {
    if (clearPending.current || !current?.entries.length) return;
    if (!window.confirm("Clear all saved analysis measurements from this device?")) return;
    clearPending.current = true;
    heading.current?.focus();
    setClearing(true);
    setClearNotice("");
    try {
      await clearHistory();
      setResult(null);
    } catch (error) {
      setClearNotice(error instanceof Error ? error.message : "Could not clear analysis history.");
    } finally {
      clearPending.current = false;
      setClearing(false);
    }
  }

  return (
    <section className="panel history-panel">
      <h1 ref={heading} tabIndex={-1}>Analysis history</h1>
      <p className="settings-help">History stores measurements and dates. Open Projects to resume an edit. Clearing history keeps your projects.</p>
      {clearNotice && <p className="error-notice" role="alert">{clearNotice}</p>}
      {clearing ? <p role="status">Clearing analysis history...</p>
        : !current ? <p role="status">Loading analysis history...</p>
        : current.notice ? (
          <>
            <p className="error-notice" role="alert">{current.notice}</p>
            <button className="text-button" type="button" onClick={() => {
              setResult(null);
              setRetry((attempt) => attempt + 1);
            }}>Retry history</button>
          </>
        ) : current.entries.length ? (
          <>
            <div className="history-actions">
              <p className="settings-help">Showing {Math.min(visibleEntryLimit, current.entries.length)} of {current.entries.length} saved analyses.</p>
              <button className="text-button" type="button" onClick={() => void removeHistory()}>Clear history</button>
            </div>
            <div className="history-table" tabIndex={0} role="region" aria-label="Analysis measurements">
              <table aria-label="Saved analysis measurements">
                <thead>
                  <tr><th scope="col">Analyzed</th><th scope="col">Duration</th><th scope="col">Sample peak</th><th scope="col">Near full scale</th></tr>
                </thead>
                <tbody>
                  {current.entries.slice(0, visibleEntryLimit).map((entry) => (
                    <tr key={entry.id}>
                      <td>{dateTime.format(entry.created_at_ms)}</td>
                      <td>{entry.duration_seconds.toFixed(3)} s</td>
                      <td>{entry.sample_peak_dbfs === null ? "Silence" : `${entry.sample_peak_dbfs.toFixed(2)} dBFS`}</td>
                      <td>{entry.near_full_scale_samples.toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : <p role="status">No saved analyses.</p>}
    </section>
  );
}
