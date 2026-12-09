import { lstatSync, opendirSync, type Dir, type Dirent } from 'node:fs';
import { basename, join } from 'node:path';

export type NativeDirectoryEntry = { name: string; directory: boolean; size: number; modifiedAt: string };
export type NativeDirectoryOptions = { limit: number; showHidden?: boolean; directoriesOnly?: boolean; visibleHiddenNames?: readonly string[]; excludeNames?: readonly string[] };

/** Plain OS metadata. No authorization, project resolution or App presentation. */
export function nativeEntryMetadata(path: string): NativeDirectoryEntry {
  const stat = lstatSync(path);
  if (!stat.isFile() && !stat.isDirectory()) throw Object.assign(new Error('请选择普通文件或文件夹'), { code: 'NATIVE_ENTRY_KIND_UNSUPPORTED' });
  return { name: basename(path), directory: stat.isDirectory(), size: stat.isFile() ? stat.size : 0, modifiedAt: stat.mtime.toISOString() };
}

/** One native directory handle. Its owner chooses the execution thread,
 * authority, cursor, expiry and lifetime. No scan or connection until opened. */
export class NativeDirectoryHandle {
  private directory: Dir | undefined;
  private next: Dirent | null | undefined;
  private readonly path: string;
  constructor(path: string) { this.path = path; this.directory = opendirSync(path); }

  read(options: NativeDirectoryOptions): { entries: NativeDirectoryEntry[]; done: boolean } {
    if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 500) throw new Error('Invalid directory page size');
    if (!this.directory) throw new Error('Directory handle is closed');
    const entries: NativeDirectoryEntry[] = [], excluded = new Set(options.excludeNames?.map(name => name.toLowerCase())),
      visible = new Set(options.visibleHiddenNames);
    let scanned = 0, done = false;
    try {
      while (entries.length < options.limit && scanned < 10_000) {
        const item = this.next === undefined ? this.directory.readSync() : this.next; this.next = undefined;
        if (!item) { done = true; break; }
        scanned++;
        if (item.isSymbolicLink() || excluded.has(item.name.toLowerCase())
          || !options.showHidden && item.name.startsWith('.') && !visible.has(item.name)
          || options.directoriesOnly && !item.isDirectory()
          || !item.isFile() && !item.isDirectory()) continue;
        try {
          // lstat prevents following an entry replaced by a symlink since readdir.
          const entry = nativeEntryMetadata(join(this.path, item.name));
          if (!options.directoriesOnly || entry.directory) entries.push(entry);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'ENOENT' || code === 'NATIVE_ENTRY_KIND_UNSUPPORTED') continue;
          throw error;
        }
      }
      if (!done) { this.next = this.directory.readSync(); done = this.next === null; }
      if (done) this.close();
      return { entries, done };
    } catch (error) { try { this.close(); } catch { /* Preserve the read error. */ } throw error; }
  }
  close() {
    const directory = this.directory; this.directory = undefined; this.next = undefined;
    directory?.closeSync();
  }
}
