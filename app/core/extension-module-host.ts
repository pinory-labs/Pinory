import { randomUUID } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AsyncLocalStorage } from "node:async_hooks";
import { agentDir } from "./paths.ts";
import { pathKey } from "./path-utils.ts";
import { AppPreparationView } from "./extension-preparation-events.ts";
import { createExtensionServiceWorker, type ExtensionServiceWorker } from "./extension-worker-host.ts";
import { beginExtensionDiagnostic, extensionRevision } from "./extension-diagnostics.ts";
import { captureSecurityContext, type SecurityExecutionContext } from "./security/context.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { APP_WORKER_IDLE_MS } from "../shared/extension-runtime.ts";
import { resolveExecutionContext } from "./execution-policy.ts";
import { authorizeManagedExtensionWorker } from "./extension-managed-authorization.ts";
import { nativeWorkerDependencyEnvironment } from "./extension-environment.ts";
import { findExtensionResource } from "./extension-index.ts";
import { readProjectRuntimeSettings } from "./project-settings.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { withLifecycleDeadline } from "./extension-lifecycle-timeout.ts";
import { waitForProjectPreparation } from "./project-execution-gate.ts";

type Call = { context: SecurityExecutionContext; streaming: boolean; passive: boolean; changed?: () => Promise<void>; done: ReturnType<typeof beginExtensionDiagnostic>; completed: Promise<void>; responseDone: Promise<void>; complete: () => void; requestCompleted?: boolean; release?: () => void; removeAbort?: () => void };
type Upload = { reader: ReadableStreamDefaultReader<Uint8Array>; pending: Buffer };
type Slot = { id: string; key: string; path: string; projectDir: string; revision: string; calls: Map<string, Call>; uploads: Map<string, Upload>; responses: Set<string>; responseCompletions: Map<string, () => void>; services: Map<string, SecurityExecutionContext>; worker: Promise<ExtensionServiceWorker>;
  extensionKind: ExtensionKind; preparing: number; started?: boolean; startup?: ExtensionServiceWorker["startup"]; backendContexts: Set<string>; cancellations: Map<string, Promise<void>>; serviceClosures: Map<string, (error?: Error) => void>; idleTimer?: ReturnType<typeof setTimeout>; idleSince?: number; idleChecks?: number; leaseIdleDeadline?: number };
const slots = new Map<string, Slot>();
// Insertion order is idle age; active ownership removes a slot in O(1).
const idleSlots = new Map<string, Slot>();
export type ExtensionWorkerFailure = { at: number; name: string; message: string; code?: string; exitCode?: number; signal?: string; backend?: string; pid?: number; threadId?: number };
const recentWorkerFailures = new Map<string, ExtensionWorkerFailure>();
const moduleOwners = new Map<string, number>();
const stopping = new Map<Slot, Promise<void>>();
export const APP_MODULE_IDLE_MS = APP_WORKER_IDLE_MS;
const pluginModuleIdleMs = 60_000;
const maxIdleModules = 8;
const locks = new Map<string, Promise<void>>();
const policyTransitions = new Map<string, { done: Promise<void>; release: () => void }>();
const reloadContext = new AsyncLocalStorage<string>();
export type ModuleOperation = { projectDir: string; packagePath: string; extensionId: string; extensionKind: ExtensionKind; entry: string; handler: string; mode: "mcp" | "json" | "http" | "websocket"; apiId?: string; backend?: boolean; context: SecurityExecutionContext; boundary?: { dataScopes?: Array<"project" | "global" | "system"> }; onResourcesChanged?: () => Promise<void> };

