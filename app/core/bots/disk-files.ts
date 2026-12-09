import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, copyFileSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { botDiskKey } from "./storage-paths.ts";
import { managedStorageLocation, managedStorageRoot } from "../project-storage-location.ts";

type FileEntry = { name: string; content: Uint8Array; executable?: boolean } | { name: string; link: string } | { name: string; directory: true };
type GroupKind = "input" | "output" | "history" | "workspace" | "reference";

export function botFilesRoot(databaseFile: string) {
  return databaseFile === ":memory:" ? join(tmpdir(), `pinory-bot-files-${randomUUID()}`) : resolve(`${databaseFile}.bot-files`);
}

/** Immutable payload directories. SQLite publishes references and journals retired directories. */
export class BotDiskFiles {
  private pending?: string[];
  readonly root: string;
  constructor(root: string) { this.root = root; }

  transaction<T>(run: () => T): T {
    if (this.pending) return run();
    const pending: string[] = this.pending = [];
    try { return run(); }
    catch (error) {
      for (const key of pending) this.remove(key).catch(() => {});
      throw error;
    } finally { this.pending = undefined; }
  }

  retainedRoot(projectId?: string) {
    return projectId ? managedStorageLocation(managedStorageRoot, projectId).privateFiles : this.root;
  }

  receipt(storageKey: string | undefined, projectId?: string) {
    const root = this.retainedRoot(projectId);
    if (!storageKey) return { root, key: undefined };
    const resolved = this.resolveKey(storageKey);
    if (resolved.root !== root) throw new Error("Bot 文件不在当前项目的存储边界内");
    return { root, key: resolved.key };
  }

  write(kind: GroupKind, entries: Iterable<FileEntry>, projectId?: string): string {
    if (!this.pending) throw new Error("Bot files must be prepared inside a storage transaction");
    const id = randomUUID();
    const localKey = createHash("sha256").update(`${kind}:${id}`).digest("hex").slice(0, 2) + "/" + id;
    const root = this.retainedRoot(projectId);
    if (projectId) {
      // A missing private directory signals a missing mount, not an invitation
      // to recreate unmetered storage or fall back to the shared directory.
      if (!statPrivateRoot(root)) throw new Error("项目私有存储不可用");
    }
    const key = projectId ? `${projectId}/${localKey}` : localKey;
    const target = this.directory(key);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    mkdirSync(target, { mode: kind === "workspace" ? 0o755 : 0o700 });
    this.pending.push(key);
    const directories = new Set([target, dirname(target), root]);
    for (const entry of entries) {
      const file = this.path(key, entry.name);
      if ("directory" in entry) { mkdirSync(file, { mode: 0o755 }); directories.add(file); }
      else if ("link" in entry) {
        try { linkSync(entry.link, file); }
        catch (error) {
          if (!["EXDEV", "EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
          copyFileSync(entry.link, file, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
          const descriptor = openSync(file, "r");
          try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
        }
      }
      else {
        const descriptor = openSync(file, "wx", kind === "workspace" ? entry.executable ? 0o755 : 0o644 : 0o600);
        try { writeFileSync(descriptor, entry.content); fsyncSync(descriptor); }
        finally { closeSync(descriptor); }
      }
    }
    if (process.platform !== "win32") for (const directory of [...directories].reverse()) {
      const descriptor = openSync(directory, "r");
      try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
    }
    return key;
  }

  read(key: string, name: string, size: number): Buffer {
    const file = this.path(key, name);
    const descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = fstatSync(descriptor);
      if (!stat.isFile() || stat.size !== size) throw new Error("Bot 文件大小与记录不一致");
      const bytes = readFileSync(descriptor);
      if (bytes.length !== size) throw new Error("Bot 文件大小与记录不一致");
      return bytes;
    } finally { closeSync(descriptor); }
  }

  async stream(key: string, name: string, size: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const handle = await open(this.path(key, name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const actual = await handle.stat();
      signal.throwIfAborted();
      if (!actual.isFile() || actual.size !== size) throw new Error("Bot 文件大小与记录不一致");
      return handle.createReadStream({ signal });
    } catch (error) { await handle.close(); throw error; }
  }

  path(key: string, name: string) {
    const parts = name.split("/");
    if (parts.some(part => !part || part === "." || part === ".." || /[\\:\0]/.test(part)))
      throw new Error("Bot 文件路径无效");
    return join(this.directory(key), ...parts);
  }

  directory(key: string) {
    const location = this.resolveKey(key);
    return join(location.root, ...location.key.split("/"));
  }

  private resolveKey(key: string): { root: string; key: string } {
    if (botDiskKey.test(key)) return { root: this.root, key };
    const separator = key.indexOf("/");
    const local = key.slice(separator + 1);
    if (separator !== 36 || !botDiskKey.test(local)) throw new Error("Bot 文件目录无效");
    return { root: this.retainedRoot(key.slice(0, separator)), key: local };
  }

  async remove(key: string) {
    const path = this.directory(key);
    await rm(path, { recursive: true, force: true });
  }

  closeMemory() { rmSync(this.root, { recursive: true, force: true }); }

  /** Once per host run, off the serving thread. Writers hold the SQLite write lock before creating any directory. */
  recover(db: DatabaseSync) {
    const retire = db.prepare(`INSERT OR IGNORE INTO bot_file_garbage(storage_key)
      SELECT ? WHERE NOT EXISTS(SELECT 1 FROM bot_run_file_groups WHERE storage_key=?)
      AND NOT EXISTS(SELECT 1 FROM bot_retained_groups WHERE storage_key=?)
      AND NOT EXISTS(SELECT 1 FROM bot_reference_files WHERE storage_key=?)`);
    const batch: string[] = [];
    const flush = () => {
      if (!batch.length) return;
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const key of batch) retire.run(key, key, key, key);
        db.exec("COMMIT");
        batch.length = 0;
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    };
    const directories = (path: string) => {
      try { return readdirSync(path, { withFileTypes: true }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    };
    const visit = (root: string, prefix: string) => {
      for (const shard of directories(root)) {
        if (!shard.isDirectory() || !/^[a-f0-9]{2}$/.test(shard.name)) continue;
        for (const item of directories(join(root, shard.name))) {
          const key = `${shard.name}/${item.name}`;
          if (!item.isDirectory() || !botDiskKey.test(key)) continue;
          batch.push(prefix + key);
          if (batch.length >= 64) flush();
        }
      }
    };
    visit(this.root, "");
    for (const volume of directories(managedStorageRoot)) {
      if (!volume.isDirectory() || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(volume.name)) continue;
      visit(this.retainedRoot(volume.name), volume.name + "/");
    }
    flush();
  }
}

function statPrivateRoot(root: string) {
  const stat = lstatSync(root, { throwIfNoEntry: false });
  return stat?.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o077);
}
