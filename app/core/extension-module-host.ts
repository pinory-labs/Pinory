import { randomUUID } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AsyncLocalStorage } from "node:async_hooks";
import { pathKey } from "./path-utils.ts";
import { createExtensionServiceWorker, type ExtensionServiceWorker } from "./extension-worker-host.ts";
import { beginExtensionDiagnostic, extensionRevision } from "./extension-diagnostics.ts";
import type { SecurityExecutionContext } from "./security/context.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { authorizeExecutionAsync } from "./execution-policy.ts";
import { builtinChain, isBundledInstallation, markBuiltin } from "./builtin-trust.ts";
import { getRunnerCapabilities, resolveBackend, RunnerUnavailableError, type RunnerBackend } from "./security/runner.ts";
import { discoverExtensionResources } from "./extension-discovery.ts";
import { agentDir } from "./paths.ts";
import { readProjectRuntimeSettings } from "./project-settings.ts";
import { getSecurityRuntime } from "./security/runtime.ts";

type Call = { context: SecurityExecutionContext; streaming: boolean; changed?: () => Promise<void>; done: ReturnType<typeof beginExtensionDiagnostic>; completed: Promise<void>; complete: () => void; release?: () => void };
type Upload = { reader: ReadableStreamDefaultReader<Uint8Array>; pending: Buffer };
type Slot = { id: string; path: string; projectDir: string; revision: string; calls: Map<string, Call>; uploads: Map<string, Upload>; services: Map<string, SecurityExecutionContext>; worker: Promise<ExtensionServiceWorker> };
const slots = new Map<string, Slot>();
const locks = new Set<string>();
const reloadContext = new AsyncLocalStorage<string>();
export type ModuleOperation = { projectDir: string; packagePath: string; extensionId: string; extensionKind: ExtensionKind; entry: string; handler: string; mode: "mcp" | "json" | "http"; apiId?: string; context: SecurityExecutionContext; boundary?: { directoryAccess?: "data" | "project" | "unrestricted"; dataScopes?: Array<"project" | "global" | "system"> }; onResourcesChanged?: () => Promise<void> };

function packageRelativeEntry(packagePath: string, entryPath: string): string {
  const root = resolve(packagePath), entry = resolve(entryPath), relativeEntry = relative(root, entry);
  if (!relativeEntry || relativeEntry === ".." || relativeEntry.startsWith(`..${sep}`) || isAbsolute(relativeEntry)) {
    throw new Error("Extension module entry must stay inside its package");
  }
  return relativeEntry.replaceAll("\\", "/");
}

async function cancelUpload(slot: Slot, id: string): Promise<void> {
  const upload = slot.uploads.get(id);
  if (!upload) return;
  slot.uploads.delete(id);
  try { await upload.reader.cancel(); } catch { /* The request may already have ended. */ }
  try { upload.reader.releaseLock(); } catch { /* A concurrent read can release it first. */ }
}

// Keep the host alive until the worker acknowledges handler completion. The
// HTTP body may finish before the control message arrives on its separate port.
function waitForCompletion(completed: Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("扩展响应已结束，但操作完成状态尚未确认")), 15_000);
    completed.then(() => { clearTimeout(timer); resolve(); }, error => { clearTimeout(timer); reject(error); });
  });
}

function requiresManagedModule(operation: ModuleOperation): boolean {
  const settings = readProjectRuntimeSettings(operation.projectDir);
  const runner = operation.context.constraints?.runner ?? getSecurityRuntime(operation.projectDir).broker.getPolicy().runner?.defaultBackend;
  return settings.executionProfile === "isolated-strict"
    || runner === "isolated-strict"
    || Boolean(runner && !["local", "restricted-local"].includes(runner));
}

