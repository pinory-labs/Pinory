import type { UiMcpServerConfig } from "./types.ts";
import type { HostMcpConnection } from "./mcp-client.ts";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { mcpClientIdentity, piMcpConnection, requireCompleteMcpResult } from "./mcp-connection.ts";

/** Protocol adapters only. Authorization belongs to the host; when isolated,
 * every fetch/EventSource created here runs in the Runner worker. */
export async function createNetworkMcpClient(config: UiMcpServerConfig, customFetch?: typeof fetch): Promise<HostMcpConnection> {
  if (config.protocolVersion === "2026-07-28") {
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
    const { modernMcpClient, modernMcpConnection } = await import("./mcp-modern-client.ts");
    const transport = new StreamableHTTPClientTransport(new URL(config.url!), { fetch: customFetch, requestInit: { headers: config.headers },
      reconnectionOptions: { maxRetries: 0, maxReconnectionDelay: 0, initialReconnectionDelay: 0, reconnectionDelayGrowFactor: 1 } });
    return modernMcpConnection(await modernMcpClient(config.connectionTimeoutMs), transport);
  }

  if (config.transport !== "sse") {
    const { StreamableHttpTransport } = await import("@earendil-works/pi-mcp");
    return piMcpConnection(new StreamableHttpTransport({ url: config.url!, headers: config.headers, fetch: customFetch,
      reconnect: { maxRetries: 0 } }), config);
  }
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { SSEClientTransport } = await import("@modelcontextprotocol/sdk/client/sse.js");
  const transport = new SSEClientTransport(new URL(config.url!), {
    requestInit: { headers: config.headers }, eventSourceInit: { fetch: (input, init) => fetch(input, { ...init, headers: config.headers }) }
  });
  const client = new Client(mcpClientIdentity, { capabilities: {} });
  const connection: HostMcpConnection = {
    backend: "legacy-sse", pid: undefined,
    connect: () => client.connect(transport),
    async listTools(options) {
      const tools: Tool[] = []; const seen = new Set<string>(); let cursor: string | undefined;
      do { const page = await client.listTools({ cursor }, options); tools.push(...page.tools); cursor = page.nextCursor;
        if (cursor && seen.has(cursor)) throw new Error("MCP tools/list repeated its cursor"); if (cursor) seen.add(cursor);
      } while (cursor); return tools;
    },
    async callTool(params, options) { return requireCompleteMcpResult(await client.callTool(params, undefined, options)); },
    async close() { try { await client.close(); } finally { await transport.close(); } }
  };
  client.onclose = () => connection.onclose?.(); client.onerror = error => connection.onerror?.(error);
  return connection;
}
