import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { agentDir, globalModelsFile } from "./paths.ts";
import { installConfiguredChatAdapters } from "./chat-provider-adapters.ts";
import { registerConfiguredVirtualModels } from "./model-routing.ts";
import { pathKey } from "./path-utils.ts";
import { currentSecurityContext } from "./security/context.ts";
import { readSettingsRecord } from "./extension-settings.ts";

export type ExtensionInferenceOptions = { prompt: string; systemPrompt?: string; provider?: string; modelId?: string; maxTokens?: number; signal?: AbortSignal; onText?: (text: string) => void };
export async function generateExtensionText(projectDir: string, options: ExtensionInferenceOptions, authorizeNetwork?: (url: string) => Promise<void>) {
  options.signal?.throwIfAborted();
  if (typeof options.prompt !== "string" || !options.prompt.trim() || options.prompt.length > 100_000) throw new Error("Invalid inference prompt");
  if (Boolean(options.provider) !== Boolean(options.modelId)) throw new Error("provider and modelId must be selected together");
  const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: globalModelsFile, allowModelNetwork: false });
  await installConfiguredChatAdapters(runtime); registerConfiguredVirtualModels(runtime, projectDir);
  const available = await runtime.getAvailable();
  const settings = { ...readSettingsRecord(join(agentDir, "settings.json")), ...readSettingsRecord(join(projectDir, ".pi/settings.json")) };
  const provider = options.provider ?? settings.defaultProvider, modelId = options.modelId ?? settings.defaultModel;
  const model = provider && modelId ? available.find(item => item.provider === provider && item.id === modelId) : available[0];
  if (!model) throw new Error("没有可用模型");
  await authorizeNetwork?.(model.baseUrl);
  const stream = runtime.streamSimple(model, { systemPrompt: options.systemPrompt, messages: [{ role: "user", content: options.prompt, timestamp: Date.now() }] }, { maxTokens: options.maxTokens ?? 1200, signal: options.signal });
  for await (const event of stream) if (event.type === "text_delta") options.onText?.(event.delta);
  const result = await stream.result();
  if (result.stopReason === "error" || result.stopReason === "aborted") throw new Error(result.errorMessage ?? result.stopReason);
  return { text: result.content.filter(item => item.type === "text").map(item => item.text).join(""), model: { provider: model.provider, id: model.id }, usage: result.usage };
}

export type ExtensionWorkOptions = { projectDir: string; extensionId: string; extensionKind: "app" | "plugin"; instanceId?: string; sessionId?: string; text: string; context?: unknown };
export type ExtensionWork = Omit<ExtensionWorkOptions, "text"> & { id: string; status: "queued" | "running" | "cancelling" | "cancelled" | "completed" | "failed"; context: unknown; result?: unknown; error?: string; progress?: { event: string; text?: string } };
type Work = ExtensionWork & { controller: AbortController; abort?: () => Promise<void>; emit: () => void };
const works = new Map<string, Work>(), activeSessions = new Set<string>();
const active = (work: Work) => ["queued", "running", "cancelling"].includes(work.status);
export function readExtensionWork(projectDir: string, id: string): ExtensionWork {
  const work = works.get(id); if (!work || pathKey(work.projectDir) !== pathKey(projectDir)) throw new Error("Agent work unavailable");
  const { controller: _, abort: __, emit: ___, ...value } = work; return structuredClone(value);
}
export async function cancelExtensionWork(projectDir: string, id: string) {
  readExtensionWork(projectDir, id); const work = works.get(id)!;
  if (active(work)) {
    work.status = work.status === "queued" ? "cancelled" : "cancelling";
    work.controller.abort(); work.emit(); await work.abort?.();
  }
  return readExtensionWork(projectDir, id);
}
export function startExtensionWork(options: ExtensionWorkOptions, notify: (work: ExtensionWork) => void = () => {}) {
  const parent = currentSecurityContext();
  if (typeof options.text !== "string" || !options.text.trim() || options.text.length > 100_000 || JSON.stringify(options.context ?? {}).length > 256_000) throw new Error("Invalid Agent request");
  if (works.size >= 256) { for (const [id, work] of works) if (!active(work)) works.delete(id); }
  if (works.size >= 256) throw new Error("Too many active Agent requests");
  const id = randomUUID(), { text, ...identity } = options;
  const work: Work = { ...identity, id, status: "queued", context: structuredClone(options.context ?? {}), controller: new AbortController(), emit: () => {} };
  works.set(id, work);
  const emit = () => { try { notify(readExtensionWork(options.projectDir, id)); } catch { /* A detached UI does not stop accepted work. */ } }; work.emit = emit;
  void (async () => {
    const { startRpcSession } = await import("./rpc-manager.ts");
    const { resolveSessionPath } = await import("./session-reader.ts");
    const requested = options.sessionId || randomUUID();
    if (activeSessions.has(requested)) throw new Error("该会话已有 App 工作正在执行");
    activeSessions.add(requested);
    let unsubscribe: (() => void) | undefined;
    try {
      work.controller.signal.throwIfAborted();
      const file = options.sessionId ? await resolveSessionPath(requested) : "";
      if (options.sessionId && !file) throw new Error("目标会话不存在");
      if (file && pathKey(SessionManager.open(file).getCwd()) !== pathKey(options.projectDir)) throw new Error("目标会话属于其它项目");
      work.controller.signal.throwIfAborted();
      const { session, realSessionId } = await startRpcSession(requested, file ?? "", options.projectDir, undefined, { newSessionId: requested });
      if (pathKey(session.inner.sessionManager.getCwd()) !== pathKey(options.projectDir)) throw new Error("目标会话属于其它项目");
      if (session.inner.isStreaming || session.inner.isCompacting) throw new Error("会话正在执行，请等待完成后再发起 App 工作");
      work.controller.signal.throwIfAborted();
      work.sessionId = realSessionId; work.status = "running"; work.abort = () => session.inner.abort();
      const firstMessage = session.inner.messages.length;
      unsubscribe = session.inner.subscribe(event => {
        if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") work.progress = { event: "text", text: event.assistantMessageEvent.delta };
        else if (["tool_execution_start", "tool_execution_end", "agent_end"].includes(event.type)) work.progress = { event: event.type };
        else return;
        emit();
      });
      emit();
      const { withSecurityContext } = await import("./security/context.ts");
      await withSecurityContext({ ...parent, projectDir: options.projectDir, sessionId: realSessionId, chain: [...(parent?.chain ?? []).filter(item => !(item.kind === options.extensionKind && item.id === options.extensionId)), { kind: "session", id: realSessionId }, { kind: options.extensionKind, id: options.extensionId }], parentRequestId: id, signal: work.controller.signal },
        () => session.inner.prompt(`${text}\n\n[Extension request ${id}; instance ${options.instanceId ?? "backend"}]\n${JSON.stringify(work.context)}`, { source: "extension", expandPromptTemplates: false }));
      const result = session.inner.messages.slice(firstMessage).filter(message => message.role === "assistant").at(-1);
      work.result = result;
      if (work.controller.signal.aborted || result?.stopReason === "aborted") work.status = "cancelled";
      else if (!result || result.stopReason === "error") throw new Error(result?.errorMessage ?? "Agent returned no assistant result");
      else work.status = "completed";
    } finally { unsubscribe?.(); activeSessions.delete(requested); work.abort = undefined; }
  })().catch(error => { work.status = work.controller.signal.aborted ? "cancelled" : "failed"; if (work.status === "failed") work.error = error instanceof Error ? error.message : String(error); }).finally(emit);
  return readExtensionWork(options.projectDir, id);
}
