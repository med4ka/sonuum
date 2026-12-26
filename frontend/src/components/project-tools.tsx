import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { describeProject, packProject, validTitle, type Edit, type Recording } from "../lib/project";
import { saveLocal } from "../lib/project-store";

type Props = {
  recording: Recording;
  edit: Edit;
  title: string;
  rename: (title: string) => void;
  valid: boolean;
  busy: boolean;
  saveButton: RefObject<HTMLButtonElement | null>;
  undo?: () => void;
  redo?: () => void;
};

export default function ProjectTools({ recording, edit, title, rename, valid, busy, saveButton, undo, redo }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(title);
  const [message, setMessage] = useState(recording.local ? "On this device" : "Autosave on edit");
  const [error, setError] = useState("");
  const latest = useRef(0);
  const previous = useRef<Edit | null>(recording.project && !recording.local ? null : edit);

  function persist(label: string, draft: boolean) {
    const revision = ++latest.current;
    setMessage("Saving...");
    saveLocal(recording.id, describeProject(recording, label, edit), recording.file, draft).then(() => {
      if (revision === latest.current) setMessage(draft ? "Autosaved" : "Saved locally");
    }).catch(() => {
      if (revision === latest.current) setMessage("Autosave unavailable");
    });
  }

  const storeEdit = useEffectEvent(() => {
    if (!valid || previous.current === edit) return;
    const imported = previous.current === null;
    previous.current = edit;
    persist(title, !imported);
  });
  useEffect(() => { storeEdit(); }, [edit, valid]);

  function download() {
    const label = name.trim();
    if (!valid || !validTitle(label)) {
      setError("Use a name without slashes or special filename characters.");
      return;
    }
    try {
      const url = URL.createObjectURL(packProject(describeProject(recording, label, edit), recording.file));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = label + ".sonuum";
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      rename(label);
      persist(label, false);
      dialog.current?.close();
    } catch {
      setError("Could not prepare the project. Check your edit and try again.");
    }
  }

  return (
    <div className="project-tools">
      <div className="edit-history" role="group" aria-label="Edit history">
        {(["Undo", "Redo"] as const).map((action) => {
          const apply = action === "Undo" ? undo : redo;
          return (
            <button type="button" key={action} aria-label={action} title={action}
              disabled={busy || !apply} onClick={apply}>
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path transform={action === "Redo" ? "translate(24 0) scale(-1 1)" : undefined}
                  d="M9 5 3 11l6 6M3 11h11a6 6 0 0 1 6 6v2" />
              </svg>
            </button>
          );
        })}
      </div>
      <span className="save-state" role="status" title="Autosave keeps the audio and edits in this browser. Manage copies in Projects.">
        {!valid ? "Check trim or peak" : message}
      </span>
      <button type="button" ref={saveButton} className="project-save" disabled={busy || !valid}
        onClick={() => {
          setName(title);
          setError("");
          dialog.current?.showModal();
        }}>Save project</button>
      {message === "Autosave unavailable" &&
        <p className="settings-error">Local storage is unavailable. Download a project before leaving.</p>}
      <dialog ref={dialog} className="project-dialog" aria-labelledby="save-title">
        <form onSubmit={(event) => { event.preventDefault(); download(); }}>
          <h2 id="save-title">Save project</h2>
          <p>Keep the original WAV and your edits together in a .sonuum file. Open it on another device to continue.</p>
          <label>Project name
            <input type="text" required maxLength={80} value={name} onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => { setName(event.currentTarget.value); setError(""); }} />
          </label>
          {error && <p className="settings-error" role="alert">{error}</p>}
          <div className="settings-actions">
            <button type="button" className="text-button" onClick={() => dialog.current?.close()}>Cancel</button>
            <button className="primary-button" type="submit">Download project</button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
