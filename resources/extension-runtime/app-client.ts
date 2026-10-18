import { App } from "@modelcontextprotocol/ext-apps";
import { z } from "zod/v4";
import { runAppCall, AppCallError, type AppCallOptions } from "./app-operation.ts";
import type { AppRuntimeLifecycleEvent, AppRuntimePauseReason } from "./app-runtime-lifecycle.ts";
export { AppCallError, type AppCallOptions, type AppCallState } from "./app-operation.ts";
export type AppHostContext = {
  project: { id: string; path: string }; packageId: string; instanceId: string; sessionId?: string; sessionPending?: boolean;
  config: Record<string, unknown>; platform?: "desktop" | "mobile"; presentation?: "workspace" | "mobile-immersive";
  active: boolean; obscured?: boolean; visible?: boolean; browserFullscreen?: boolean;
  viewport?: { width: number; height: number; devicePixelRatio: number; orientation: "portrait" | "landscape"; safeArea: { top: number; right: number; bottom: number; left: number } };
  runtime?: { contractVersion: "1.0"; adapter: "web"; capabilities: ("viewport" | "pauseResume")[]; state: "starting" | "running" | "paused" | "closing" | "closed" | "failed"; pauseReason?: AppRuntimePauseReason };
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
export type UiTool = { name: string; description: string; inputSchema: { type: "object"; properties?: Record<string, import("../../app/core/types.ts").JsonValue>; required?: string[] }; execute: (args: Record<string, unknown>, options: { signal: AbortSignal }) => unknown | Promise<unknown> };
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
export function createAppClient(options: { name: string; uiTools?: boolean; init: (context: AppHostContext, theme: string) => void; changed?: (context: AppHostContext, theme: string) => void; onFile?: (file: File) => void | Promise<void>; lifecycle?: (event: AppRuntimeLifecycleEvent) => void | Promise<void>; resourcesChanged?: () => void; workChanged?: (work: Record<string, unknown>) => void }) {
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
  let receiving = Promise.resolve();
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
  app.onhostcontextchanged = () => { const host = app.getHostContext(); if (!host) return; context = host.pinory as unknown as AppHostContext; options.changed?.(context, host.theme ?? "light"); };
  app.setNotificationHandler("notifications/resources/updated", () => options.resourcesChanged?.());
  app.setNotificationHandler("pinory/notifications/agent-work", { params: z.record(z.string(), z.unknown()) }, params => options.workChanged?.(params));
  app.setNotificationHandler("pinory/notifications/lifecycle", { params: hostLifecycleEventSchema }, event => dispatchLifecycle(event as AppRuntimeLifecycleEvent));
  app.onteardown = async () => {
    if (context?.runtime && !closeRequested) await dispatchLifecycle({ type: "closeRequested", reason: "teardown" });
    disposed = true; lifetime.abort(); return {};
  };
  const ready = app.connect().then(() => {
    const host = app.getHostContext()!; context = host.pinory as unknown as AppHostContext;
    options.init(context, host.theme ?? "light");
  }).catch(error => { void dispatchLifecycle({ type: "error", error: error instanceof Error ? error.message : String(error) }); throw error; });
  void ready.catch(() => {});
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
  return {
    app, ready, call,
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
    async captureAgent(contextSnapshot: Record<string, unknown> = modelContext) {
      const snapshot = json(contextSnapshot);
      const origin = await call<{ id: string; sessionId: string }>("pinory.agent.capture", { context: snapshot });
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
    async readWork(requestId: string) { return call("pinory.agent.read", { requestId }); },
    async cancelWork(requestId: string) { return call("pinory.agent.cancel", { requestId }); },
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
