/// <reference lib="dom.asynciterable" />

import { kitHeader, packKit, unpackKit, type Kit } from "./kit";
import { validateProject, type Project, type ProjectSource } from "./project";

type Recent = { id: string; project: Project; updated: number; draft: boolean };
type RecentKit = { id: string; project: { title: string; count: number }; updated: number; draft: false };
export type Entry = Recent | RecentKit | { id: string; project: null; updated: number };

export function projectId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function root() {
  const storage = await navigator.storage.getDirectory();
  return storage.getDirectoryHandle("sonuum-projects-v1", { create: true });
}

async function write(handle: FileSystemFileHandle, data: Blob | string) {
  const writer = await handle.createWritable();
  try {
    await writer.write(data);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

// Serialize local reads and writes within this workspace, including pending autosaves.
let queue = Promise.resolve();
function enqueue<T>(operation: () => Promise<T>) {
  const result = queue.then(operation);
  queue = result.then(() => {}, () => {});
  return result;
}

const revisions = new Map<string, symbol>();

/** Commit the audio once, then replace only the small manifest on each edit. */
export function saveLocal(id: string, project: Project, source: File, draft: boolean) {
  // A continuous slider gesture can supersede edits while the audio is being written.
  const revision = Symbol();
  revisions.set(id, revision);
  return enqueue(async () => {
    if (revisions.get(id) !== revision) return;
    revisions.delete(id);
    const metadata = { project: validateProject(project), draft, updated: Date.now() };
    const folder = await root();
    const directory = await folder.getDirectoryHandle(id, { create: true });
    const audio = await directory.getFileHandle("audio.wav", { create: true });
    const size = (await audio.getFile()).size;
    try {
      if (!size) await write(audio, source);
      else if (size !== project.bytes) throw new Error("Source length changed.");
      await write(await directory.getFileHandle("project.json", { create: true }), JSON.stringify(metadata));
    } catch (error) {
      if (!size) await folder.removeEntry(id, { recursive: true }).catch(() => {});
      throw error;
    }
  });
}

async function readMetadata(folder: FileSystemDirectoryHandle, id: string): Promise<Recent> {
  const file = await (await folder.getFileHandle("project.json")).getFile();
  if (file.size > 8192) throw new Error("Invalid project metadata.");
  const data = JSON.parse(await file.text());
  if (!Number.isSafeInteger(data.updated) || typeof data.draft !== "boolean") throw new Error("Invalid project metadata.");
  return { id, project: validateProject(data.project), draft: data.draft, updated: data.updated };
}

export function recentProjects(): Promise<Entry[]> {
  return enqueue(async () => {
    const entries: Entry[] = [];
    const folder = await root();
    for await (const handle of folder.values()) {
      if (handle.kind === "file" && /^[a-f0-9]{32}\.kit$/.test(handle.name)) {
        try {
          const file = await (await folder.getFileHandle(handle.name)).getFile();
          const { title, pads } = await kitHeader(file);
          entries.push({ id: handle.name, project: { title, count: pads.filter(Boolean).length }, updated: file.lastModified, draft: false });
        } catch {
          entries.push({ id: handle.name, project: null, updated: 0 });
        }
        continue;
      }
      if (handle.kind !== "directory" || !/^[a-f0-9]{32}$/.test(handle.name)) continue;
      try {
        entries.push(await readMetadata(await folder.getDirectoryHandle(handle.name), handle.name));
      } catch {
        // Keep a broken entry removable without hiding other recoverable projects.
        entries.push({ id: handle.name, project: null, updated: 0 });
      }
    }
    return entries.sort((a, b) => b.updated - a.updated);
  });
}

export function readLocal(id: string): Promise<ProjectSource> {
  return enqueue(async () => {
    const folder = await (await root()).getDirectoryHandle(id);
    const { project } = await readMetadata(folder, id);
    const file = await (await folder.getFileHandle("audio.wav")).getFile();
    if (file.size !== project.bytes) throw new Error("Incomplete project audio.");
    return { project, file, id };
  });
}

export function removeLocal(id: string) {
  return enqueue(async () => {
    const folder = await root();
    await folder.removeEntry(id, { recursive: true });
  });
}

export function saveLocalKit(kit: Kit) {
  const revision = Symbol();
  revisions.set(kit.id, revision);
  return enqueue(async () => {
    if (revisions.get(kit.id) !== revision) return;
    revisions.delete(kit.id);
    const file = packKit(kit);
    const folder = await root();
    const handle = await folder.getFileHandle(kit.id, { create: true });
    try {
      await write(handle, file);
    } catch (error) {
      if (!(await handle.getFile()).size) await folder.removeEntry(kit.id).catch(() => {});
      throw error;
    }
  });
}

export function readLocalKit(id: string) {
  return enqueue(async () => {
    const handle = await (await root()).getFileHandle(id);
    return unpackKit(await handle.getFile(), id);
  });
}