const ownerKey = (projectDir: string, path: string) => JSON.stringify([pathKey(projectDir), pathKey(path)]);
function recordWorkerFailure(projectDir: string, packagePath: string, error: Error): void {
  const value = error as Error & { code?: unknown; exitCode?: unknown; signal?: unknown; backend?: unknown; pid?: unknown; threadId?: unknown };
  const failure: ExtensionWorkerFailure = { at: Date.now(), name: error.name.slice(0, 80), message: error.message.slice(0, 320),
    ...(typeof value.code === "string" ? { code: value.code.slice(0, 80) } : {}),
    ...(Number.isInteger(value.exitCode) ? { exitCode: value.exitCode as number } : {}),
    ...(typeof value.signal === "string" ? { signal: value.signal.slice(0, 40) } : {}),
    ...(typeof value.backend === "string" ? { backend: value.backend.slice(0, 40) } : {}),
    ...(Number.isInteger(value.pid) ? { pid: value.pid as number } : {}),
    ...(Number.isInteger(value.threadId) ? { threadId: value.threadId as number } : {}) };
  const key = ownerKey(projectDir, packagePath);
  recentWorkerFailures.delete(key);
  recentWorkerFailures.set(key, failure);
  while (recentWorkerFailures.size > 128) recentWorkerFailures.delete(recentWorkerFailures.keys().next().value!);
  console.warn("[Pinory] extension Worker exited unexpectedly", { projectDir, packagePath, ...failure });
}
function clearWorkerFailure(projectDir: string, packagePath: string): void {
  recentWorkerFailures.delete(ownerKey(projectDir, packagePath));
}
const owners = (slot: Slot) => moduleOwners.get(ownerKey(slot.projectDir, slot.path)) ?? 0;
function clearIdle(slot: Slot, forgetLeaseDeadline = true): void { idleSlots.delete(slot.key); slot.idleChecks = 0; clearTimeout(slot.idleTimer); slot.idleTimer = undefined; slot.idleSince = undefined; if (forgetLeaseDeadline) slot.leaseIdleDeadline = undefined; }
function idle(slot: Slot): boolean { return !slot.preparing && !slot.calls.size && !slot.uploads.size && !slot.responses.size && !slot.services.size && !owners(slot); }
function responseFinished(slot: Slot, id: string): void {
  slot.responses.delete(id);
  slot.responseCompletions.get(id)?.();
  slot.responseCompletions.delete(id);
  if (slot.calls.get(id)?.requestCompleted) slot.calls.delete(id);
  scheduleIdle(slot);
}
function moduleIdleTimeout(slot: Slot): number {
  return slot.extensionKind === "app" ? APP_MODULE_IDLE_MS : pluginModuleIdleMs;
}
function retire(slot: Slot, stop?: () => Promise<void>): Promise<void> {
  const previous = stopping.get(slot); if (previous) return previous;
  if (slots.get(slot.key) === slot) slots.delete(slot.key);
  clearIdle(slot);
  const task = slot.worker.then(async worker => {
    try { await stop?.(); }
    finally { await worker.stop("reload"); }
  }, () => {}).finally(() => { stopping.delete(slot); });
  stopping.set(slot, task);
  return task;
}
function scheduleIdle(slot: Slot, retryMs = 0, idleDelayMs?: number): void {
  // Transports pass their remaining idle window through to the module cache.
  // Business work still in progress gets a full window after completion;
  // subscription/transport teardown does not start a second window.
  if (idleDelayMs !== undefined) slot.leaseIdleDeadline = Date.now() + Math.max(0, idleDelayMs);
  const occupied = slot.preparing || slot.calls.size || slot.uploads.size || slot.responses.size || owners(slot) || slot.services.size > slot.backendContexts.size;
  if (slots.get(slot.key) !== slot || occupied) { clearIdle(slot, false); return; }
  if (!slot.idleTimer) {
    slot.idleSince = Date.now();
    slot.idleTimer = setTimeout(async () => {
      slot.idleTimer = undefined;
      if (idle(slot)) { void retire(slot).catch(() => {}); return; }
      // A process instance's background context is ownership, not evidence of
      // actual work. Ask the adapter to release only idle processes/Host gateways.
      slot.preparing++;
      try { await (await slot.worker).rpc.call("extension.releaseIdleBackends", undefined, { timeoutMs: 5000 }); }
      catch { /* A busy or temporarily unavailable backend is checked again. */ }
      finally {
        slot.preparing--;
        // The idle period has already elapsed. A released backend must not
        // start a second full idle period for the otherwise unused Worker.
        if (idle(slot)) void retire(slot).catch(() => {});
        else scheduleIdle(slot, slot.services.size ? Math.min(60_000, 5000 * 2 ** Math.min(4, slot.idleChecks = (slot.idleChecks ?? 0) + 1)) : 0);
      }
    }, retryMs > 0 ? retryMs : slot.leaseIdleDeadline === undefined ? moduleIdleTimeout(slot) : Math.max(0, slot.leaseIdleDeadline - Date.now()));
    slot.idleTimer.unref();
  }
  if (idle(slot) && !idleSlots.has(slot.key)) idleSlots.set(slot.key, slot);
  while (idleSlots.size > maxIdleModules) {
    const old = idleSlots.values().next().value!;
    idleSlots.delete(old.key); void retire(old).catch(() => {});
  }
}
/** A view owns the module cache, without starting a worker or MCP connection. */
export function retainExtensionModules(projectDir: string, packagePath: string): (idleDelayMs?: number) => void {
  const key = ownerKey(projectDir, packagePath);
  moduleOwners.set(key, (moduleOwners.get(key) ?? 0) + 1);
  for (const slot of slots.values()) if (ownerKey(slot.projectDir, slot.path) === key) clearIdle(slot);
  let released = false;
  return idleDelayMs => {
    if (released) return; released = true;
    const count = (moduleOwners.get(key) ?? 1) - 1;
    if (count) { moduleOwners.set(key, count); return; }
    moduleOwners.delete(key);
    for (const slot of slots.values()) if (ownerKey(slot.projectDir, slot.path) === key) {
      clearIdle(slot);
      const working = slot.preparing || [...slot.calls.values()].some(call => !call.passive);
      scheduleIdle(slot, 0, working ? undefined : idleDelayMs === undefined ? moduleIdleTimeout(slot) : Math.max(0, idleDelayMs));
    }
  };
}
async function waitForRetirement(projectDir: string, packagePath: string): Promise<void> {
  await Promise.all([...stopping].filter(([slot]) => ownerKey(slot.projectDir, slot.path) === ownerKey(projectDir, packagePath)).map(([, task]) => task.catch(() => {})));
}

