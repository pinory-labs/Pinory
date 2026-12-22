import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { Type } from "typebox";
import { memoryContext, agentRoot } from "./context.ts";
import { getPinoryHostApi } from "../../extension-runtime/pinory-host.ts";
import { readPiSessionState } from "../../extension-runtime/pi-session-state.ts";
import { atomic, facts, promptFacts, revision, writeFact, type FactScope } from "./store.ts";
import { cancel, recordSource, settings, state, submit } from "./review.ts";
import { indexAgentHistory, searchHistory } from "./history.ts";

const id = "pinory-memory";
const response = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], details: {} });
const snapshotSection = (snapshot: unknown) => `<memory_snapshot>\n${JSON.stringify(snapshot)}\n</memory_snapshot>`;
type Snapshot = { frozen: string; seen: string };
type Memory = Awaited<ReturnType<typeof memoryContext>>;
const snapshotBytes = 24 * 1024;

async function readSnapshot(file: string): Promise<Snapshot | undefined> {
  const handle = await open(file, "r").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!handle) return;
  try {
    const size = (await handle.stat()).size;
    if (size > snapshotBytes) return;
    const content = Buffer.alloc(size);
    if ((await handle.read(content, 0, size, 0)).bytesRead !== size) return;
    let stored: Partial<Snapshot> | undefined;
    try { stored = JSON.parse(content.toString("utf8")); } catch { return; }
    if (typeof stored?.frozen === "string" && /^<memory_snapshot>\n[\s\S]*\n<\/memory_snapshot>$/.test(stored.frozen)
      && typeof stored.seen === "string" && /^[a-f0-9]{64}$/.test(stored.seen)) return { frozen: stored.frozen, seen: stored.seen };
  } finally { await handle.close(); }
}

