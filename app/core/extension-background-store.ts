import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import type { BackgroundAccountBinding } from "../../resources/extension-runtime/background-contract.ts";
import type { BackgroundContinuation } from "../../resources/extension-runtime/background-contract.ts";
import type { AgentWork } from "../../resources/extension-runtime/agent-contract.ts";

export type StoredBackgroundPlan = {
  key: string; projectKey: string; projectDir: string; extensionId: string; extensionKind: "app" | "plugin";
  packagePath: string; revision: string; serviceId: string; planId: string; dueAt: number | null;
  payload: Record<string, unknown>; retry: "safe" | "never"; resourceKey?: string; generation: number;
  account?: BackgroundAccountBinding;
  /** Host-owned, idempotent registration preparation, never extension input. */
  registration?: boolean;
};
export type StoredBackgroundExecution = StoredBackgroundPlan & { executionId: string; scheduledAt: number; attempt: number; continuation?: BackgroundContinuation };
export type BackgroundAgentReceipt = { id: string; agentId: string; executionId: string; stepId: string; projectKey: string; extensionId: string; extensionKind: "app" | "plugin";
  fingerprint: string; state: Record<string, unknown>; work: AgentWork };
const terminal = (work: AgentWork) => ["completed", "failed", "cancelled"].includes(work.status);

