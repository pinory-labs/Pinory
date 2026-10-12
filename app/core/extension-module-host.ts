import { randomUUID } from "node:crypto";
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { AsyncLocalStorage } from "node:async_hooks";
import { pathKey } from "./path-utils.ts";
import { createExtensionServiceWorker, type ExtensionServiceWorker } from "./extension-worker-host.ts";
import { beginExtensionDiagnostic, extensionRevision } from "./extension-diagnostics.ts";
import type { SecurityExecutionContext } from "./security/context.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";

type Call = { context: SecurityExecutionContext; streaming: boolean; changed?: () => Promise<void>; done: ReturnType<typeof beginExtensionDiagnostic>; completed: Promise<void>; complete: () => void };
type Slot = { id: string; path: string; projectDir: string; revision: string; calls: Map<string, Call>; services: Map<string, SecurityExecutionContext>; worker: Promise<ExtensionServiceWorker> };
const slots = new Map<string, Slot>();
const locks = new Set<string>();
const reloadContext = new AsyncLocalStorage<string>();
export type ModuleOperation = { projectDir: string; packagePath: string; extensionId: string; extensionKind: ExtensionKind; entry: string; handler: string; mode: "mcp" | "json" | "http"; apiId?: string; context: SecurityExecutionContext; onResourcesChanged?: () => Promise<void> };

// Keep the host alive until the worker acknowledges handler completion. The
// HTTP body may finish before the control message arrives on its separate port.
function waitForCompletion(completed: Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("扩展响应已结束，但操作完成状态尚未确认")), 15_000);
    completed.then(() => { clearTimeout(timer); resolve(); }, error => { clearTimeout(timer); reject(error); });
  });
}

function runtime(operation: ModuleOperation): Slot {
  const path = pathKey(operation.packagePath);
  if (locks.has(path) && reloadContext.getStore() !== path) throw new Error("扩展正在重载，请稍后再试");
  const key = JSON.stringify([pathKey(operation.projectDir), path, operation.extensionKind]);
  const previous = slots.get(key); if (previous) return previous;
  const slot: Slot = { id: randomUUID(), path, projectDir: operation.projectDir, revision: extensionRevision(operation.packagePath), calls: new Map(), services: new Map(), worker: Promise.resolve(undefined!) };
  slot.worker = createExtensionServiceWorker({ projectDir: operation.projectDir, pluginPath: operation.packagePath, pluginId: operation.extensionId, extensionKind: operation.extensionKind,
    serviceId: "package-handlers", entryPath: operation.entry, startName: "", localModule: true,
    requestContext(id) { const context = id && (slot.calls.get(id)?.context ?? slot.services.get(id)); if (!context) throw new Error("Extension request context is no longer active"); return context; },
    onResourcesChanged: async id => { await slot.calls.get(id)?.changed?.(); },
    retainContext(id, context) { if (context) { if (slot.services.size >= 128) throw new Error("Too many service contexts"); slot.services.set(id, context); } else slot.services.delete(id); },
    onRequestComplete(id, failed) { const call = slot.calls.get(id); if (!call) return; call.done(call.context.signal?.aborted ? "cancelled" : failed ? "failed" : "succeeded"); slot.calls.delete(id); call.complete(); },
    onClose() { if (slots.get(key) === slot) slots.delete(key); for (const call of slot.calls.values()) { call.done("failed"); call.complete(); } slot.calls.clear(); }
  }).catch(error => { if (slots.get(key) === slot) slots.delete(key); throw error; });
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
  slot.calls.set(id, { context: operation.context, streaming, changed: operation.onResourcesChanged, done, completed, complete });
  try {
    // Signals and callbacks stay in the supervisor; only identity facts cross the worker boundary.
    const { signal: _, ...context } = operation.context;
    await worker.rpc.call("extension.prepare", { id, operation: { mode: operation.mode, entry: operation.entry, handler: operation.handler, apiId: operation.apiId, context, url } }, { signal: operation.context.signal });
    return { slot, worker, id, completed, url: `${worker.url}/${id}` };
  } catch (error) { slot.calls.delete(id); done(operation.context.signal?.aborted ? "cancelled" : "failed"); complete(); throw error; }
}

/** Project services share the package's module graph, but retain their own authorized background context. */
export async function createExtensionModuleService(options: {
  projectDir: string; packagePath: string; extensionId: string; extensionKind: ExtensionKind;
  entry: string; startName: string; stopName?: string; serviceId: string; context: SecurityExecutionContext;
}): Promise<ExtensionServiceWorker> {
  const slot = runtime({ ...options, handler: "", mode: "json" }), worker = await slot.worker;
  const id = randomUUID();
  let started: Promise<unknown> | undefined;
  return { rpc: worker.rpc, pid: worker.pid,
    async start() {
      if (![...slots.values()].includes(slot)) throw new Error("Extension runtime has been replaced");
      slot.services.set(id, options.context);
      const { signal: _, ...context } = options.context;
      started ??= worker.rpc.call("extension.service.start", { entry: options.entry, startName: options.startName,
        stopName: options.stopName, serviceId: options.serviceId, context, id });
      await started;
    },
    async stop(reason) {
      if (!started) return;
      // Stop may arrive while an async start is still pending. The worker's
      // service record remains present until the stop handler has completed.
      await worker.rpc.call("extension.service.stop", { id, reason }, { timeoutMs: 5000 });
      slot.services.delete(id);
      started = undefined;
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
  try {
    const response = await fetch(prepared.url, { method: request.method, headers: request.headers, body: request.body,
      ...(request.body ? { duplex: "half" } : {}), signal } as RequestInit);
    if (streaming) return response;
    if (!response.body) { await waitForCompletion(prepared.completed); return response; }
    const reader = response.body.getReader();
    return new Response(new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const item = await reader.read();
          if (item.done) { await waitForCompletion(prepared.completed); reader.releaseLock(); controller.close(); }
          else controller.enqueue(item.value);
        } catch (error) { reader.releaseLock(); controller.error(error); }
      },
      async cancel(reason) { try { await reader.cancel(reason); } finally { reader.releaseLock(); } }
    }), { status: response.status, statusText: response.statusText, headers: response.headers });
  } catch (error) {
    await prepared.worker.rpc.call("extension.forget", { id: prepared.id }).catch(() => {});
    if (signal.aborted) throw new Error("操作已取消，结果尚未确认", { cause: error });
    throw error;
  }
}

export async function forwardExtensionHttp(operation: ModuleOperation, request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
  const prepared = await prepare(operation, url.href, false);
  try {
    await new Promise<void>((resolve, reject) => {
      const outgoing = httpRequest(prepared.url, { method: request.method, headers: request.headers, signal: operation.context.signal }, incoming => {
        if (response.destroyed) { incoming.destroy(); return; }
        response.writeHead(incoming.statusCode ?? 500, incoming.headers);
        void pipeline(incoming, response).then(resolve, reject);
      });
      outgoing.once("error", reject);
      const close = () => outgoing.destroy(); response.once("close", close);
      outgoing.once("close", () => response.off("close", close));
      void pipeline(request, outgoing).catch(reject);
    });
    await waitForCompletion(prepared.completed);
  } catch (error) { await prepared.worker.rpc.call("extension.forget", { id: prepared.id }).catch(() => {}); throw error; }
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