const policyTransitionKey = ownerKey;

async function waitForPolicyTransition(projectDir: string, packagePath: string, signal?: AbortSignal): Promise<void> {
  const key = policyTransitionKey(projectDir, packagePath);
  while (true) {
    signal?.throwIfAborted();
    const transition = policyTransitions.get(key);
    if (!transition) return;
    if (!signal) { await transition.done; continue; }
    await new Promise<void>((resolve, reject) => {
      const aborted = () => { cleanup(); reject(signal.reason ?? new Error("Operation aborted")); };
      const cleanup = () => signal.removeEventListener("abort", aborted);
      signal.addEventListener("abort", aborted, { once: true });
      transition.done.then(() => { cleanup(); resolve(); }, error => { cleanup(); reject(error); });
    });
  }
}

/** Drain and replace one project's extension process after its kernel policy changes. */
export async function withExtensionExecutionPolicyChange<T>(
  projectDir: string,
  packagePath: string,
  stopServices: () => Promise<void>,
  apply: () => T | Promise<T>
): Promise<T> {
  const packageKey = pathKey(packagePath);
  while (locks.has(packageKey)) await waitForExtensionReload(packagePath);
  const key = policyTransitionKey(projectDir, packagePath);
  while (true) {
    const previous = policyTransitions.get(key);
    if (!previous) break;
    await previous.done;
  }
  let release!: () => void;
  const done = new Promise<void>(resolve => { release = resolve; });
  const transition = { done, release };
  policyTransitions.set(key, transition);
  try {
    while (true) {
      const selected = [...slots.values()].filter(slot => ownerKey(slot.projectDir, slot.path) === key);
      const activeCalls = selected.flatMap(slot => [...slot.calls.values()]
        .filter(call => !call.streaming).flatMap(call => [call.completed, call.responseDone]));
      if (!activeCalls.length && selected.every(slot => slot.preparing === 0)) break;
      await Promise.all([...activeCalls, ...(selected.some(slot => slot.preparing > 0)
        ? [new Promise<void>(resolve => setTimeout(resolve, 10))] : [])]);
    }
    await stopServices();
    await disposeExtensionModules(packagePath, projectDir);
    return await apply();
  } finally {
    if (policyTransitions.get(key) === transition) policyTransitions.delete(key);
    release();
  }
}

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

/** Abort is cooperative. An extension which ignores it must lose its execution
 * boundary; removing bookkeeping alone would leave its code and children alive. */
function cancelOperation(slot: Slot, id: string): Promise<void> {
  const previous = slot.cancellations.get(id); if (previous) return previous;
  const task = withLifecycleDeadline((async () => {
    const worker = await slot.worker;
    await Promise.all([
      cancelUpload(slot, id),
      worker.rpc.call("extension.cancel", { id }, { timeoutMs: 5000 }),
      worker.rpc.call("extension.release", { id, failed: true }, { timeoutMs: 5000 })
    ]);
    await slot.calls.get(id)?.completed;
  })(), 5000, "Extension request cancellation").catch(async () => {
    if (slots.get(slot.key) !== slot) return;
    recordWorkerFailure(slot.projectDir, slot.path, Object.assign(
      new Error("Extension operation did not stop within the cancellation deadline; its Worker was terminated"),
      { name: "ExtensionCancellationTimeoutError", code: "EXTENSION_CANCELLATION_TIMEOUT" }));
    console.warn(`[Pinory] terminating unresponsive extension operation ${id}`);
    await retire(slot);
  }).finally(() => { responseFinished(slot, id); slot.cancellations.delete(id); scheduleIdle(slot); });
  slot.cancellations.set(id, task);
  void task.catch(error => console.warn("[Pinory] extension termination failed", error));
  return task;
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
  if (operation.backend) return true;
  const settings = readProjectRuntimeSettings(operation.projectDir);
  const runner = operation.context.constraints?.runner ?? getSecurityRuntime(operation.projectDir).broker.getPolicy().runner?.defaultBackend;
  return settings.executionMode === "project-isolated"
    || runner === "isolated-strict"
    || Boolean(runner && !["local", "restricted-local"].includes(runner))
    || Boolean(nativeWorkerDependencyEnvironment(operation.packagePath));
}

