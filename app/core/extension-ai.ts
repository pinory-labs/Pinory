import { randomUUID } from "node:crypto";
import { requestedAgentTools } from "./agent-tool-policy.ts";
import { loadPiCodingAgent, loadRpcManager, loadSessionReader } from "./runtime-loader.ts";
import { agentDir } from "./paths.ts";
import { modelRuntimeOptions } from "./model-config.ts";
import { pathKey } from "./path-utils.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import type { AgentRequestOptions, AgentSessionTarget, AgentWork } from "../../resources/extension-runtime/agent-contract.ts";
import { reserveAppAgentSession, markAppAgentSessionInitialized, appAgentSessionInitialized, type AppSessionBinding } from "./extension-agent-sessions.ts";
import { listProjects } from "./project-store.ts";
import { listPlatformActivity, updatePlatformActivity } from "./platform-activity.ts";
import { defaultProjectAgentId, inProjectAgent, resolveProjectAgent } from "./project-agents.ts";
import { currentProjectAgent } from "./agent-context.ts";
import { findExtensionResource } from "./extension-index.ts";
import { createExtensionAuthorizer } from "./extension-authorization.ts";

export type ExtensionInferenceOptions = { agentId?: string; prompt: string; systemPrompt?: string; provider?: string; modelId?: string; maxTokens?: number; yieldToSession?: string; signal?: AbortSignal; onText?: (text: string) => void };
export async function generateExtensionText(projectDir: string, options: ExtensionInferenceOptions, authorizeModel?: (url: string) => Promise<void>): Promise<{ text: string; model: { provider: string; id: string }; usage: unknown }> {
  if (options.yieldToSession) {
    const { withBackgroundInference } = await import("./outbound-snapshot.ts");
    return withBackgroundInference(projectDir, options.yieldToSession, options.signal, signal => generateExtensionText(projectDir, { ...options, yieldToSession: undefined, signal }, authorizeModel));
  }
  let started = false;
  try {
  options.signal?.throwIfAborted();
  if (typeof options.prompt !== "string" || !options.prompt.trim() || options.prompt.length > 100_000) throw new Error("Invalid inference prompt");
  if (Boolean(options.provider) !== Boolean(options.modelId)) throw new Error("provider and modelId must be selected together");
  const [{ ModelRuntime }, { configureProjectChatModels }] = await Promise.all([
    loadPiCodingAgent(), import("./project-chat-models.ts"),
  ]);
  options.signal?.throwIfAborted();
  const runtime = await ModelRuntime.create(modelRuntimeOptions(projectDir));
  const { models, defaultModel } = await configureProjectChatModels(runtime, projectDir);
  const model = options.provider && options.modelId
    ? models.find(item => item.provider === options.provider && item.id === options.modelId) : defaultModel;
  if (!model) throw new Error("没有可用模型");
  await authorizeModel?.(model.baseUrl);
  options.signal?.throwIfAborted();
  started = true;
  const stream = runtime.streamSimple(model, { systemPrompt: options.systemPrompt, messages: [{ role: "user", content: options.prompt, timestamp: Date.now() }] }, { maxTokens: options.maxTokens ?? 1200, signal: options.signal });
  for await (const event of stream) if (event.type === "text_delta") options.onText?.(event.delta);
  const result = await stream.result();
  if (result.stopReason === "error" || result.stopReason === "aborted") throw new Error(result.errorMessage ?? result.stopReason);
  return { text: result.content.filter(item => item.type === "text").map(item => item.text).join(""), model: { provider: model.provider, id: model.id }, usage: result.usage };
  } catch (error) { if (!started) throw new Error(`[INFERENCE_NOT_STARTED] ${String(error)}`); throw error; }
}

