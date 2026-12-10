import { randomUUID } from "node:crypto";
import type { UiMcpServerConfig } from "./types.ts";
import type { HostMcpConnection, McpCallOptions } from "./mcp-client.ts";
import type { AuthorizedExecution } from "./security/runner.ts";
import type { CapabilityBroker } from "./security/broker.ts";
import { RunnerWorker, planRunnerWorker } from "./security/worker-client.ts";

export function createRunnerNetworkMcpConnection(config: UiMcpServerConfig, projectDir: string, authorization: AuthorizedExecution,
  broker: CapabilityBroker, authorizeTool: (name: string, options?: McpCallOptions) => Promise<void>): HostMcpConnection {
  const plan = planRunnerWorker(projectDir, authorization);
  const progress = new Map<string, McpCallOptions["onprogress"]>();
  const notifications = new Set<Parameters<NonNullable<HostMcpConnection["onNotification"]>>[0]>();
  let worker: RunnerWorker | undefined;
  let connecting: Promise<void> | undefined;
  let closed = false;
  const connection: HostMcpConnection = {
    backend: config.protocolVersion === "2026-07-28" ? "sdk2" : config.transport === "sse" ? "legacy-sse" : "pi",
    get pid() { return closed ? undefined : worker?.pid; },
    async connect() {
      if (closed) throw new Error("MCP connection is closed");
      return await (connecting ??= (async () => {
        worker = await RunnerWorker.start(broker, authorization, plan, (method, { value }) => {
          if (method === "network.progress") progress.get(value.id)?.(value.progress);
          else if (method === "network.notification") { for (const listener of notifications) listener(value); }
          else throw new Error("Network worker cannot call host capabilities");
        });
        if (closed) { await worker.close(); throw new Error("MCP connection closed while starting"); }
        worker.onclose = error => { closed = true; connection.onclose?.(error); };
        worker.onstderr = chunk => connection.onstderr?.(chunk);
        await worker.rpc.call("network.init", { config }, { timeoutMs: config.connectionTimeoutMs ?? 15_000 });
        await worker.rpc.call("network.connect", undefined, { timeoutMs: config.connectionTimeoutMs ?? 15_000 });
      })().catch(async error => { await worker?.close(); closed = true; connection.onerror?.(error); throw error; }));
    },
    async ping(options) {
      if (!worker || closed) throw new Error("MCP network worker is not connected");
      return worker.rpc.call("network.ping", { options: wireOptions(options) }, { signal: options?.signal, timeoutMs: options?.timeout });
    },
    async listTools(options) {
      if (!worker || closed) throw new Error("MCP network worker is not connected");
      return await worker.rpc.call("network.listTools", { options: wireOptions(options) }, { signal: options?.signal, timeoutMs: options?.maxTotalTimeout ?? options?.timeout });
    },
    async callTool(params, options) {
      if (!worker || closed) throw new Error("MCP network worker is not connected");
      await authorizeTool(params.name, options);
      const id = randomUUID(); progress.set(id, options?.onprogress);
      const deadline = options?.maxTotalTimeout ?? options?.timeout;
      try { return await worker.rpc.call("network.callTool", { id, params, options: wireOptions(options), reportProgress: Boolean(options?.onprogress) }, { signal: options?.signal, timeoutMs: deadline === undefined ? undefined : deadline + 1000 }); }
      finally { progress.delete(id); }
    },
    async listResources(options) { if (!worker || closed) throw new Error("MCP network worker is not connected"); return worker.rpc.call("network.listResources", { options: wireOptions(options) }, { signal: options?.signal, timeoutMs: options?.maxTotalTimeout ?? options?.timeout }); },
    async readResource(params, options) { if (!worker || closed) throw new Error("MCP network worker is not connected"); return worker.rpc.call("network.readResource", { params, options: wireOptions(options) }, { signal: options?.signal }); },
    async listen(uris) {
      if (!worker || closed) throw new Error("MCP network worker is not connected");
      const id = randomUUID(); await worker.rpc.call("network.listen", { id, uris });
      return async () => { if (worker && !closed) await worker.rpc.call("network.unlisten", { id }); };
    },
    onNotification(listener) { notifications.add(listener); return () => { notifications.delete(listener); }; },
    async close() {
      closed = true;
      notifications.clear(); progress.clear();
      // Do not wait for a failed/slow initialization to obtain ownership of its worker.
      if (worker) { try { await worker.rpc.call("shutdown", undefined, { timeoutMs: 2000 }); } catch { /* termination below is authoritative */ } await worker.close(); }
    }
  };
  return connection;
}

function wireOptions(options?: McpCallOptions) { return options ? { timeout: options.timeout, maxTotalTimeout: options.maxTotalTimeout, toolDefinition: options.toolDefinition } : undefined; }