function runtime(operation: ModuleOperation, passive = false): Slot {
  const path = pathKey(operation.packagePath);
  if (locks.has(path) && reloadContext.getStore() !== path) throw new Error("扩展正在重载，请稍后再试");
  const resource = findExtensionResource({ cwd: operation.projectDir, agentDir, kind: operation.extensionKind, id: operation.extensionId });
  if (!resource || resource.error || pathKey(resource.path) !== path) throw new Error("Extension unavailable for execution");
  const dataScopes = operation.boundary?.dataScopes ?? resource.manifest.dataScopes;
  const effective = resolveExecutionContext({ projectDir: operation.projectDir, extensionId: operation.extensionId,
    extensionKind: operation.extensionKind, extensionDataScopes: dataScopes, extensionInstallationScope: resource.scope,
    constraints: operation.context.constraints }).constraints;
  operation = { ...operation, boundary: { dataScopes }, context: { ...operation.context, constraints: effective } };
  const managedModule = requiresManagedModule(operation);
  const canonical = (value: any): any => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object"
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  const key = JSON.stringify([pathKey(operation.projectDir), path, operation.extensionKind, managedModule,
    canonical(effective), dataScopes]);
  const previous = slots.get(key); if (previous) { clearIdle(previous, !passive); return previous; }
  const slot: Slot = { id: randomUUID(), key, path, projectDir: operation.projectDir, extensionKind: operation.extensionKind, revision: extensionRevision(operation.packagePath), calls: new Map(), uploads: new Map(), responses: new Set(), responseCompletions: new Map(), services: new Map(), backendContexts: new Set(), cancellations: new Map(), serviceClosures: new Map(), preparing: 0, worker: Promise.resolve(undefined!) };
  slot.worker = (async () => {
    const authorization = managedModule ? await authorizeManagedExtensionWorker(operation) : undefined;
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
    retainContext(id, context, kind) { if (context) { if (slot.services.size >= 128) throw new Error("Too many service contexts"); slot.services.set(id, context); if (kind === "backend") slot.backendContexts.add(id); clearIdle(slot, false); } else { slot.services.delete(id); slot.backendContexts.delete(id); scheduleIdle(slot); } },
    onRequestComplete(id, failed) { const call = slot.calls.get(id); if (!call) return; call.done(call.context.signal?.aborted ? "cancelled" : failed ? "failed" : "succeeded"); call.requestCompleted = true; if (!failed) clearWorkerFailure(slot.projectDir, slot.path); if (!slot.responses.has(id)) slot.calls.delete(id); call.removeAbort?.(); call.release?.(); void cancelUpload(slot, id).finally(() => scheduleIdle(slot)); call.complete(); },
    afterCurrentResponse(id, stop) {
      const call=slot.calls.get(id);
      // Close admission immediately. New operations wait before dispatch;
      // none is sent to a retiring pipe or replayed after a committed write.
      void retire(slot,async()=>{
        await new Promise<void>(resolve=>{
          const timer=setTimeout(resolve,2000);timer.unref();
          void Promise.all(call?[call.completed,call.responseDone]:[]).then(()=>{clearTimeout(timer);resolve();});
        });
        await stop();
      }).catch(error=>console.warn('[Pinory] source revocation failed',error));
    },
    onRetiring() { void retire(slot).catch(error => console.warn("[Pinory] crashed extension retirement failed", error)); },
    onClose(error) {
      if (error && error.message !== "Worker RPC closed" && (error as Error & {code?:string}).code !== 'SOURCE_REVOKED') recordWorkerFailure(slot.projectDir, slot.path, error);
      void retire(slot).catch(error => console.warn("[Pinory] crashed extension retirement failed", error));
      clearIdle(slot);
      for (const call of slot.calls.values()) {
        if (!call.requestCompleted) call.done(call.context.signal?.aborted ? "cancelled" : "failed");
        call.removeAbort?.(); call.release?.(); call.complete();
      }
      slot.calls.clear(); slot.responses.clear();
      for (const complete of slot.responseCompletions.values()) complete();
      slot.responseCompletions.clear(); slot.services.clear(); slot.backendContexts.clear();
      for (const id of slot.uploads.keys()) void cancelUpload(slot, id);
      for (const closed of slot.serviceClosures.values()) closed(error);
      slot.serviceClosures.clear();
    }
  });
  })().then(worker => {
    slot.started = true; slot.startup = worker.startup;
    worker.processControl?.update({ activity: () => ({ busy: !!(slot.preparing || [...slot.calls.values()].some(call => !call.passive)
      || slot.uploads.size || slot.services.size), requests: slot.calls.size, streams: slot.responses.size,
      backgroundContexts: slot.services.size, views: owners(slot), idleSince: slot.idleSince }), stop: () => retire(slot) });
    return worker;
  }).catch(error => { if (slots.get(key) === slot) slots.delete(key); throw error; });
  slots.set(key, slot); return slot;
}

