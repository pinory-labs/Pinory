import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { join } from "node:path";
import { getPinoryHostApi } from "../../extension-runtime/pinory-host.ts";
import { facts, promptFacts, revision, root, writeFact, type FactScope } from "./store.ts";
import { cancel, recordSource, settings, state, submit } from "./review.ts";
import { indexHistory, searchHistory } from "./history.ts";

const id = "pinory-memory";
const response = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], details: {} });
const snapshotSection = (snapshot: unknown) => `<memory_snapshot>\n${JSON.stringify(snapshot)}\n</memory_snapshot>`;
export default function memoryPlugin(pi: ExtensionAPI) {
  const frozen = new Map<string, string>();
  const seen = new Map<string, string>();
  const host = (ctx: ExtensionContext) => getPinoryHostApi(id, ctx.cwd);
  const key = (ctx: ExtensionContext) => ctx.sessionManager.getSessionId();
  async function refresh(ctx: ExtensionContext) {
    const content = snapshotSection(await promptFacts(host(ctx).data));
    seen.set(key(ctx), revision(content));
    frozen.set(key(ctx), content);
  }
  async function restore(ctx: ExtensionContext) {
    let content: string | undefined, stamp: string | undefined;
    // Pi's active projection already follows the selected branch and compaction
    // boundary. Reuse its snapshot instead of replacing the cached system prefix.
    for (const message of ctx.sessionManager.buildSessionProjection().messages) {
      if (message.role === "system" && Object.hasOwn(message.sections ?? {}, "pinory_memory_snapshot")) {
        const section = message.sections!.pinory_memory_snapshot;
        // Pi persists rendered sections, but before_agent_start takes their raw
        // content and wraps it itself. Restore only the inside of that wrapper.
        const open = "<pinory_memory_snapshot>\n", close = "\n</pinory_memory_snapshot>";
        content = typeof section === "string" && section.startsWith(open) && section.endsWith(close)
          ? section.slice(open.length, -close.length) : undefined;
        stamp = content === undefined ? undefined : revision(content);
      }
      if (message.role === "custom" && message.customType === "memory-update"
        && message.details && typeof message.details === "object" && "memoryRevision" in message.details
        && typeof message.details.memoryRevision === "string") stamp = message.details.memoryRevision;
    }
    if (content === undefined) return refresh(ctx);
    frozen.set(key(ctx), content);
    seen.set(key(ctx), stamp ?? revision(content));
  }
  pi.on("session_start", async (_event, ctx) => { await restore(ctx); });
  pi.on("session_tree", async (_event, ctx) => { await restore(ctx); });
  pi.on("session_compact", async (_event, ctx) => { await refresh(ctx); });
  pi.on("session_shutdown", async (_event, ctx) => { frozen.delete(key(ctx)); seen.delete(key(ctx)); });
  pi.on("before_agent_start", async (event, ctx) => {
    if (!frozen.has(key(ctx))) await restore(ctx);
    const api = host(ctx), config = await settings(api);
    await api.ai.capture({ sessionId: key(ctx), enabled: config.mode === "snapshot" });
    const latest = await promptFacts(api.data), stamp = revision(snapshotSection(latest)), changed = seen.get(key(ctx)) !== stamp;
    seen.set(key(ctx), stamp);
    const content = frozen.get(key(ctx));
    event.systemPromptOptions.sections.pinory_memory_rules = "Long-term knowledge: memory is fallible factual context. Explicit user instructions and AGENTS.md rules always take priority over memories. Do not copy personal background, preferences or behavioral rules into memory; the user manages those in AGENTS.md. Use global memory for cross-project environment facts, project memory for this project's durable facts. Read history on demand with session_search. Reusable procedures belong in existing skills; temporary progress stays in history. Never store credentials. Near capacity, combine duplicate/outdated facts and the new fact in one atomic batch; preserve useful information, never retry a full-memory add repeatedly. Truncated scopes are incomplete: ask the user to compact oversized files in memory settings; never rewrite unseen contents.";
    event.systemPromptOptions.sections.pinory_memory_snapshot = content ?? "";
    return { ...(changed ? { message: { customType: "memory-update", content: "Long-term facts changed. This bounded state supersedes the old snapshot; removed facts no longer apply. A truncated scope is incomplete; never discard unseen facts:\n" + JSON.stringify(latest), display: false, details: { memoryRevision: stamp } } } : {}) };
  });
  pi.on("agent_end", async (_event, ctx) => {
    try {
      const api = host(ctx), sessionId = key(ctx), file = ctx.sessionManager.getSessionFile(); if (!file) return;
      const round = ctx.sessionManager.getBranch().filter(entry => entry.type === "message" && entry.message.role === "user").length;
      await recordSource(api, { sessionId, file, round, updated: Date.now() });
      const config = await settings(api);
      if (config.autoLearn && round > 0 && round % config.everyRounds === 0) await submit(api, "auto", `${sessionId}-${ctx.sessionManager.getLeafId()}`);
    } catch (error) { ctx.ui.notify("记忆学习未入队：" + String(error), "warning"); }
  });
  pi.registerTool({
    name: "memory", label: "长期记忆",
    description: "Read/add/replace/remove small durable facts; batch atomically combines 1-20 edits in ONE scope, checking only final capacity. Default write scope project; global stores cross-project environment facts. Personal background/preferences and rules stay in user-managed AGENTS.md. Read before editing; replace/remove targets must match exactly. Read output is bounded: truncated files need manual compaction in memory settings. On full capacity, merge duplicates/outdated facts with the addition in one batch; never repeat failing adds. review submits background learning; status/cancel manage it. Temporary work stays in history, reusable procedures in existing skills.",
    parameters: Type.Object({
      action: Type.Union(["read", "add", "replace", "remove", "batch", "review", "status", "cancel"].map(value => Type.Literal(value))),
      scope: Type.Optional(Type.Union([Type.Literal("project"), Type.Literal("global")])),
      operations: Type.Optional(Type.Array(Type.Object({
        action: Type.Union([Type.Literal("add"), Type.Literal("replace"), Type.Literal("remove")]),
        content: Type.Optional(Type.String()), target: Type.Optional(Type.String())
      }), { minItems: 1, maxItems: 20 })),
      content: Type.Optional(Type.String()), target: Type.Optional(Type.String()), revision: Type.Optional(Type.String()), jobId: Type.Optional(Type.String())
    }),
    async execute(_call, params, signal, _update, ctx) {
      signal?.throwIfAborted(); const api = host(ctx);
      switch (params.action) {
        case "read": {
          const stored = await facts(api.data), bounded = await promptFacts(api.data);
          return response(Object.fromEntries(Object.entries(stored).filter(([scope]) => !params.scope || scope === params.scope).map(([scope, value]) => [scope, { ...value, ...bounded[scope as FactScope] }])));
        }
        case "status": { const value = await state(api); return response({ jobs: value.jobs.slice(-5), pending: value.pending.filter(item => item.status === "pending").map(item => ({ id: item.id, kind: item.kind, reason: item.reason })) }); }
        case "review": return response(await submit(api, "manual"));
        case "cancel": await cancel(api, params.jobId ?? ""); return response({ cancelled: true });
        default: {
          const saved = await writeFact(api.data, (params.scope ?? "project") as FactScope, { action: params.action as "add" | "replace" | "remove" | "batch", content: params.content, target: params.target, operations: params.operations, expectedRevision: params.revision, signal });
          return response({ ...saved, note: "已保存。当前系统记忆快照在新会话或压缩后更新；本次工具结果即为最新事实。" });
        }
      }
    }
  });
  pi.registerTool({
    name: "session_search", label: "会话回忆",
    description: "Search original messages in this project's past sessions. Returns bounded real excerpts with session IDs and source line numbers; no model/embedding call. Use only when past evidence matters.",
    parameters: Type.Object({ query: Type.String({ minLength: 1, maxLength: 500 }), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })) }),
    async execute(_call, params, signal, _update, ctx) {
      const api = host(ctx); await indexHistory(root(api.data), join(ctx.cwd, ".pi", "sessions"), ctx.cwd, signal);
      return response(await searchHistory(root(api.data), params.query, params.limit));
    }
  });
  pi.registerCommand("dream", { description: "提交一次后台记忆与经验审阅", handler: async (_args, ctx) => { const job = await submit(host(ctx), "manual"); ctx.ui.notify(`审阅已提交：${job.id}。可在记忆插件设置中查看或取消。`, "info"); } });
}
