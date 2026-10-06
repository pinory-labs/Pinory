import type { UiMcpServerConfig } from "./types.ts";
import type { HostMcpConnection, McpCallOptions } from "./mcp-client.ts";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

/** Protocol adapters only. Authorization belongs to the host; when isolated,
 * every fetch/EventSource created here runs in the Runner worker. */
export async function createNetworkMcpClient(config: UiMcpServerConfig): Promise<HostMcpConnection> {
  const identity = { name: "pinory", version: "0.1.0" };
  if (config.protocolVersion === "2026-07-28") {
    const sdk = await import("@modelcontextprotocol/client");
    const definitions = new Map<string, import("@modelcontextprotocol/client").Tool>();
    const client = new sdk.Client(identity, { capabilities: {}, inputRequired: { autoFulfill: false },
      versionNegotiation: { mode: { pin: "2026-07-28" }, probe: { timeoutMs: config.connectionTimeoutMs ?? 15_000, maxRetries: 0 } } });
    const transport = new sdk.StreamableHTTPClientTransport(new URL(config.url!), { requestInit: { headers: config.headers },
      reconnectionOptions: { maxRetries: 0, maxReconnectionDelay: 0, initialReconnectionDelay: 0, reconnectionDelayGrowFactor: 1 } });
    const connection: HostMcpConnection = {
      backend: "sdk2", pid: undefined,
      async connect() { await client.connect(transport); },
      async listTools(options) { const tools = (await client.listTools({}, options)).tools; definitions.clear(); for (const tool of tools) definitions.set(tool.name, tool); return tools as Tool[]; },
      async callTool(params, options) { return complete(await client.callTool(params, { ...options, toolDefinition: definitions.get(params.name) ?? { name: params.name, inputSchema: { type: "object" as const } } })); },
      async close() { try { await client.close(); } finally { await transport.close(); } }
    };
    client.onclose = () => connection.onclose?.(); client.onerror = error => connection.onerror?.(error);
    return connection;
  }
  if (config.transport !== "sse") {
    const pi = await import("@earendil-works/pi-mcp");
    const client = new pi.McpClient({ ...identity, capabilities: {}, requestTimeoutMs: config.requestTimeoutMs,
      protocolVersion: config.protocolVersion as import("@earendil-works/pi-mcp").SupportedProtocolVersion | undefined });
    const transport = new pi.StreamableHttpTransport({ url: config.url!, headers: config.headers, reconnect: { maxRetries: 0 } });
    const optionsFor = (options?: McpCallOptions) => ({ signal: options?.signal, timeoutMs: options?.maxTotalTimeout ?? options?.timeout, onProgress: options?.onprogress });
    const connection: HostMcpConnection = {
      backend: "pi", pid: undefined,
      async connect() { await client.connect(transport); },
      async listTools(options) { return await client.listTools(optionsFor(options)) as Tool[]; },
      async callTool(params, options) { return complete(await client.request("tools/call", params, optionsFor(options))); },
      async close() { try { await client.close(); } finally { await transport.close(); } }
    };
    client.onClose(() => connection.onclose?.()); client.onError(error => connection.onerror?.(error));
    return connection;
  }
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { SSEClientTransport } = await import("@modelcontextprotocol/sdk/client/sse.js");
  const transport = new SSEClientTransport(new URL(config.url!), {
    requestInit: { headers: config.headers }, eventSourceInit: { fetch: (input, init) => fetch(input, { ...init, headers: config.headers }) }
  });
  const client = new Client(identity, { capabilities: {} });
  const connection: HostMcpConnection = {
    backend: "legacy-sse", pid: undefined,
    connect: () => client.connect(transport),
    async listTools(options) {
      const tools: Tool[] = []; const seen = new Set<string>(); let cursor: string | undefined;
      do { const page = await client.listTools({ cursor }, options); tools.push(...page.tools); cursor = page.nextCursor;
        if (cursor && seen.has(cursor)) throw new Error("MCP tools/list repeated its cursor"); if (cursor) seen.add(cursor);
      } while (cursor); return tools;
    },
    async callTool(params, options) { return complete(await client.callTool(params, undefined, options)); },
    async close() { try { await client.close(); } finally { await transport.close(); } }
  };
  client.onclose = () => connection.onclose?.(); client.onerror = error => connection.onerror?.(error);
  return connection;
}

function complete(result: unknown): CallToolResult {
  const value = result as CallToolResult & { resultType?: string };
  if (!value || typeof value !== "object" || !Array.isArray(value.content)) throw new Error("MCP tool returned invalid content");
  if (value.resultType && value.resultType !== "complete") throw new Error(`MCP ${value.resultType} requires explicit host support; the operation was not replayed`);
  return value;
}