/** Prepare the authorized Worker and module graph before the protocol probe clock starts. */
export async function prepareExtensionModuleRuntime(operation: ModuleOperation): Promise<void> {
  const prepared = await prepare(operation, "http://pinory.extension/mcp", false);
  try {
    // Release the prepared request without invoking a handler or retaining its identity.
    await prepared.worker.rpc.call("extension.release", { id: prepared.id, failed: false }, { signal: operation.context.signal, timeoutMs: 5000 });
    await waitForCompletion(prepared.completed);
    operation.context.signal?.throwIfAborted();
  } catch (error) { void cancelOperation(prepared.slot, prepared.id); throw error; }
}

async function prepare(operation: ModuleOperation, url: string, streaming: boolean, passive = false) {
  operation = { ...operation, context: captureSecurityContext(operation.context) };
  operation.context.signal?.throwIfAborted();
  await waitForRetirement(operation.projectDir, operation.packagePath);
  // Wait before dispatch, so a peer view can keep operating through a package
  // restart without retrying a write whose result might already be committed.
  while (locks.has(pathKey(operation.packagePath)) && reloadContext.getStore() !== pathKey(operation.packagePath))
    await waitForExtensionReload(operation.packagePath, operation.context.signal);
  await waitForPolicyTransition(operation.projectDir, operation.packagePath, operation.context.signal);
  operation.context.signal?.throwIfAborted();
  if (operation.extensionKind === "app" && operation.context.appConnectionId)
    AppPreparationView.assertCanPrepare(operation.projectDir, operation.extensionId, operation.context.appConnectionId, operation.backend ? operation.apiId : undefined);
  const slot = runtime(operation, passive);
  const resource = findExtensionResource({cwd:operation.projectDir,agentDir,kind:operation.extensionKind,id:operation.extensionId});
  const constraints = resolveExecutionContext({projectDir:operation.projectDir,extensionId:operation.extensionId,extensionKind:operation.extensionKind,
    extensionDataScopes:operation.boundary?.dataScopes??resource?.manifest.dataScopes,extensionInstallationScope:resource?.scope,constraints:operation.context.constraints}).constraints;
  operation = {...operation,context:{...operation.context,constraints}};
  slot.preparing++;
  try {
  const worker = await (slot.started ? slot.worker : waitForProjectPreparation(operation.projectDir, slot.worker, operation.context.signal));
  if (![...slots.values()].includes(slot)) throw new Error("Extension runtime has been replaced");
  if (locks.has(slot.path) && reloadContext.getStore() !== slot.path) throw new Error("扩展正在重载，请稍后再试");
  const id = randomUUID();
  if (slot.calls.size >= 128) throw new Error("Too many extension operations");
  const done = beginExtensionDiagnostic(operation.projectDir, operation.packagePath, operation.mode, slot.revision, slot.id);
  let complete!: () => void, completeResponse!: () => void;
  const completed = new Promise<void>(resolve => { complete = resolve; });
  const responseDone = new Promise<void>(resolve => { completeResponse = resolve; });
  slot.responseCompletions.set(id, completeResponse);
  slot.calls.set(id, { context: operation.context, streaming, passive, changed: operation.onResourcesChanged, done, completed, responseDone, complete, release: worker.retain?.() });
  const abort = () => { void cancelOperation(slot, id); };
  operation.context.signal?.addEventListener("abort", abort, { once: true });
  slot.calls.get(id)!.removeAbort = () => operation.context.signal?.removeEventListener("abort", abort);
  try {
    // Signals and callbacks stay in the supervisor; only identity facts cross the worker boundary.
    const { signal: _, requestIdentity: _identity, ...context } = operation.context;
    await worker.rpc.call("extension.prepare", { id, operation: { mode: operation.mode, entry: packageRelativeEntry(operation.packagePath, operation.entry), handler: operation.handler, apiId: operation.apiId, backend: operation.backend, context, url } }, { signal: operation.context.signal, timeoutMs: operation.backend ? null : undefined });
    return { slot, worker, id, completed };
  } catch (error) { void cancelOperation(slot, id); throw error; }
  } finally { slot.preparing--; scheduleIdle(slot); }
}

