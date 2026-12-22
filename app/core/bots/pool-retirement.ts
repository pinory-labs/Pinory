import { lstat, rmdir } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";
import { resolveContainerEngineAsync } from "../security/sandbox/container-engine.ts";
import { projectContainers } from "../security/sandbox/project-containers.ts";
import { botContainerRoot } from "../security/sandbox/task-workspace.ts";

async function retirePool(project: string) {
  const root = botContainerRoot(project);
  // Text-only Bots never create the pool. Don't start Docker just to check.
  const stat = await lstat(root).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!stat) return;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Invalid Bot pool directory");
  const engine = await resolveContainerEngineAsync();
  if (!engine) throw new Error("Bot container engine unavailable");
  await projectContainers.removeProject(root, engine);
  await rmdir(root).catch(error => { if (error.code !== "ENOENT") throw error; });
}

/** One pool per source project. A new run waits only for retirement of its own pool. */
export class BotPoolRetirement {
  private readonly sql: () => DatabaseSync;
  private readonly remove: (project: string) => Promise<void>;
  private readonly active = new Map<string, number>();
  private readonly waiting = new Set<string>();
  private retiring?: { id: string; done: Promise<void> };
  private pending?: Promise<void>;
  private retry?: ReturnType<typeof setTimeout>;
  private requested = false;
  private stopped = false;

  constructor(sql: () => DatabaseSync, remove = retirePool) {
    this.sql = sql;
    this.remove = remove;
  }

  async acquire(id: string) {
    while (this.retiring?.id === id) await this.retiring.done.catch(() => {});
    if (this.stopped) throw new Error("Bot service stopped");
    this.active.set(id, (this.active.get(id) ?? 0) + 1);
    return () => {
      const remaining = this.active.get(id)! - 1;
      if (remaining) this.active.set(id, remaining);
      else {
        this.active.delete(id);
        if (this.waiting.delete(id)) void this.request();
      }
    };
  }

  request(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.requested = true;
    return this.pending ??= Promise.resolve().then(async () => {
      do {
        this.requested = false;
        await this.collect();
      } while (this.requested && !this.stopped);
    }).catch(error => this.defer(error)).finally(() => {
      this.pending = undefined;
      if (this.requested && !this.stopped) void this.request();
    });
  }

  private async collect() {
    const db = this.sql();
    const rows = db.prepare("SELECT project_id,project_path,revision FROM bot_pool_retirements").all();
    if (!rows.length) return;
    const project = db.prepare(`SELECT r.project_path FROM bot_pool_retirements r
      WHERE r.project_id=? AND r.revision=? AND NOT EXISTS(SELECT 1 FROM bots WHERE project_id=r.project_id)`);
    const finish = db.prepare("DELETE FROM bot_pool_retirements WHERE project_id=? AND revision=?");
    for (const row of rows) {
      if (this.stopped) break;
      const id = String(row.project_id);
      if (this.active.has(id)) { this.waiting.add(id); continue; }
      const current = project.get(id, row.revision!);
      if (!current) continue;
      const done = this.remove(String(current.project_path));
      this.retiring = { id, done };
      try {
        await done;
        finish.run(id, row.revision!);
      } catch (error) { this.defer(error); }
      finally { this.retiring = undefined; }
    }
  }

  private defer(error: unknown) {
    if (this.stopped || this.retry) return;
    console.warn("[Pinory] Bot pool cleanup deferred", error);
    this.retry = setTimeout(() => { this.retry = undefined; void this.request(); }, 60_000);
    this.retry.unref();
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    await this.pending;
  }
}