async function authorizeManagedModule(operation: ModuleOperation): Promise<import("./security/runner.ts").AuthorizedExecution> {
  const settings = readProjectRuntimeSettings(operation.projectDir);
  const policyRunner = getSecurityRuntime(operation.projectDir).broker.getPolicy().runner?.defaultBackend;
  const strictRequired = settings.executionProfile === "isolated-strict" || policyRunner === "isolated-strict";
  // A strict project owns the runner choice.  A caller may narrow ordinary
  // constraints, but it must not turn a strict package worker back into the
  // host or a merely restricted local process.
  const requestedRunner = strictRequired
    ? "isolated-strict"
    : operation.context.constraints?.runner ?? policyRunner;
  if (requestedRunner) {
    const constraints = {
      ...(operation.context.constraints ?? {}),
      cwd: operation.context.constraints?.cwd ?? operation.projectDir,
      ...(strictRequired ? { runner: "isolated-strict" as const } : {})
    };
    let backend: RunnerBackend;
    try { backend = resolveBackend(requestedRunner, constraints, constraints.cwd); }
    catch (error) {
      if (error instanceof RunnerUnavailableError) throw new Error(`Extension isolation policy is unavailable: ${error.message}`, { cause: error });
      throw error;
    }
    const capability = getRunnerCapabilities().find(item => item.backend === backend);
    if (!capability?.available) throw new Error(`Extension isolation policy is unavailable: ${capability?.reason ?? backend}`);
  }
  const resource = discoverExtensionResources({ cwd: operation.projectDir, agentDir, kind: operation.extensionKind, includeDisabled: true })
    .find(item => item.manifest.id === operation.extensionId && pathKey(item.path) === pathKey(operation.packagePath));
  if (!resource?.enabled || resource.error) throw new Error("Extension is unavailable for managed execution");
  const chain = [...(operation.context.chain ?? [
    { kind: "project" as const, id: operation.projectDir },
    { kind: "runtime" as const, id: "pinory-runtime", label: "Pinory / Agent" }
  ])];
  if (chain.at(-1)?.kind !== operation.extensionKind || chain.at(-1)?.id !== operation.extensionId) {
    chain.push({ kind: operation.extensionKind, id: operation.extensionId, label: resource.manifest.name });
  }
  const request: Parameters<typeof authorizeExecutionAsync>[0] = {
    projectDir: operation.projectDir,
    capability: operation.extensionKind === "app" ? "app-run" : "plugin-run",
    source: "system",
    operation: "service.start",
    resourceKind: operation.extensionKind,
    resource: `${operation.extensionId}:package-handlers`,
    summary: `运行已启用${operation.extensionKind === "app" ? "应用" : "插件"}的处理器`,
    background: true,
    enabledPluginServiceStart: true,
    chain,
    sessionId: operation.context.sessionId,
    taskId: operation.context.taskId,
    parentRequestId: operation.context.parentRequestId,
    directoryAccess: operation.boundary?.directoryAccess ?? resource.manifest.directoryAccess,
    extensionId: operation.extensionId,
    extensionKind: operation.extensionKind,
    extensionDataScopes: operation.boundary?.dataScopes ?? resource.manifest.dataScopes,
    extensionInstallationScope: resource.scope,
    extensionAgentDir: agentDir,
    constraints: { ...(operation.context.constraints ?? {}), cwd: operation.context.constraints?.cwd ?? operation.projectDir }
  };
  const trusted = resource.scope === "system" && isBundledInstallation(resource.kind, resource.manifest.id, resource.path)
    && builtinChain(chain, (kind, id) => discoverExtensionResources({ cwd: operation.projectDir, agentDir, kind, tolerateInvalid: true }).find(item => item.manifest.id === id)?.path);
  return await authorizeExecutionAsync(trusted ? markBuiltin(request) : request);
}

function runtime(operation: ModuleOperation): Slot {
  const path = pathKey(operation.packagePath);
  if (locks.has(path) && reloadContext.getStore() !== path) throw new Error("扩展正在重载，请稍后再试");
  const managedModule = requiresManagedModule(operation);
  const key = JSON.stringify([pathKey(operation.projectDir), path, operation.extensionKind, managedModule,
    operation.context.constraints?.runner, operation.context.constraints?.cwd, operation.context.constraints?.roots,
    operation.context.constraints?.network, operation.boundary?.directoryAccess, operation.boundary?.dataScopes]);
  const previous = slots.get(key); if (previous) return previous;
  const slot: Slot = { id: randomUUID(), path, projectDir: operation.projectDir, revision: extensionRevision(operation.packagePath), calls: new Map(), uploads: new Map(), services: new Map(), worker: Promise.resolve(undefined!) };
  slot.worker = (async () => {
    const authorization = managedModule ? await authorizeManagedModule(operation) : undefined;
    return await createExtensionServiceWorker({ projectDir: operation.projectDir, pluginPath: operation.packagePath, pluginId: operation.extensionId, extensionKind: operation.extensionKind,
    serviceId: "package-handlers", entryPath: operation.entry, startName: "", localModule: !managedModule, managedModule, authorization, boundary: operation.boundary,
    requestContext(id) { const context = id && (slot.calls.get(id)?.context ?? slot.services.get(id)); if (!context) throw new Error("Extension request context is no longer active"); return context; },
    requestBodyChunk: async id => {
      if (!id) return { done: true };
      const upload = slot.uploads.get(id);
      if (!upload) return { done: true };
      if (!upload.pending.length) {
        const item = await upload.reader.read();
        if (item.done) { slot.uploads.delete(id); upload.reader.releaseLock(); return { done: true }; }
        upload.pending = Buffer.from(item.value);
      }
      const chunk = upload.pending.subarray(0, 48 * 1024);
      upload.pending = upload.pending.subarray(chunk.length);
      return { data: chunk.toString("base64"), done: false };
    },
    cancelRequestBody: async id => {
      if (!id) return;
      await cancelUpload(slot, id);
    },
    onResourcesChanged: async id => { await slot.calls.get(id)?.changed?.(); },
    retainContext(id, context) { if (context) { if (slot.services.size >= 128) throw new Error("Too many service contexts"); slot.services.set(id, context); } else slot.services.delete(id); },
    onRequestComplete(id, failed) { const call = slot.calls.get(id); if (!call) return; call.done(call.context.signal?.aborted ? "cancelled" : failed ? "failed" : "succeeded"); slot.calls.delete(id); call.release?.(); void cancelUpload(slot, id); call.complete(); },
    onClose() { if (slots.get(key) === slot) slots.delete(key); for (const call of slot.calls.values()) { call.done("failed"); call.release?.(); call.complete(); } slot.calls.clear(); for (const id of slot.uploads.keys()) void cancelUpload(slot, id); }
  });
  })().catch(error => { if (slots.get(key) === slot) slots.delete(key); throw error; });
  slots.set(key, slot); return slot;
}