/** Project services share the package's module graph, but retain their own authorized background context. */
export async function createExtensionModuleService(options: {
  projectDir: string; packagePath: string; extensionId: string; extensionKind: ExtensionKind;
  entry: string; startName: string; stopName?: string; serviceId: string; context: SecurityExecutionContext;
  http?: { apiId: string; handler: string; backend: boolean };
}): Promise<ExtensionServiceWorker> {
  options = { ...options, context: captureSecurityContext(options.context) };
  await waitForRetirement(options.projectDir, options.packagePath);
  await waitForPolicyTransition(options.projectDir, options.packagePath, options.context.signal);
  const slot = runtime({ ...options, handler: options.http?.handler ?? "", mode: options.http ? "http" : "json", backend: options.http?.backend });
  slot.preparing++;
  let worker: ExtensionServiceWorker;
  try { worker = await (slot.started ? slot.worker : waitForProjectPreparation(options.projectDir, slot.worker, options.context.signal)); } finally { slot.preparing--; scheduleIdle(slot); }
  const id = randomUUID();
  let started: Promise<unknown> | undefined;
  let releaseWorker: (() => void) | undefined;
  const service: ExtensionServiceWorker = { rpc: worker.rpc, pid: worker.pid,
    async start() {
      await waitForPolicyTransition(options.projectDir, options.packagePath, options.context.signal);
      if (![...slots.values()].includes(slot)) throw new Error("Extension runtime has been replaced");
      slot.services.set(id, options.context);
      slot.serviceClosures.set(id, (error) => { releaseWorker?.(); releaseWorker = undefined; service.onclose?.(error); });
      clearIdle(slot);
      const { signal: _, requestIdentity: _identity, ...context } = options.context;
      if (!started) {
        releaseWorker = worker.retain?.();
        started = worker.rpc.call("extension.service.start", { entry: packageRelativeEntry(options.packagePath, options.entry), startName: options.startName,
          stopName: options.stopName, serviceId: options.serviceId, context, id, http: options.http }).catch(error => { slot.services.delete(id); releaseWorker?.(); releaseWorker = undefined; scheduleIdle(slot); throw error; });
      }
      return await started as { idle?: boolean } | undefined;
    },
    async stop(reason) {
      if (!started) return;
      // Stop may arrive while an async start is still pending. The worker's
      // service record remains present until the stop handler has completed.
      try { await withLifecycleDeadline(worker.rpc.call("extension.service.stop", { id, reason }, { timeoutMs: 5000 }), 5000, "Extension service stop"); }
      catch (error) { await retire(slot); throw error; }
      finally { slot.serviceClosures.delete(id); slot.services.delete(id); releaseWorker?.(); releaseWorker = undefined; started = undefined; scheduleIdle(slot); }
    }
  };
  return service;
}

/** Pass business HTTP data through; the package implements its own protocol. */
export async function fetchExtensionModule(operation: ModuleOperation, request: Request, onPrepared?: () => void): Promise<Response> {
  const signal = operation.context.signal ? AbortSignal.any([request.signal, operation.context.signal]) : request.signal;
  signal.throwIfAborted();
  // MCP 2026 subscriptions are persistent POST streams; ordinary POST calls
  // still block reload until their handlers have finished.
  const streaming = operation.mode === "mcp" && (request.method === "GET" || request.method === "POST" &&
    (await request.clone().json().catch(() => undefined))?.method === "subscriptions/listen");
  const passive = streaming || operation.mode === "mcp" && request.method === "DELETE";
  const prepared = await prepare({ ...operation, context: { ...operation.context, signal } }, request.url, streaming, passive);
  prepared.slot.responses.add(prepared.id);
  // Preparation already began this operation's lifetime. Transferring it to
  // a response must not erase a lease deadline released while preparing.
  clearIdle(prepared.slot, false);
  const abort = () => { void cancelOperation(prepared.slot, prepared.id); };
  signal.addEventListener("abort", abort, { once: true });
  const finished = () => { signal.removeEventListener("abort", abort); responseFinished(prepared.slot, prepared.id); };
  try {
    signal.throwIfAborted();
    onPrepared?.();
    if (request.body) prepared.slot.uploads.set(prepared.id, { reader: request.body.getReader(), pending: Buffer.alloc(0) });
    const response = await prepared.worker.rpc.call<{ status: number; statusText?: string; headers: Array<[string, string]>; empty: boolean }>("extension.request", {
      id: prepared.id,
      input: { method: request.method, headers: [...request.headers.entries()], hasBody: Boolean(request.body) }
    }, { signal, timeoutMs: null });
    const headers = new Headers(response.headers);
    if (response.empty) { await waitForCompletion(prepared.completed); finished(); return new Response(null, { status: response.status, statusText: response.statusText, headers }); }
    return new Response(new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const item = await prepared.worker.rpc.call<{ data?: string; done?: boolean }>("extension.response.pull", { id: prepared.id }, { signal, timeoutMs: null });
          if (item.done) { await waitForCompletion(prepared.completed); finished(); controller.close(); }
          else controller.enqueue(Buffer.from(item.data ?? "", "base64"));
        } catch (error) {
          void cancelOperation(prepared.slot, prepared.id); finished();
          controller.error(error);
        }
      },
      async cancel() {
        void cancelOperation(prepared.slot, prepared.id); finished();
      }
    }), { status: response.status, statusText: response.statusText, headers });
  } catch (error) {
    void cancelOperation(prepared.slot, prepared.id); finished();
    if (signal.aborted) throw new Error("操作已取消，结果尚未确认", { cause: error });
    throw error;
  }
}

