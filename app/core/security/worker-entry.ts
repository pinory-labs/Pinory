import { Writable } from "node:stream";
import { workerData, parentPort } from "node:worker_threads";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { WorkerRpc } from "./worker-rpc.ts";
import type { createWorkerExtensionApi } from "./extension-worker-api.ts";
import type { HostMcpConnection } from "../mcp-client.ts";
import type { createExtensionModuleRuntime } from "./extension-module-runtime.ts";
import { createMessagePortStreams } from "./worker-message-transport.ts";
import { currentWorkerHostApi, withWorkerHostApi } from "./extension-worker-context.ts";
import { currentSecurityContext, withSecurityContext } from "./context.ts";
import { createPiRuntimeWorker } from "./pi-runtime-worker.ts";
import { installNativeWorkerSdkView } from "./worker-sdk-view.ts";
const workerBootstrapMs = process.uptime() * 1000;

if (process.env.PINORY_RUNNER_MANAGED !== "1") throw new Error("Security worker must be launched by ExecutionRunner");
// Preserve a protocol-only writer before plugin console/stdout output is redirected.
// Local module workers use a MessagePort so idle stdio streams cannot keep the
// host process alive. Managed runner workers retain the stdio protocol.
const messageTransport = workerData?.transport === "message" ? createMessagePortStreams(workerData.port, true) : undefined;
const protocolWrite = process.stdout.write.bind(process.stdout);
const output = messageTransport?.output ?? new Writable({ write(chunk, _encoding, done) { protocolWrite(chunk, done); } });
if (!messageTransport) process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
else {
  // These logs were previously drained without forwarding. Discard them in the
  // worker instead, so stdio does not allocate buffered data or referenced ports.
  // Never copy arbitrary package output (which can contain secrets) to diagnostics.
  const discard = ((_chunk: unknown, encoding?: unknown, callback?: () => void) => {
    const done = typeof encoding === "function" ? encoding as () => void : callback;
    if (done) queueMicrotask(done);
    return true;
  }) as typeof process.stdout.write;
  process.stdout.write = discard;
  process.stderr.write = discard;
}
let network: HostMcpConnection | undefined;
const subscriptions = new Map<string, () => Promise<void>>();
let plugin: ReturnType<typeof createWorkerExtensionApi> | undefined;
const requestApis = new Map<string, ReturnType<typeof createWorkerExtensionApi>>();
let moduleValue: Record<string, unknown> | undefined;
let pluginContext: any;
let moduleRuntime: ReturnType<typeof createExtensionModuleRuntime> | undefined;
let piRuntime: ReturnType<typeof createPiRuntimeWorker> | undefined;
let piFactories: Array<(api: import("@earendil-works/pi-coding-agent").ExtensionAPI) => void | Promise<void>> | undefined;
let initializing: Promise<unknown> | undefined;
let closing = false;
let cleanup: Promise<void> | undefined;
const stopResources = () => cleanup ??= (async () => {
  await Promise.allSettled([...subscriptions.values()].map(stop => stop())); subscriptions.clear();
  try { await moduleRuntime?.stop(); }
  finally { await Promise.allSettled([network?.close(), plugin?.stop()]); }
})();
const initialize = (signal: AbortSignal, run: () => Promise<unknown>) => {
  // Reserve the role before the first asynchronous import. An unsuccessful
  // instance is disposed by the host, never reused with a second principal.
  if (initializing || closing) throw new Error("Worker already initialized or stopping");
  initializing = (async () => {
    try {
      signal.throwIfAborted();
      const result = await run();
      signal.throwIfAborted();
      if (closing) throw new Error("Worker is stopping");
      return result;
    } catch (error) { await stopResources(); throw error; }
  })();
  return initializing;
};
const shutdown = async () => {
  closing = true;
  await initializing?.catch(() => {});
  try { await stopResources(); } finally { setImmediate(() => process.exit(0)); }
};
const rpc = new WorkerRpc(messageTransport?.input ?? process.stdin, output, async (method, { value, signal }) => {
  if (method === "network.init") {
    return initialize(signal, async () => {
      if (value.config.transport === "stdio") throw new Error("Network worker only supports HTTP/SSE");
      const { createNetworkMcpClient } = await import("../mcp-network-client.ts");
      signal.throwIfAborted();
      if (closing) throw new Error("Worker is stopping");
      network = await createNetworkMcpClient(value.config);
      network.onNotification?.(notification => { void rpc.call("network.notification", notification).catch(() => {}); });
      return { backend: network.backend };
    });
  }
  if (method === "network.connect") { if (!network) throw new Error("Worker not initialized"); await network.connect(); return; }
  if (method === "network.ping") { if (!network?.ping) throw new Error("MCP ping unavailable"); return network.ping({ ...value?.options, signal }); }
  if (method === "network.listTools") { if (!network) throw new Error("Worker not initialized"); return await network.listTools({ ...value?.options, signal }); }
  if (method === "network.listResources") { if (!network?.listResources) throw new Error("MCP resources unavailable"); return network.listResources({ ...value.options, signal }); }
  if (method === "network.readResource") { if (!network?.readResource) throw new Error("MCP resources unavailable"); return network.readResource(value.params, { ...value.options, signal }); }
  if (method === "network.listen") { if (!network?.listen || subscriptions.size >= 32) throw new Error("MCP subscription unavailable"); subscriptions.set(value.id, await network.listen(value.uris)); return; }
  if (method === "network.unlisten") { await subscriptions.get(value.id)?.(); subscriptions.delete(value.id); return; }
  if (method === "network.callTool") {
    if (!network) throw new Error("Worker not initialized");
    return await network.callTool(value.params, { ...value.options, signal,
      onprogress: value.reportProgress ? item => { void rpc.call("network.progress", { id: value.id, progress: item }).catch(() => {}); } : undefined });
  }
  if (method === "extension.init") {
    return initialize(signal, async () => {
      const stages: Array<{ stage: string; durationMs: number }> = [{ stage: "worker-bootstrap", durationMs: workerBootstrapMs }];
      const timed = async <T>(stage: string, load: () => Promise<T>): Promise<T> => {
        const started = performance.now();
        try { return await load(); } finally { stages.push({ stage, durationMs: performance.now() - started }); }
      };
      // Both modules are host implementation, independent of the App entry.
      // Import them together after initialize() has reserved the principal;
      // sequential imports otherwise pay mapped-filesystem latency twice.
      const [{ createWorkerExtensionApi }, runtime] = await Promise.all([
        timed("host-api-import", async () => {
          if (messageTransport && parentPort) {
            const { trackExtensionChildProcesses } = await import("./extension-child-processes.ts");
            trackExtensionChildProcesses(parentPort);
          }
          return import("./extension-worker-api.ts");
        }),
        (value.localModule || value.managedModule) && !Array.isArray(value.piRuntimeEntries)
          ? timed("module-runtime-import", () => import("./extension-module-runtime.ts")) : undefined
      ]);
      signal.throwIfAborted();
      if (closing) throw new Error("Worker is stopping");
      let started = performance.now();
      plugin = createWorkerExtensionApi(rpc, value.moduleRuntime || value.piRuntimeEntries ? { ...value, requestBound: true } : value); pluginContext = value;
      stages.push({ stage: "host-api-create", durationMs: performance.now() - started });
      const registry = { get(options: { extensionId: string; cwd?: string; extensionKind?: string }) {
        const api = currentWorkerHostApi() ?? plugin!.api;
        if (options.extensionId !== api.extensionId || options.extensionKind && options.extensionKind !== api.extensionKind || options.cwd && resolve(options.cwd) !== resolve(api.cwd)) throw new Error("Extension host API is bound to its worker principal");
        return api;
      } };
      globalThis.__pinoryExtensionHostApi = registry;
      if (value.nativeSdkView) installNativeWorkerSdkView(value.pluginPath, value.nativeSdkView);
      if (Array.isArray(value.piRuntimeEntries)) {
        if (!value.piRuntimeEntries.length) throw new Error("Isolated Pi runtime needs an entry");
        piRuntime = createPiRuntimeWorker((callId, update) => {
          void rpc.call("pi.update", { callId, update }).catch(() => {});
        }, (callId, operation, args) => rpc.call('pi.context', { callId, operation, args }, { signal: currentSecurityContext()?.signal }));
        started = performance.now();
        const entries = await Promise.all(value.piRuntimeEntries.map((entry: string) => import(pathToFileURL(entry).href)));
        piFactories = entries.map((entry: { default?: unknown }) => {
          if (typeof entry.default !== "function") throw new Error("Isolated Pi runtime entry must export a default factory");
          return entry.default as (api: import("@earendil-works/pi-coding-agent").ExtensionAPI) => void | Promise<void>;
        });
        stages.push({ stage: "pi-runtime-import", durationMs: performance.now() - started });
        return { stages };
      }
      // This import is reached only after the Runner boundary has been established.
      if (value.localModule || value.managedModule) {
        const { createExtensionModuleRuntime } = runtime!;
        signal.throwIfAborted();
        if (closing) throw new Error("Worker is stopping");
        moduleRuntime = createExtensionModuleRuntime(rpc, value, plugin.api, (id, binding) => {
          if (!binding) return plugin!.api;
          const scoped = createWorkerExtensionApi(rpc, { ...binding, requestBound: true, localModule: true, scheduled: true });
          requestApis.set(id, scoped); return scoped.api;
        }, id => { requestApis.delete(id); });
        return { stages };
      }
      started = performance.now();
      moduleValue = await import(pathToFileURL(value.entryPath).href);
      stages.push({ stage: "service-module-import", durationMs: performance.now() - started });
      return { stages };
    });
  }
  if (method === "extension.prepare") { if (!moduleRuntime) throw new Error("Module worker not initialized"); await moduleRuntime.prepare(value.id, value.operation, signal); return; }
  if (method === "extension.request") { if (!moduleRuntime) throw new Error("Module worker not initialized"); return await moduleRuntime.request(value.id, value.input, signal); }
  if (method === "extension.response.pull") { if (!moduleRuntime) throw new Error("Module worker not initialized"); return await moduleRuntime.responseChunk(value.id); }
  if (method === "extension.cancel") { await moduleRuntime?.cancel(value.id); return; }
  if (method === "extension.release") { await moduleRuntime?.release(value.id, value.failed); return; }
  if (method === "extension.releaseIdleBackends") { await moduleRuntime?.releaseIdleBackends(); return; }
  if (method === "extension.service.start") { if (!moduleRuntime) throw new Error("Module worker not initialized"); return await moduleRuntime.startService(value); }
  if (method === "extension.service.stop") { await moduleRuntime?.stopService(value.id, value.reason); return; }
  if (method === "extension.socket.open") { if (!moduleRuntime) throw new Error("Module worker not initialized"); return await moduleRuntime.openSocket(value.id, value.headers, signal); }
  if (method === "extension.socket.read") { if (!moduleRuntime) throw new Error("Module worker not initialized"); return await moduleRuntime.socketRead(value.id); }
  if (method === "extension.socket.write") { if (!moduleRuntime) throw new Error("Module worker not initialized"); return await moduleRuntime.socketWrite(value.id, value.data); }
  if (method === "pi.execute" || method === 'pi.event' || method === 'pi.command') {
    if (!piRuntime || !plugin) throw new Error("Pi runtime worker not initialized");
    if (closing) throw new Error('Worker is stopping');
    return await withWorkerHostApi(plugin.api, () => withSecurityContext({ projectDir: pluginContext.projectDir,
      extensionCallId: value.callId, signal }, () => {
        const input = { ...value, cwd: pluginContext.projectDir };
        return method === 'pi.execute' ? piRuntime!.execute(input, signal)
          : method === 'pi.event' ? piRuntime!.event(input, signal) : piRuntime!.command(input, signal);
      }));
  }
  if (method === "extension.start" || method === "extension.stop") {
    if (method === "extension.stop") { closing = true; await initializing?.catch(() => {}); }
    else if (closing) throw new Error("Worker is stopping");
    if (moduleRuntime && method === "extension.stop") return stopResources();
    if (piRuntime) {
      if (method === "extension.stop") return stopResources();
      return await piRuntime.register(piFactories!);
    }
    if (!plugin || !moduleValue) throw new Error("Plugin worker not initialized");
    const name = method === "extension.start" ? pluginContext.startName : pluginContext.stopName;
    const fn = name ? moduleValue[name] : undefined;
    if (typeof fn !== "function" && method === "extension.start") throw new Error(`Extension export not found: ${name}`);
    const result = typeof fn === "function" ? await fn({ cwd: pluginContext.projectDir, projectDir: pluginContext.projectDir, extensionId: pluginContext.pluginId, extensionKind: pluginContext.extensionKind, serviceId: pluginContext.serviceId,
      reason: value?.reason, pinory: plugin.api }) : undefined;
    if (method === "extension.stop") await stopResources(); return result?.idle === true ? { idle: true } : undefined;
  }
  if (method === "shutdown") return shutdown();
  if(method==='files.upload.pull'){
    for(const scoped of requestApis.values())if(scoped.accepts(method,value))return await scoped.handle(method,value);
    if(plugin?.accepts(method,value))return await plugin.handle(method,value);
    throw new Error('Upload stream is no longer active');
  }
  if (requestApis.size && ["ai.text", "agent.update", "command.data", "mcp.notification", "mcp.progress", "activity.stop"].includes(method)) {
    for (const scoped of requestApis.values()) if (scoped.accepts(method, value)) await scoped.handle(method, value);
    return;
  }
  if (plugin) return await plugin.handle(method, value);
  throw new Error(`Worker method is unavailable: ${method}`);
});
rpc.onclose = () => { void shutdown().catch(() => {}); };
