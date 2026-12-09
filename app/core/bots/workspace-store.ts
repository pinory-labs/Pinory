import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BotStorageBudget } from "./storage-budget.ts";
import type { BotDiskFiles } from "./disk-files.ts";
import { botRetainedTreeNames, sameWorkEntry, validateBotTree, type BotRetainedTree, type BotWorkCheckout, type BotWorkDelta, type BotWorkEntry } from "./workspace-contract.ts";

export type BotWorkScope = { bot_id: string; caller_id: string; conversation_id: string; id: string };
const key = (scope: Omit<BotWorkScope, "id">) => [scope.bot_id, scope.caller_id, scope.conversation_id] as const;
const scoped = "kind='workspace' AND bot_id=? AND caller_id=? AND conversation_id=?";
const day = 86_400_000;
const entryOverhead = 512; // Tiny files and empty directories also consume storage.
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The result and the new working revision commit in the same database transaction. */
export class BotWorkspaceStore {
  private readonly sql: DatabaseSync;
  private readonly disk: BotDiskFiles;
  constructor(sql: DatabaseSync, disk: BotDiskFiles) { this.sql = sql; this.disk = disk; }

  checkout(scope: BotWorkScope, tree: BotRetainedTree = "work", projectId?: string): BotWorkCheckout {
    const workspace = this.current(scope, tree);
    let entries: BotWorkEntry[] | undefined;
    let allowed: Map<string, BotWorkEntry> | undefined;
    const manifest = () => entries ??= workspace ? this.entries(String(workspace.id), tree) : [];
    const storage = typeof workspace?.storage_key === "string" ? workspace.storage_key : undefined;
    return { get entries() { return manifest(); },
      storage: this.disk.root.endsWith(".bot-files") ? this.disk.receipt(storage, projectId) : undefined, read: name => {
      allowed ??= new Map(manifest().map(entry => [entry.name, entry]));
      const entry = allowed.get(name);
      if (!workspace || !storage || !entry?.sha) throw new Error(tree === "work" ? "文件不在当前 Bot 工程内" : "文件不在当前 Bot 扩展数据内");
      const live = this.sql.prepare(`SELECT 1 FROM bot_retained_groups w
        JOIN bot_runs r ON (r.bot_id,r.caller_id,r.conversation_id)=(w.bot_id,w.caller_id,w.conversation_id)
        WHERE w.kind='workspace' AND w.id=? AND w.revision=? AND r.id=? AND r.status='running' AND r.lease_until>?`)
        .get(String(workspace.id), String(workspace.revision), scope.id, Date.now());
      if (!live) throw new Error("Bot 工程文件已变更或不可用");
      const content = this.disk.read(storage, name, entry.size);
      if (sha(content) !== entry.sha)
        throw new Error("Bot 工程文件已变更或不可用");
      return content;
    } };
  }

  save(scope: BotWorkScope, deltas: Partial<Record<BotRetainedTree, BotWorkDelta>>, now: number, budget: BotStorageBudget, projectId?: string) {
    const plans = botRetainedTreeNames.flatMap(tree => {
      const delta = deltas[tree];
      return delta ? [this.plan(scope, tree, delta)] : [];
    });
    // Work and runtime data share the same counters. A change can reclaim
    // space in one tree while using it in the other.
    const increase = plans.reduce((total, plan) => total + plan.bytes - Number(plan.stored?.bytes ?? 0), 0);
    if (increase > 0) budget.requireWorkspace(scope.bot_id, increase);
    let expiry = Infinity;
    for (const plan of plans) expiry = Math.min(expiry, this.commit(scope, plan, now, projectId) ?? Infinity);
    return expiry < Infinity ? expiry : undefined;
  }

  private plan(scope: BotWorkScope, tree: BotRetainedTree, delta: BotWorkDelta) {
    const next = validateBotTree(tree, delta.entries);
    const stored = this.current(scope, tree);
    const workspaceId = stored ? String(stored.id) : tree === "work" ? scope.id : `${tree}:${scope.id}`;
    const prior = stored ? new Map(this.entries(workspaceId, tree).map(entry => [entry.name, entry])) : new Map<string, BotWorkEntry>();
    const changed = new Set(next.filter(entry => entry.sha !== null && !sameWorkEntry(prior.get(entry.name), entry)).map(entry => entry.name));
    if (delta.changed.size !== changed.size || [...delta.changed.keys()].some(name => !changed.has(name)))
      throw new Error("Bot 工程变更清单不完整");
    const bytes = next.reduce((total, entry) => total + entry.size + entryOverhead, 0);
    return { tree, delta, next, stored, workspaceId, prior, changed, bytes };
  }

