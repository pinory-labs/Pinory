import { open, opendir, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import type * as PiCodingAgentModule from "@earendil-works/pi-coding-agent";
import { projectSessionDir } from "./paths.ts";
import { pathInside } from "./security/resources.ts";
import { pathKey } from "./path-utils.ts";
import { currentProjectAgent } from "./agent-context.ts";
import { inProjectAgent } from "./project-agents.ts";
import { sessionLocation } from "./session-location.ts";
import { loadPiSessionStore } from "./pi-session-store.ts";

type SessionManager = PiCodingAgentModule.SessionManager;
type SessionEntry = ReturnType<SessionManager["getEntries"]>[number];
export type SessionIdentity = { id: string; cwd?: string; path: string };
const headerScanLimit = 64 * 1024;
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

class SessionLookup {
  private readonly paths = new Map<string, string>();
  private readonly scans = new Map<string, Promise<Map<string, SessionIdentity>>>();
  private readonly counters = { hits: 0, scans: 0, headers: 0, bytes: 0 };

  stats() {
    return { ...this.counters, paths: this.paths.size, activeScans: this.scans.size };
  }

  remember(directory: string, id: string, file: string) {
    const key = this.key(directory, id);
    this.paths.delete(key);
    this.paths.set(key, file);
    if (this.paths.size > 4096) this.paths.delete(this.paths.keys().next().value!);
  }

  forget(directory: string, id: string) {
    this.paths.delete(this.key(directory, id));
  }

  async find(directory: string, id: string, allowFilename: boolean): Promise<SessionIdentity | null> {
    if (!id || isAbsolute(id) || /[\\/\0]/.test(id) || id === "." || id === "..") return null;
    const name = id.endsWith(".jsonl") ? id : `${id}.jsonl`;
    const direct = join(directory, name), cached = this.paths.get(this.key(directory, id));
    for (const file of new Set([cached, direct])) {
      if (!file || !pathInside(directory, file)) continue;
      if (allowFilename && file === direct) {
        if (!(await stat(file).catch(error => { if (!missing(error)) throw error; }))?.isFile()) continue;
        this.remember(directory, id, file);
        this.counters.hits++;
        return { path: file, id };
      }
      const identity = await this.header(file);
      if (identity?.id !== id) continue;
      this.remember(directory, id, file);
      this.counters.hits++;
      return identity;
    }
    this.forget(directory, id);
    const scope = pathKey(directory);
    let scan = this.scans.get(scope);
    if (!scan) {
      this.counters.scans++;
      scan = this.discover(directory).finally(() => this.scans.delete(scope));
      this.scans.set(scope, scan);
    }
    const found = (await scan).get(id);
    if (found && pathInside(directory, found.path)) {
      this.remember(directory, id, found.path);
      return found;
    }
    return null;
  }

  private key(directory: string, id: string) { return `${pathKey(directory)}\0${id}`; }

  private async discover(directory: string) {
    const found = new Map<string, SessionIdentity>();
    const entries = await opendir(directory).catch(error => { if (!missing(error)) throw error; });
    if (!entries) return found;
    for await (const item of entries) {
      if (!item.isFile() || !item.name.endsWith(".jsonl")) continue;
      const identity = await this.header(join(directory, item.name)).catch(error => {
        if (!["EACCES", "EPERM", "EISDIR"].includes((error as NodeJS.ErrnoException)?.code ?? "")) throw error;
      });
      if (identity && !found.has(identity.id)) {
        found.set(identity.id, identity);
        this.remember(directory, identity.id, identity.path);
      }
    }
    return found;
  }

  async header(file: string): Promise<SessionIdentity | undefined> {
    const fd = await open(file, "r").catch(error => { if (!missing(error)) throw error; });
    if (!fd) return;
    this.counters.headers++;
    try {
      const first = Buffer.allocUnsafe(4096);
      let data = first, position = 0, start = 0;
      while (position < headerScanLimit) {
        if (position === data.length) {
          data = Buffer.allocUnsafe(headerScanLimit);
          first.copy(data);
        }
        const { bytesRead } = await fd.read(data, position, Math.min(4096, data.length - position), position);
        this.counters.bytes += bytesRead;
        const end = position + bytesRead;
        const bytes = data.subarray(0, end);
        for (let newline = bytes.indexOf(10, position); newline !== -1 || !bytesRead && start < end;
          newline = bytes.indexOf(10, start)) {
          if (newline === -1) newline = end;
          let record: { type?: unknown; id?: unknown; cwd?: unknown } | null = null;
          try { record = JSON.parse(bytes.toString("utf8", start, newline)); } catch { /* Ignore blank or malformed prefix lines. */ }
          if (record != null) return record.type === "session" && typeof record.id === "string" && record.id
            ? { id: record.id, cwd: typeof record.cwd === "string" ? record.cwd : undefined, path: file } : undefined;
          start = newline + 1;
        }
        if (!bytesRead) return;
        position = end;
      }
    } finally { await fd.close(); }
  }
}

const sessionLookup = new SessionLookup();
export const sessionLookupStats = () => sessionLookup.stats();

export function readSessionHeader(file: string): Promise<SessionIdentity | undefined> {
  return sessionLookup.header(file);
}

function lookup(sessionId: string, projectDir: string, allowFilename: boolean): Promise<SessionIdentity | null> {
  const read = () => sessionLookup.find(projectSessionDir(projectDir), sessionId, allowFilename);
  return currentProjectAgent(projectDir) ? read() : inProjectAgent(projectDir, undefined, read);
}

export function resolveSessionIdentity(sessionId: string, projectDir: string): Promise<SessionIdentity | null> {
  return lookup(sessionId, projectDir, false);
}

export async function resolveSessionPath(sessionId: string, projectDir: string): Promise<string | null> {
  return (await lookup(sessionId, projectDir, true))?.path ?? null;
}

export function cacheSessionPath(sessionId: string, filePath: string): void {
  if (!filePath.toLowerCase().endsWith(".jsonl") || !sessionLocation(filePath)) throw new Error("Session path is outside the session directory");
  sessionLookup.remember(dirname(filePath), sessionId, filePath);
}

export function invalidateSessionPathCache(sessionId: string, projectDir: string): void {
  sessionLookup.forget(projectSessionDir(projectDir), sessionId);
}

export async function getSessionEntries(filePath: string): Promise<SessionEntry[]> {
  const { SessionManager } = await loadPiSessionStore();
  return SessionManager.open(filePath, dirname(filePath)).getEntries();
}

export async function buildSessionContext(entries: SessionEntry[], leafId?: string | null) {
  const { buildSessionContext: piBuildSessionContext } = await loadPiSessionStore();
  return piBuildSessionContext(entries, leafId);
}

export function getLeafId(entries: SessionEntry[]): string | null {
  if (entries.length === 0) return null;
  return entries[entries.length - 1]?.id ?? null;
}