function extensionBusinessHeaders(headers: IncomingHttpHeaders) {
  // The worker receives a host-bound request context, never browser session
  // cookies or the credentials that admitted the request to Core.
  return Object.fromEntries(Object.entries(headers).filter(([name]) =>
    name !== "cookie" && name !== "proxy-authorization" && !name.startsWith("x-pinory-")));
}

export async function forwardExtensionHttp(operation: ModuleOperation, request: IncomingMessage, response: ServerResponse, url: URL,
  onPrepared?: () => void): Promise<void> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(extensionBusinessHeaders(request.headers))) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : Readable.toWeb(request) as ReadableStream<Uint8Array>;
  const controller = new AbortController();
  response.once("close", () => { if (!response.writableFinished) controller.abort(); });
  try {
    const signal = operation.context.signal ? AbortSignal.any([controller.signal, operation.context.signal]) : controller.signal;
    const webRequest = new Request(url.href, { method: request.method, headers, body,
      ...(body ? { duplex: "half" } : {}), signal } as RequestInit);
    const result = await fetchExtensionModule(operation, webRequest, onPrepared);
    result.headers.delete("set-cookie");
    response.writeHead(result.status, result.statusText, Object.fromEntries(result.headers));
    if (!result.body) response.end();
    else await pipeline(Readable.fromWeb(result.body as import("node:stream/web").ReadableStream), response);
  } catch (error) {
    if (response.headersSent && !response.destroyed) response.destroy(error instanceof Error ? error : undefined);
    throw error;
  }
}

/** A bounded byte tunnel keeps private ports inside the selected Runner. */
export async function forwardExtensionWebSocket(operation: ModuleOperation, request: IncomingMessage, socket: Duplex, head: Buffer, url: URL): Promise<void> {
  const controller = new AbortController();
  const closed = () => controller.abort(); socket.once("close", closed); socket.on("error", closed);
  const signal = operation.context.signal ? AbortSignal.any([controller.signal, operation.context.signal]) : controller.signal;
  const abort = () => socket.destroy(); signal.addEventListener("abort", abort, { once: true });
  let prepared: Awaited<ReturnType<typeof prepare>> | undefined;
  try {
    prepared = await prepare({ ...operation, context: { ...operation.context, signal } }, url.href, true);
    const { slot, worker, id } = prepared;
    slot.responses.add(id); clearIdle(slot, false);
    const result = await worker.rpc.call<{ headers: Record<string, string | string[] | undefined> }>("extension.socket.open", {
      id, headers: extensionBusinessHeaders(request.headers)
    }, { signal, timeoutMs: 20_000 });
    signal.throwIfAborted();
    const headers = Object.entries(result.headers).filter(([name, value]) => value !== undefined
      && ["upgrade", "connection", "sec-websocket-accept", "sec-websocket-protocol", "sec-websocket-extensions"].includes(name.toLowerCase()));
    socket.write("HTTP/1.1 101 Switching Protocols\r\n" + headers.flatMap(([name, value]) => (Array.isArray(value) ? value : [value]).map(item => `${name}: ${item}\r\n`)).join("") + "\r\n");
    const { socketChunks } = await import("./security/extension-socket.ts");
    const stream = socketChunks(socket, head);
    const upstream = (async () => {
      for (;;) { const chunk = await stream.read(); if (chunk.done) break;
        await worker.rpc.call("extension.socket.write", { id, data: chunk.data }, { signal, timeoutMs: null }); }
    })();
    const downstream = (async () => {
      for (;;) { const chunk = await worker.rpc.call<{ data?: string; done?: boolean }>("extension.socket.read", { id }, { signal, timeoutMs: null });
        if (chunk.done) break; await stream.write(chunk.data!); }
    })();
    try { await Promise.race([upstream, downstream]); }
    finally { controller.abort(); socket.destroy(); await Promise.allSettled([upstream, downstream]); }
  } finally {
    controller.abort(); signal.removeEventListener("abort", abort); socket.off("close", closed); socket.off("error", closed); socket.destroy();
    if (prepared) { await cancelOperation(prepared.slot, prepared.id); responseFinished(prepared.slot, prepared.id); }
  }
}