async function prepare(operation: ModuleOperation, url: string, streaming: boolean) {
  operation.context.signal?.throwIfAborted();
  const slot = runtime(operation), worker = await slot.worker;
  if (![...slots.values()].includes(slot)) throw new Error("Extension runtime has been replaced");
  if (locks.has(slot.path) && reloadContext.getStore() !== slot.path) throw new Error("扩展正在重载，请稍后再试");
  const id = randomUUID();
  if (slot.calls.size >= 128) throw new Error("Too many extension operations");
  const done = beginExtensionDiagnostic(operation.projectDir, operation.packagePath, operation.mode, slot.revision, slot.id);
  let complete!: () => void;
  const completed = new Promise<void>(resolve => { complete = resolve; });
  slot.calls.set(id, { context: operation.context, streaming, changed: operation.onResourcesChanged, done, completed, complete, release: worker.retain?.() });
  try {
    // Signals and callbacks stay in the supervisor; only identity facts cross the worker boundary.
    const { signal: _, ...context } = operation.context;
    await worker.rpc.call("extension.prepare", { id, operation: { mode: operation.mode, entry: packageRelativeEntry(operation.packagePath, operation.entry), handler: operation.handler, apiId: operation.apiId, context, url } }, { signal: operation.context.signal });
    return { slot, worker, id, completed };
  } catch (error) { const call = slot.calls.get(id); slot.calls.delete(id); call?.release?.(); done(operation.context.signal?.aborted ? "cancelled" : "failed"); complete(); throw error; }
}

/** Project services share the package's module graph, but retain their own authorized background context. */
export async function createExtensionModuleService(options: {
  projectDir: string; packagePath: string; extensionId: string; extensionKind: ExtensionKind;
  entry: string; startName: string; stopName?: string; serviceId: string; context: SecurityExecutionContext;
}): Promise<ExtensionServiceWorker> {
  const slot = runtime({ ...options, handler: "", mode: "json" }), worker = await slot.worker;
  const id = randomUUID();
  let started: Promise<unknown> | undefined;
  let releaseWorker: (() => void) | undefined;
  return { rpc: worker.rpc, pid: worker.pid,
    async start() {
      if (![...slots.values()].includes(slot)) throw new Error("Extension runtime has been replaced");
      slot.services.set(id, options.context);
      const { signal: _, ...context } = options.context;
      if (!started) {
        releaseWorker = worker.retain?.();
        started = worker.rpc.call("extension.service.start", { entry: packageRelativeEntry(options.packagePath, options.entry), startName: options.startName,
          stopName: options.stopName, serviceId: options.serviceId, context, id }).catch(error => { releaseWorker?.(); releaseWorker = undefined; throw error; });
      }
      await started;
    },
    async stop(reason) {
      if (!started) return;
      // Stop may arrive while an async start is still pending. The worker's
      // service record remains present until the stop handler has completed.
      try { await worker.rpc.call("extension.service.stop", { id, reason }, { timeoutMs: 5000 }); }
      finally { slot.services.delete(id); releaseWorker?.(); releaseWorker = undefined; started = undefined; }
    }
  };
}

