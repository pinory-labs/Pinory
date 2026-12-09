import { createHash, randomUUID } from "node:crypto";
import type { ControlDatabase } from "../control-plane/database.ts";
import type { BotCard, BotConfiguration, BotConversationPage, BotDataAccessPolicy, BotProfilePatch, BotRunView, BotSessionPage } from "../../shared/bots.ts";
import type { BotModelUsage } from "./model-usage.ts";
import type { BotCapability, BotSkill } from "./capabilities.ts";
import type { TaskFile } from "./task-files.ts";
import type { BotOutput } from "./agent-execution.ts";
import { LegacyBotReferences, type BotReference } from "./references.ts";
import { BotServiceError, botFailureMessages as errors, type BotFailureCode } from "./failure.ts";
import { BotOutputs, type GeneratedFiles } from "./outputs.ts";
import { BotRunFiles } from "./run-files.ts";
import { defaultBotOutputRetentionDays } from "../../shared/bots.ts";
import { BotContextStore, type BotPromptHistory } from "./context-store.ts";
import { BotHostPolicy, botWaitingLimits } from "./host-policy.ts";
import { BotStorageBudget } from "./storage-budget.ts";
import type { ModelInputLimits, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { BotWorkspaceStore } from "./workspace-store.ts";
import type { BotWorkCheckout } from "./workspace-contract.ts";
import { managedStorageId } from "../project-storage-location.ts";

export type BotModelRef = {
  provider: string; id: string; connectionHash: string; thinking?: ModelThinkingLevel; imageInput?: true;
  inputLimits?: ModelInputLimits; contextWindow?: number; inputTokenLimit?: number; maxTokens?: number;
};
export type BotExecutionVersion = 2 | 3;
export type BotVersion = {
  executionVersion?: BotExecutionVersion;
  name: string;
  description: string;
  instructions: string;
  promptLayers?: { systemPrompt?: string; appendSystemPrompt: string[]; agentRules: string[] };
  contextBudget?: number;
  model: BotModelRef;
  /** Exact author-approved read-only data view, stored without host paths. */
  dataAccess?: BotDataAccessPolicy;
  capabilities?: BotCapability[];
  skills?: BotSkill[];
  references?: BotReference[];
};
export type BotInput = { text: string; attachments?: TaskFile[]; conversationId?: string };
export type BotExecutionInput = BotInput & { history?: BotPromptHistory; cacheSessionId?: string;
  generatedFiles?: GeneratedFiles; work?: BotWorkCheckout; runtimeData?: BotWorkCheckout };
export type BotDefinition = {
  id: string; project_id: string; agent_id: string; owner_id: string; shortcut: number;
  name: string; description: string; name_override: string | null; duty: string | null; context_budget: number | null;
  service_state: BotCard["state"]; live_digest: string | null; output_retention_days: number;
  retained_mib: number | null; retain_history: number;
  data_access: string;
};
type Definition = BotDefinition;
type HostedRun = { product: string; accountSubject: string; maximum: number; sealedReceipt?: string; trustedRunId?: string; dueAt?: number };
type Run = {
  id: string; bot_id: string; digest: string; caller_id: string; input: string | null;
  request_hash: string; status: BotRunView["status"]; result: string | null; error_code: BotFailureCode | null;
  created_at: number; updated_at: number;
  product: string | null; account_subject: string | null; maximum_units: number | null;
  invocation_receipt: string | null;
  charged_units: string | null;
  usage_pending: number;
  usage_grant?: "owner" | "purchase" | "invitation" | null;
  hidden: number;
  outputs_expire_at: number | null;
  due_at: number | null;
  conversation_id: string | null; message_text: string | null; message_attachments: string | null;
};
export const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fileDigest = (content: Uint8Array) => createHash("sha256").update(content).digest("hex");
export const botInputDigest = (input: BotInput) => digest({ text: input.text,
  ...(input.conversationId ? { conversationId: input.conversationId } : {}),
  ...(input.attachments?.length ? { attachments: input.attachments.map(f => [f.name, fileDigest(f.content)]) } : {}) });
export const ownBotCard = (row: Definition, source?: Pick<BotCard, "name" | "description">): BotCard => ({
  id: row.id, name: row.name_override ?? source?.name ?? row.name, description: row.duty ?? source?.description ?? row.description, agentId: row.agent_id,
  ...(row.name_override !== null ? { nameOverride: row.name_override } : {}),
  ...(row.duty !== null ? { dutyOverride: row.duty } : {}),
  ...(row.context_budget !== null ? { contextBudget: row.context_budget } : {}),
  kind: "own", shortcut: Boolean(row.shortcut), state: row.service_state, outputRetentionDays: row.output_retention_days,
  retainedMiB: row.retained_mib,
  retainHistory: row.retain_history === 1,
});
const view = (row: Run): BotRunView => ({
  id: row.id, status: row.status,
  ...(row.conversation_id ? { conversationId: row.conversation_id, message: row.message_text ?? undefined } : {}),
  ...(row.message_attachments ? { attachments: JSON.parse(row.message_attachments) as string[] } : {}),
  ...(row.result ? (({ text, files }) => ({ text, ...(files?.length ? { files } : {}) }))(JSON.parse(row.result)) : {}),
  ...(row.outputs_expire_at === null ? {} : { outputsExpireAt: row.outputs_expire_at }),
  error: row.error_code ? errors[row.error_code] ?? errors.execution : undefined, createdAt: row.created_at,
  ...(!["queued", "running"].includes(row.status) ? { finishedAt: row.updated_at } : {}),
  ...(row.charged_units !== null ? { chargedUnits: row.charged_units } : {}),
  ...(row.usage_pending === 1 ? { settling: true } : {}),
  ...(row.usage_grant ? { usageGrant: row.usage_grant } : {}),
  ...(row.due_at != null ? { dueAt: row.due_at } : {}),
});

/** The storage boundary keeps source identities and run contents off public projections. */
export class BotRepository {
  private readonly db: ControlDatabase;
  readonly legacyReferences: LegacyBotReferences;
  readonly hostPolicy: BotHostPolicy;
  private readonly outputs: BotOutputs;
  private readonly runFiles: BotRunFiles;
  private readonly context: BotContextStore;
  private readonly workspace: BotWorkspaceStore;
  private readonly storageBudget: BotStorageBudget;
  private readonly onRunChanged?: (id: string) => void;
  constructor(db: ControlDatabase, onStoragePressure?: () => void, onRunChanged?: (id: string) => void) {
    this.db = db; this.legacyReferences = new LegacyBotReferences(db);
    this.onRunChanged = onRunChanged;
    this.runFiles = new BotRunFiles(db); this.outputs = new BotOutputs(db, this.runFiles);
    this.context = new BotContextStore(db.sql, db.botFiles);
    this.workspace = new BotWorkspaceStore(db.sql, db.botFiles);
    this.hostPolicy = new BotHostPolicy(db.sql);
    this.storageBudget = new BotStorageBudget(db.sql, this.hostPolicy, onStoragePressure);
  }
  /** The outer pool mounts one stable root even for calls without a conversation. */
  retainedFilesRoot(projectPath: string) {
    return this.db.file === ":memory:" ? undefined : this.db.botFiles.retainedRoot(managedStorageId(projectPath));
  }
  private managedStorageFor(projectId: string) {
    const row = this.db.sql.prepare("SELECT path FROM projects WHERE id=?").get(projectId);
    return typeof row?.path === "string" ? managedStorageId(row.path) : undefined;
  }
  list(project: string, owner: string): Definition[] {
    return (this.db.sql.prepare("SELECT * FROM bots WHERE project_id=? AND owner_id=? ORDER BY created_at,id")
      .all(project, owner) as unknown as Definition[]);
  }
  create(project: string, agent: string, owner: string, name: string, description: string, shortcut: boolean, profile: BotProfilePatch = {}): Definition {
    return this.db.transaction(() => {
      const row = this.db.sql.prepare(`INSERT INTO bots
        (id,project_id,agent_id,owner_id,name,description,shortcut,created_at,duty,context_budget,name_override,output_retention_days,retained_mib,retain_history)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(project_id,agent_id,owner_id) DO NOTHING RETURNING *`)
        .get(randomUUID(), project, agent, owner, name, description, Number(shortcut), Date.now(), profile.description || null,
          profile.contextBudget ?? null, profile.name || null, profile.outputRetentionDays ?? defaultBotOutputRetentionDays,
          profile.retainedMiB ?? null, Number(profile.retainHistory ?? true));
      const current = row ?? this.db.sql.prepare("SELECT * FROM bots WHERE project_id=? AND agent_id=? AND owner_id=?")
        .get(project, agent, owner);
      if (row) this.db.audit("bot.create", String(row.id));
      return current as unknown as Definition;
    });
  }
  owned(project: string, id: string, owner: string): Definition | undefined {
    return this.db.sql.prepare("SELECT * FROM bots WHERE project_id=? AND id=? AND owner_id=?")
      .get(project, id, owner) as unknown as Definition | undefined;
  }
  product(bot: Definition): string | undefined {
    const row = this.db.sql.prepare("SELECT product FROM bot_publications WHERE bot_id=?").get(bot.id);
    return row ? String(row.product) : undefined;
  }
  hostedTaskTargets(project: string, owner: string) {
    return this.db.sql.prepare(`SELECT b.id,b.name,p.product FROM bots b JOIN bot_publications p ON p.bot_id=b.id
      WHERE b.project_id=? AND b.owner_id=? AND b.service_state='live' AND b.live_digest IS NOT NULL
      ORDER BY b.name,b.id`).all(project, owner) as { id: string; name: string; product: string }[];
  }
  published(product: string): Definition | undefined {
    return this.db.sql.prepare("SELECT b.* FROM bots b JOIN bot_publications p ON p.bot_id=b.id WHERE p.product=?")
      .get(product) as unknown as Definition | undefined;
  }
  readinessTargets(projects?: readonly string[]) {
    return this.db.sql.prepare(`SELECT b.*,p.product FROM bot_publications p JOIN bots b ON b.id=p.bot_id
      WHERE b.live_digest IS NOT NULL AND b.service_state<>'retired'
      AND (? IS NULL OR b.project_id IN (SELECT value FROM json_each(?)))`)
      .all(projects ? JSON.stringify(projects) : null, projects ? JSON.stringify(projects) : null) as unknown as
      Array<Definition & { product: string; live_digest: string }>;
  }
  card(bot: Definition, source?: Pick<BotCard, "name" | "description">): BotCard {
    const draft = { ...ownBotCard(bot, source), hosted: this.hasHostedConfiguration(bot) };
    const active = bot.live_digest ? this.version(bot, bot.live_digest) : undefined;
    return active ? { ...draft, name: active.name, description: active.description, contextBudget: active.contextBudget,
      draftProfile: { name: draft.name, description: draft.description, contextBudget: draft.contextBudget } } : draft;
  }
  hasHostedConfiguration(bot: Definition) {
    return !!(this.product(bot) || this.db.sql.prepare("SELECT 1 FROM bot_versions WHERE bot_id=? AND nominated=1 LIMIT 1").get(bot.id));
  }
  removePrivate(bot: Definition) {
    return this.db.transaction(() => {
      if (this.hasHostedConfiguration(bot)) throw new Error("云端 Bot 可以归档，已有授权和服务继续保留");
      const active = this.db.sql.prepare("SELECT id FROM bot_runs WHERE bot_id=? AND status IN ('queued','running')").all(bot.id)
        .map(row => String(row.id));
      this.db.sql.prepare("DELETE FROM bots WHERE id=?").run(bot.id);
      return active;
    });
  }
  version(bot: Definition, hash: string): BotVersion | undefined {
    const row = this.db.sql.prepare("SELECT manifest FROM bot_versions WHERE bot_id=? AND digest=? AND nominated=1")
      .get(bot.id, hash);
    if (!row) return;
    const version = JSON.parse(String(row.manifest)) as BotVersion;
    return digest(version) === hash ? version : undefined;
  }
  storeHostedConfiguration(bot: Definition, version: BotVersion) {
    const hash = digest(version);
    this.db.sql.prepare(`INSERT INTO bot_versions(bot_id,digest,manifest,created_at,nominated) VALUES(?,?,?,?,1)
      ON CONFLICT(bot_id,digest) DO UPDATE SET nominated=1,superseded_at=NULL`).run(bot.id, hash, JSON.stringify(version), Date.now());
    return hash;
  }
  bindProduct(bot: Definition, product: string) {
    this.db.sql.prepare("INSERT INTO bot_publications(bot_id,product) VALUES(?,?) ON CONFLICT(bot_id) DO NOTHING").run(bot.id, product);
    if (this.product(bot) !== product) throw new Error("Bot 已绑定其它商城");
  }
  observeConfiguration(bot: Definition, config: Pick<BotConfiguration, "activeDigest" | "pendingDigest" | "state">) {
    if (config.activeDigest && !this.version(bot, config.activeDigest)) throw new Error("此 Bot 的生效配置不在当前 Pinory");
    this.db.transaction(() => {
      this.db.sql.prepare(`UPDATE bots SET live_digest=?,service_state=? WHERE id=?
        AND (live_digest IS NOT ? OR service_state<>?)`).run(config.activeDigest, config.state, bot.id, config.activeDigest, config.state);
      // Keep the effective and under-review configurations. In-flight runs pin their version separately.
      this.db.sql.prepare(`UPDATE bot_versions SET superseded_at=CASE WHEN digest IN (?,?) THEN NULL ELSE coalesce(superseded_at,?) END
        WHERE bot_id=? AND nominated=1 AND (superseded_at IS NULL OR digest IN (?,?))`).run(
        config.activeDigest, config.pendingDigest, Date.now(), bot.id, config.activeDigest, config.pendingDigest);
    });
  }
  serviceState(bot: Definition, state: "live" | "paused" | "retired") {
    this.db.sql.prepare("UPDATE bots SET service_state=? WHERE id=?").run(state, bot.id);
  }
  assertSourceRemovable(project: string, agent?: string) {
    const hosted = this.db.sql.prepare(`SELECT 1 FROM bots b LEFT JOIN bot_publications p ON p.bot_id=b.id
      WHERE b.project_id=? AND (? IS NULL OR b.agent_id=?) AND (
        (b.service_state<>'retired' AND (p.bot_id IS NOT NULL OR
          EXISTS(SELECT 1 FROM bot_versions v WHERE v.bot_id=b.id AND v.nominated=1)))
        OR (? IS NULL AND EXISTS(SELECT 1 FROM bot_runs r WHERE r.bot_id=b.id AND r.product IS NOT NULL))
      ) LIMIT 1`).get(project, agent ?? null, agent ?? null, agent ?? null);
    if (hosted) throw new BotServiceError(409, agent
      ? "此 Agent 的云端 Bot 仍在服务或准备对外开放。请先处理 Bot 的服务状态，再删除 Agent。"
      : "此项目的云端 Bot 仍在服务、准备对外开放，或仍有需要保留的调用记录。");
  }
  shortcut(bot: Definition, enabled: boolean): Definition {
    this.db.sql.prepare("UPDATE bots SET shortcut=? WHERE id=?").run(Number(enabled), bot.id);
    return { ...bot, shortcut: Number(enabled) };
  }
  updateProfile(bot: Definition, profile: BotProfilePatch): Definition {
    const name = profile.name === undefined ? bot.name_override : profile.name || null;
    const duty = profile.description === undefined ? bot.duty : profile.description || null;
    const budget = profile.contextBudget === undefined ? bot.context_budget : profile.contextBudget;
    const retention = profile.outputRetentionDays ?? bot.output_retention_days;
    const retainedMiB = profile.retainedMiB === undefined ? bot.retained_mib : profile.retainedMiB;
    const retainHistory = profile.retainHistory === undefined ? bot.retain_history : Number(profile.retainHistory);
    this.db.sql.prepare(`UPDATE bots SET name_override=?,duty=?,context_budget=?,output_retention_days=?,
      retained_mib=?,retain_history=? WHERE id=?`).run(name, duty, budget, retention, retainedMiB, retainHistory, bot.id);
    return { ...bot, name_override: name, duty, context_budget: budget, output_retention_days: retention,
      retained_mib: retainedMiB, retain_history: retainHistory };
  }
  updateDataAccess(bot: Definition, policy: BotDataAccessPolicy) {
    const encoded = JSON.stringify(policy);
    this.db.sql.prepare("UPDATE bots SET data_access=? WHERE id=?").run(encoded, bot.id);
    this.db.audit("bot.data-access.update", bot.id);
  }
  activeRunIds(bot: Definition): string[] {
    return this.db.sql.prepare("SELECT id FROM bot_runs WHERE bot_id=? AND status='running'").all(bot.id)
      .map(row => String(row.id));
  }
  runs(bot: Definition, caller: string): BotRunView[] {
    return (this.db.sql.prepare("SELECT * FROM bot_runs WHERE bot_id=? AND caller_id=? AND hidden=0 ORDER BY rowid DESC LIMIT 50")
      .all(bot.id, caller) as unknown as Run[]).reverse().map(view);
  }
  sessions(bot: Definition, caller: string, before?: string, search?: string): BotSessionPage {
    const limit = 50;
    const cursor = before && this.db.sql.prepare(`SELECT last_turn FROM bot_conversations
      WHERE bot_id=? AND caller_id=? AND conversation_id=?`).get(bot.id, caller, before);
    const page = this.db.sql.prepare(`SELECT conversation_id AS id,title,updated_at AS updatedAt
      FROM bot_conversations WHERE bot_id=? AND caller_id=? AND last_turn<?
      ${search ? "AND instr(lower(title), lower(?)) > 0" : ""}
      ORDER BY last_turn DESC LIMIT ?`).all(bot.id, caller, cursor ? Number(cursor.last_turn) : Number.MAX_SAFE_INTEGER,
      ...(search ? [search] : []), limit + 1);
    return { sessions: page.slice(0, limit).map(row => ({
      id: String(row.id), title: String(row.title ?? "").replace(/\s+/g, " ").trim() || "Bot 会话", updatedAt: Number(row.updatedAt),
    })), ...(page.length > limit ? { before: String(page[limit - 1]!.id) } : {}) };
  }
  renameConversation(bot: Definition, caller: string, id: string, title: string) {
    return Boolean(this.db.sql.prepare(`UPDATE bot_conversations SET title=?
      WHERE bot_id=? AND caller_id=? AND conversation_id=?`).run(title, bot.id, caller, id).changes);
  }
  exportWorkspace(bot: Definition, caller: string, conversation: string) {
    return this.db.transaction(() => this.workspace.prepareExport(bot.id, caller, conversation));
  }
  conversation(bot: Definition, caller: string, session: string, before?: string): BotConversationPage {
    const limit = 50;
    const args = [bot.id, caller, session] as const;
    const cursor = before ? this.db.sql.prepare(`SELECT sequence FROM bot_conversation_turns
      WHERE bot_id=? AND caller_id=? AND conversation_id=? AND id=?`).get(...args, before) : undefined;
    const candidates = this.db.sql.prepare(`SELECT * FROM bot_conversation_turns WHERE bot_id=? AND caller_id=? AND conversation_id=?
      AND sequence<? ORDER BY sequence DESC LIMIT ?`).all(...args, before ? Number(cursor?.sequence ?? 0) : Number.MAX_SAFE_INTEGER,
        limit + 1) as unknown as Run[];
    const rows: Run[] = [];
    let bytes = 0;
    for (const row of candidates) {
      bytes += Buffer.byteLength(row.result ?? "") + Buffer.byteLength(row.message_text ?? "") + Buffer.byteLength(row.message_attachments ?? "");
      if (rows.length >= limit || (rows.length && bytes > 512 * 1024)) break;
      rows.push(row);
    }
    const workExpiresAt = before ? undefined : this.workspaceExpiry(bot, caller, session);
    const next = candidates.length > rows.length ? rows.at(-1)?.id : undefined;
    return { runs: rows.reverse().map(view), ...(next ? { before: next } : {}),
      ...(workExpiresAt === undefined ? {} : { workExpiresAt }) };
  }
  run(bot: Definition, caller: string, id: string) {
    const row = (this.db.sql.prepare("SELECT * FROM bot_runs WHERE bot_id=? AND caller_id=? AND id=? AND hidden=0")
      .get(bot.id, caller, id) ?? this.db.sql.prepare("SELECT *,0 AS usage_pending FROM bot_turn_archive WHERE bot_id=? AND caller_id=? AND id=?")
      .get(bot.id, caller, id)) as unknown as Run | undefined;
    return row ? view(row) : undefined;
  }
  workspaceExpiry(bot: Definition, caller: string, conversation: string) {
    return this.workspace.expiresAt(bot.id, caller, conversation);
  }
  conversationDeleted(bot: Definition, caller: string, conversation: string) {
    return Boolean(this.db.sql.prepare(`SELECT 1 FROM bot_deleted_conversations WHERE bot_id=? AND caller_id=? AND conversation_id=?`)
      .get(bot.id, caller, conversation));
  }
  replay(bot: Definition, caller: string, requestId: string, input: BotInput, maximum?: number): BotRunView | undefined {
    const row = (this.db.sql.prepare("SELECT * FROM bot_runs WHERE bot_id=? AND caller_id=? AND request_id=?")
      .get(bot.id, caller, requestId) ?? this.db.sql.prepare("SELECT *,0 AS usage_pending FROM bot_turn_archive WHERE bot_id=? AND caller_id=? AND request_id=?")
      .get(bot.id, caller, requestId)) as unknown as Run | undefined;
    if (row && (row.request_hash !== botInputDigest(input) || maximum !== undefined && maximum !== row.maximum_units))
      throw new Error("此任务编号已用于不同的输入或额度上限");
    if (row?.hidden)
      throw new Error("此 Bot 会话已删除，请新建会话");
    return row ? view(row) : undefined;
  }
  enqueue(bot: Definition, caller: string, requestId: string, input: BotInput, version: BotVersion,
    limits: Record<keyof typeof botWaitingLimits, number> = botWaitingLimits, hosted?: HostedRun): BotRunView {
    return this.db.botFiles.transaction(() => this.db.transaction(() => {
      const prior = this.replay(bot, caller, requestId, input, hosted?.maximum);
      if (prior) return prior;
      if(this.db.sql.prepare(`SELECT 1 FROM platform_host_connection WHERE id='host' AND
        (json_extract(summary,'$.draining')=1 OR json_extract(summary,'$.releasing')=1)`).get()) throw new Error('Bot 正在停服，不能开始新任务');
      if (input.conversationId && this.db.sql.prepare("SELECT 1 FROM bot_deleted_conversations WHERE bot_id=? AND caller_id=? AND conversation_id=?")
        .get(bot.id, caller, input.conversationId)) throw new Error("此 Bot 会话已删除，请新建会话");
      if (input.conversationId && !hosted && bot.owner_id !== caller)
        throw new Error("无权继续此 Bot 对话");
      if (input.conversationId && this.db.sql.prepare(`SELECT 1 FROM bot_runs
        WHERE bot_id=? AND caller_id=? AND conversation_id=? AND status IN ('queued','running') LIMIT 1`)
        .get(bot.id, caller, input.conversationId))
        throw new Error("Bot 正在回复，请稍后发送");
      const counts = this.db.sql.prepare(`SELECT count(*) AS total,
        coalesce(sum(caller_id=?),0) AS caller,coalesce(sum(bot_id=?),0) AS bot
        FROM bot_runs WHERE status='queued'`).get(caller, bot.id)!;
      if (Number(counts.caller) >= limits.perCaller)
        throw new BotServiceError(429, "你有太多消息在等待 Bot 回复，请等部分完成或取消后再发送");
      if (Number(counts.bot) >= limits.perBot)
        throw new BotServiceError(429, "此 Bot 任务队列已满，请稍后再试");
      if (Number(counts.total) >= limits.host)
        throw new BotServiceError(429, "此 Pinory 的 Bot 任务队列已满，请稍后再试");
      const now = Date.now(), hash = digest(version);
      this.db.sql.prepare("INSERT OR IGNORE INTO bot_versions(bot_id,digest,manifest,created_at) VALUES(?,?,?,?)")
        .run(bot.id, hash, JSON.stringify(version), now);
      this.db.sql.prepare("UPDATE bots SET name=?,description=? WHERE id=? AND (name IS NOT ? OR description IS NOT ?)")
        .run(version.name, version.description, bot.id, version.name, version.description);
      const sequence = Number(this.db.sql.prepare("UPDATE bot_turn_sequence SET value=value+1 RETURNING value").get()!.value);
      const row = this.db.sql.prepare(`INSERT INTO bot_runs
        (rowid,id,bot_id,digest,caller_id,request_id,request_hash,input,status,created_at,updated_at,product,account_subject,maximum_units,invocation_receipt,conversation_id,message_text,message_attachments,due_at)
        VALUES(?,?,?,?,?,?,?,?,'queued',?,?,?,?,?,?,?,?,?,?) RETURNING *`)
        .get(sequence, hosted?.trustedRunId ?? randomUUID(), bot.id, hash, caller, requestId, botInputDigest(input), JSON.stringify({ text: input.text }), now, now,
          hosted?.product ?? null, hosted?.accountSubject ?? null, hosted?.maximum ?? null, hosted?.sealedReceipt ?? null,
          input.conversationId ?? null, input.conversationId ? input.text : null,
          input.conversationId && input.attachments?.length ? JSON.stringify(input.attachments.map(file => file.name)) : null, hosted?.dueAt ?? null);
      this.storeInputs(String(row!.id), input.attachments ?? [], bot.project_id);
      return view(row as unknown as Run);
    }));
  }
  take(leaseUntil: number, previous?: { bot: string; caller: string }) {
    const now = Date.now();
    // Idle hosts have nothing to claim or recover. Keep this path read-only.
    if (!this.db.sql.prepare(`SELECT 1 FROM bot_runs WHERE status='queued' AND (lease_until IS NULL OR lease_until<=?)
      UNION ALL SELECT 1 FROM bot_runs WHERE status='running' AND lease_until<=? LIMIT 1`).get(now, now)) return;
    const { claim, interrupted } = this.db.transaction(() => {
      this.db.sql.prepare(`DELETE FROM bot_run_file_groups WHERE direction='input' AND run_id IN
        (SELECT id FROM bot_runs WHERE status='running' AND lease_until<=?)`).run(now);
      const interrupted = this.db.sql.prepare(`UPDATE bot_runs SET status='failed',input=NULL,invocation_receipt=NULL,error_code='interrupted',lease_until=NULL,updated_at=?
        WHERE status='running' AND lease_until<=? RETURNING id`).all(now, now);
      // Prefer groups with fewer runs already in flight. At equal load, give
      // other bots and callers a turn before picking the oldest eligible run.
      const claim = this.db.sql.prepare(`WITH running AS MATERIALIZED (
          SELECT bot_id,caller_id FROM bot_runs WHERE status='running'
        ), by_bot AS (
          SELECT bot_id,count(*) AS slots FROM running GROUP BY bot_id
        ), by_caller AS (
          SELECT caller_id,count(*) AS slots FROM running GROUP BY caller_id
        ), next AS (
          SELECT q.rowid FROM bot_runs q
          LEFT JOIN by_bot b ON b.bot_id=q.bot_id
          LEFT JOIN by_caller c ON c.caller_id=q.caller_id
          WHERE q.status='queued' AND (q.lease_until IS NULL OR q.lease_until<=?)
          ORDER BY coalesce(b.slots,0), q.bot_id IS ?, coalesce(c.slots,0), q.caller_id IS ?, q.rowid
          LIMIT 1
        )
        UPDATE bot_runs SET status='running',lease_until=?,updated_at=?
        WHERE rowid=(SELECT rowid FROM next) RETURNING *`)
        .get(now, previous?.bot ?? null, previous?.caller ?? null, leaseUntil, now) as unknown as Run | undefined;
      return { claim, interrupted };
    });
    for (const row of interrupted) this.onRunChanged?.(String(row.id));
    if (!claim) return;
    const row = claim;
    this.onRunChanged?.(row.id);
    try {
      const bot = this.db.sql.prepare("SELECT * FROM bots WHERE id=?").get(row.bot_id) as unknown as Definition;
      const manifest = this.db.sql.prepare("SELECT manifest FROM bot_versions WHERE bot_id=? AND digest=?")
        .get(row.bot_id, row.digest)!;
      const version = JSON.parse(String(manifest.manifest)) as BotVersion;
      const conversation = row.conversation_id ? { ...row, conversation_id: row.conversation_id } : undefined;
      const projectStorage = conversation && this.managedStorageFor(bot.project_id);
      return { id: row.id, bot, caller: row.caller_id, version,
        digest: row.digest, input: { ...JSON.parse(row.input!), attachments: this.runFiles.inputs(row.id),
          ...(conversation ? { conversationId: conversation.conversation_id,
            history: this.context.history(conversation, now), generatedFiles: this.outputs.forConversation(conversation),
            ...(version.executionVersion !== undefined && version.executionVersion >= 2
              ? { work: this.workspace.checkout(conversation, "work", projectStorage),
                runtimeData: this.workspace.checkout(conversation, "runtime", projectStorage) } : {}),
            cacheSessionId: digest(["bot-chat", bot.id, row.caller_id, conversation.conversation_id]) } : {}) } as BotExecutionInput,
        hosted: row.product ? { product: row.product, accountSubject: row.account_subject!,
          maximum: row.maximum_units!, sealedReceipt: row.invocation_receipt, dueAt: row.due_at } : undefined };
    } catch (error) {
      this.fail(row.id, "storage");
      throw error;
    }
  }
  /**
   * Return the next time the queue can change state without an external event.
   * A null lease means work is ready now; a running lease is the recovery
   * deadline after a process crash; a queued lease is a deferred retry.
   */
  nextWakeAt(canDispatch = true): number | undefined {
    // A full local worker pool will call tick again as soon as a run finishes.
    // Scheduling an already-ready queue item here would otherwise create a
    // zero-delay timer loop while every execution slot is occupied.
    if (!canDispatch) return undefined;
    const row = this.db.sql.prepare(`SELECT min(
      CASE
        WHEN status='queued' AND (lease_until IS NULL OR lease_until<=?) THEN ?
        WHEN status='queued' THEN lease_until
        WHEN status='running' THEN lease_until
      END
    ) AS wake
    FROM bot_runs
    WHERE status IN ('queued','running')`).get(Date.now(), Date.now()) as { wake?: number | null } | undefined;
    return row?.wake == null ? undefined : Number(row.wake);
  }
  nextUsageAt(): number | undefined {
    const row = this.db.sql.prepare(`SELECT coalesce(settlement_retry_at,0) AS retry FROM bot_runs WHERE usage_pending=1
      AND status IN ('completed','failed','cancelled') ORDER BY coalesce(settlement_retry_at,0),updated_at LIMIT 1`).get();
    return row ? Number(row.retry) : undefined;
  }
  hasReleasedFiles(): boolean {
    return Boolean(this.db.sql.prepare("SELECT 1 FROM bot_file_garbage LIMIT 1").get());
  }
  deferBeforeUsage(id: string, retryAt: number) {
    const changed = Boolean(this.db.sql.prepare(`UPDATE bot_runs SET status='queued',lease_until=?,updated_at=?
      WHERE id=? AND status='running' AND usage_pending=0`).run(retryAt, Date.now(), id).changes);
    if (changed) this.onRunChanged?.(id);
    return changed;
  }
  private storeInputs(id: string, files: readonly TaskFile[], projectId: string) {
    if (!files.length) return;
    this.checkFileSpace(files);
    this.runFiles.save(id, "input", files, this.managedStorageFor(projectId));
  }
  private checkFileSpace(files: readonly TaskFile[]) {
    this.storageBudget.requireFiles(files.reduce((total, file) => total + file.content.byteLength, 0));
  }
  download(bot: Definition, caller: string, id: string, position: number): TaskFile | undefined {
    return this.outputs.read(bot.id, caller, id, position);
  }
  complete(id: string, output: BotOutput & { usage?: BotModelUsage }) {
    const { changed, deadline } = this.db.botFiles.transaction(() => this.db.transaction(() => {
      const now = Date.now();
      const result = { text: output.text, files: output.files.map((file, index) => ({
        index, name: file.name, size: file.content.byteLength, sha256: fileDigest(file.content),
      })) };
      const run = this.db.sql.prepare(`UPDATE bot_runs SET status='completed',input=NULL,result=?,lease_until=NULL,updated_at=?,
        outputs_pending=?, settlement_usage=?,
        outputs_expire_at=CASE WHEN ? THEN ?+86400000*(SELECT output_retention_days FROM bots WHERE id=bot_runs.bot_id) END
        WHERE id=? AND status='running' AND lease_until>? RETURNING id,bot_id,caller_id,conversation_id,outputs_expire_at`)
        .get(JSON.stringify(result), now, Number(output.files.length > 0),
          output.usage ? JSON.stringify(output.usage) : null, Number(output.files.length > 0), now, id, now);
      let cleanup = Infinity;
      if (run) {
        this.clearInput(id);
        const persistence = output.work || output.runtimeData || output.files.length || output.checkpoint;
        const bot = persistence ? this.db.sql.prepare("SELECT project_id FROM bots WHERE id=?").get(String(run.bot_id)) : undefined;
        const projectStorage = bot ? this.managedStorageFor(String(bot.project_id)) : undefined;
        if ((output.work || output.runtimeData) && typeof run.conversation_id === "string") {
          const deadline = this.workspace.save({ id, bot_id: String(run.bot_id), caller_id: String(run.caller_id),
            conversation_id: run.conversation_id }, { work: output.work, runtime: output.runtimeData }, now, this.storageBudget, projectStorage);
          cleanup = Math.min(cleanup, deadline ?? Infinity);
        }
        if (output.files.length) {
          this.checkFileSpace(output.files);
          this.outputs.save(id, output.files, projectStorage);
          cleanup = Math.min(cleanup, Number(run.outputs_expire_at));
        }
        if (output.checkpoint && typeof run.conversation_id === "string")
          cleanup = Math.min(cleanup, this.context.save({ id, bot_id: String(run.bot_id), caller_id: String(run.caller_id),
            conversation_id: run.conversation_id }, output.checkpoint, now, this.storageBudget, projectStorage) ?? Infinity);
      }
      return { changed: !!run, deadline: cleanup < Infinity ? cleanup : undefined };
    }));
    if (changed) this.onRunChanged?.(id);
    return deadline;
  }
  markUsage(id: string) {
    return Boolean(this.db.sql.prepare(`UPDATE bot_runs SET usage_pending=1 WHERE id=? AND status='running'`).run(id).changes);
  }
  confirmUsage(id: string, grant?: NonNullable<Run["usage_grant"]>) {
    this.db.sql.prepare("UPDATE bot_runs SET invocation_receipt=NULL,usage_grant=? WHERE id=?")
      .run(grant ?? null, id);
  }
  pendingUsage(now: number, limit: number) {
    return this.db.sql.prepare(`SELECT id,result,settlement_digest,settlement_attempts,settlement_usage FROM bot_runs
      WHERE usage_pending=1 AND status IN ('completed','failed','cancelled') AND coalesce(settlement_retry_at,0)<=?
      ORDER BY coalesce(settlement_retry_at,0),updated_at LIMIT ?`).all(now, limit).map(row => ({
      id: String(row.id), attempts: Number(row.settlement_attempts),
      digest: row.settlement_digest ? String(row.settlement_digest) : row.result ? digest(JSON.parse(String(row.result))) : undefined,
      usage: row.settlement_usage ? JSON.parse(String(row.settlement_usage)) as BotModelUsage : undefined }));
  }
  deferUsage(id: string, at: number) {
    this.db.sql.prepare(`UPDATE bot_runs SET settlement_retry_at=?,settlement_attempts=settlement_attempts+1
      WHERE id=? AND usage_pending=1`).run(at, id);
  }
  finishUsage(id: string, charged: string) {
    const row = this.db.sql.prepare(`UPDATE bot_runs SET usage_pending=0,charged_units=?,settlement_retry_at=NULL,settlement_usage=NULL
      WHERE id=? RETURNING status`).get(charged, id);
    if (row && row.status !== "queued" && row.status !== "running") this.onRunChanged?.(id);
  }
  fail(id: string, code: BotFailureCode) {
    const changed = this.db.transaction(() => {
      const changed = this.db.sql.prepare(`UPDATE bot_runs SET status='failed',input=NULL,invocation_receipt=NULL,error_code=?,lease_until=NULL,updated_at=?
        WHERE id=? AND status='running'`).run(code, Date.now(), id).changes;
      if (changed) this.clearInput(id);
      return changed;
    });
    if (changed) this.onRunChanged?.(id);
  }
  cancel(bot: Definition, caller: string, id: string): boolean {
    const cancelled = this.db.transaction(() => {
      const changed = this.db.sql.prepare(`UPDATE bot_runs SET status='cancelled',input=NULL,invocation_receipt=NULL,lease_until=NULL,updated_at=?
        WHERE bot_id=? AND caller_id=? AND id=? AND status IN ('queued','running')`).run(Date.now(), bot.id, caller, id).changes;
      if (changed) this.clearInput(id);
      return Boolean(changed);
    });
    if (cancelled) this.onRunChanged?.(id);
    return cancelled;
  }
  private clearInput(id: string) {
    this.runFiles.discard(id, "input");
  }
  deleteConversations(bot: Definition, caller: string, conversation?: string) {
    const { active, settling } = this.db.transaction(() => {
      const filter = "bot_id=? AND caller_id=? AND hidden=0 AND (? IS NULL OR conversation_id=?)";
      const args = [bot.id, caller, conversation ?? null, conversation ?? null] as const;
      const rows = this.db.sql.prepare(`SELECT id,status,result,usage_pending FROM bot_runs WHERE ${filter}`).all(...args);
      const now = Date.now();
      this.workspace.remove(bot.id, caller, conversation);
      this.db.sql.prepare(`INSERT OR IGNORE INTO bot_deleted_conversations
        SELECT bot_id,caller_id,conversation_id,? FROM bot_conversations
        WHERE bot_id=? AND caller_id=? AND (? IS NULL OR conversation_id=?)`).run(now, ...args);
      if (conversation) this.db.sql.prepare("INSERT OR IGNORE INTO bot_deleted_conversations VALUES(?,?,?,?)").run(bot.id, caller, conversation, now);
      this.db.sql.prepare("DELETE FROM bot_conversations WHERE bot_id=? AND caller_id=? AND (? IS NULL OR conversation_id=?)").run(...args);
      const erase = this.db.sql.prepare(`UPDATE bot_runs SET hidden=1,input=NULL,conversation_id=NULL,message_text=NULL,
        message_attachments=NULL,result=NULL,settlement_digest=?,invocation_receipt=NULL,lease_until=NULL,
        status=CASE WHEN status IN ('queued','running') THEN 'cancelled' ELSE status END WHERE id=?`);
      const active: string[] = [], settling: string[] = [];
      for (const row of rows) {
        const id = String(row.id);
        const proof = row.usage_pending && row.result ? digest(JSON.parse(String(row.result))) : null;
        erase.run(proof, id);
        this.clearInput(id);
        this.context.discard(id);
        this.outputs.discard(id);
        if (row.status === "queued" || row.status === "running") active.push(id);
        else if (row.usage_pending) settling.push(id);
      }
      return { active, settling };
    });
    for (const ids of [active, settling]) for (const id of ids) this.onRunChanged?.(id);
    return active;
  }
}