export async function callExtensionModuleJson(operation: ModuleOperation, body: Record<string, unknown>, beforeDispatch?: () => void) {
  const response = await fetchExtensionModule(operation, new Request("http://pinory.invalid/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: operation.context.signal }), beforeDispatch);
  const value = await response.json(); if (!response.ok) throw new Error(value.error ?? "Extension request failed"); return value.result;
}

export function extensionModuleStatus(packagePath: string, projectDir?: string) {
  const selected = [...slots.values()].filter(slot => slot.path === pathKey(packagePath)
    && (!projectDir || pathKey(slot.projectDir) === pathKey(projectDir)));
  const failures = [...recentWorkerFailures].filter(([key]) => {
    const [project, path] = JSON.parse(key) as [string, string];
    return path === pathKey(packagePath) && (!projectDir || project === pathKey(projectDir));
  }).sort((a, b) => b[1].at - a[1].at);
  return { busy: selected.some(slot => slot.preparing > 0 || [...slot.calls.values()].some(call => !call.streaming)),
    retiring: [...stopping.keys()].filter(slot => slot.path === pathKey(packagePath)).length,
    ...(failures[0] ? { lastFailure: { ...failures[0][1] } } : {}),
    instances: selected.map(slot => ({ id: slot.id, revision: slot.revision,
    active: [...slot.calls.values()].filter(call => !call.streaming).length, streaming: [...slot.calls.values()].filter(call => call.streaming).length,
    ...(slot.startup ? { startup: { ...slot.startup } } : {}),
    backgroundContexts: slot.services.size, leases: owners(slot), preparing: slot.preparing, idleSince: slot.idleSince })) };
}
/** Pause before dispatch; callers do not replay operations after a restart. */
export async function waitForExtensionReload(packagePath: string, signal?: AbortSignal): Promise<void> {
  const key = pathKey(packagePath);
  if (reloadContext.getStore() === key) return;
  while (locks.has(key)) {
    signal?.throwIfAborted();
    const pending = locks.get(key)!;
    if (!signal) { await pending; continue; }
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      pending.then(resolve).finally(() => signal.removeEventListener("abort", abort));
    });
  }
  signal?.throwIfAborted();
}
/** Atomically exclude new operations while the shared lifecycle coordinator restarts a package. */
export async function withExtensionReloadLock<T>(packagePath: string, reload: () => Promise<T>): Promise<T> {
  await waitForPackagePolicyTransitions(packagePath);
  const key = pathKey(packagePath); if (locks.has(key)) throw new Error("扩展正在重载");
  let release!: () => void;
  locks.set(key, new Promise<void>(resolve => { release = resolve; }));
  try { if (extensionModuleStatus(packagePath).busy) throw new Error("扩展有正在执行的请求，请完成后再重载"); return await reloadContext.run(key, reload); }
  finally { locks.delete(key); release(); }
}

async function waitForPackagePolicyTransitions(packagePath: string): Promise<void> {
  while (true) {
    const pending = [...policyTransitions].filter(([key]) => JSON.parse(key)[1] === pathKey(packagePath)).map(([, transition]) => transition.done);
    if (!pending.length) return;
    await Promise.all(pending);
  }
}
export async function disposeExtensionModules(packagePath?: string, projectDir?: string, options: { preservePendingStarts?: boolean } = {}): Promise<void> {
  // Shared scheduled workers are released through their project service leases.
  const matches = (slot: Slot) => (!options.preservePendingStarts || slot.started) && (!packagePath || slot.path === pathKey(packagePath))
    && (!projectDir || pathKey(slot.projectDir) === pathKey(projectDir));
  const selected = [...slots.entries()].filter(([, slot]) => matches(slot));
  await Promise.all([...selected.map(([, slot]) => retire(slot)), ...[...stopping].filter(([slot]) => matches(slot)).map(([, task]) => task)]);
}