export type ExtensionWorkOwner = { projectDir: string; extensionId: string; extensionKind: "app" | "plugin"; instanceId?: string; installation?: string };
export type ExtensionOriginOptions = ExtensionWorkOwner & AgentRequestOptions & { sessionId?: string; createSession?: boolean };
export type ExtensionAgentOrigin = { id: string; agentId: string; sessionId: string };
export type ExtensionWorkOptions = ExtensionOriginOptions & import("../../resources/extension-runtime/agent-contract.ts").AgentStartOptions & { /** Host-reserved durable identity. */ workId?: string };
export type ExtensionWork = ExtensionWorkOwner & AgentWork;
export class ExtensionAgentRequestError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) { super(message); this.statusCode = statusCode; }
}
export class ExtensionAgentOriginUnavailableError extends ExtensionAgentRequestError {}
type Origin = ExtensionOriginOptions & ExtensionAgentOrigin & { context: unknown; parent: ReturnType<typeof currentSecurityContext>; binding?: AppSessionBinding };
type Work = ExtensionWork & { controller: AbortController; abort?: () => Promise<void>; emit: () => void };
const works = new Map<string, Work>(), origins = new Map<string, Origin>(), activeSessions = new Set<string>();
const active = (work: Work) => ["queued", "running", "cancelling"].includes(work.status);
export function hasActiveExtensionWork(extensionId: string, extensionKind: "app" | "plugin", projectDir?: string): boolean {
  return [...works.values()].some(work => active(work) && work.extensionId === extensionId && work.extensionKind === extensionKind && (!projectDir || pathKey(projectDir) === pathKey(work.projectDir)));
}
export function hasActiveAgentWork(projectDir: string, agentId: string): boolean {
  return [...works.values()].some(work => active(work) && pathKey(work.projectDir) === pathKey(projectDir) && work.agentId === agentId);
}
function snapshotOrigin(options: ExtensionOriginOptions): Origin {
  if ((options.sessionId !== undefined && (typeof options.sessionId !== "string" || !options.sessionId.trim())) ||
      (options.createSession !== undefined && typeof options.createSession !== "boolean")) throw new ExtensionAgentRequestError("Invalid Agent target");
  if (options.output !== undefined && !["full", "text", "final"].includes(options.output)) throw new ExtensionAgentRequestError("Invalid Agent output");
  if (options.tools !== undefined && options.tools !== false && (!Array.isArray(options.tools) || options.tools.length > 256 || options.tools.some(name => typeof name !== "string" || !name.trim() || name.length > 256))) throw new ExtensionAgentRequestError("Invalid Agent tools");
  const target = options.session;
  if (options.imageModel !== undefined && ((target?.mode !== "app" && target?.mode !== "temporary") ||
      typeof options.imageModel !== "string" || !options.imageModel.trim() || options.imageModel.length > 768)) {
    throw new ExtensionAgentRequestError("Invalid app image model or session");
  }
  if (options.model !== undefined) {
    const model = options.model;
    if ((target?.mode !== "app" && target?.mode !== "temporary") || !model || typeof model !== "object" ||
        typeof model.provider !== "string" || !model.provider.trim() || typeof model.modelId !== "string" || !model.modelId.trim() ||
        model.provider.length > 256 || model.modelId.length > 512) throw new ExtensionAgentRequestError("Invalid app model or session");
  }
  if (target !== undefined) {
    if (!target || typeof target !== "object" || !["app", "existing", "current", "temporary"].includes(target.mode) || options.sessionId !== undefined || options.createSession !== undefined) throw new ExtensionAgentRequestError("Invalid Agent target");
    const fields = target.mode === "app" ? ["mode", "key", "title"] : target.mode === "existing" ? ["mode", "id"] : ["mode"];
    if (Object.keys(target).some(key => !fields.includes(key))) throw new ExtensionAgentRequestError("Invalid Agent target");
    if (target.mode === "app" && (typeof target.key !== "string" || !target.key.trim() || target.key.length > 200 || (target.title !== undefined && (typeof target.title !== "string" || !target.title.trim() || target.title.length > 120)))) throw new ExtensionAgentRequestError("Invalid Agent conversation key or title");
    if (target.mode === "existing" && (typeof target.id !== "string" || !target.id.trim() || target.id.length > 256)) throw new ExtensionAgentRequestError("Invalid Agent target");
  }
  const parent = currentSecurityContext();
  const inheritedSession = parent && pathKey(parent.projectDir) === pathKey(options.projectDir) ? parent.sessionId : undefined;
  if (target?.mode === "current" && !inheritedSession) throw new ExtensionAgentRequestError("没有可用的目标会话");
  if (!options.sessionId && !inheritedSession && options.createSession === false) throw new ExtensionAgentRequestError("没有可用的目标会话");
  let context: unknown;
  try {
    const encoded = JSON.stringify(options.context ?? {});
    if (!encoded || encoded.length > 256_000) throw new Error();
    context = JSON.parse(encoded);
  } catch { throw new ExtensionAgentRequestError("Invalid Agent context"); }
  const inheritedAgentId = inheritedSession && parent?.agentId ? parent.agentId : inheritedSession ? currentProjectAgent(options.projectDir)?.agentId : undefined;
  if (target?.mode === "current" && options.agentId && options.agentId !== inheritedAgentId) throw new ExtensionAgentRequestError("不能把当前会话转给另一位 Agent");
  const installation = options.installation ?? findExtensionResource({ cwd: options.projectDir, agentDir, kind: options.extensionKind, id: options.extensionId })?.path;
  const binding = target?.mode === "app" ? reserveAppAgentSession({ ...options, installation }, target.key) : undefined;
  const agentId = binding?.agentId ?? resolveProjectAgent(options.projectDir, options.agentId ?? (target?.mode === "current" || !target && !options.createSession ? inheritedAgentId : undefined) ?? defaultProjectAgentId(options.projectDir)).agentId;
  const sessionId = binding?.sessionId ?? (target?.mode === "existing" ? target.id : target?.mode === "temporary" ? randomUUID() : target?.mode === "current" ? inheritedSession! : options.sessionId || (options.createSession === true ? undefined : inheritedSession) || randomUUID());
  const createSession = target ? target.mode === "temporary" || (target.mode === "app" && !binding!.initialized) : options.createSession ?? !(options.sessionId || inheritedSession);
  const { projectDir, extensionId, extensionKind, instanceId } = options;
  return { projectDir, extensionId, extensionKind, instanceId, installation, agentId, id: randomUUID(), sessionId, createSession, binding, session: target ? structuredClone(target) : undefined,
    imageModel: options.imageModel,
    ...(options.model ? { model: { provider: options.model.provider, modelId: options.model.modelId } } : {}),
    output: options.output ?? "full", tools: options.tools === false ? false : options.tools?.slice(), context,
    parent: parent ? { ...parent, agentToolNames: parent.agentToolNames?.slice(), chain: parent.chain?.map(item => ({ ...item })), constraints: parent.constraints ? structuredClone(parent.constraints) : undefined } : undefined };
}
function ownOrigin(owner: ExtensionWorkOwner, id: string): Origin {
  const origin = origins.get(id);
  if (!origin || pathKey(origin.projectDir) !== pathKey(owner.projectDir) || origin.extensionId !== owner.extensionId || origin.extensionKind !== owner.extensionKind || origin.instanceId !== owner.instanceId) throw new ExtensionAgentOriginUnavailableError("Agent origin unavailable to this extension or view");
  return origin;
}
/** Capture an operation's return address without starting an Agent or creating a session. */
export function captureExtensionOrigin(options: ExtensionOriginOptions): ExtensionAgentOrigin {
  if (origins.size >= 256) throw new ExtensionAgentRequestError("Too many pending Agent origins; release abandoned operations", 429);
  const origin = snapshotOrigin(options); origins.set(origin.id, origin);
  return { id: origin.id, agentId: origin.agentId, sessionId: origin.sessionId };
}
export function releaseExtensionOrigin(owner: ExtensionWorkOwner, id: string): void {
  ownOrigin(owner, id); origins.delete(id);
}
export function releaseExtensionViewOrigins(instanceId: string): void {
  for (const [id, origin] of origins) if (origin.instanceId === instanceId) origins.delete(id);
}
export function readExtensionWork(projectDir: string, id: string): ExtensionWork {
  for (const [key, work] of works) if (work.expiresAt && work.expiresAt <= Date.now() && !active(work)) works.delete(key);
  const work = works.get(id); if (!work || pathKey(work.projectDir) !== pathKey(projectDir)) throw new ExtensionAgentRequestError("Agent work unavailable", 404);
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
  if (typeof options.text !== "string" || !options.text.trim() || options.text.length > 100_000) throw new ExtensionAgentRequestError("Invalid Agent request");
  if (options.originId !== undefined && (typeof options.originId !== "string" || !options.originId.trim() || [options.agentId, options.sessionId, options.createSession, options.context, options.session, options.output, options.tools, options.model, options.imageModel].some(value => value !== undefined))) throw new ExtensionAgentRequestError("A captured Agent origin cannot be retargeted");
  if (works.size >= 256) { for (const [id, work] of works) if (!active(work)) works.delete(id); }
  if (works.size >= 256) throw new ExtensionAgentRequestError("Too many active Agent requests", 429);
  const origin = options.originId ? ownOrigin(options, options.originId) : snapshotOrigin(options);
  resolveProjectAgent(origin.projectDir, origin.agentId);
  const { projectDir, extensionId, extensionKind, instanceId, agentId, sessionId: requested, context, parent } = origin;
  const text = options.text, id = options.workId ?? randomUUID();
  if (works.has(id)) return readExtensionWork(projectDir, id);
  const temporary = origin.session?.mode === "temporary";
  const work: Work = { projectDir, extensionId, extensionKind, instanceId, agentId, sessionId: temporary ? undefined : requested, temporary, output: origin.output!, text: "", sequence: 0, originId: options.originId, id, status: "queued", context, controller: new AbortController(), emit: () => {} };
  works.set(id, work);
  if (options.originId) origins.delete(options.originId);
  let activityStatus = "";
  const emit = () => {
    work.sequence++;
    if (activityStatus !== work.status) {
      activityStatus = work.status;
      const project = listProjects().find(item => pathKey(item.path) === pathKey(projectDir));
      if (project) {
        try {
          const previous = listPlatformActivity([project]).find(item => item.agentWorkId === id && item.packageId === extensionId && item.kind === extensionKind);
          const status = work.status === "completed" || work.status === "failed" || work.status === "cancelled" ? work.status : "running";
          updatePlatformActivity(projectDir, {projectId:project.id,packageId:extensionId,kind:extensionKind}, {
            ...previous, id:`agent:${id}`, agentWorkId:id, title:previous?.title ?? text.slice(0,100), status,
            unread:status === "running" ? previous?.unread : true, target:previous?.target ?? (work.sessionId ? {sessionId:work.sessionId,agentId:work.agentId} : undefined),
          }, status === "running" ? async () => { await cancelExtensionWork(projectDir,id); } : undefined);
        } catch (error) { console.error("Unable to update Agent activity", error); }
      }
    }
    try { notify(readExtensionWork(projectDir, id)); } catch { /* A detached UI does not stop accepted work. */ }
  }; work.emit = emit;
  void inProjectAgent(projectDir, agentId, async () => {
    work.controller.signal.throwIfAborted();
    await withSecurityContext({ ...currentSecurityContext(), projectDir, signal: work.controller.signal }, () => createExtensionAuthorizer({ cwd: projectDir, agentDir, extensionId, extensionKind })({
      projectDir, source: extensionKind, capability: "agent-invoke", operation: "agent.start",
      resourceKind: "generic", resource: extensionId, sessionId: requested,
      signal: work.controller.signal
    }));
    work.controller.signal.throwIfAborted();
    const { agentWorkLimits } = await import("./agent-work-limits.ts");
    await agentWorkLimits.run(projectDir, work.controller.signal, async () => {
    const [{ startRpcSession, getRpcSession }, { resolveSessionIdentity }] = await Promise.all([loadRpcManager(), loadSessionReader()]);
    const sessionKey = `${pathKey(projectDir)}\0${agentId}\0${requested}`;
    if (activeSessions.has(sessionKey)) throw new Error("该会话已有 App 工作正在执行");
    activeSessions.add(sessionKey);
    let unsubscribe: (() => void) | undefined;
    let releaseRuntime: (() => void) | undefined;
    let session: Awaited<ReturnType<typeof startRpcSession>>["session"] | undefined;
    let originalTools: string[] | undefined;
    try {
      work.controller.signal.throwIfAborted();
      const live = temporary ? undefined : getRpcSession(requested);
      const identity = temporary ? null : await resolveSessionIdentity(requested, projectDir);
      const file = identity?.path;
      if (origin.binding && !file && !live?.isAlive() && appAgentSessionInitialized(origin.binding)) throw new Error("应用会话已删除，请使用新的业务会话标识");
      if (!file && !live?.isAlive() && !origin.createSession) throw new Error("目标会话不存在");
      if ((identity && (!identity.cwd || pathKey(identity.cwd) !== pathKey(projectDir))) ||
          (live?.isAlive() && pathKey(live.inner.sessionManager.getCwd()) !== pathKey(projectDir))) throw new Error("目标会话属于其它项目");
      work.controller.signal.throwIfAborted();
      const started = await startRpcSession(requested, file ?? "", projectDir, temporary && origin.tools === false ? [] : undefined, { newSessionId: requested, temporary, agentId });
      session = started.session;
      const { realSessionId } = started;
      if (realSessionId !== requested) throw new Error("Agent session identity changed");
      if (pathKey(session.inner.sessionManager.getCwd()) !== pathKey(projectDir)) throw new Error("目标会话属于其它项目");
      if (session.inner.isStreaming || session.inner.isCompacting) throw new Error("会话正在执行，请等待完成后再发起 App 工作");
      releaseRuntime = session.holdRuntime();
      work.controller.signal.throwIfAborted();
      if (origin.model) {
        const { provider, modelId } = origin.model;
        const available = await session.inner.modelRuntime.getAvailable();
        const selected = available.find(item => item.provider === provider && item.id === modelId);
        if (!selected) throw new ExtensionAgentRequestError("Selected model is unavailable in this project");
        if (session.inner.model?.provider !== provider || session.inner.model?.id !== modelId) await session.inner.setModel(selected);
        work.controller.signal.throwIfAborted();
      }
      originalTools = session.inner.getActiveToolNames();
      const requestedTools = origin.tools === false ? [] : origin.tools;
      const toolCeiling = requestedAgentTools(originalTools, requestedTools?.length ? session.inner.getAllTools() : [], requestedTools, parent?.agentToolNames);
      if (toolCeiling) session.inner.setActiveToolsByName(originalTools.filter(name => toolCeiling.includes(name)));
      work.status = "running"; work.abort = () => session!.inner.abort();
      if (origin.binding && !session.inner.sessionManager.getEntries().some(entry => entry.type === "custom" && entry.customType === "pinory.app-session")) {
        session.inner.sessionManager.appendCustomEntry("pinory.app-session", { extensionId, extensionKind, key: (origin.session as Extract<AgentSessionTarget, { mode: "app" }>).key });
        session.inner.sessionManager.appendSessionInfo((origin.session as Extract<AgentSessionTarget, { mode: "app" }>).title ?? `${extensionId} · ${(origin.session as Extract<AgentSessionTarget, { mode: "app" }>).key}`);
      }
      const firstMessage = session.inner.messages.length;
      let messageId = "";
      let aborted = false;
      unsubscribe = session.inner.subscribe(event => {
        if (event.type === "agent_settled") {
          aborted = event.aborted;
          return;
        }
        if (work.output === "final") return;
        if (event.type === "message_start" && event.message.role === "assistant") {
          messageId = randomUUID(); work.text = ""; work.progress = { event: "message_start", messageId };
        } else if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
          work.text += event.assistantMessageEvent.delta;
          work.progress = { event: "text", text: event.assistantMessageEvent.delta, messageId };
        } else if (work.output === "full" && (event.type === "tool_execution_start" || event.type === "tool_execution_update" || event.type === "tool_execution_end")) {
          const result = event.type === "tool_execution_end" ? boundedSnapshot(event.result) : event.type === "tool_execution_update" ? boundedSnapshot(event.partialResult) : undefined;
          work.progress = { event: event.type, toolCallId: event.toolCallId, toolName: event.toolName, parentToolCallId: event.parentToolCallId,
            ...(event.type === "tool_execution_start" ? { arguments: boundedSnapshot(event.args) } : { result }), ...(event.type === "tool_execution_end" ? { isError: event.isError, durationMs: event.durationMs } : {}) };
          const calls = work.toolCalls ??= [];
          let call = calls.find(item => item.id === event.toolCallId);
          if (!call) { call = { id: event.toolCallId, name: event.toolName, parentToolCallId: event.parentToolCallId, status: "running" }; calls.push(call); }
          if (calls.length > 64) calls.shift();
          if (event.type === "tool_execution_start") call.arguments = work.progress.arguments;
          else call.result = result;
          if (event.type === "tool_execution_end") {
            call.status = event.isError ? "failed" : "completed";
            call.durationMs = event.durationMs;
          }
        }
        else return;
        emit();
      });
      emit();
      const encodedContext = JSON.stringify(work.context);
      const prompt = encodedContext === "{}" || encodedContext === "[]" || encodedContext === '""' || encodedContext === "null"
        ? text : `${text}\n\n[扩展上下文]\n${encodedContext}`;
      await withSecurityContext({ ...parent, projectDir, agentId, sessionId: realSessionId, appImageModel: origin.imageModel, agentToolNames: toolCeiling, chain: [...(parent?.chain ?? []).filter(item => !(item.kind === extensionKind && item.id === extensionId)), { kind: "session", id: realSessionId }, { kind: extensionKind, id: extensionId }], parentRequestId: id, signal: work.controller.signal },
        () => session!.inner.prompt(prompt, { source: "extension", expandPromptTemplates: false }));
      const result = session.inner.messages.slice(firstMessage).filter(message => message.role === "assistant").at(-1);
      work.text = result?.content.filter(item => item.type === "text").map(item => item.text).join("") ?? "";
      work.result = work.output === "full" && result ? { ...result, content: result.content.filter(item => item.type !== "thinking") } : { text: work.text };
      work.progress = { event: "result", text: work.text };
      if (work.controller.signal.aborted || aborted) work.status = "cancelled";
      else if (!result || result.stopReason === "error") throw new Error(result?.errorMessage ?? "Agent returned no assistant result");
      else work.status = "completed";
    } finally {
      unsubscribe?.();
      try {
        if (session && origin.binding && session.inner.sessionManager.isPersisted() && session.inner.sessionFile) {
          const { existsSync } = await import("node:fs");
          if (existsSync(session.inner.sessionFile)) markAppAgentSessionInitialized(origin.binding);
        }
      } finally {
        try { if (session && originalTools) session.inner.setActiveToolsByName(originalTools); }
        finally {
          releaseRuntime?.();
          try { if (temporary) await session?.destroy(); }
          finally { activeSessions.delete(sessionKey); work.abort = undefined; }
        }
      }
    }
    });
  }).catch(error => { work.status = work.controller.signal.aborted ? "cancelled" : "failed"; if (work.status === "failed") work.error = error instanceof Error ? error.message : String(error); }).finally(() => {
    if (temporary) work.expiresAt = Date.now() + 15 * 60_000;
    try { emit(); } finally { work.emit = () => {}; work.abort = undefined; }
  });
  return readExtensionWork(projectDir, id);
}

function boundedSnapshot(value: unknown): unknown {
  if (value === undefined) return undefined;
  try { const text = JSON.stringify(value); return text.length <= 16_384 ? JSON.parse(text) : { truncated: true, preview: text.slice(0, 16_384) }; }
  catch { return { truncated: true }; }
}
