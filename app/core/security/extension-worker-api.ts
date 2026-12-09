import { requireExtensionDataDirectory } from "../../../resources/extension-runtime/extension-data.ts";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import * as background from "../background-service-host.ts";
import { isSameOrInsideDirectory, pathKey } from "../path-utils.ts";
import { discoverExtensionResources, extensionConfigState, type ExtensionResource } from "../extension-discovery.ts";
import { findExtensionResource } from "../extension-index.ts";
import { readPluginManifest } from "../plugin-manifest.ts";
import { readAppManifest } from "../apps/manifest.ts";
import type { UiExtensionConfigState } from "../types.ts";
import type { PinoryHostApi } from "../extension-host-api.ts";
import type { WorkerRpc } from "./worker-rpc.ts";
import type { ExtensionDataDirectories } from "../../../resources/extension-runtime/extension-data.ts";
import { currentSecurityContext } from "./context.ts";
import { withSecurityContext } from "./context.ts";
import { AsyncResource } from "node:async_hooks";
import { createScopedExtensionHostApi, type ProjectExtensionHostPorts } from "./scoped-extension-host-api.ts";

/** Files and callbacks stay in the worker. Only the enumerated asynchronous
 * operations cross the host RPC boundary. */
export type WorkerExtensionApiContext = { projectDir: string; pluginId: string; pluginPath: string; resource: ExtensionResource; config: UiExtensionConfigState; data: ExtensionDataDirectories; localModule?: boolean; requestBound?: boolean; scheduled?: boolean; hostPaths?: PinoryHostApi["paths"] };
export function createWorkerExtensionApi(rpc: WorkerRpc, context: WorkerExtensionApiContext) {
  const transport = rpc;
  if (context.requestBound) rpc = { call: (method: string, params: unknown, options: any) => transport.call(method,
    { callId: currentSecurityContext()?.extensionCallId, params }, options), close: (error: Error) => transport.close(error) } as WorkerRpc;
  const uploads=new Map<string,{iterator:AsyncIterator<Uint8Array>;pending:Buffer;pulling:boolean}>();
  const handles = new Map<string, { stdout: PassThrough; stderr: PassThrough }>();
  const inference = new Map<string, (text: string) => void>();
  const agentUpdates = new Map<string, (work: import("../extension-ai.ts").ExtensionWork) => void>();
  const activityCancels = new Map<string, () => void | Promise<void>>();
  const mcpEvents = new Map<string, Set<(notification: { method: string; params?: Record<string, unknown> }) => void>>();
  const mcpProgress = new Map<string, (progress: import("@modelcontextprotocol/sdk/types.js").Progress) => void>();
  let notify: ((request: any) => unknown | Promise<unknown>) | undefined;
  const safeId = (value: string) => value.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 160);
  const readJson = (file: string) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
  const dataPath = (file: string) => {
    if (![context.data.project, context.data.global].some(root => root && isSameOrInsideDirectory(root, file))) throw new Error("Worker data path is outside its own writable data");
    return file;
  };
  const remote = (method: string, params?: unknown) => rpc.call(method, params);
  const serviceCall = (method: string, input: { signal?: AbortSignal }) => { const { signal, ...params } = input; return rpc.call(method, params, { signal }); };
  const ownService = <T extends Record<string, any>>(value: T): T => ({ ...value, cwd: context.projectDir, pluginId: context.pluginId, extensionKind: context.resource.kind });
  const channel = {
    dataDir: (cwd: string, pluginId: string, channelId: string) => {
      if (pluginId !== context.pluginId || pathKey(cwd) !== pathKey(context.projectDir)) throw new Error("Channel data identity mismatch");
      const segment = safeId(channelId);
      if (!segment || segment === "." || segment === "..") throw new Error("Invalid channel identity");
      return dataPath(join(requireExtensionDataDirectory(context.data, "project"), segment));
    },
    readNotificationTarget: (dir: string) => readJson(dataPath(join(dir, "notification-target.json"))),
    writeNotificationTarget: (dir: string, target: unknown) => { dataPath(dir); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "notification-target.json"), JSON.stringify(target)); },
    claimMessage: (dir: string, key: string) => {
      dataPath(dir); const lockDir = join(dir, "processed-locks"); mkdirSync(lockDir, { recursive: true });
      try { closeSync(openSync(join(lockDir, safeId(key) + ".lock"), "wx")); return true; } catch { return false; }
    },
    messageKey: (params: any) => params.id !== undefined ? `id:${params.id}` : params.seq !== undefined ? `seq:${params.seq}` : `hash:${createHash("sha1").update(JSON.stringify(params.fallback)).digest("hex")}`,
    appendRun: (dir: string, run: unknown) => { dataPath(dir); mkdirSync(dir, { recursive: true }); appendFileSync(join(dir, "runs.jsonl"), JSON.stringify(run) + "\n"); },
    registerNotifyHandler: (options: { handler: (request: any) => unknown }) => {
      notify = AsyncResource.bind(options.handler); void remote("channel.registerNotifyHandler").catch(error => rpc.close(error));
      return () => { notify = undefined; void remote("channel.unregisterNotifyHandler").catch(() => {}); };
    },
    unregisterNotifyHandler: () => { notify = undefined; void remote("channel.unregisterNotifyHandler").catch(() => {}); },
    sendNotification: (request: unknown) => remote("channel.sendNotification", request),
    runTextReply: (options: unknown) => remote("channel.runTextReply", options),
    runReply: (options: unknown) => remote("channel.runReply", options),
    runCompact: (options: unknown) => remote("channel.runCompact", options),
    resetSession: (options: unknown) => remote("channel.resetSession", options),
    shutdownReplyWorkers: () => { void remote("channel.shutdownReplyWorkers").catch(error => rpc.close(error)); },
  };
  const ports = {
    services: { list: options => remote('services.list', options), request: input => serviceCall('services.request', input), packages: input => serviceCall('services.packages', input as typeof input & { signal?: AbortSignal }), authorization: input => serviceCall('services.authorization', input) },
    capabilities: () => remote("platform.capabilities"),
    activity: {
      async update(item, options) {
        const id = item.agentWorkId ? `agent:${item.agentWorkId}` : item.id;
        if (options?.onCancel) activityCancels.set(id, AsyncResource.bind(options.onCancel));
        if (item.status !== "running") activityCancels.delete(id);
        return remote("activity.update", {item, cancellationId:activityCancels.has(id)?id:undefined});
      },
      list: () => remote("activity.list"), markRead: key => remote("activity.read", {key}), cancel: key => remote("activity.cancel", {key}),
    },
    runtime: {context:()=>remote("runtime.context")},
    sessions: {list:query=>remote("sessions.list",query),read:query=>remote("sessions.read",query)},
    files: { upload: async input => {
      if(uploads.size>=8)throw new Error('Too many active upload streams');
      const id=randomUUID(),iterator=input.body[Symbol.asyncIterator]();
      uploads.set(id,{iterator,pending:Buffer.alloc(0),pulling:false});
      try{return await rpc.call('files.upload',{id,path:input.path,contentLength:input.contentLength},{signal:input.signal,timeoutMs:null});}
      finally{if(uploads.delete(id))closeUploadIterator(iterator);}
    }, sources: input => remote("files.sources", input), path: input => remote("files.path", input), request: input=>remote("files.request",input) },
    collaboration: {start:input=>remote("collaboration.start",input),read:taskId=>remote("collaboration.read",{taskId}),dispatch:(taskId,assignments)=>remote("collaboration.dispatch",{taskId,assignments}),wait:(taskId,branchIds)=>remote("collaboration.wait",{taskId,branchIds}),cancel:(taskId,branchId)=>remote("collaboration.cancel",{taskId,branchId})},
    locks: { acquire: (key, options) => rpc.call("locks.acquire", { key, wait: options?.wait }, { signal: options?.signal, timeoutMs: null }),
      release: lease => remote("locks.release", { lease }) },
    background: {
      schedule: value => remote("background.schedule", value),
      cancel: value => remote("background.cancel", value),
      bindAccount: value => remote("background.bindAccount", value),
      unbindAccount: value => remote("background.unbindAccount", value),
      async startService(value) {
        if (context.scheduled) throw new Error("Scheduled handlers must declare a separate continuous service for receivers");
        if (!context.localModule) return background.startBackgroundService(ownService(value));
        const id = randomUUID(), parent = currentSecurityContext();
        await remote("background.retain", { id });
        let started = false;
        try {
          const result = await background.startBackgroundService(ownService({ ...value, start: () => withSecurityContext({ ...parent!, extensionCallId: id }, async () => {
            const handle = await value.start(); started = true;
            return { ...handle, stop: (reason: background.BackgroundServiceStopReason) => withSecurityContext({ ...parent!, extensionCallId: id }, async () => {
              try { await handle.stop(reason); } finally { await remote("background.release", { id }); }
            }) };
          }) }));
          if (!result.started) await remote("background.release", { id });
          return result;
        } catch (error) { if (!started) await remote("background.release", { id }); throw error; }
      },
      getServiceHandle: value => background.getBackgroundServiceHandle(ownService(value)),
      stopService: value => background.stopBackgroundService(ownService(value)),
      stopServices: value => background.stopBackgroundServices(ownService(value ?? {}))
    },
    ai: { capture: options => rpc.call("ai.capture", options), fork: options => rpc.call("ai.fork", { ...options, signal: undefined }, { signal: options.signal }), async generate(options) {
      const id = randomUUID(); if (options.onText) inference.set(id, AsyncResource.bind(options.onText));
      try { return await rpc.call("ai.generate", { ...options, signal: undefined, onText: undefined, streamId: options.onText ? id : undefined }, { signal: options.signal }); }
      finally { inference.delete(id); }
    } },
    agent: {
      list: () => remote("agent.list", {}),
      capture: options => remote("agent.capture", options ?? {}),
      release: originId => remote("agent.release", { originId }),
      async start(options) { const id = randomUUID(); if (options.onUpdate) agentUpdates.set(id, AsyncResource.bind(options.onUpdate));
        try { return await remote("agent.start", { ...options, onUpdate: undefined, subscriptionId: options.onUpdate ? id : undefined }); }
        catch (error) { agentUpdates.delete(id); throw error; }
      },
      read: requestId => remote("agent.read", { requestId }), cancel: requestId => remote("agent.cancel", { requestId })
    },
    security: {
      enforceExecution: request => rpc.call("security.enforceExecution", { ...request, signal: undefined }, { signal: request.signal, timeoutMs: null }),
      runCommand: (request: any) => rpc.call("security.runCommand", { ...request, signal: undefined }, { signal: request.signal, timeoutMs: null }),
      async startCommand(request: any) {
        const id = randomUUID(); const stdout = new PassThrough(); const stderr = new PassThrough(); handles.set(id, { stdout, stderr });
        try {
          const info = await rpc.call("security.startCommand", { id, request: { ...request, signal: undefined } }, { signal: request.signal, timeoutMs: null });
          return { pid: info.pid, stdout, stderr,
            stdin: new Writable({ write(chunk, _encoding, done) { void remote("security.stdin", { id, data: Buffer.from(chunk).toString("base64") }).then(() => done(), done); } }),
            terminate: async () => { await remote("security.terminate", { id }); handles.delete(id); stdout.end(); stderr.end(); },
            cleanup: async () => { await remote("security.cleanup", { id }); handles.delete(id); stdout.end(); stderr.end(); }
          };
        } catch (error) { handles.delete(id); stdout.end(); stderr.end(); throw error; }
      },
      async connectMcp(config: unknown, options?: unknown) {
        const { id, backend } = await remote("security.connectMcp", { config, options });
        const listeners = new Set<(notification: { method: string; params?: Record<string, unknown> }) => void>(); mcpEvents.set(id, listeners);
        return { backend, pid: undefined, connect: () => remote("mcp.connect", { id }),
          listTools: (options: any) => remote("mcp.listTools", { id, options: wireOptions(options) }),
          callTool: async (params: unknown, options: any) => {
            const progressId = randomUUID(); if (options?.onprogress) mcpProgress.set(progressId, AsyncResource.bind(options.onprogress));
            try { return await rpc.call("mcp.callTool", { id, params, options: wireOptions(options), progressId: options?.onprogress ? progressId : undefined }, { signal: options?.signal }); }
            finally { mcpProgress.delete(progressId); }
          },
          listResources: (options: any) => rpc.call("mcp.listResources", { id, options: wireOptions(options) }, { signal: options?.signal }),
          readResource: (params: unknown, options: any) => rpc.call("mcp.readResource", { id, params, options: wireOptions(options) }, { signal: options?.signal }),
          listen: async (uris: string[]) => { const subscriptionId = randomUUID(); await remote("mcp.listen", { id, subscriptionId, uris }); return async () => { await remote("mcp.unlisten", { id, subscriptionId }); }; },
          onNotification: listener => { const bound = AsyncResource.bind(listener); listeners.add(bound); return () => { listeners.delete(bound); }; },
          close: async () => { mcpEvents.delete(id); await remote("mcp.close", { id }); } };
      }
    },
    channel,
    interaction: { request: options => rpc.call("interaction.request", { ...options, signal: undefined }, { signal: options.signal, timeoutMs: null }) },
    secrets: { unlock: options => rpc.call("secrets.unlock", { ...options, signal: undefined }, { signal: options.signal, timeoutMs: null }) },
    browser: {
      call: async (name, args, options) => {
        const progressId = options?.onprogress ? randomUUID() : undefined;
        if (progressId) mcpProgress.set(progressId, options!.onprogress!);
        try { return await rpc.call("browser.call", { name, args, progressId, options: options ? { ...options, signal: undefined, onprogress: undefined } : undefined }, { signal: options?.signal, timeoutMs: null }); }
        finally { if (progressId) mcpProgress.delete(progressId); }
      },
      panel: (action, viewerId, payload, options) => rpc.call("browser.panel", { action, viewerId, payload }, { signal: options?.signal, timeoutMs: null }),
      openDisplay: ticket => rpc.call("browser.openDisplay", { ticket }),
      readDisplay: id => rpc.call("browser.readDisplay", { id }, { timeoutMs: null }),
      writeDisplay: (id, data) => remote("browser.writeDisplay", { id, data }),
      closeDisplay: id => remote("browser.closeDisplay", { id })
    },
    extensions: {
      notifyDataChanged: options => remote("data.changed", options),
      ...(context.localModule ? {
        discoverResources: discoverExtensionResources,
        readManifest: (path, kind = context.resource.kind) => kind === "app" ? readAppManifest(path) : readPluginManifest(path),
        readConfigState: (cwd, id, _manifest, kind = context.resource.kind) => {
          const resource = findExtensionResource({ cwd, agentDir: context.hostPaths!.agentDir, kind, includeDisabled: true, id });
          if (!resource) throw new Error("Extension unavailable");
          return extensionConfigState(cwd, context.hostPaths!.agentDir, resource);
        },
      } satisfies Partial<PinoryHostApi["extensions"]> : {}),
    },
  } satisfies Omit<ProjectExtensionHostPorts, "channel" | "extensions"> & {
    channel: Omit<PinoryHostApi["channel"], "getTurnContext" | "parseSlashCommand">;
    extensions: Partial<PinoryHostApi["extensions"]> & Pick<PinoryHostApi["extensions"], "notifyDataChanged">;
  };
  const api = createScopedExtensionHostApi({
    extensionId: context.pluginId, extensionKind: context.resource.kind, cwd: context.projectDir,
    resource: context.resource, config: context.config, data: context.data, paths: context.hostPaths,
    path: { key: pathKey, isSameOrInsideDirectory },
  }, ports);
  return {
    api,
    accepts(method: string, value: any) {
      return method === "files.upload.pull" ? uploads.has(value.id) : method === "activity.stop" ? activityCancels.has(value.id) : method === "ai.text" ? inference.has(value.id)
        : method === "agent.update" ? agentUpdates.has(value.id) : method === "command.data" ? handles.has(value.id)
          : method === "mcp.notification" ? mcpEvents.has(value.id) : method === "mcp.progress" && mcpProgress.has(value.id);
    },
    async handle(method: string, value: any) {
      if(method==='files.upload.pull'){
        const upload=uploads.get(value.id);if(!upload)throw new Error('Upload stream is closed');
        if(upload.pulling)throw new Error('Concurrent upload pull');upload.pulling=true;
        try{
          if(!upload.pending.length){const item=await upload.iterator.next();if(item.done)return {done:true};upload.pending=Buffer.from(item.value);}
          const chunk=upload.pending.subarray(0,48*1024);upload.pending=upload.pending.subarray(chunk.length);
          return {data:chunk.toString('base64'),done:false};
        }finally{upload.pulling=false;}
      }
      if (method === "activity.stop") { const callback = activityCancels.get(value.id); if (!callback) throw new Error("此工作已不能停止"); await callback(); return; }
      if (method === "ai.text") { inference.get(value.id)?.(value.text); return; }
      if (method === "agent.update") { agentUpdates.get(value.id)?.(value.work); if (["failed", "completed", "cancelled"].includes(value.work.status)) agentUpdates.delete(value.id); return; }
      if (method === "mcp.notification") { for (const listener of mcpEvents.get(value.id) ?? []) listener(value.notification); return; }
      if (method === "mcp.progress") { mcpProgress.get(value.id)?.(value.progress); return; }
      if (method === "extension.notify") { if (!notify) throw new Error("Plugin notification handler is unavailable"); return await notify(value); }
      if (method === "command.data") {
        const handle = handles.get(value.id); if (!handle) return;
        const stream = value.stream === "stdout" ? handle.stdout : handle.stderr;
        if (value.end) {
          stream.end();
          if (handle.stdout.writableEnded && handle.stderr.writableEnded) handles.delete(value.id);
        } else stream.write(Buffer.from(value.data, "base64")); return;
      }
      throw new Error(`Worker method is unavailable: ${method}`);
    },
    async stop() { for(const upload of uploads.values()) closeUploadIterator(upload.iterator);uploads.clear(); await background.stopBackgroundServices(); for (const handle of handles.values()) { handle.stdout.end(); handle.stderr.end(); } handles.clear(); inference.clear(); agentUpdates.clear(); mcpEvents.clear(); mcpProgress.clear(); }
  };
}

function wireOptions(options: any) { return options ? { timeout: options.timeout, maxTotalTimeout: options.maxTotalTimeout } : undefined; }

/** An extension iterator can queue return() behind an uncooperative next().
 * Release RPC ownership immediately; process teardown remains the final boundary. */
function closeUploadIterator(iterator: AsyncIterator<Uint8Array>) {
  try { void Promise.resolve(iterator.return?.()).catch(() => {}); } catch { /* Extension cleanup must not block shutdown. */ }
}