  private commit(scope: BotWorkScope, plan: ReturnType<BotWorkspaceStore["plan"]>, now: number, projectId?: string) {
    const { tree, delta, next, stored, workspaceId, prior, changed, bytes } = plan;
    if (!next.length) {
      if (stored) this.sql.prepare("DELETE FROM bot_retained_groups WHERE kind='workspace' AND id=?").run(workspaceId);
      return undefined;
    }
    if (stored && !changed.size && next.length === prior.size && next.every(entry => sameWorkEntry(prior.get(entry.name), entry)))
      return Number(stored.expires_at); // A turn with no changes does not renew retention.
    const bot = this.sql.prepare("SELECT output_retention_days FROM bots WHERE id=?").get(scope.bot_id)!;
    const expiry = now + Number(bot.output_retention_days) * day;
    const disk = this.disk;
    const storage = disk.write("workspace", (function* () {
      for (const entry of next) {
        if (entry.sha === null) { yield { name: entry.name, directory: true as const }; continue; }
        if (!changed.has(entry.name) && typeof stored?.storage_key === "string") {
          yield { name: entry.name, link: disk.path(stored.storage_key, entry.name) };
          continue;
        }
        const content = delta.changed.get(entry.name);
        if (!content || content.byteLength !== entry.size || sha(content) !== entry.sha)
          throw new Error("Bot 工程文件校验失败");
        yield { name: entry.name, content, executable: entry.executable };
      }
    })(), projectId);
    this.sql.prepare(`INSERT INTO bot_retained_groups(kind,id,bot_id,caller_id,conversation_id,revision,expires_at,bytes,storage_key,workspace_tree)
      VALUES('workspace',?,?,?,?,?,?,?,?,?)
      ON CONFLICT(kind,id) DO UPDATE SET revision=excluded.revision,expires_at=excluded.expires_at,bytes=excluded.bytes,storage_key=excluded.storage_key`)
      .run(workspaceId, ...key(scope), scope.id, expiry, bytes, storage, tree);
    const keep = new Set(next.map(entry => entry.name));
    const remove = this.sql.prepare("DELETE FROM bot_retained_items WHERE kind='workspace' AND group_id=? AND name=?");
    for (const name of prior.keys()) if (!keep.has(name)) remove.run(workspaceId, name);
    const write = this.sql.prepare(`INSERT INTO bot_retained_items VALUES('workspace',?,?,?,?,?)
      ON CONFLICT(kind,group_id,name) DO UPDATE SET sha=excluded.sha,size=excluded.size,
      executable=excluded.executable`);
    for (const entry of next) {
      if (sameWorkEntry(prior.get(entry.name), entry)) continue;
      write.run(workspaceId, entry.name, entry.sha, entry.size, Number(entry.executable));
    }
    return expiry;
  }

  remove(bot: string, caller: string, conversation?: string) {
    if (conversation) this.sql.prepare(`DELETE FROM bot_retained_groups WHERE ${scoped}`).run(bot, caller, conversation);
    else this.sql.prepare("DELETE FROM bot_retained_groups WHERE kind='workspace' AND bot_id=? AND caller_id=?").run(bot, caller);
  }

  expiresAt(bot: string, caller: string, conversation: string): number | undefined {
    const deadline = this.current({ bot_id: bot, caller_id: caller, conversation_id: conversation })?.expires_at;
    return typeof deadline === "number" ? deadline : undefined;
  }

  prepareExport(bot: string, caller: string, conversation: string) {
    const current = this.current({ bot_id: bot, caller_id: caller, conversation_id: conversation });
    if (typeof current?.storage_key !== "string") return;
    const entries = this.entries(String(current.id)), storage = current.storage_key, id = randomUUID();
    this.sql.prepare("DELETE FROM bot_workspace_exports WHERE expires_at<=?").run(Date.now());
    if (!this.sql.prepare(`INSERT INTO bot_workspace_exports SELECT ?,?,? WHERE
      (SELECT count(*) FROM bot_workspace_exports)<4
        AND NOT EXISTS(SELECT 1 FROM bot_workspace_exports WHERE storage_key=?)`)
      .run(id, storage, Date.now() + 125_000, storage).changes) throw new Error("有工程正在导出，请稍后再试");
    return { entries,
      open: (name: string, size: number, signal: AbortSignal) => this.disk.stream(storage, name, size, signal),
      release: () => { this.sql.prepare("DELETE FROM bot_workspace_exports WHERE id=?").run(id); } };
  }

  private current(scope: Omit<BotWorkScope, "id">, tree: BotRetainedTree = "work") {
    // The deadline makes a workspace eligible for cleanup. Until removed,
    // it is still usable, and an active run pins the entire tree.
    return this.sql.prepare(`SELECT id,revision,bytes,expires_at,storage_key FROM bot_retained_groups
      WHERE ${scoped} AND workspace_tree=? ORDER BY expires_at DESC LIMIT 1`).get(...key(scope), tree);
  }

  private entries(id: string, tree: BotRetainedTree = "work") {
    return validateBotTree(tree, this.sql.prepare(`SELECT name,sha,size,executable FROM bot_retained_items
      WHERE kind='workspace' AND group_id=? ORDER BY name`)
      .all(id).map(entry => ({ ...entry, executable: entry.executable === 1 })));
  }
}
