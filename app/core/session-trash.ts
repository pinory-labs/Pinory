import { lstatSync, readdirSync, unlinkSync, type Dirent } from "node:fs";
import { join } from "node:path";

const retentionMs = 7 * 24 * 60 * 60 * 1000;
// Archiving refreshes mtime so retention starts when the file enters the trash.
export function pruneSessionTrash(directory: string, now = Date.now()): void {
  let entries: Dirent[];
  try { entries = readdirSync(directory, { withFileTypes: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Could not inspect session trash:", error);
    return;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    try {
      const path = join(directory, entry.name);
      const info = lstatSync(path);
      if (info.isFile() && info.mtimeMs < now - retentionMs) unlinkSync(path);
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`Could not remove expired session archive ${entry.name}:`, error);
    }
  }
}
