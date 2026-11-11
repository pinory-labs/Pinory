import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { serverFilePath } from "../../../extension-runtime/server-files.ts";
import type { PinoryHostApi } from "../../../extension-runtime/pinory-host.ts";
import { listProjectDirectory } from "./project-files.ts";
import type { ProjectFile } from "../ui/types.ts";
export type FileAccess = (path: string, write?: boolean, recursive?: boolean) => Promise<void>;
export function createFileAccess(root: string, enforce: PinoryHostApi["security"]["enforceExecution"]): FileAccess {
  return async (value, write = false, recursive = false) => {
    const path = serverFilePath(root, value, write);
    await enforce({ source: "app", capability: write ? "file-write" : "file-read", resourceKind: "path", resource: path, operation: write ? "files.write" : "files.read" });
    if (serverFilePath(root, value, write) !== path) throw new Error("文件位置已变化，请重试");
    if (recursive && existsSync(path) && statSync(path).isDirectory()) {
      const pending = [path]; let scanned = 0;
      while (pending.length) {
        const directory = pending.pop()!;
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
          if (++scanned > 50_000) throw new Error("目录过大，请分批操作");
          const child = serverFilePath(root, join(directory, entry.name));
          await enforce({ source: "app", capability: write ? "file-write" : "file-read", resourceKind: "path", resource: child, operation: "files.tree" });
          serverFilePath(root, child);
          if (entry.isDirectory()) pending.push(child);
        }
      }
    }
  };
}
/** Check each directory before descending, including private extension data. */
export async function searchFilesAuthorized(root: string, query: string, options: { path?: string; limit?: number; showHidden?: boolean }, access: FileAccess) {
  const pending = [options.path ?? ""], entries: ProjectFile[] = [];
  const needle = query.trim().toLocaleLowerCase(), limit = Math.max(1, Math.min(200, options.limit ?? 200)), start = Date.now();
  let scanned = 0, truncated = false;
  await access(pending[0]!);
  if (!needle) return { entries, scanned, truncated };
  while (pending.length) {
    if (scanned >= 20_000 || Date.now() - start > 1500) { truncated = true; break; }
    const path = pending.pop()!;
    try { await access(path); } catch (error) { if (error instanceof Error && error.name === "AbortError") throw error; continue; }
    let cursor: string | undefined;
    for (;;) {
      const page = listProjectDirectory(root, path, { cursor, limit: 500, showHidden: options.showHidden });
      for (const entry of page.entries) {
        scanned++;
        if (entry.name.toLocaleLowerCase().includes(needle)) entries.push(entry);
        if (entries.length >= limit || scanned >= 20_000) return { entries, scanned, truncated: true };
        if (entry.type === "folder" && ![".git", "node_modules", "runtime", "userdata", "dist", ".vite"].includes(entry.name)) pending.push(entry.path);
      }
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
  }
  return { entries, scanned, truncated };
}
