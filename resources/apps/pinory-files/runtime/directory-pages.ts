import { randomUUID } from 'node:crypto';
import { NativeDirectoryHandle } from '../../../extension-runtime/native-directory.ts';

type Entry = { project: string; path: string; showHidden: boolean; directoriesOnly: boolean; directory: NativeDirectoryHandle; timer?: ReturnType<typeof setTimeout> };

/** App-local native handles, not a Host API or an authorization cache. The
 * caller checks access again for every page. Only the current page is sorted. */
export class AppDirectoryPages {
  private readonly cursors = new Map<string, Entry>();
  private readonly maximum: number;
  private readonly idleMs: number;
  constructor(maximum = 8, idleMs = 20_000) {
    if (!Number.isSafeInteger(maximum) || maximum < 1 || !Number.isFinite(idleMs) || idleMs <= 0)
      throw new Error('Invalid App directory handle limits');
    this.maximum = maximum; this.idleMs = idleMs;
  }

  read(project: string, path: string, options: { cursor?: string; limit: number; showHidden?: boolean; directoriesOnly?: boolean }) {
    const { cursor, limit } = options, showHidden = options.showHidden === true, directoriesOnly = options.directoriesOnly === true;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error('Invalid directory page size');
    let entry: Entry;
    if (cursor !== undefined) {
      const found = this.cursors.get(cursor);
      if (!found || found.project !== project || found.path !== path || found.showHidden !== showHidden || found.directoriesOnly !== directoriesOnly)
        throw new Error('目录游标已失效，请重新打开目录');
      entry = found; this.cursors.delete(cursor); clearTimeout(entry.timer);
    } else {
      if (this.cursors.size >= this.maximum) this.release(this.cursors.keys().next().value!);
      entry = { project, path, showHidden, directoriesOnly, directory: new NativeDirectoryHandle(path) };
    }
    try {
      const { entries, done } = entry.directory.read({ limit, showHidden, directoriesOnly, visibleHiddenNames: ['.pi'] });
      if (done) return { entries };
      const nextCursor = randomUUID(); this.cursors.set(nextCursor, entry);
      entry.timer = setTimeout(() => this.release(nextCursor), this.idleMs); entry.timer.unref();
      return { entries, nextCursor };
    } catch (error) { try { entry.directory.close(); } catch { /* Preserve the read failure. */ } throw error; }
  }
  private release(cursor: string) {
    const entry = this.cursors.get(cursor); if (!entry) return;
    this.cursors.delete(cursor); clearTimeout(entry.timer);
    try { entry.directory.close(); } catch { /* Already closed by a failed read. */ }
  }
  invalidate(project: string) { for (const [cursor, entry] of this.cursors) if (entry.project === project) this.release(cursor); }
  close() { for (const cursor of this.cursors.keys()) this.release(cursor); }
}

export const appDirectoryPages = new AppDirectoryPages();
