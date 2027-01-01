import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import type { DatabaseSync } from "node:sqlite";
import { deserialize, serialize } from "node:v8";
import type { FileEntry } from "@earendil-works/pi-coding-agent";
import { projectAgentState } from "./agent-state.ts";
import { pathKey } from "./path-utils.ts";
import { hostStateDir } from "./paths.ts";
import { sessionLocation } from "./session-location.ts";
import { transcriptTransaction } from "./transcript-index.ts";

export type RuntimePayloadPointer = { offset: number; length: number; hash: string };
export type RuntimeHistoryRecord = {
  entry: FileEntry;
  payload?: { keys: string[]; pointer: RuntimePayloadPointer; toolCalls?: number };
};
type Manifest = {
  revision: string; bytes: number; blocks: number; indexBytes: number; decodedBytes: number; root: string;
};
type EncodedBlock = { bytes: Buffer; decodedBytes: number };

/** A verified, bounded metadata snapshot. Only requested blocks are decoded. */
export class RuntimeHistorySnapshot {
  private readonly blocks: readonly Uint8Array[];
  private readonly decodedBytes: number;

  constructor(blocks: readonly Uint8Array[], decodedBytes: number) {
    this.blocks = blocks;
    this.decodedBytes = decodedBytes;
  }

  static fromEncoded(blocks: readonly EncodedBlock[]) {
    return new RuntimeHistorySnapshot(blocks.map(block => block.bytes),
      blocks.reduce((size, block) => size + block.decodedBytes, 0));
  }

  get length() { return this.blocks.length; }

  block(index: number): RuntimeHistoryRecord[] {
    return deserialize(gunzipSync(this.blocks[index]!, { maxOutputLength: blockLimit })) as RuntimeHistoryRecord[];
  }

  visit(accept: (records: RuntimeHistoryRecord[], block: number) => void) {
    let decodedBytes = 0;
    for (const [index, block] of this.blocks.entries()) {
      const decoded = gunzipSync(block, { maxOutputLength: blockLimit });
      decodedBytes += decoded.length;
      if (decodedBytes > this.decodedBytes) throw new Error("Runtime transcript index exceeds decoded size limit");
      accept(deserialize(decoded) as RuntimeHistoryRecord[], index);
    }
    if (decodedBytes !== this.decodedBytes) throw new Error("Incomplete runtime transcript index");
  }
}

const blockLimit = 512 * 1024;
const indexLimit = 32 * 1024 * 1024;
const storedLimit = 8 * 1024 * 1024;
const projectStoredLimit = 64 * 1024 * 1024;
const projectEntryLimit = 64;
const blockCountLimit = 1024;
const emptyRoot = Buffer.alloc(32);
let hostKey: Buffer | undefined;

function signingKey() {
  if (hostKey) return hostKey;
  const file = join(hostStateDir, "transcript-runtime.key");
  try { lstatSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    mkdirSync(hostStateDir, { recursive: true, mode: 0o700 });
    try { writeFileSync(file, randomBytes(32), { flag: "wx", mode: 0o600 }); }
    catch (writeError) { if ((writeError as NodeJS.ErrnoException).code !== "EEXIST") throw writeError; }
  }
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size !== 32 || (process.platform !== "win32" && (stat.mode & 0o077))) {
    throw new Error("Invalid host transcript index key");
  }
  const key = readFileSync(file);
  if (key.length !== 32) throw new Error("Invalid host transcript index key");
  return hostKey = key;
}

const extend = (root: Buffer, content: Uint8Array) => createHash("sha256").update(root).update(content).digest();

/** Bounded metadata blocks. Payload remains in the canonical JSONL. */
export class RuntimeHistoryBlocks {
  private rows: RuntimeHistoryRecord[] = [];
  private blocks: EncodedBlock[] = [];
  private size = 0;
  private stored = 0;
  private overLimit = false;

  add(row: RuntimeHistoryRecord) {
    if (this.overLimit) return false;
    this.rows.push(row);
    if (this.rows.length >= 256) this.seal();
    return !this.overLimit;
  }

