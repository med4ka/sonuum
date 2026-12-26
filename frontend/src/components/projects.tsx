import { useEffect, useRef, useState } from "react";
import { formatTime } from "../lib/audio";
import { recentProjects, removeLocal, type Entry } from "../lib/project-store";

type Props = {
  current?: string;
  currentKit?: string;
  toKit: () => void;
  busy: boolean;
  notice: string;
  openFile: () => void;
  openRecent: (id: string) => void;
  back: () => void;
};

export default function Projects({ current, currentKit, toKit, busy, notice, openFile, openRecent, back }: Props) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const blocked = busy || removing;

  useEffect(() => {
    let active = true;
    heading.current?.focus({ preventScroll: true });
    recentProjects().then((items) => {
      if (active) setEntries(items);
    }).catch(() => {
      if (active) setError("Local storage is unavailable. You can still open a .sonuum file.");
    });
    return () => { active = false; };
  }, []);

  async function remove(id: string) {
    if (!window.confirm("Remove this local project and its audio? Downloaded files will stay on your device.")) return;
    setRemoving(true);
    setError("");
    try {
      await removeLocal(id);
      setEntries((items) => items?.filter((item) => item.id !== id) ?? []);
      heading.current?.focus({ preventScroll: true });
    } catch {
      setError("Could not remove the local copy. Try again.");
    } finally {
      setRemoving(false);
    }
  }

  return (
    <section className="projects">
      <div className="page-heading">
        <h1 ref={heading} tabIndex={-1}>Projects</h1>
        <button className="primary-button" type="button" disabled={blocked} onClick={openFile}>Open project</button>
      </div>
      <p className="settings-help">Autosave keeps your audio and edits in this browser. Download a .sonuum file to move a project or keep a backup.</p>
      {(notice || error) && <p className="error-notice" role="alert">{notice || error}</p>}
      {busy && <p role="status">Opening project...</p>}
      {!entries && !error && <p role="status">Loading projects...</p>}
      {entries && (
        <div className="panel project-list">
          <h2>{entries.length ? "Recent projects" : "No recent projects"}</h2>
          {!entries.length && <>
            <p className="settings-help">Open a .sonuum file or add audio in Studio or Create to start your first project.</p>
            <button className="text-button" type="button" disabled={blocked} onClick={back}>Go to Studio</button>
          </>}
          {entries.map((entry) => (
            <div className="project-entry" key={entry.id}>
              <div>
                <h3>{entry.project?.title ?? "Unreadable project"}</h3>
                {entry.project && <p>
                  {"count" in entry.project ? "Sampler kit \u00b7 " + entry.project.count + " / 16 pads" :
                    <>{formatTime(entry.project.frames / entry.project.rate)} &middot; {entry.project.channels === 1 ? "Mono" : "Stereo"}</>}
                  {" \u00b7 "}{new Date(entry.updated).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                </p>}
              </div>
              <div className="entry-actions">
                {currentKit === entry.id
                  ? <button className="secondary-button" type="button" disabled={blocked} onClick={toKit}>Return to Create</button>
                  : current === entry.id
                  ? <button className="secondary-button" type="button" disabled={blocked} onClick={back}>Return to Studio</button>
                  : <>
                    {entry.project && <button className="secondary-button" type="button" disabled={blocked}
                      onClick={() => openRecent(entry.id)}>{entry.draft ? "Recover draft" : "Open"}</button>}
                    <button className="text-button" type="button" disabled={blocked} onClick={() => void remove(entry.id)}>Remove</button>
                  </>}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
