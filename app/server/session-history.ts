import { statSync } from "node:fs";
import { loadPiSessionStore } from "../core/pi-session-store.ts";
import { transcriptThreshold } from "../core/transcript-index.ts";
import type { JsonValue } from "../core/types.ts";
import { HttpError } from "./http.ts";
import { piSessionProjection, piTreeSnapshot } from "./session-message-projection.ts";
import { SessionReadCache } from "./session-read-cache.ts";
import { TranscriptReader } from "./transcript-reader.ts";

type Messages = ReturnType<typeof piSessionProjection>;
type Tree = ReturnType<typeof piTreeSnapshot>;

export class SessionHistory {
  private readonly cache = new SessionReadCache<Messages | Tree>(8, 64 * 1024 * 1024);
  private readonly reader = new TranscriptReader();

  async chat(file: string, leaf: string | null | undefined, cursor: string | undefined, limit: number | undefined, max: number) {
    try {
      if (isLarge(file)) {
        const page = await this.reader.read({ file, leaf, cursor, limit, max });
        if (page) return page;
      }
      try { return await this.loadProjection(file, leaf, false, true); }
      catch (error) {
        if (!(error instanceof BecameLarge)) throw error;
        const page = await this.reader.read({ file, leaf, cursor, limit, max });
        if (page) return page;
        ensureSessionPresent(file);
        throw new HttpError(503, "Session history changed; retry shortly");
      }
    } catch (error) {
      if (isMissingSessionError(error)) throw new HttpError(404, "Session not found");
      throw error;
    }
  }

  async tree(file: string): Promise<Tree> {
    try {
      // Cache the small structural result, not the entries used to build it.
      const value = await this.cache.get(file, "tree", async () => {
        if (!isLarge(file)) {
          const pi = await loadPiSessionStore();
          if (!isLarge(file)) return piTreeSnapshot(pi, file);
        }
        const tree = await this.reader.readTree(file);
        if (tree) return tree;
        ensureSessionPresent(file);
        throw new HttpError(503, "Session history changed; retry shortly");
      }, (_size, value) => value.kind === "tree" ? retainedJsonWeight(value.tree) : Infinity);
      if (value.kind !== "tree") throw new Error("Session tree cache mismatch");
      return value;
    } catch (error) {
      if (isMissingSessionError(error)) throw new HttpError(404, "Session not found");
      throw error;
    }
  }

  /** Compatibility endpoint: callers asking for all entry IDs still get Pi semantics. */
  async full(file: string, leaf?: string | null) {
    try { return await this.loadProjection(file, leaf, true, false); }
    catch (error) {
      if (isMissingSessionError(error)) throw new HttpError(404, "Session not found");
      throw error;
    }
  }

  invalidate(file: string) { this.cache.invalidate(file); }
  removeProject<T>(directory: string, remove: () => T) {
    return this.reader.removeProject(directory, () => {
      const result = remove();
      this.cache.forgetProject(directory);
      return result;
    });
  }
  stats() { return { cache: this.cache.stats(), reader: this.reader.stats() }; }
  close() { this.cache.clear(); return this.reader.close(); }

  private async loadProjection(file: string, leaf: string | null | undefined, includeTree: boolean, smallOnly: boolean): Promise<Messages> {
    const variant = `${includeTree ? "full" : "messages"}:${leaf === undefined ? "default" : JSON.stringify(leaf)}`;
    const value = await this.cache.get(file, variant, async () => {
      const pi = await loadPiSessionStore();
      if (smallOnly && isLarge(file)) throw new BecameLarge();
      return piSessionProjection(pi, file, leaf, includeTree);
    }, size => size * 2);
    if (value.kind !== "messages") throw new Error("Session message projection cache mismatch");
    return value;
  }
}

class BecameLarge extends Error {}
function isLarge(file: string) { return statSync(file).size >= transcriptThreshold; }

function ensureSessionPresent(file: string): void {
  statSync(file);
}

function isMissingSessionError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function retainedJsonWeight(value: JsonValue): number {
  const pending = [value];
  let bytes = 0;
  while (pending.length && bytes <= 64 * 1024 * 1024) {
    const next = pending.pop();
    if (typeof next === "string") bytes += 24 + next.length * 2;
    else if (Array.isArray(next)) {
      bytes += 32 + next.length * 8;
      for (const child of next) pending.push(child);
    } else if (next && typeof next === "object") {
      bytes += 64;
      for (const [key, child] of Object.entries(next)) { bytes += 24 + key.length * 2; pending.push(child); }
    } else bytes += 8;
  }
  return bytes;
}