  finish(): EncodedBlock[] | undefined {
    this.seal();
    return this.overLimit ? undefined : this.blocks;
  }

  private seal() {
    const rows = this.rows;
    this.rows = [];
    if (rows.length) this.encode(rows);
  }

  private encode(rows: RuntimeHistoryRecord[]) {
    let block: Buffer | undefined;
    try { block = serialize(rows); } catch { /* An uncacheable record can still be read from JSONL. */ }
    let bytes: Buffer | undefined;
    if (block && block.length <= blockLimit && this.size + block.length <= indexLimit && this.blocks.length < blockCountLimit) {
      try { bytes = gzipSync(block, { level: 1 }); } catch { /* Optional cache. */ }
    }
    // Split dense batches in order before enforcing the per-block byte limit.
    if (rows.length > 1 && ((block && block.length > blockLimit) || (bytes && bytes.length > blockLimit))) {
      const middle = rows.length >> 1;
      this.encode(rows.slice(0, middle));
      if (!this.overLimit) this.encode(rows.slice(middle));
      return;
    }
    if (block && bytes && bytes.length <= blockLimit && this.stored + bytes.length <= storedLimit) {
      this.size += block.length;
      this.stored += bytes.length;
      this.blocks.push({ bytes, decodedBytes: block.length });
      return;
    }
    this.overLimit = true;
    this.blocks = [];
  }
}

/** Authenticated runtime projection in the existing Agent index. UI offsets
 * have a different append policy and never attest to model history. */
export class RuntimeHistoryIndex {
  static forFile(file: string) {
    const owner = sessionLocation(file);
    return owner ? new RuntimeHistoryIndex(file, owner) : undefined;
  }

  private readonly file: string;
  private readonly owner: { projectDir: string; agentId: string };
  private readonly scope: string;
  private base?: Manifest;

  private constructor(file: string, owner: { projectDir: string; agentId: string }) {
    this.file = basename(file);
    this.owner = owner;
    this.scope = JSON.stringify(["pinory transcript runtime 4 / pi 1.9", pathKey(resolve(file))]);
  }

  get indexedBytes() { return this.base?.bytes; }

  read(revision: string, bytes: number, accept: (snapshot: RuntimeHistorySnapshot) => void): boolean {
    const snapshot = this.use(db => transcriptTransaction(db, () => {
      const manifest = this.manifest(db);
      if (!manifest || manifest.revision !== revision || manifest.bytes !== bytes) return;
      const blocks: Uint8Array[] = [];
      let total = 0;
      for (const row of db.prepare(`SELECT seq, content FROM transcript_runtime_blocks
        WHERE agent=? AND file=? AND length(content)<=? ORDER BY seq LIMIT ?`)
        .iterate(this.owner.agentId, this.file, blockLimit, manifest.blocks + 1)) {
        if (row.seq !== blocks.length || !(row.content instanceof Uint8Array)) return;
        total += row.content.length;
        if (total > manifest.indexBytes) return;
        blocks.push(row.content);
      }
      if (blocks.length === manifest.blocks && total === manifest.indexBytes) return { manifest, blocks };
    }));
    if (!snapshot) return false;
    const { manifest, blocks } = snapshot;
    let root = emptyRoot;
    for (const block of blocks) root = extend(root, block);
    if (root.toString("hex") !== manifest.root) return false;
    try {
      // Do not deserialize data from the project database until its complete
      // ordered block chain has been authenticated against this file revision.
      accept(new RuntimeHistorySnapshot(blocks, manifest.decodedBytes));
      this.base = manifest;
      return true;
    } catch { return false; }
  }

