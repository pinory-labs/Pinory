import { createHash } from "node:crypto";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { readJsonFile, writeJsonAtomic } from "./json-file.ts";
import { pathKey } from "./path-utils.ts";

export type RegistrationOwner = { projectDir: string; extensionId: string; extensionKind: "app" | "plugin" };
type Repair = { owner: RegistrationOwner; attempt: number; dueAt: number; error: string };
/** A small independent outbox for failures of the scheduling DB itself.
 * Read its directory once at startup; retry the in-memory deadline index. */
export class BackgroundRegistrationRepairs {
  private readonly pending = new Map<string, Repair>();
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private stopped = true;
  private readonly directory: string;
  private readonly enqueue: (owner: RegistrationOwner) => Promise<void>;
  constructor(directory: string, enqueue: (owner: RegistrationOwner) => Promise<void>) { this.directory = directory; this.enqueue = enqueue; }
  private key(owner: RegistrationOwner) { return createHash("sha256").update(JSON.stringify([pathKey(owner.projectDir), owner.extensionKind, owner.extensionId])).digest("hex"); }
  async start(): Promise<void> {
    this.stopped = false;
    if (existsSync(this.directory)) for (const name of readdirSync(this.directory)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      const file = join(this.directory, name);
      if (statSync(file).size > 16 * 1024) throw new Error("Invalid background registration repair record");
      const value = readJsonFile(file) as Repair;
      if (!value?.owner || this.key(value.owner) !== name.slice(0, -5) || !Number.isFinite(value.dueAt)) throw new Error("Invalid background registration repair identity");
      this.pending.set(name.slice(0, -5), value);
    }
    this.arm();
  }
  defer(owner: RegistrationOwner, error: unknown): void {
    const key = this.key(owner), old = this.pending.get(key), record = { owner, attempt: old?.attempt ?? 0, dueAt: Date.now() + 1000, error: String(error).slice(0, 2048) };
    if (!old && this.pending.size >= 10_000) throw new Error("Background repair outbox is full");
    writeJsonAtomic(join(this.directory, `${key}.json`), record);
    this.pending.set(key, record); this.arm();
  }
  clear(owner: RegistrationOwner): void {
    const key = this.key(owner); rmSync(join(this.directory, `${key}.json`), { force: true }); this.pending.delete(key); this.arm();
  }
  async forget(owner: { projectDir: string; extensionId?: string; extensionKind?: "app" | "plugin" }): Promise<void> {
    for (const item of [...this.pending.values()]) if (pathKey(item.owner.projectDir) === pathKey(owner.projectDir)
      && (!owner.extensionId || item.owner.extensionId === owner.extensionId) && (!owner.extensionKind || item.owner.extensionKind === owner.extensionKind)) this.clear(item.owner);
    // A drain already inside enqueue may still create a registration. The
    // caller removes those plans only after the in-flight enqueue settles.
    await this.running;
  }
  private arm(): void {
    clearTimeout(this.timer); this.timer = undefined;
    if (this.stopped || this.running || !this.pending.size) return;
    const due = Math.min(...[...this.pending.values()].map(value => value.dueAt));
    this.timer = setTimeout(() => { void this.drain().catch(error => console.warn("[Pinory] registration repair failed", error)); }, Math.max(10, Math.min(300_000, due - Date.now())));
    this.timer.unref();
  }
  drain(): Promise<void> {
    return this.running ??= this.run().finally(() => { this.running = undefined; this.arm(); });
  }
  private async run(): Promise<void> {
    for (const [key, item] of this.pending) {
      if (this.stopped || item.dueAt > Date.now()) continue;
      try { await this.enqueue(item.owner); if (this.pending.get(key) === item) this.clear(item.owner); }
      catch (error) {
        if (this.pending.get(key) !== item) continue;
        const next = { ...item, attempt: item.attempt + 1, dueAt: Date.now() + Math.min(300_000, 1000 * 2 ** Math.min(item.attempt + 1, 9)), error: String(error).slice(0, 2048) };
        writeJsonAtomic(join(this.directory, `${key}.json`), next); this.pending.set(key, next);
      }
    }
  }
  async stop(): Promise<void> { this.stopped = true; clearTimeout(this.timer); await this.running; }
}
