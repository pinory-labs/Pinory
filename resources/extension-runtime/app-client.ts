import { App, applyDocumentTheme, applyHostStyleVariables, type McpUiStyles, type McpUiTheme } from "@modelcontextprotocol/ext-apps";
import { z } from "zod/v4";
import { runAppCall, AppCallError, type AppCallOptions } from "./app-operation.ts";
import { selectHostThemeVariables, type HostThemeVariables } from "./app-theme.ts";
import type { AppRuntimeLifecycleEvent, AppRuntimePauseReason } from "./app-runtime-lifecycle.ts";
import type { AppRuntimeSnapshot, AppRuntimeVersion } from "./app-runtime-contract.ts";
export type * from "./app-runtime-contract.ts";
import type { AgentRequestOptions, AgentWork } from "./agent-contract.ts";
import type { AppLayout, PlatformCapabilities, AppOpenTarget, AppLaunch, ActivityInput, ActivityItem } from "./platform-contract.ts";
import { applyAppLayout } from "./app-layout.ts";
import { requestAppApi } from "./app-http-client.ts";
import { canonicalLocale } from "./localization.mjs";
import {
  appBinaryFileEndpoint, type AppBinaryRead, type AppBinarySave, type AppFileReferenceSelection,
  type AppBinaryStat, type AppFileDestination, type AppFileSaveAs, type AppFileSaveAsResult,
} from "./app-binary-file-contract.ts";
export type * from "./app-binary-file-contract.ts";
export { bindAppDraft, type AppDraftOptions, type AppDraftState, type AppDraftSaveStatus } from "./app-draft.ts";
export { applyAppLayout } from "./app-layout.ts";
export type * from "./platform-contract.ts";
export type { AgentRequestOptions, AgentSessionTarget, AgentWork, AgentToolCall, AgentWorkProgress } from "./agent-contract.ts";
export { AppCallError, type AppCallOptions, type AppCallState } from "./app-operation.ts";
export type AppHostContext = {
  project: { id: string; path: string }; packageId: string; instanceId: string; agentId?: string; sessionId?: string; sessionPending?: boolean;
  config: Record<string, unknown>; platform?: "desktop" | "mobile"; presentation?: "workspace" | "mobile-immersive";
  /** Host interface language; an App may render a language chosen by its user. */
  locale?: string;
  active: boolean; obscured?: boolean; visible?: boolean; browserFullscreen?: boolean;
  viewport?: AppLayout;
  styles?: { variables?: HostThemeVariables };
  capabilities?: PlatformCapabilities;
  /** Dedicated launch: the host fixes the current conversation for foreground Agent work. */
  exclusive?: { agentPanel: boolean };
  runtime?: { contractVersion: AppRuntimeVersion; adapter: "web"; capabilities: ("viewport" | "pauseResume")[]; snapshot?: AppRuntimeSnapshot; state: "starting" | "running" | "paused" | "closing" | "closed" | "failed"; pauseReason?: AppRuntimePauseReason };
  navigation?: Record<string, unknown>; refreshKey?: number; httpBaseUrl: string;
};
export type { AppRuntimeLifecycleEvent, AppRuntimePauseReason };
export type AgentReceipt = { _meta?: Record<string, unknown> };
type FileHandoffFile = { name: string; mimeType?: string; size?: number };
export type ProjectFileHandoff = FileHandoffFile & { origin: "project"; path: string };
export type ProjectFileReference = { path: string; name?: string; mimeType?: string; size?: number };
export type OutsideFileHandoff = FileHandoffFile & { origin: "outside"; content: Blob | ArrayBuffer | Uint8Array };
export type AppShareFileInput = File | ProjectFileReference | ProjectFileHandoff | OutsideFileHandoff;
export type FileHandoffContent = { name: string; mimeType: string; size: number; contentBase64: string };
export type AppShareFileResult = { cancelled: true } | { cancelled: false; targetKey: string; name: string; mimeType: string; size: number };
export type UiTool = { name: string; description: string; inputSchema: { type: "object"; properties?: Record<string, import("./host-api-contract.ts").JsonValue>; required?: string[] }; execute: (args: Record<string, unknown>, options: { signal: AbortSignal }) => unknown | Promise<unknown> };
const fileHandoffMaxBytes = 15 * 1024 * 1024;
async function encodeFileContent(content: OutsideFileHandoff["content"]): Promise<string> {
  const size = content instanceof Blob ? content.size : content.byteLength;
  if (size > fileHandoffMaxBytes) throw new Error("File exceeds the 15 MB limit");
  const bytes = content instanceof Blob ? new Uint8Array(await content.arrayBuffer())
    : content instanceof ArrayBuffer ? new Uint8Array(content) : content;
  if (bytes.length > fileHandoffMaxBytes) throw new Error("File exceeds the 15 MB limit");
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return btoa(binary);
}
function isBrowserFile(value: unknown): value is File {
  return typeof File !== "undefined" && value instanceof File;
}
function projectFileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
}
async function serializeHandoffFile(file: AppShareFileInput): Promise<Record<string, unknown>> {
  if (isBrowserFile(file)) {
    return { origin: "outside", name: file.name, mimeType: file.type, size: file.size,
      contentBase64: await encodeFileContent(file) };
  }
  if ("origin" in file && file.origin === "outside") {
    const { content, ...metadata } = file;
    return { ...metadata, contentBase64: await encodeFileContent(content) };
  }
  if ("origin" in file && file.origin === "project") return file;
  return { origin: "project", ...file, name: file.name ?? projectFileName(file.path) };
}
function decodeHandoffFile(file: FileHandoffContent): File {
  const binary = atob(file.contentBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return new File([bytes], file.name, { type: file.mimeType });
}
// MCP payloads are JSON. Snapshot them before crossing the iframe boundary,
// including nested reactive objects supplied by an App's UI framework.
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const lifecycleViewportSchema = z.object({ width: z.number(), height: z.number(), devicePixelRatio: z.number(), orientation: z.enum(["portrait", "landscape"]), safeArea: z.object({ top: z.number(), right: z.number(), bottom: z.number(), left: z.number() }) }).passthrough();
const lifecycleContextSchema = z.object({ active: z.boolean(), obscured: z.boolean(), visible: z.boolean(), browserFullscreen: z.boolean(), viewport: lifecycleViewportSchema }).passthrough();
const hostLifecycleEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready"), context: lifecycleContextSchema }).passthrough(),
  z.object({ type: z.literal("pause"), reason: z.enum(["inactive", "covered", "background"]) }).passthrough(),
  z.object({ type: z.literal("resume"), context: lifecycleContextSchema }).passthrough(),
  z.object({ type: z.literal("visibilitychange"), visible: z.boolean() }).passthrough(),
  z.object({ type: z.literal("resize"), viewport: lifecycleViewportSchema }).passthrough(),
  z.object({ type: z.literal("orientationchange"), orientation: z.enum(["portrait", "landscape"]) }).passthrough(),
  z.object({ type: z.literal("fullscreenchange"), active: z.boolean() }).passthrough(),
  z.object({ type: z.literal("closeRequested"), reason: z.enum(["user", "app", "teardown"]).optional() }).passthrough(),
  z.object({ type: z.literal("closed") }).passthrough(),
  z.object({ type: z.literal("error"), error: z.string() }).passthrough(),
]);
export function createAppClient(options: { name: string; uiTools?: boolean; layoutCss?: boolean; init: (context: AppHostContext, theme: McpUiTheme) => void; changed?: (context: AppHostContext, theme: McpUiTheme) => void; onFile?: (file: File) => void | Promise<void>; onOpenDocument?: (document: { path: string; type: "file" | "folder"; fragment?: string; line?: number }, signal: AbortSignal) => void | Promise<void>; lifecycle?: (event: AppRuntimeLifecycleEvent) => void | Promise<void>; resourcesChanged?: () => void; fileSourcesChanged?: () => void; workChanged?: (work: AgentWork) => void }) {
  const app = new App({ name: options.name, version: "1.0.0" }, options.uiTools === false ? {} : { tools: {} }, { autoResize: false });
  let context: AppHostContext | undefined, tools: UiTool[] = [], modelContext: Record<string, unknown> = {}, disposed = false, closeRequested = false, closed = false;
  const lifecycleListeners = new Set<(event: AppRuntimeLifecycleEvent) => void | Promise<void>>();
  let lastReadyEvent: Extract<AppRuntimeLifecycleEvent, { type: "ready" }> | undefined;
  const dispatchLifecycle = async (event: AppRuntimeLifecycleEvent) => {
    if (event.type === "closeRequested") {
      if (closeRequested) return;
      closeRequested = true;
    }
    if (event.type === "closed") {
      if (closed) return;
      closed = true;
    }
    if (event.type === "ready") lastReadyEvent = event;
    const pending: Promise<void>[] = [];
    for (const callback of [options.lifecycle, ...lifecycleListeners]) {
      if (!callback) continue;
      try {
        const result = callback(event);
        if (result && typeof result.then === "function") pending.push(Promise.resolve(result).catch(error => { console.error("App lifecycle listener failed", error); }));
      } catch (error) { console.error("App lifecycle listener failed", error); }
    }
    await Promise.all(pending);
  };
  const lifetime = new AbortController();
  const workListeners = new Set<(work: AgentWork) => void>();
  let backHandler: (() => boolean | Promise<boolean>) | undefined;
  app.setRequestHandler("pinory/navigation-back", { params: z.object({}) }, async () => ({ handled: await backHandler?.() === true }));
  let appliedHostTheme = "";
  const updateContext = () => {
    const host = app.getHostContext();
    if (!host) return;
    const variables = selectHostThemeVariables(host.styles?.variables);
    context = {
      ...(host.pinory as unknown as AppHostContext),
      locale: canonicalLocale(host.locale),
      ...(variables ? { styles: { variables } } : {}),
    };
    if (variables) {
      const theme = host.theme ?? "light";
      const signature = JSON.stringify([theme, variables ?? {}]);
      if (signature !== appliedHostTheme) {
        applyDocumentTheme(theme);
        applyHostStyleVariables(variables as unknown as McpUiStyles);
        appliedHostTheme = signature;
      }
    }
    if (options.layoutCss !== false && context.viewport) applyAppLayout(context.viewport);
    return host;
  };
  let receiving = Promise.resolve();
  app.setRequestHandler("pinory/document-open", { params: z.object({ path: z.string(), type: z.enum(["file", "folder"]), fragment: z.string().optional(), line: z.number().optional() }) }, async (document, extra) => {
    if (!options.onOpenDocument) throw new Error("此应用没有接入原文件打开接口");
    const pending = receiving.then(async () => { await ready; extra.mcpReq.signal.throwIfAborted(); await options.onOpenDocument!(document, extra.mcpReq.signal); return {}; });
    receiving = pending.then(() => {}, () => {});
    return pending;
  });
  const receivedFiles = new Map<string, Promise<Record<string, never>>>();
  // The host waits for importDocument to finish, including on an already-open App.
  // Keep imports sequential so simultaneous shares cannot overwrite one another.
  app.setRequestHandler("pinory/file-receive", { params: z.object({ handoffId: z.string() }) }, async ({ handoffId }, extra) => {
    if (!options.onFile) throw new Error("此应用暂不支持接收文件，请选择其它应用");
    const existing = receivedFiles.get(handoffId);
    if (existing) return existing;
    const pending = receiving.then(async () => {
      await ready;
      const file = decodeHandoffFile(await receiveFileHandoff(handoffId, { signal: extra.mcpReq.signal }));
      extra.mcpReq.signal.throwIfAborted();
      await options.onFile!(file);
      return {};
    });
    receiving = pending.then(() => {}, () => {});
    receivedFiles.set(handoffId, pending);
    void pending.then(() => {
      // Retain only acknowledgments, never file bytes, for duplicate requests.
      if (receivedFiles.size > 64) receivedFiles.delete(receivedFiles.keys().next().value!);
    }, () => { receivedFiles.delete(handoffId); });
    return pending;
  });
  if (options.uiTools !== false) {
    app.onlisttools = async () => ({ tools: tools.map(({ execute: _, ...tool }) => json(tool)) });
    app.oncalltool = async (params, extra) => {
      const tool = tools.find(tool => tool.name === params.name); if (!tool) throw new Error("UI tool unavailable");
      try { const result = await tool.execute(params.arguments ?? {}, { signal: extra.mcpReq.signal }); return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: json({ instanceId: context?.instanceId, result }) }; }
      catch (error) { return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] }; }
    };
  }
  app.onhostcontextchanged = () => { const host = updateContext(); if (host && context) options.changed?.(context, host.theme ?? "light"); };
  app.setNotificationHandler("notifications/resources/updated", () => options.resourcesChanged?.());
  app.setNotificationHandler("pinory/notifications/data-changed", { params: z.object({}) }, () => options.resourcesChanged?.());
  app.setNotificationHandler('pinory/notifications/file-sources-changed', { params:z.object({}) }, () => options.fileSourcesChanged?.());
  app.setNotificationHandler("pinory/notifications/agent-work", { params: z.record(z.string(), z.unknown()) }, params => {
    const work = params as AgentWork;
    for (const listener of [options.workChanged, ...workListeners]) {
      try { listener?.(work); } catch (error) { console.error("App work listener failed", error); }
    }
  });
  app.setNotificationHandler("pinory/notifications/lifecycle", { params: hostLifecycleEventSchema }, event => dispatchLifecycle(event as AppRuntimeLifecycleEvent));
  app.onteardown = async () => {
    if (context?.runtime && !closeRequested) await dispatchLifecycle({ type: "closeRequested", reason: "teardown" });
    disposed = true; lifetime.abort(); return {};
  };
  const ready = app.connect().then(() => {
    const host = updateContext()!;
    options.init(context!, host.theme ?? "light");
  }).catch(error => { void dispatchLifecycle({ type: "error", error: error instanceof Error ? error.message : String(error) }); throw error; });
  void ready.catch(() => {});
  let loadingCount = 0;
  // UI state uses the existing iframe bridge; it never traverses the backend.
  const publishLoading = (loading: boolean) => ready.then(() => {
    if (!disposed) return app.notification({ method: "pinory/notifications/loading", params: { loading } });
  }).catch(() => {});
  async function withLoading<T>(operation: () => Promise<T>): Promise<T> {
    if (++loadingCount === 1) void publishLoading(true);
    try { return await operation(); }
    finally { if (--loadingCount === 0) void publishLoading(false); }
  }
  async function call<T>(name: string, args: Record<string, unknown> = {}, options?: AppCallOptions): Promise<T> {
    const snapshot = json(args);
    return runAppCall(ready, async requestOptions => {
      if (disposed) throw new AppCallError("CLOSED", "应用已关闭");
      const result = await app.callServerTool({ name, arguments: snapshot }, requestOptions);
      if (result.isError) throw new AppCallError("REMOTE_ERROR", result.content.filter(item => item.type === "text").map(item => item.text).join("\n"));
      return result.structuredContent as T;
    }, options, lifetime.signal);
  }
  async function receiveFileHandoff(handoffId: string, options?: AppCallOptions): Promise<FileHandoffContent> {
    return runAppCall(ready, async request => {
      return (await call<{ file: FileHandoffContent }>("pinory.fileHandoff.receive", { handoffId }, request)).file;
    }, options, lifetime.signal);
  }
  async function readWork(requestId: string, options?: AppCallOptions) { return call<AgentWork>("pinory.agent.read", { requestId }, options); }
  function subscribeWork(requestId: string, listener: (work: AgentWork) => void, onError?: (error: unknown) => void) {
    let sequence = -1, active = true, polling = false;
    const accept = (work: AgentWork) => {
      if (!active || work.id !== requestId || work.sequence <= sequence) return;
      sequence = work.sequence; listener(work);
    };
    const refresh = async () => {
      if (polling || !active || disposed) return;
      polling = true;
      try { accept(await readWork(requestId)); } catch (error) { if (active) onError?.(error); }
      finally { polling = false; }
    };
    workListeners.add(accept);
    void refresh();
    // Read-only recovery covers reconnects and a missed final event. Never replay start/reply.
    const timer = setInterval(() => { void refresh(); }, 2500);
    const stop = () => { active = false; clearInterval(timer); workListeners.delete(accept); lifetime.signal.removeEventListener("abort", stop); };
    lifetime.signal.addEventListener("abort", stop, { once: true });
    return stop;
  }
  const fileRequestOptions = (request: AppCallOptions) => ({ signal: request.signal, timeout: Math.min(request.timeout ?? 120_000, 120_000) });
  async function writeOriginal(file: AppBinarySave, request: AppCallOptions & { signal: AbortSignal }) {
    const fileClient = await import("./app-binary-file-client.ts");
    const { ticket } = await call<{ ticket: string }>("pinory.files.binary", { mode: "write", path: file.path, version: file.version }, fileRequestOptions(request));
    return fileClient.sendAppBinaryFile(new URL(appBinaryFileEndpoint, context!.httpBaseUrl).href, ticket, file.content, request);
  }
  const fileWriteTimeout = 30 * 60_000;
  const files = {
    select(options?: AppCallOptions) { return call<AppFileReferenceSelection>("pinory.files.selectReference", {}, options); },
    stat(path: string, options?: AppCallOptions) {
      return runAppCall(ready, request => call<AppBinaryStat>("pinory.files.stat", { path }, request), options, lifetime.signal);
    },
    async read(path: string, input: AppBinaryRead = {}, options?: AppCallOptions) {
      if (input.range && (!Number.isSafeInteger(input.range.start) || !Number.isSafeInteger(input.range.end)
        || input.range.start < 0 || input.range.end < input.range.start)) throw new RangeError("Invalid byte range");
      return runAppCall(ready, async request => {
        const fileClient = await import("./app-binary-file-client.ts");
        const { ticket } = await call<{ ticket: string }>("pinory.files.binary", { mode: "read", path, version: input.version }, fileRequestOptions(request));
        return fileClient.receiveAppBinaryFile(new URL(appBinaryFileEndpoint, context!.httpBaseUrl).href, ticket, input, request,
          async next => {
            const issued = await call<{ ticket: string }>("pinory.files.binary", { mode: "read", path, version: next.version }, fileRequestOptions(request));
            return issued.ticket;
          });
      }, options, lifetime.signal);
    },
    async save(file: AppBinarySave & { version: string }, options?: AppCallOptions) {
      if (!file.version) throw new TypeError("Saving an original requires its file version");
      return runAppCall(ready, request => writeOriginal(file, request), { timeout: fileWriteTimeout, ...options }, lifetime.signal);
    },
    async saveAs(file: AppFileSaveAs, options?: AppCallOptions): Promise<AppFileSaveAsResult> {
      return runAppCall(ready, async request => {
        const target = await call<AppFileDestination>("pinory.files.selectDestination", { name: file.name }, fileRequestOptions(request));
        request.signal.throwIfAborted();
        if (target.status === "cancelled") return target;
        if (target.status === "download") {
          const fileClient = await import("./app-binary-file-client.ts");
          request.signal.throwIfAborted();
          return fileClient.downloadAppFile(file);
        }
        return writeOriginal({ content: file.content, path: target.path, version: target.version }, request);
      }, { timeout: fileWriteTimeout, ...options }, lifetime.signal);
    },
  };
  return {
    files,
    app, ready, call, withLoading,
    async request<T>(apiId: string, body: Record<string, unknown> = {}, options?: AppCallOptions): Promise<T> {
      const snapshot = json(body);
      return runAppCall(ready, request => {
        if (disposed) throw new AppCallError("CLOSED", "应用已关闭");
        return requestAppApi<T>(context!.httpBaseUrl + encodeURIComponent(apiId), snapshot, request);
      }, options, lifetime.signal);
    },
    getContext() { return context; },
    onLifecycle(listener: (event: AppRuntimeLifecycleEvent) => void | Promise<void>, replayReady = true) {
      lifecycleListeners.add(listener);
      if (replayReady && lastReadyEvent) {
        try { void Promise.resolve(listener(lastReadyEvent)).catch(error => { console.error("App lifecycle listener failed", error); }); }
        catch (error) { console.error("App lifecycle listener failed", error); }
      }
      return () => lifecycleListeners.delete(listener);
    },
    async requestDisplayMode(mode: "inline" | "fullscreen", options?: AppCallOptions) {
      return runAppCall(ready, request => app.requestDisplayMode({ mode }, request), options, lifetime.signal);
    },
    setTools(value: UiTool[]) { if (options.uiTools === false) return; tools = value; if (context) void app.notification({ method: "notifications/tools/list_changed" }); },
    httpUrl(apiId: string, query: Record<string, string> = {}) { if (!context) throw new Error("App not initialized"); return context.httpBaseUrl + encodeURIComponent(apiId) + "?" + new URLSearchParams(query); },
    async updateContext(value: Record<string, unknown>, options?: AppCallOptions) { modelContext = { ...modelContext, ...json(value) }; const snapshot = json(modelContext); return runAppCall(ready, request => app.updateModelContext({ structuredContent: snapshot }, request), options, lifetime.signal); },
    async dirty(value: boolean, options?: AppCallOptions) { modelContext.dirty = value; const snapshot = json(modelContext); return runAppCall(ready, request => app.updateModelContext({ structuredContent: snapshot }, request), options, lifetime.signal); },
    async compose(text: string, options?: AppCallOptions) { return runAppCall(ready, request => app.callServerTool({ name: "pinory.view.compose", arguments: {text} }, request), options, lifetime.signal); },
    async ask(text: string, options?: AppCallOptions) { return await runAppCall(ready, request => app.sendMessage({ role: "user", content: [{ type: "text", text }] }, request), options, lifetime.signal) as AgentReceipt; },
    async listProjectModels(options?: AppCallOptions) {
      type Choice = { provider: string; modelId: string };
      return call<{ models: (Choice & { label: string })[]; defaultModel: Choice | null; imageModel: string | null; imageModels: (Choice & { label: string })[] }>("pinory.models.list", {}, options);
    },
    async startAgent(text: string, options: AgentRequestOptions = {}, callOptions?: AppCallOptions): Promise<AgentWork> {
      return call<AgentWork>("pinory.agent.start", { ...options, session: options.session ?? { mode: "app", key: "default" }, text }, callOptions);
    },
    async captureAgent(contextSnapshot: Record<string, unknown> = modelContext, options: Omit<AgentRequestOptions, "context"> = {}) {
      const snapshot = json(contextSnapshot);
      const origin = await call<{ id: string; sessionId: string }>("pinory.agent.capture", { ...options, context: snapshot });
      let consumed = false;
      return { ...origin,
        async reply(text: string): Promise<AgentReceipt> {
          const work = await call<{ id: string; sessionId: string }>("pinory.agent.reply", { originId: origin.id, text });
          consumed = true;
          return { _meta: { "pinory/requestId": work.id, "pinory/sessionId": work.sessionId } };
        },
        async release() { if (!consumed) { await call("pinory.agent.release", { originId: origin.id }); consumed = true; } }
      };
    },
    readWork, subscribeWork,
    async waitWork(requestId: string, options: AppCallOptions = {}): Promise<AgentWork> {
      return runAppCall(ready, request => new Promise<AgentWork>((resolve, reject) => {
        let stop = () => {};
        const finish = (work?: AgentWork, error?: unknown) => { stop(); request.signal.removeEventListener("abort", aborted); if (work) resolve(work); else reject(error); };
        const aborted = () => finish(undefined, request.signal.reason);
        request.signal.addEventListener("abort", aborted, { once: true });
        stop = subscribeWork(requestId, work => { if (["completed", "failed", "cancelled"].includes(work.status)) finish(work); }, error => finish(undefined, error));
        if (request.signal.aborted) aborted();
      }), options, lifetime.signal);
    },
    async capabilities(options?: AppCallOptions) { return call<PlatformCapabilities>("pinory.platform.capabilities", {}, options); },
    async runtimeCapabilities(options?: AppCallOptions) { return call<AppRuntimeSnapshot>("pinory.runtime.capabilities", {}, options); },
    async openApp(target: AppOpenTarget, options?: AppCallOptions) { return call("pinory.navigation.open", target, options); },
    async openLink(url: string, options?: AppCallOptions) {
      return runAppCall(ready, async request => {
        const result = await app.openLink({ url }, request);
        if (result.isError) throw new Error("无法打开外部链接");
        return result;
      }, options, lifetime.signal);
    },
    async openAgent(sessionId?: string, options?: AppCallOptions & { agentId?: string }) { return call("pinory.navigation.agent", { sessionId, ...(options?.agentId ? { agentId: options.agentId } : {}) }, options); },
    async setBackHandler(handler?: () => boolean | Promise<boolean>, options?: AppCallOptions) {
      backHandler = handler;
      return call("pinory.navigation.backState", { canGoBack: Boolean(handler) }, options);
    },
    async launch(options?: AppCallOptions) { return call<AppLaunch>("pinory.launch.get", {}, options); },
    async shareApp(options?: AppCallOptions) { return call<AppLaunch>("pinory.launch.share", {}, options); },
    async installApp(options?: AppCallOptions) { return call<AppLaunch>("pinory.launch.install", {}, options); },
    async fileLocations(options?:AppCallOptions){return call<{locations:Array<{id:string;name:string;path:string;type:string;access:string;originId?:string;originName?:string}>}>("pinory.files.locations",{},options);},
    async startCollaboration(input:{messageId:string;instruction:string;agents:import("./collaboration-contract.ts").CollaborationSelection["agents"]},options?:AppCallOptions){return call<import("./collaboration-contract.ts").CollaborationTask>("pinory.collaboration.start",input,options);},
    async readCollaboration(taskId:string,options?:AppCallOptions){return call<import("./collaboration-contract.ts").CollaborationTask>("pinory.collaboration.read",{taskId},options);},
    async dispatchCollaboration(taskId:string,assignments:import("./collaboration-contract.ts").CollaborationAssignment[],options?:AppCallOptions){return call<import("./collaboration-contract.ts").CollaborationDispatch>("pinory.collaboration.dispatch",{taskId,assignments},options);},
    async waitCollaboration(taskId:string,branchIds?:string[],options?:AppCallOptions){return call<import("./collaboration-contract.ts").CollaborationResult>("pinory.collaboration.wait",{taskId,branchIds},options);},
    async cancelCollaboration(taskId:string,branchId?:string,options?:AppCallOptions){return call("pinory.collaboration.cancel",{taskId,branchId},options);},
    async openDocument(path: string, location: { fragment?: string; line?: number; chooseApp?: boolean } = {}, options?: AppCallOptions) { return call("pinory.files.openDocument", { path, ...location }, options); },
    async previewDocument(path:string, location:{placement?:import("./document-preview.ts").PreviewPlacement;handler?:"self"|"association";fragment?:string;line?:number;siteEntry?:string}={}, options?:AppCallOptions) {
      return call("pinory.files.preview",{path,...location},options);
    },
    async scheduleDelivery<T>(input: Record<string, unknown>, options?: AppCallOptions) {
      return call<T>("pinory.delivery.schedule", input, options);
    },
    async updateActivity(item: ActivityInput, options?: AppCallOptions) { return call<ActivityItem>("pinory.activity.update", { item }, options); },
    async listActivity(options?: AppCallOptions) { return (await call<{ items: ActivityItem[] }>("pinory.activity.list", {}, options)).items; },
    async markActivityRead(key: string, options?: AppCallOptions) { return call<ActivityItem>("pinory.activity.read", { key }, options); },
    async cancelActivity(key: string, options?: AppCallOptions) { return call("pinory.activity.cancel", { key }, options); },
    async cancelWork(requestId: string, options?: AppCallOptions) { return call<AgentWork>("pinory.agent.cancel", { requestId }, options); },
    async shareFile(file: AppShareFileInput, options?: AppCallOptions) {
      return runAppCall(ready, async request => {
        const payload = await serializeHandoffFile(file);
        request.signal.throwIfAborted();
        return call<AppShareFileResult>("pinory.fileHandoff.share", { file: payload }, request);
      }, options, lifetime.signal);
    },
    async close(options?: AppCallOptions) { return runAppCall(ready, request => app.callServerTool({ name: "pinory.view.close", arguments: {} }, request), options, lifetime.signal); },
    dispose() { if (disposed) return; disposed = true; lifetime.abort(); void dispatchLifecycle({ type: "closed" }); void app.close(); }
  };
}