  write(revision: string, bytes: number, blocks: EncodedBlock[], append: boolean, unchanged: () => boolean): boolean {
    const base = append ? this.base : undefined;
    if (append && !base) return false;
    const indexBytes = (base?.indexBytes ?? 0) + blocks.reduce((total, block) => total + block.bytes.length, 0);
    const decodedBytes = (base?.decodedBytes ?? 0) + blocks.reduce((total, block) => total + block.decodedBytes, 0);
    const count = (base?.blocks ?? 0) + blocks.length;
    if (indexBytes > storedLimit || decodedBytes > indexLimit || count > blockCountLimit || count === 0) {
      if (append) this.base = undefined;
      return false;
    }
    let root = base ? Buffer.from(base.root, "hex") : emptyRoot;
    for (const block of blocks) root = extend(root, block.bytes);
    const next = { revision, bytes, blocks: count, indexBytes, decodedBytes, root: root.toString("hex") };
    if (!unchanged()) return false;
    const result = this.use(db => {
      const manifest = Buffer.from(JSON.stringify(next));
      const signature = this.sign(manifest);
      return transcriptTransaction(db, () => {
        if (!unchanged()) return false;
        const { agentId } = this.owner;
        const now = Date.now();
        if (base) {
          const current = this.manifest(db);
          if (current?.root !== base.root || current.revision !== base.revision) {
            this.base = undefined;
            return false;
          }
          if (db.prepare("UPDATE transcript_runtime SET manifest=?, signature=?, stored_bytes=?, updated_at=? WHERE agent=? AND file=?")
            .run(manifest, signature, indexBytes, now, agentId, this.file).changes !== 1) return false;
        } else {
          db.prepare("DELETE FROM transcript_runtime WHERE agent=? AND file=?").run(agentId, this.file);
          db.prepare("INSERT INTO transcript_runtime VALUES(?,?,?,?,?,?)").run(agentId, this.file, manifest, signature, indexBytes, now);
        }
        const insert = db.prepare("INSERT INTO transcript_runtime_blocks VALUES(?,?,?,?)");
        blocks.forEach((block, i) => insert.run(agentId, this.file, (base?.blocks ?? 0) + i, block.bytes));
        this.prune(db, indexBytes);
        return true;
      });
    });
    if (result) this.base = next;
    return result === true;
  }

  private prune(db: DatabaseSync, storedBytes: number) {
    // No writes on a hit. The least recently updated snapshots are disposable.
    db.prepare(`DELETE FROM transcript_runtime WHERE (agent,file) IN (
      SELECT agent,file FROM (
        SELECT agent,file, row_number() OVER recent AS slot, sum(stored_bytes) OVER recent AS used
        FROM transcript_runtime WHERE agent<>? OR file<>?
        WINDOW recent AS (ORDER BY updated_at DESC,agent,file ROWS UNBOUNDED PRECEDING)
      ) WHERE slot>=? OR used>?
    )`).run(this.owner.agentId, this.file, projectEntryLimit, projectStoredLimit - storedBytes);
  }

  private sign(value: Uint8Array) {
    return createHmac("sha256", signingKey()).update(this.scope).update(value).digest();
  }

  private manifest(db: DatabaseSync): Manifest | undefined {
    const row = db.prepare(`SELECT manifest, signature FROM transcript_runtime
      WHERE agent=? AND file=? AND length(manifest)<=1024 AND length(signature)=32`).get(this.owner.agentId, this.file);
    if (!(row?.manifest instanceof Uint8Array) || !(row.signature instanceof Uint8Array)
      || !timingSafeEqual(this.sign(row.manifest), row.signature)) return;
    const value = JSON.parse(Buffer.from(row.manifest).toString("utf8")) as Manifest;
    if (!(value.blocks > 0 && value.blocks <= blockCountLimit && value.indexBytes <= storedLimit
      && value.decodedBytes > 0 && value.decodedBytes <= indexLimit)) return;
    return value;
  }

  private use<T>(work: (db: DatabaseSync) => T): T | undefined {
    try {
      const db = projectAgentState(this.owner.projectDir, { waitForLock: false });
      // An optional index must not make an Agent wait for another DB writer.
      db.exec("PRAGMA busy_timeout=0");
      try { return work(db); }
      finally { db.exec("PRAGMA busy_timeout=5000"); }
    } catch { return; } // A busy, unavailable or corrupt cache is a miss.
  }
}
