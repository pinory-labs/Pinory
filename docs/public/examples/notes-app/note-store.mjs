import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const listeners = new Map();
export function onNoteChanged(context, listener) {
  const key = file(context);
  if (!listeners.has(key)) listeners.set(key, new Set());
  listeners.get(key).add(listener);
}

function file(context) {
  if (!context.pinory.data.project) throw new Error("Project data directory is unavailable in this execution context");
  return join(context.pinory.data.project, "note.json");
}
export function readNote(context) {
  const path = file(context);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { text: "", revision: "empty" };
}
export function saveNote(context, input) {
  if (typeof input.text !== "string" || input.text.length > 100000 || typeof input.expectedRevision !== "string") throw new Error("Invalid note input");
  if (input.expectedRevision !== readNote(context).revision)
    throw Object.assign(new Error("笔记已有更新，请保留草稿并重新读取。"), { code: "NOTE_CONFLICT" });
  const value = { text: input.text, revision: randomUUID() }, path = file(context);
  mkdirSync(context.pinory.data.project, { recursive: true });
  const stage = join(context.pinory.data.project, `${randomUUID()}.tmp`);
  writeFileSync(stage, JSON.stringify(value)); renameSync(stage, path);
  return value;
}
export async function notifyNoteChanged(context) {
  // Notification failure does not undo a completed save or invite a retry.
  await Promise.allSettled([...(listeners.get(file(context)) ?? [])].map(listener => Promise.resolve().then(listener)));
  await context.pinory.extensions.notifyDataChanged().catch(() => {});
}
