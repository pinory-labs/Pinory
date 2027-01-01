import type { ExtensionAPI, ExtensionContext, SessionBoundaryDraft } from "@earendil-works/pi-coding-agent";
import { collaborationManager, type CollaborationManager } from "../../collaboration.ts";
import { currentProjectAgent } from "../../agent-context.ts";
import { agentWorkLimits } from "../../agent-work-limits.ts";
import { currentSecurityContext } from "../../security/context.ts";

export type CollaborationReceipt = { taskId: string; sessionId: string; accepted?: string[]; delivered?: string[] };
const resultType = "pinory.collaboration.results";

/** Pi owns transcript commits, continuation, aborts and replay. No second run loop,
 * completion queue, resident child runtime or notification polling is needed. */
export function installCollaborationLifecycle(pi: ExtensionAPI, manager: CollaborationManager = collaborationManager) {
  const pending = new Map<string, Set<string>>();
  const delivered = new Set<string>();
  let boundaryReceipts: CollaborationReceipt[] = [];
  let detachAbort: (() => void) | undefined;
  function ingest(value: unknown, sessionId: string) {
    const receipt = (value as { collaboration?: CollaborationReceipt } | undefined)?.collaboration;
    if (!receipt || typeof receipt.taskId !== "string" || receipt.sessionId !== sessionId) return;
    const branches = pending.get(receipt.taskId) ?? new Set<string>();
    for (const id of receipt.accepted ?? []) if (!delivered.has(`${receipt.taskId}:${id}`)) branches.add(id);
    for (const id of receipt.delivered ?? []) { branches.delete(id); delivered.add(`${receipt.taskId}:${id}`); }
    if (branches.size) pending.set(receipt.taskId, branches); else pending.delete(receipt.taskId);
  }
  function restore(ctx: ExtensionContext) {
    boundaryReceipts = [];
    pending.clear();
    delivered.clear();
    for (const entry of ctx.sessionManager.getBranchView("collaboration")) {
      if (entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "collaborate") ingest(entry.message.details, ctx.sessionManager.getSessionId());
      else if (entry.type === "custom_message" && entry.customType === resultType) ingest(entry.details, ctx.sessionManager.getSessionId());
    }
  }
  function owned(taskId: string, ctx: ExtensionContext) {
    const identity = currentProjectAgent(ctx.cwd);
    if (!identity) throw new Error("分工结果缺少来源 Agent 身份");
    const task = manager.find(taskId, identity.projectId);
    if (!task) return;
    if (task.sourceAgentId !== identity.agentId || task.sourceSessionId !== ctx.sessionManager.getSessionId()) throw new Error("分工结果不属于当前会话");
    return task;
  }
  function cancelPending(ctx: ExtensionContext) {
    for (const taskId of pending.keys()) {
      const task = owned(taskId, ctx);
      if (task?.branches.some(branch => branch.status === "queued" || branch.status === "running")) manager.cancel(taskId, undefined, task.sourceProjectId);
    }
  }
  pi.on("session_start", (_event, ctx) => restore(ctx));
  pi.on("session_tree", (_event, ctx) => restore(ctx));
  pi.on("turn_end", (event, ctx) => {
    for (const message of event.toolResults) if (message.toolName === "collaborate") ingest(message.details, ctx.sessionManager.getSessionId());
  });
  pi.on("agent_before_settle", async (event, ctx) => {
    if (!pending.size || event.outcome !== "completed") return;
    const entries = await agentWorkLimits.yieldWhile(async () => {
      const drafts: SessionBoundaryDraft[] = [];
      for (const [taskId, branchIds] of pending) {
        const task = owned(taskId, ctx);
        if (!task) { pending.delete(taskId); continue; }
        const caller = { projectId: task.sourceProjectId, agentId: task.sourceAgentId, sessionId: task.sourceSessionId, source: task.source, installation: task.installation };
        const signal = currentSecurityContext()?.signal ?? ctx.signal;
        const value = await manager.wait(taskId, caller, [...branchIds], signal, Math.floor(6000 / pending.size));
        signal?.throwIfAborted();
        const receipt: CollaborationReceipt = { taskId, sessionId: task.sourceSessionId, delivered: value.results.map(result => result.branchId) };
        drafts.push({ type: "custom_message", customType: resultType, display: false,
          content: `Delegated work finished. Continue the original request using these bounded results; do not redispatch completed work. Full work transcripts remain available on demand.\n${JSON.stringify(value)}`,
          details: { collaboration: receipt } });
      }
      return drafts;
    });
    // Do not acknowledge before Pi commits the boundary. The following native
    // turn sees the persisted receipt, including after reload/tree navigation.
    boundaryReceipts = entries.flatMap(entry => entry.type === "custom_message" ? [(entry.details as {collaboration: CollaborationReceipt}).collaboration] : []);
    return entries.length ? { entries, continue: true } : undefined;
  });
  // The next turn starts only after Pi has committed returned boundary entries.
  pi.on("turn_start", (_event, ctx) => {
    for (const receipt of boundaryReceipts) ingest({ collaboration: receipt }, ctx.sessionManager.getSessionId());
    boundaryReceipts = [];
  });
  pi.on("before_agent_start", (_event, ctx) => {
    if (pending.size) restore(ctx);
    detachAbort?.();
    const signal = currentSecurityContext()?.signal;
    const abort = () => cancelPending(ctx);
    signal?.addEventListener("abort", abort, { once: true });
    detachAbort = () => signal?.removeEventListener("abort", abort);
  });
  pi.on("agent_settled", (event, ctx) => {
    detachAbort?.(); detachAbort = undefined;
    if (event.aborted && pending.size) cancelPending(ctx);
  });
  pi.on("session_shutdown", (_event, ctx) => { detachAbort?.(); detachAbort = undefined; if (pending.size) cancelPending(ctx); pending.clear(); delivered.clear(); });
}