/** Only the storage worker opens this connection in production. */
export class ExtensionBackgroundStore {
  private readonly db: DatabaseSync;
  constructor(file: string, recoverHost = true) {
    mkdirSync(dirname(file), { recursive: true }); this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY CHECK(id=1), pid INTEGER NOT NULL)");
    let claimed = false;
    try {
      this.transaction(() => {
        const owner = this.db.prepare("SELECT pid FROM owner WHERE id=1").get();
        if (owner) {
          let alive = true;
          try { process.kill(Number(owner.pid), 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") alive = false; }
          if (alive && (recoverHost || Number(owner.pid) !== process.pid)) throw new Error("Background registry is already owned by another live host");
        }
        this.db.prepare("INSERT OR REPLACE INTO owner VALUES (1,?)").run(process.pid);
      });
      claimed = true; this.initialize(recoverHost);
    } catch (error) {
      if (claimed) try { this.db.prepare("DELETE FROM owner WHERE id=1 AND pid=?").run(process.pid); } catch { /* Keep the original storage error. */ }
      this.db.close(); throw error;
    }
  }
  private initialize(recoverHost: boolean): void {
    const version = Number(this.db.prepare("PRAGMA user_version").get()!.user_version);
    if (version > 3) throw new Error("Background registry was written by a newer host");
    if (version !== 0 && version !== 3) throw new Error("Background registry requires an explicit offline data upgrade");
    // An idle storage connection reopening is not a host restart. Its Agent
    // streams and business executions may still be running in this host.
    if (!recoverHost && version === 3) return;
    this.transaction(() => { this.db.exec(`
      CREATE TABLE IF NOT EXISTS plans (key TEXT PRIMARY KEY, value TEXT NOT NULL, due INTEGER, generation INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS plan_due ON plans(due) WHERE due IS NOT NULL;
      CREATE TABLE IF NOT EXISTS executions (id TEXT PRIMARY KEY, plan TEXT NOT NULL, generation INTEGER NOT NULL,
        scheduled INTEGER NOT NULL, state TEXT NOT NULL, value TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 0,
        updated INTEGER NOT NULL, error TEXT, receipt TEXT, UNIQUE(plan,generation,scheduled));
      CREATE INDEX IF NOT EXISTS execution_state ON executions(state,updated);
      CREATE TABLE IF NOT EXISTS accounts (key TEXT PRIMARY KEY, project TEXT NOT NULL, value TEXT NOT NULL, generation INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
      INSERT OR IGNORE INTO metadata VALUES ('generation',0);
      CREATE TABLE IF NOT EXISTS agent_receipts (id TEXT PRIMARY KEY, execution TEXT NOT NULL, step TEXT NOT NULL, value TEXT NOT NULL,
        terminal INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL, UNIQUE(execution,step));
      `);
      this.db.exec("PRAGMA user_version=3");
    });
    // A dead host cannot keep a local Agent stream running. Preserve the
    // accepted ID and report interruption; never silently submit it again.
    for (const row of this.db.prepare("SELECT id,value FROM agent_receipts WHERE terminal=0").all()) {
      const receipt = JSON.parse(String(row.value)) as BackgroundAgentReceipt;
      receipt.work = { ...receipt.work, status: "failed", error: "Host stopped during accepted Agent work; inspect its conversation before retrying" };
      this.updateReceipt(receipt.id, receipt.work);
    }
    // Unknown writes are not replayed. Explicitly safe work keeps its identity.
    this.db.exec("UPDATE executions SET state='interrupted',error='Host stopped during execution' WHERE state='running'");
    const interrupted = this.db.prepare("SELECT id,value,attempt FROM executions WHERE state='interrupted'").all();
    for (const row of interrupted) {
      const plan = JSON.parse(String(row.value)) as StoredBackgroundPlan;
      const receipt = this.db.prepare("SELECT value FROM agent_receipts WHERE execution=? ORDER BY updated DESC LIMIT 1").get(row.id!);
      if (receipt) {
        const saved = JSON.parse(String(receipt.value)) as BackgroundAgentReceipt;
        this.db.prepare("UPDATE executions SET state='queued',value=?,updated=? WHERE id=?").run(JSON.stringify({ ...plan,
          continuation: { stepId: saved.stepId, state: saved.state, work: saved.work } }), Date.now(), row.id!);
      } else if (plan.registration || plan.retry === "safe" && Number(row.attempt) < 2) this.db.prepare("UPDATE executions SET state='queued',attempt=attempt+1 WHERE id=?").run(row.id!);
    }
    // A completed/interrupted event is history, not a permanent dormant plan.
    this.resumeWaiting(Date.now());
    this.db.exec("DELETE FROM plans WHERE due IS NULL AND NOT EXISTS (SELECT 1 FROM executions WHERE executions.plan=plans.key AND executions.generation=plans.generation AND executions.state IN ('queued','running','waiting','cancelling','needs_attention'))");
    this.prune();
  }
  private transaction<T>(run: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const value = run(); this.db.exec("COMMIT"); return value; }
    catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  upsert(input: Omit<StoredBackgroundPlan, "generation">): StoredBackgroundPlan & { indexDue: number | null } {
    return this.transaction(() => {
      const old = this.db.prepare("SELECT value,generation FROM plans WHERE key=?").get(input.key);
      const generation = Number(this.db.prepare("UPDATE metadata SET value=value+1 WHERE key='generation' RETURNING value").get()!.value);
      const value = { ...input, generation };
      if (Buffer.byteLength(JSON.stringify(value)) > 20 * 1024) throw new Error("Background plan exceeds 20 KiB");
      if (!old && Number(this.db.prepare("SELECT count(*) AS n FROM plans").get()!.n) >= 10_000) throw new Error("Too many background plans");
      this.db.prepare("INSERT INTO plans VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,due=excluded.due,generation=excluded.generation")
        .run(input.key, JSON.stringify(value), input.dueAt, generation);
      // A completed Agent still needs its original business record finalized.
      // Replacing the next schedule must not discard that pending result.
      this.db.prepare("UPDATE executions SET state='cancelled',updated=? WHERE plan=? AND state IN ('queued','needs_attention') AND json_type(value,'$.continuation') IS NULL").run(Date.now(), input.key);
      const pending = this.db.prepare("SELECT min(updated) AS due FROM executions WHERE plan=? AND state IN ('queued','waiting','cancelling')").get(input.key)?.due;
      return { ...value, indexDue: pending == null ? input.dueAt : input.dueAt == null ? Number(pending) : Math.min(input.dueAt, Number(pending)) };
    });
  }
  index(): Array<{ key: string; dueAt: number }> {
    return this.db.prepare(`SELECT key,min(dueAt) AS dueAt FROM (
      SELECT key,due AS dueAt FROM plans WHERE due IS NOT NULL
      UNION ALL SELECT plan AS key,updated AS dueAt FROM executions WHERE state='queued'
      UNION ALL SELECT plan AS key,updated AS dueAt FROM executions WHERE state IN ('waiting','cancelling')
    ) GROUP BY key ORDER BY dueAt`).all() as Array<{ key: string; dueAt: number }>;
  }
  get(key: string): StoredBackgroundPlan | undefined {
    const row = this.db.prepare("SELECT value FROM plans WHERE key=?").get(key);
    return row ? JSON.parse(String(row.value)) : undefined;
  }
  enqueue(key: string, now: number): boolean {
    return this.transaction(() => {
      const plan = this.get(key); if (!plan || plan.dueAt === null || plan.dueAt > now) return false;
      if (Number(this.db.prepare("SELECT count(*) AS n FROM executions WHERE state IN ('queued','running','waiting','cancelling','needs_attention')").get()!.n) >= 1000) return false;
      if (this.db.prepare("SELECT 1 FROM executions WHERE plan=? AND state IN ('queued','running','waiting','cancelling','needs_attention')").get(key)) return false;
      this.db.prepare("INSERT OR IGNORE INTO executions(id,plan,generation,scheduled,state,value,updated) VALUES (?,?,?,?,'queued',?,?)")
        .run(randomUUID(), key, plan.generation, plan.dueAt, JSON.stringify(plan), now);
      this.db.prepare("UPDATE plans SET due=NULL WHERE key=?").run(key);
      return true;
    });
  }
  queued(): StoredBackgroundExecution[] {
    return this.db.prepare("SELECT id,value,scheduled,attempt FROM executions WHERE state='queued' AND updated<=? ORDER BY updated,id LIMIT 1000").all(Date.now())
      .map(row => ({ ...JSON.parse(String(row.value)), executionId: String(row.id), scheduledAt: Number(row.scheduled), attempt: Number(row.attempt) }));
  }
  claim(id: string): boolean {
    return this.db.prepare("UPDATE executions SET state='running',updated=? WHERE id=? AND state='queued'").run(Date.now(), id).changes === 1;
  }
  finish(input: { id: string; status: string; nextRunAt?: number | null; error?: string }): void {
    this.transaction(() => {
      const row = this.db.prepare("SELECT plan,generation,state,attempt FROM executions WHERE id=?").get(input.id);
      if (!row || row.state !== "running") return;
      const plan = this.get(String(row.plan));
      if(input.status==="needs_attention") { this.db.prepare("UPDATE executions SET state='needs_attention',updated=?,error=? WHERE id=?").run(Date.now(),input.error?.slice(0,2048)??null,input.id);return; }
      if (input.status === "failed" && plan?.generation === row.generation && (plan.registration || plan.retry === "safe" && Number(row.attempt) < 2)) {
        this.db.prepare("UPDATE executions SET state='queued',attempt=attempt+1,updated=?,error=? WHERE id=?")
          .run(Date.now() + (plan.registration ? Math.min(300_000, 1000 * 2 ** Math.min(9, Number(row.attempt))) : Number(row.attempt) === 0 ? 1000 : 10_000), input.error?.slice(0, 2048) ?? null, input.id);
        return;
      }
      this.db.prepare("UPDATE executions SET state=?,updated=?,error=? WHERE id=?").run(input.status, Date.now(), input.error?.slice(0, 2048) ?? null, input.id);
      if (plan && plan.generation === row.generation) {
        plan.dueAt = input.nextRunAt ?? null;
        if (plan.dueAt === null) this.db.prepare("DELETE FROM plans WHERE key=?").run(plan.key);
        else this.db.prepare("UPDATE plans SET value=?,due=? WHERE key=?").run(JSON.stringify(plan), plan.dueAt, plan.key);
      }
    });
    this.prune();
  }
  remove(keys: string[]): string[] {
    const receipts: string[] = [];
    this.transaction(() => { for (const key of keys) {
      for (const row of this.db.prepare("SELECT r.id FROM agent_receipts r JOIN executions e ON r.execution=e.id WHERE e.plan=? AND r.terminal=0").all(key)) receipts.push(String(row.id));
      this.db.prepare("DELETE FROM plans WHERE key=?").run(key);
      this.db.prepare("UPDATE executions SET state='cancelled',updated=? WHERE plan=? AND state IN ('queued','needs_attention')").run(Date.now(), key);
      this.db.prepare("UPDATE executions SET state='cancelling',updated=? WHERE plan=? AND state IN ('waiting','cancelling')").run(Date.now(), key);
    } });
    return receipts;
  }
  reserveReceipt(input: Omit<BackgroundAgentReceipt, "id" | "work">): { created: boolean; receipt: BackgroundAgentReceipt } {
    return this.transaction(() => {
      const execution = this.db.prepare("SELECT value,state,generation,plan FROM executions WHERE id=?").get(input.executionId);
      if (!execution || execution.state !== "running") throw new Error("Durable Agent steps require a running scheduled handler");
      const plan = JSON.parse(String(execution.value)) as StoredBackgroundPlan;
      if (this.get(String(execution.plan))?.generation !== execution.generation) throw new Error("Scheduled execution has been replaced or cancelled");
      if (plan.registration || plan.projectKey !== input.projectKey || plan.extensionId !== input.extensionId || plan.extensionKind !== input.extensionKind) throw new Error("Agent step belongs to another execution");
      const existing = this.db.prepare("SELECT value FROM agent_receipts WHERE execution=? AND step=?").get(input.executionId, input.stepId);
      if (existing) {
        const receipt = JSON.parse(String(existing.value)) as BackgroundAgentReceipt;
        if (receipt.fingerprint !== input.fingerprint) throw new Error("An accepted Agent step cannot be changed or submitted twice");
        return { created: false, receipt };
      }
      if (this.db.prepare("SELECT 1 FROM agent_receipts WHERE execution=? AND terminal=0").get(input.executionId)) throw new Error("Return waitFor before starting another Agent step");
      if (Number(this.db.prepare("SELECT count(*) AS n FROM agent_receipts WHERE terminal=0").get()!.n) >= 16) throw new Error("Background Agent capacity reached");
      const active = this.db.prepare("SELECT r.value FROM agent_receipts r WHERE terminal=0").all().map(row => JSON.parse(String(row.value)) as BackgroundAgentReceipt);
      if (active.filter(row => row.projectKey === input.projectKey).length >= 4) throw new Error("Project background Agent capacity reached");
      if (Buffer.byteLength(JSON.stringify(input.state)) > 16 * 1024) throw new Error("Agent continuation state exceeds 16 KiB");
      const id = randomUUID(), receipt: BackgroundAgentReceipt = { ...input, id, work: { id, agentId: input.agentId, temporary: false, output: "final", status: "queued", context: {}, text: "", sequence: 0 } };
      this.db.prepare("INSERT INTO agent_receipts VALUES (?,?,?,?,0,?)").run(id, input.executionId, input.stepId, JSON.stringify(receipt), Date.now());
      return { created: true, receipt };
    });
  }
  receipt(id: string): BackgroundAgentReceipt | undefined {
    const row = this.db.prepare("SELECT value FROM agent_receipts WHERE id=?").get(id);
    return row ? JSON.parse(String(row.value)) : undefined;
  }
  activeReceipts(executionId: string): string[] {
    return this.db.prepare("SELECT id FROM agent_receipts WHERE execution=? AND terminal=0").all(executionId).map(row => String(row.id));
  }
  updateReceipt(id: string, work: AgentWork): void {
    const receipt = this.receipt(id); if (!receipt || terminal(receipt.work)) return;
    if (work.id !== id || work.agentId !== receipt.agentId) throw new Error("Agent receipt identity changed");
    // Full results remain in the conversation. The scheduler keeps bounded
    // final text only, without thoughts, tool payloads or a duplicate prompt.
    const text = work.text.slice(0, 65_536);
    receipt.work = { id, agentId: receipt.agentId, sessionId: work.sessionId, temporary: work.temporary, output: work.output, status: work.status,
      context: {}, text, sequence: work.sequence, error: work.error?.slice(0, 2048), result: terminal(work) ? { text, truncated: text.length < work.text.length } : undefined };
    this.db.prepare("UPDATE agent_receipts SET value=?,terminal=?,updated=? WHERE id=?").run(JSON.stringify(receipt), terminal(work) ? 1 : 0, Date.now(), id);
  }
  suspend(input: { id: string; requestId: string; timeoutMs?: number }): void {
    this.transaction(() => {
      const row = this.db.prepare("SELECT state FROM executions WHERE id=?").get(input.id), receipt = this.receipt(input.requestId);
      if (!row || row.state !== "running" || !receipt || receipt.executionId !== input.id) throw new Error("Waiting requires this execution's accepted Agent receipt");
      const timeout = input.timeoutMs ?? 30 * 60_000;
      if (!Number.isSafeInteger(timeout) || timeout < 1000 || timeout > 24 * 3600_000) throw new Error("Invalid Agent waiting timeout");
      this.db.prepare("UPDATE executions SET state='waiting',receipt=?,updated=? WHERE id=?").run(JSON.stringify({ id: input.requestId, deadline: Date.now() + timeout }), Date.now(), input.id);
    });
  }
  waiting(): Array<{ id: string; requestId: string; projectKey: string; key: string; cancelling: boolean }> {
    return this.db.prepare("SELECT id,plan,state,receipt,value FROM executions WHERE state IN ('waiting','cancelling') AND receipt IS NOT NULL").all().map(row => ({
      id: String(row.id), key: String(row.plan), requestId: JSON.parse(String(row.receipt)).id, projectKey: JSON.parse(String(row.value)).projectKey, cancelling: row.state === "cancelling" }));
  }
  resumeWaiting(now: number): string[] {
    return this.transaction(() => {
      const cancel: string[] = [];
      for (const row of this.db.prepare("SELECT id,plan,generation,value,receipt,state FROM executions WHERE state IN ('waiting','cancelling') AND updated<=? AND receipt IS NOT NULL").all(now)) {
        const wait = JSON.parse(String(row.receipt)), receipt = this.receipt(wait.id), plan = this.get(String(row.plan));
        const obsolete = !plan;
        const cancelling = row.state === "cancelling" || obsolete || now >= wait.deadline;
        if (receipt && terminal(receipt.work)) {
          this.db.prepare("UPDATE executions SET state=?,value=?,receipt=NULL,updated=? WHERE id=?").run(!plan ? "cancelled" : "queued",
            JSON.stringify({ ...JSON.parse(String(row.value)), continuation: { stepId: receipt.stepId, state: receipt.state, work: receipt.work } }), now, row.id!);
        } else {
          this.db.prepare("UPDATE executions SET state=?,updated=? WHERE id=?").run(cancelling ? "cancelling" : "waiting", now + 1000, row.id!);
          if (cancelling) cancel.push(wait.id);
        }
      }
      return cancel;
    });
  }
  plans(): StoredBackgroundPlan[] { return this.db.prepare("SELECT value FROM plans").all().map(row => JSON.parse(String(row.value))); }
  bind(input: { key: string; projectKey: string; projectDir: string; namespace: string; accountId: string }) {
    return this.transaction(() => {
      const row = this.db.prepare("SELECT project,value,generation FROM accounts WHERE key=?").get(input.key);
      if (row && row.project !== input.projectKey) throw new Error(`Account is already bound to project ${JSON.parse(String(row.value)).projectDir}`);
      if (row) return JSON.parse(String(row.value));
      const generation = Number(this.db.prepare("UPDATE metadata SET value=value+1 WHERE key='generation' RETURNING value").get()!.value);
      const value = { namespace: input.namespace, accountId: input.accountId, projectDir: input.projectDir, generation };
      this.db.prepare("INSERT INTO accounts VALUES (?,?,?,?)").run(input.key, input.projectKey, JSON.stringify(value), value.generation);
      return value;
    });
  }
  unbind(input: { key: string; projectKey: string }): void {
    this.db.prepare("DELETE FROM accounts WHERE key=? AND project=?").run(input.key, input.projectKey);
  }
  account(input: { key: string; projectKey: string }): { generation: number } | undefined {
    const row = this.db.prepare("SELECT generation FROM accounts WHERE key=? AND project=?").get(input.key, input.projectKey);
    return row ? { generation: Number(row.generation) } : undefined;
  }
  prune(): void {
    this.db.prepare("DELETE FROM executions WHERE state NOT IN ('running','queued','waiting','cancelling','needs_attention') AND NOT EXISTS (SELECT 1 FROM agent_receipts WHERE execution=executions.id AND terminal=0) AND (updated<? OR id NOT IN (SELECT id FROM executions ORDER BY updated DESC LIMIT 2000))")
      .run(Date.now() - 14 * 86400_000);
    this.db.exec(`DELETE FROM executions WHERE id IN (SELECT id FROM (
      SELECT id,sum(length(CAST(value AS BLOB))+coalesce(length(error),0)) OVER (ORDER BY updated DESC,id DESC) AS bytes
      FROM executions WHERE state NOT IN ('running','queued','waiting','cancelling','needs_attention') AND NOT EXISTS (SELECT 1 FROM agent_receipts WHERE execution=executions.id AND terminal=0)) WHERE bytes>8388608)`);
    this.db.exec("DELETE FROM agent_receipts WHERE terminal=1 AND execution NOT IN (SELECT id FROM executions)");
    this.db.exec("PRAGMA wal_checkpoint(PASSIVE)");
  }
  status() { return this.db.prepare("SELECT state,count(*) AS count FROM executions GROUP BY state").all(); }
  attention(projectDir:string) {return this.db.prepare("SELECT id,value,error FROM executions WHERE state='needs_attention' ORDER BY updated LIMIT 1000").all().map(row=>({id:String(row.id),plan:JSON.parse(String(row.value)) as StoredBackgroundPlan,error:String(row.error??"")})).filter(row=>row.plan.projectDir===projectDir);}
  retryAttention(projectDir:string,id?:string,safeOnly=true) {let count=0;for(const row of this.attention(projectDir)){if(id&&row.id!==id)continue;if(safeOnly&&!row.plan.registration&&row.plan.retry!=="safe")continue;if(this.get(row.plan.key)?.generation!==row.plan.generation)continue;count+=Number(this.db.prepare("UPDATE executions SET state='queued',updated=? WHERE id=? AND state='needs_attention'").run(Date.now(),row.id).changes);}return count;}
  close(retainOwnership = false): void { if (!retainOwnership) this.db.prepare("DELETE FROM owner WHERE id=1 AND pid=?").run(process.pid); this.db.close(); }
}
