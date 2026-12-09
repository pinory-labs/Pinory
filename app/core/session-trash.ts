import { lstatSync, readdirSync, unlinkSync, type Dirent } from "node:fs";
import { join } from "node:path";

export const sessionTrashRetentionMs = 7 * 24 * 60 * 60 * 1000;
// Archiving refreshes mtime so retention starts when the file enters the trash.
export function pruneSessionTrash(directory: string, now = Date.now()): Set<string> {
  const removed = new Set<string>();
  let entries: Dirent[];
  try { entries = readdirSync(directory, { withFileTypes: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Could not inspect session trash:", error);
    return removed;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    try {
      const path = join(directory, entry.name);
      const info = lstatSync(path);
      if (info.isFile() && info.mtimeMs < now - sessionTrashRetentionMs) {
        unlinkSync(path);
        removed.add(entry.name);
      }
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`Could not remove expired session archive ${entry.name}:`, error);
    }
  }
  return removed;
}
