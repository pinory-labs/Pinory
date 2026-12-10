import type { Client, Transport } from "@modelcontextprotocol/client";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { HostMcpConnection } from "./mcp-client.ts";
import { appMcpProtocolVersion } from "../shared/mcp-policy.ts";

export async function modernMcpClient(timeoutMs = 15_000): Promise<Client> {
  const { Client } = await import("@modelcontextprotocol/client");
  return new Client({ name: "pinory", version: "0.1.0" }, { capabilities: {}, inputRequired: { autoFulfill: false },
    versionNegotiation: { mode: { pin: appMcpProtocolVersion }, probe: { timeoutMs, maxRetries: 0 } } });
}

/** Shared standard SDK adapter. Transport and execution policy are supplied separately. */
export function modernMcpConnection(client: Client, transport: Transport): HostMcpConnection {
  const definitions = new Map<string, import("@modelcontextprotocol/client").Tool>();
  let indexed = false;
  const listeners = new Set<(notification: { method: string; params?: Record<string, unknown> }) => void>();
  const subscriptions = new Set<() => Promise<void>>();
  let closing: Promise<void> | undefined;
  for (const method of ["notifications/resources/updated", "notifications/resources/list_changed", "notifications/tools/list_changed"] as const) {
    client.setNotificationHandler(method, notification => {
      if (method === "notifications/tools/list_changed") { definitions.clear(); indexed = false; }
      for (const listener of listeners) listener(notification as { method: string; params?: Record<string, unknown> });
    });
  }
  const connection: HostMcpConnection = {
    backend: "sdk2", get pid() { return "pid" in transport ? (transport as { pid?: number }).pid : undefined; },
    async connect() { await client.connect(transport); },
    // The modern wire protocol replaces legacy ping with server discovery.
    async ping(options) { return client.discover(options); },
    async listTools(options) {
      const capabilities = client.getServerCapabilities();
      if (capabilities && !capabilities.tools) { definitions.clear(); return []; }
      const tools = (await client.listTools({}, options)).tools;
      definitions.clear(); for (const tool of tools) definitions.set(tool.name, tool);
      indexed = true;
      return tools as Tool[];
    },
    async callTool(params, options) {
      // A warm host catalog does not populate a new protocol client's header bindings.
      // Pass the authorized definition when available; never send a speculative call to obtain it.
      if (!options?.toolDefinition && !indexed) await connection.listTools(options);
      const definition = definitions.get(params.name) ?? options?.toolDefinition;
      if (definition && definition.name !== params.name) throw new Error("MCP tool definition does not match the requested name");
      const result = await client.callTool(params, { ...options, toolDefinition: definition ?? { name: params.name, inputSchema: { type: "object" } } });
      if (result.resultType && result.resultType !== "complete") throw new Error(`MCP ${result.resultType} requires explicit host support; the operation was not replayed`);
      if (!Array.isArray(result.content)) throw new Error("MCP tool returned invalid content");
      return result as CallToolResult;
    },
    async readResource(params, options) { return await client.readResource(params, options); },
    async listResources(options) {
      const capabilities = client.getServerCapabilities();
      return capabilities && !capabilities.resources ? { resources: [] } : await client.listResources({}, options);
    },
    async listen(uris) {
      if (closing) return async () => {};
      const capabilities = client.getServerCapabilities();
      if (capabilities && !capabilities.resources?.subscribe) return async () => {};
      const controller = new AbortController();
      let subscription: Awaited<ReturnType<Client["listen"]>> | undefined, retry: ReturnType<typeof setTimeout> | undefined, delay = 1000;
      const stop = async () => { controller.abort(); clearTimeout(retry); subscriptions.delete(stop); await subscription?.close(); };
      const open = async () => {
        if (controller.signal.aborted) return;
        try {
          const opened = await client.listen({ resourceSubscriptions: uris }, { signal: controller.signal, timeout: 10_000 });
          // A transport may finish opening after cancellation. Never publish or
          // retry that subscription; it belongs to the retired connection.
          if (controller.signal.aborted || closing) { await opened.close(); return; }
          subscription = opened;
          delay = 1000;
          void subscription.closed.then(cause => { if (cause === "remote") schedule(); });
        } catch { schedule(); }
      };
      const schedule = () => { if (!controller.signal.aborted) { retry = setTimeout(() => { void open(); }, delay); retry.unref(); delay = Math.min(30_000, delay * 2); } };
      subscriptions.add(stop);
      await open();
      return stop;
    },
    onNotification(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    close() {
      return closing ??= Promise.resolve().then(async () => {
        listeners.clear(); definitions.clear();
        // Abort in-flight HTTP requests before graceful subscription teardown.
        // An unsubscribe must not wait for a Worker being retired by this close.
        try { await transport.close(); }
        finally {
          await Promise.allSettled([...subscriptions].map(stop => stop()));
          await client.close();
        }
      });
    },
  };
  // The SDK's close hook carries no error argument. Transport adapters that
  // know an exit reason report it separately; keep this callback compatible
  // with the SDK contract and let the host read the recorded Worker failure.
  client.onclose = () => connection.onclose?.(); client.onerror = error => connection.onerror?.(error);
  return connection;
}