/** Pass the standard request through; the package implements its own MCP/HTTP protocol. */
export async function fetchExtensionModule(operation: ModuleOperation, request: Request): Promise<Response> {
  // MCP 2026 subscriptions are persistent POST streams; ordinary POST calls
  // still block reload until their handlers have finished.
  const streaming = operation.mode === "mcp" && (request.method === "GET" || request.method === "POST" &&
    (await request.clone().json().catch(() => undefined))?.method === "subscriptions/listen");
  const prepared = await prepare(operation, request.url, streaming);
  const signal = operation.context.signal ? AbortSignal.any([request.signal, operation.context.signal]) : request.signal;
  if (request.body) prepared.slot.uploads.set(prepared.id, { reader: request.body.getReader(), pending: Buffer.alloc(0) });
  try {
    const response = await prepared.worker.rpc.call<{ status: number; statusText?: string; headers: Array<[string, string]>; empty: boolean }>("extension.request", {
      id: prepared.id,
      input: { method: request.method, headers: [...request.headers.entries()], hasBody: Boolean(request.body) }
    }, { signal, timeoutMs: null });
    const headers = new Headers(response.headers);
    if (response.empty) { await waitForCompletion(prepared.completed); return new Response(null, { status: response.status, statusText: response.statusText, headers }); }
    return new Response(new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const item = await prepared.worker.rpc.call<{ data?: string; done?: boolean }>("extension.response.pull", { id: prepared.id }, { signal, timeoutMs: null });
          if (item.done) { await waitForCompletion(prepared.completed); controller.close(); }
          else controller.enqueue(Buffer.from(item.data ?? "", "base64"));
        } catch (error) {
          await cancelUpload(prepared.slot, prepared.id);
          await prepared.worker.rpc.call("extension.cancel", { id: prepared.id }, { timeoutMs: 5000 }).catch(() => {});
          controller.error(error);
        }
      },
      async cancel() {
        await cancelUpload(prepared.slot, prepared.id);
        await prepared.worker.rpc.call("extension.cancel", { id: prepared.id }, { timeoutMs: 5000 }).catch(() => {});
      }
    }), { status: response.status, statusText: response.statusText, headers });
  } catch (error) {
    await cancelUpload(prepared.slot, prepared.id);
    await prepared.worker.rpc.call("extension.cancel", { id: prepared.id }, { timeoutMs: 5000 }).catch(() => {});
    await prepared.worker.rpc.call("extension.forget", { id: prepared.id }).catch(() => {});
    if (signal.aborted) throw new Error("操作已取消，结果尚未确认", { cause: error });
    throw error;
  }
}

export async function forwardExtensionHttp(operation: ModuleOperation, request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : Readable.toWeb(request) as ReadableStream<Uint8Array>;
  const controller = new AbortController();
  response.once("close", () => { if (!response.writableFinished) controller.abort(); });
  try {
    const signal = operation.context.signal ? AbortSignal.any([controller.signal, operation.context.signal]) : controller.signal;
    const webRequest = new Request(url.href, { method: request.method, headers, body,
      ...(body ? { duplex: "half" } : {}), signal } as RequestInit);
    const result = await fetchExtensionModule(operation, webRequest);
    response.writeHead(result.status, result.statusText, Object.fromEntries(result.headers));
    if (!result.body) response.end();
    else await pipeline(Readable.fromWeb(result.body as import("node:stream/web").ReadableStream), response);
  } catch (error) {
    if (response.headersSent && !response.destroyed) response.destroy(error instanceof Error ? error : undefined);
    throw error;
  }
}

export async function callExtensionModuleJson(operation: ModuleOperation, body: Record<string, unknown>) {
  const response = await fetchExtensionModule(operation, new Request("http://pinory.invalid/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: operation.context.signal }));
  const value = await response.json(); if (!response.ok) throw new Error(value.error ?? "Extension request failed"); return value.result;
}

export function extensionModuleStatus(packagePath: string) {
  const selected = [...slots.values()].filter(slot => slot.path === pathKey(packagePath));
  return { busy: selected.some(slot => [...slot.calls.values()].some(call => !call.streaming)), instances: selected.map(slot => ({ id: slot.id, revision: slot.revision, active: [...slot.calls.values()].filter(call => !call.streaming).length })) };
}
/** Atomically exclude new operations while the shared lifecycle coordinator restarts a package. */
export async function withExtensionReloadLock<T>(packagePath: string, reload: () => Promise<T>): Promise<T> {
  const key = pathKey(packagePath); if (locks.has(key)) throw new Error("扩展正在重载");
  locks.add(key);
  try { if (extensionModuleStatus(packagePath).busy) throw new Error("扩展有正在执行的请求，请完成后再重载"); return await reloadContext.run(key, reload); }
  finally { locks.delete(key); }
}
export async function disposeExtensionModules(packagePath?: string): Promise<void> {
  const selected = [...slots.entries()].filter(([, slot]) => !packagePath || slot.path === pathKey(packagePath));
  for (const [key] of selected) slots.delete(key);
  await Promise.all(selected.map(async ([, slot]) => { const worker = await slot.worker.catch(() => undefined); await worker?.stop("reload"); }));
}
