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

export type ExtensionWorkOwner = { projectDir: string; extensionId: string; extensionKind: "app" | "plugin"; instanceId?: string };
export type ExtensionOriginOptions = ExtensionWorkOwner & { sessionId?: string; createSession?: boolean; context?: unknown };
export type ExtensionAgentOrigin = { id: string; sessionId: string };
export type ExtensionWorkOptions = ExtensionOriginOptions & { originId?: string; text: string };
export type ExtensionWork = ExtensionWorkOwner & { id: string; originId?: string; sessionId: string; status: "queued" | "running" | "cancelling" | "cancelled" | "completed" | "failed"; context: unknown; result?: unknown; error?: string; progress?: { event: string; text?: string } };
type Origin = ExtensionOriginOptions & ExtensionAgentOrigin & { context: unknown; parent: ReturnType<typeof currentSecurityContext> };
type Work = ExtensionWork & { controller: AbortController; abort?: () => Promise<void>; emit: () => void };
const works = new Map<string, Work>(), origins = new Map<string, Origin>(), activeSessions = new Set<string>();
const active = (work: Work) => ["queued", "running", "cancelling"].includes(work.status);
export function hasActiveExtensionWork(extensionId: string, extensionKind: "app" | "plugin", projectDir?: string): boolean {
  return [...works.values()].some(work => active(work) && work.extensionId === extensionId && work.extensionKind === extensionKind && (!projectDir || pathKey(projectDir) === pathKey(work.projectDir)));
}
function snapshotOrigin(options: ExtensionOriginOptions): Origin {
  if ((options.sessionId !== undefined && (typeof options.sessionId !== "string" || !options.sessionId.trim())) ||
      (options.createSession !== undefined && typeof options.createSession !== "boolean")) throw new Error("Invalid Agent target");
  const parent = currentSecurityContext();
  const inheritedSession = parent && pathKey(parent.projectDir) === pathKey(options.projectDir) ? parent.sessionId : undefined;
  if (!options.sessionId && !inheritedSession && options.createSession === false) throw new Error("没有可用的目标会话");
  const sessionId = options.sessionId || (options.createSession === true ? undefined : inheritedSession) || randomUUID();
  let context: unknown;
  try {
    const encoded = JSON.stringify(options.context ?? {});
    if (!encoded || encoded.length > 256_000) throw new Error();
    context = JSON.parse(encoded);
  } catch { throw new Error("Invalid Agent context"); }
  const { projectDir, extensionId, extensionKind, instanceId } = options;
  return { projectDir, extensionId, extensionKind, instanceId, id: randomUUID(), sessionId, createSession: options.createSession ?? !(options.sessionId || inheritedSession), context,
    parent: parent ? { ...parent, chain: parent.chain?.map(item => ({ ...item })), constraints: parent.constraints ? structuredClone(parent.constraints) : undefined } : undefined };
}
function ownOrigin(owner: ExtensionWorkOwner, id: string): Origin {
  const origin = origins.get(id);
  if (!origin || pathKey(origin.projectDir) !== pathKey(owner.projectDir) || origin.extensionId !== owner.extensionId || origin.extensionKind !== owner.extensionKind || origin.instanceId !== owner.instanceId) throw new Error("Agent origin unavailable to this extension or view");
  return origin;
}
/** Capture an operation's return address without starting an Agent or creating a session. */
export function captureExtensionOrigin(options: ExtensionOriginOptions): ExtensionAgentOrigin {
  if (origins.size >= 256) throw new Error("Too many pending Agent origins; release abandoned operations");
  const origin = snapshotOrigin(options); origins.set(origin.id, origin);
  return { id: origin.id, sessionId: origin.sessionId };
}
export function releaseExtensionOrigin(owner: ExtensionWorkOwner, id: string): void {
  ownOrigin(owner, id); origins.delete(id);
}
export function releaseExtensionViewOrigins(instanceId: string): void {
  for (const [id, origin] of origins) if (origin.instanceId === instanceId) origins.delete(id);
}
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
  if (typeof options.text !== "string" || !options.text.trim() || options.text.length > 100_000) throw new Error("Invalid Agent request");
  if (options.originId !== undefined && (typeof options.originId !== "string" || !options.originId.trim() || options.sessionId !== undefined || options.createSession !== undefined || options.context !== undefined)) throw new Error("A captured Agent origin cannot be retargeted");
  if (works.size >= 256) { for (const [id, work] of works) if (!active(work)) works.delete(id); }
  if (works.size >= 256) throw new Error("Too many active Agent requests");
  const origin = options.originId ? ownOrigin(options, options.originId) : snapshotOrigin(options);
  const { projectDir, extensionId, extensionKind, instanceId, sessionId: requested, context, parent } = origin;
  const text = options.text, id = randomUUID();
  const work: Work = { projectDir, extensionId, extensionKind, instanceId, sessionId: requested, originId: options.originId, id, status: "queued", context, controller: new AbortController(), emit: () => {} };
  works.set(id, work);
  if (options.originId) origins.delete(options.originId);
  const emit = () => { try { notify(readExtensionWork(projectDir, id)); } catch { /* A detached UI does not stop accepted work. */ } }; work.emit = emit;
  void (async () => {
    const { startRpcSession, getRpcSession } = await import("./rpc-manager.ts");
    const { resolveSessionPath } = await import("./session-reader.ts");
    if (activeSessions.has(requested)) throw new Error("该会话已有 App 工作正在执行");
    activeSessions.add(requested);
    let unsubscribe: (() => void) | undefined;
    try {
      work.controller.signal.throwIfAborted();
      const live = getRpcSession(requested), file = await resolveSessionPath(requested);
      if (!file && !live?.isAlive() && !origin.createSession) throw new Error("目标会话不存在");
      if ((file && pathKey(SessionManager.open(file).getCwd()) !== pathKey(projectDir)) ||
          (live?.isAlive() && pathKey(live.inner.sessionManager.getCwd()) !== pathKey(projectDir))) throw new Error("目标会话属于其它项目");
      work.controller.signal.throwIfAborted();
      const { session, realSessionId } = await startRpcSession(requested, file ?? "", projectDir, undefined, { newSessionId: requested });
      if (realSessionId !== requested) throw new Error("Agent session identity changed");
      if (pathKey(session.inner.sessionManager.getCwd()) !== pathKey(projectDir)) throw new Error("目标会话属于其它项目");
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
      const encodedContext = JSON.stringify(work.context);
      const prompt = encodedContext === "{}" || encodedContext === "[]" || encodedContext === '""' || encodedContext === "null"
        ? text : `${text}\n\n[扩展上下文]\n${encodedContext}`;
      await withSecurityContext({ ...parent, projectDir, sessionId: realSessionId, chain: [...(parent?.chain ?? []).filter(item => !(item.kind === extensionKind && item.id === extensionId)), { kind: "session", id: realSessionId }, { kind: extensionKind, id: extensionId }], parentRequestId: id, signal: work.controller.signal },
        () => session.inner.prompt(prompt, { source: "extension", expandPromptTemplates: false }));
      const result = session.inner.messages.slice(firstMessage).filter(message => message.role === "assistant").at(-1);
      work.result = result;
      if (work.controller.signal.aborted || result?.stopReason === "aborted") work.status = "cancelled";
      else if (!result || result.stopReason === "error") throw new Error(result?.errorMessage ?? "Agent returned no assistant result");
      else work.status = "completed";
    } finally { unsubscribe?.(); activeSessions.delete(requested); work.abort = undefined; }
  })().catch(error => { work.status = work.controller.signal.aborted ? "cancelled" : "failed"; if (work.status === "failed") work.error = error instanceof Error ? error.message : String(error); }).finally(emit);
  return readExtensionWork(projectDir, id);
}
