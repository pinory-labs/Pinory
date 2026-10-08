import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { WorkerRpc } from "./worker-rpc.ts";
import { createNetworkMcpClient } from "../mcp-network-client.ts";
import { createWorkerExtensionApi } from "./extension-worker-api.ts";
import type { HostMcpConnection } from "../mcp-client.ts";

if (process.env.PINORY_RUNNER_MANAGED !== "1") throw new Error("Security worker must be launched by ExecutionRunner");
// Preserve a protocol-only writer before plugin console/stdout output is redirected.
const protocolWrite = process.stdout.write.bind(process.stdout);
const output = new Writable({ write(chunk, _encoding, done) { protocolWrite(chunk, done); } });
process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
let network: HostMcpConnection | undefined;
const subscriptions = new Map<string, () => Promise<void>>();
let plugin: ReturnType<typeof createWorkerExtensionApi> | undefined;
let moduleValue: Record<string, unknown> | undefined;
let pluginContext: any;
const rpc = new WorkerRpc(process.stdin, output, async (method, { value, signal }) => {
  if (method === "network.init") {
    if (network || plugin) throw new Error("Worker already initialized");
    if (value.config.transport === "stdio") throw new Error("Network worker only supports HTTP/SSE");
    network = await createNetworkMcpClient(value.config);
    network.onNotification?.(notification => { void rpc.call("network.notification", notification).catch(() => {}); });
    return { backend: network.backend };
  }
  if (method === "network.connect") { if (!network) throw new Error("Worker not initialized"); await network.connect(); return; }
  if (method === "network.listTools") { if (!network) throw new Error("Worker not initialized"); return await network.listTools({ ...value?.options, signal }); }
  if (method === "network.listResources") { if (!network?.listResources) throw new Error("MCP resources unavailable"); return network.listResources(); }
  if (method === "network.readResource") { if (!network?.readResource) throw new Error("MCP resources unavailable"); return network.readResource(value.params, { ...value.options, signal }); }
  if (method === "network.listen") { if (!network?.listen || subscriptions.size >= 32) throw new Error("MCP subscription unavailable"); subscriptions.set(value.id, await network.listen(value.uris)); return; }
  if (method === "network.unlisten") { await subscriptions.get(value.id)?.(); subscriptions.delete(value.id); return; }
  if (method === "network.callTool") {
    if (!network) throw new Error("Worker not initialized");
    return await network.callTool(value.params, { ...value.options, signal,
      onprogress: value.reportProgress ? item => { void rpc.call("network.progress", { id: value.id, progress: item }).catch(() => {}); } : undefined });
  }
  if (method === "extension.init") {
    if (network || plugin) throw new Error("Worker already initialized");
    plugin = createWorkerExtensionApi(rpc, value); pluginContext = value;
    const registry = { get(options: { extensionId: string; cwd?: string; extensionKind?: string }) {
      if (options.extensionId !== value.pluginId || options.extensionKind && options.extensionKind !== value.extensionKind || options.cwd && resolve(options.cwd) !== resolve(value.projectDir)) throw new Error("Extension host API is bound to its worker principal");
      return plugin!.api;
    } };
    globalThis.__pinoryExtensionHostApi = registry;
    // This import is reached only after the Runner boundary has been established.
    moduleValue = await import(pathToFileURL(value.entryPath).href); return;
  }
  if (method === "extension.start" || method === "extension.stop") {
    if (!plugin || !moduleValue) throw new Error("Plugin worker not initialized");
    const name = method === "extension.start" ? pluginContext.startName : pluginContext.stopName;
    const fn = name ? moduleValue[name] : undefined;
    if (typeof fn !== "function" && method === "extension.start") throw new Error(`Extension export not found: ${name}`);
    if (typeof fn === "function") await fn({ cwd: pluginContext.projectDir, projectDir: pluginContext.projectDir, extensionId: pluginContext.pluginId, extensionKind: pluginContext.extensionKind, serviceId: pluginContext.serviceId,
      reason: value?.reason, pinory: plugin.api });
    if (method === "extension.stop") await plugin.stop(); return;
  }
  if (method === "shutdown") { await Promise.allSettled([...subscriptions.values()].map(stop => stop())); subscriptions.clear(); await network?.close(); await plugin?.stop(); setImmediate(() => process.exit(0)); return; }
  if (plugin) return await plugin.handle(method, value);
  throw new Error(`Worker method is unavailable: ${method}`);
});
rpc.onclose = () => { void Promise.allSettled([network?.close(), plugin?.stop()]).finally(() => process.exit(0)); };