export default function memoryPlugin(pi: ExtensionAPI) {
  const host = (ctx: ExtensionContext) => getPinoryHostApi(id, ctx.cwd);
  const key = (ctx: ExtensionContext) => ctx.sessionManager.getSessionId();
  // Native and worker callbacks have the same session ID, even when the worker
  // constructs a fresh read-only context object for each callback.
  let active: { id: string; snapshot: Snapshot } | undefined;
  const activate = (ctx: ExtensionContext, snapshot: Snapshot) => {
    active = { id: key(ctx), snapshot };
    return snapshot;
  };
  const snapshotFile = (memory: Memory) => join(agentRoot(memory.data), "session-snapshot.json");
  async function refresh(ctx: ExtensionContext, memory: Memory): Promise<Snapshot> {
    const frozen = snapshotSection(await promptFacts(memory.data));
    return activate(ctx, { frozen, seen: revision(frozen) });
  }
  async function restore(ctx: ExtensionContext, memory: Memory): Promise<Snapshot> {
    // A Bot run reconstructs the conversation without Pi's internal system
    // messages. Its private runtime directory already belongs to this conversation.
    if (memory.scope === "conversation") {
      const saved = await readSnapshot(snapshotFile(memory));
      if (saved) return activate(ctx, saved);
      const initial = await refresh(ctx, memory);
      await atomic(snapshotFile(memory), JSON.stringify(initial));
      return initial;
    }
    // Pi's active projection already follows the selected branch and compaction
    // boundary. Reuse its snapshot instead of replacing the cached system prefix.
    const { section, detail } = await readPiSessionState(ctx, {
      section: "pinory_memory_snapshot", customType: "memory-update", detail: "memoryRevision"
    });
    const open = "<pinory_memory_snapshot>\n", close = "\n</pinory_memory_snapshot>";
    if (section?.startsWith(open) && section.endsWith(close)) {
      const frozen = section.slice(open.length, -close.length);
      return activate(ctx, { frozen, seen: detail ?? revision(frozen) });
    }
    return refresh(ctx, memory);
  }
  pi.on("session_start", async (_event, ctx) => { await restore(ctx, await memoryContext(host(ctx))); });
  pi.on("session_tree", async (_event, ctx) => { await restore(ctx, await memoryContext(host(ctx))); });
  pi.on("session_compact", async (_event, ctx) => { await refresh(ctx, await memoryContext(host(ctx))); });
  pi.on("session_shutdown", (_event, ctx) => { if (active?.id === key(ctx)) active = undefined; });
  pi.on("before_agent_start", async (event, ctx) => {
    const api = host(ctx), memory = await memoryContext(api);
    const snapshot = active?.id === key(ctx) ? active!.snapshot : await restore(ctx, memory);
    if (memory.scope !== "conversation") await api.ai.capture({ sessionId: key(ctx), enabled: (await settings(api)).mode === "snapshot" });
    const latest = await promptFacts(memory.data), stamp = revision(snapshotSection(latest));
    const sections = event.systemPromptOptions.sections;
    sections.pinory_memory_rules = memory.scope === "conversation"
      ? "Memory contains fallible facts from this conversation's own storage. Use an available scope from memory read. Never store credentials. Data may expire with the conversation's temporary Bot files."
      : "Long-term knowledge: memory is fallible factual context. Explicit user instructions and AGENTS.md rules always take priority over memories. Do not copy personal background, preferences or behavioral rules into memory; the user manages those in AGENTS.md. Use agent memory for your own durable knowledge, project memory for verified facts common to all project Agents, global memory for cross-project environment facts. Read history on demand with session_search. Reusable procedures belong in existing skills; temporary progress stays in history. Never store credentials. Near capacity, combine duplicate/outdated facts and the new fact in one atomic batch; preserve useful information, never retry a full-memory add repeatedly. Truncated scopes are incomplete: ask the user to compact oversized files in memory settings; never rewrite unseen contents.";
    sections.pinory_memory_snapshot = snapshot.frozen;
    const changed = snapshot.seen !== stamp;
    if (memory.scope === "conversation") {
      // Bot replay restores user/assistant turns, not internal custom messages.
      // Keep including an update relative to the frozen snapshot while facts differ.
      return changed ? memoryUpdate(latest, stamp) : {};
    }
    snapshot.seen = stamp;
    return changed ? memoryUpdate(latest, stamp) : {};
  });
  pi.on("agent_end", async (_event, ctx) => {
    try {
      const api = host(ctx), sessionId = key(ctx), memory=await memoryContext(api);
      if (memory.scope === "conversation") return;
      const round = (await readPiSessionState(ctx, { userTurns: true })).userTurns ?? 0;
      await recordSource(api, { sessionId, agentId:memory.agentId, round, updated: Date.now() });
      const config = await settings(api);
      if (config.autoLearn && round > 0 && round % config.everyRounds === 0) await submit(api, "auto", `${sessionId}-${ctx.sessionManager.getLeafId()}`);
    } catch (error) { ctx.ui.notify("记忆学习未入队：" + String(error), "warning"); }
  });
  pi.registerTool({
    name: "memory", label: "长期记忆", exposure: "deferred", defaultActive: false,
    description: "Read/add/replace/remove small durable facts; batch atomically combines 1-20 edits in ONE scope, checking only final capacity. Default write scope agent; project is shared by all project Agents; global stores cross-project environment facts. Personal background/preferences and rules stay in user-managed AGENTS.md. Read before editing; replace/remove targets must match exactly. Read output is bounded: truncated files need manual compaction in memory settings. On full capacity, merge duplicates/outdated facts with the addition in one batch; never repeat failing adds. review submits background learning; status/cancel manage it. Temporary work stays in history, reusable procedures in existing skills.",
    parameters: Type.Object({
      action: Type.Union(["read", "add", "replace", "remove", "batch", "review", "status", "cancel"].map(value => Type.Literal(value))),
      scope: Type.Optional(Type.Union([Type.Literal("agent"), Type.Literal("project"), Type.Literal("global")])),
      operations: Type.Optional(Type.Array(Type.Object({
        action: Type.Union([Type.Literal("add"), Type.Literal("replace"), Type.Literal("remove")]),
        content: Type.Optional(Type.String()), target: Type.Optional(Type.String())
      }), { minItems: 1, maxItems: 20 })),
      content: Type.Optional(Type.String()), target: Type.Optional(Type.String()), revision: Type.Optional(Type.String()), jobId: Type.Optional(Type.String())
    }),
    async execute(_call, params, signal, _update, ctx) {
      signal?.throwIfAborted(); const api = host(ctx), memory=await memoryContext(api);
      switch (params.action) {
        case "read": {
          const stored = await facts(memory.data), bounded = await promptFacts(memory.data);
          return response(Object.fromEntries(Object.entries(stored).filter(([scope]) => !params.scope || scope === params.scope).map(([scope, value]) => [scope, { ...value, ...bounded[scope as FactScope] }])));
        }
        case "status": { const value = await state(api); return response({ jobs: value.jobs.slice(-5), pending: value.pending.filter(item => item.status === "pending").map(item => ({ id: item.id, kind: item.kind, reason: item.reason })) }); }
        case "review": {
          if (memory.scope === "conversation") throw new Error("此会话仅保存当前 Bot 的记忆，不会调用作者的后台记忆审阅。");
          return response(await submit(api, "manual"));
        }
        case "cancel": await cancel(api, params.jobId ?? ""); return response({ cancelled: true });
        default: {
          const saved = await writeFact(memory.data, (params.scope ?? "agent") as FactScope, { action: params.action as "add" | "replace" | "remove" | "batch", content: params.content, target: params.target, operations: params.operations, expectedRevision: params.revision, signal });
          return response({ ...saved, note: "已保存。当前系统记忆快照在新会话或压缩后更新；本次工具结果即为最新事实。" });
        }
      }
    }
  });
  pi.registerTool({
    name: "session_search", label: "会话回忆", exposure: "deferred", defaultActive: false,
    description: "Search original messages in this Agent's past sessions. Returns bounded real excerpts with session IDs and source line numbers; no model/embedding call. Use only when past evidence matters.",
    parameters: Type.Object({ query: Type.String({ minLength: 1, maxLength: 500 }), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })) }),
    async execute(_call, params, signal, _update, ctx) {
      const api = host(ctx), memory=await memoryContext(api);
      if (memory.scope === "conversation") throw new Error("Bot 无法搜索作者 Agent 的其他会话；可直接追问当前对话。");
      await indexAgentHistory(api,memory.agentId,signal);
      return response(await searchHistory(agentRoot(memory.data), params.query, params.limit));
    }
  });
  pi.registerCommand("dream", { description: "提交一次后台记忆与经验审阅", handler: async (_args, ctx) => { const job = await submit(host(ctx), "manual"); ctx.ui.notify(`审阅已提交：${job.id}。可在记忆插件设置中查看或取消。`, "info"); } });
}

function memoryUpdate(latest: unknown, stamp: string) {
  return { message: { customType: "memory-update", content: "Long-term facts changed. This bounded state supersedes the old snapshot; removed facts no longer apply. A truncated scope is incomplete; never discard unseen facts:\n" + JSON.stringify(latest), display: false, details: { memoryRevision: stamp } } };
}
