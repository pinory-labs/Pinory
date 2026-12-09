import type { McpTransport, SupportedProtocolVersion } from "@earendil-works/pi-mcp";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { HostMcpConnection, McpCallOptions } from "./mcp-client.ts";

export const mcpClientIdentity = { name: "pinory", version: "0.1.0" };

/** Shares wire behavior without granting access to a different execution environment. */
export async function piMcpConnection(
  transport: McpTransport & { readonly pid?: number },
  config: { protocolVersion?: string; requestTimeoutMs?: number },
): Promise<HostMcpConnection> {
  const { McpClient } = await import("@earendil-works/pi-mcp");
  const client = new McpClient({ ...mcpClientIdentity, capabilities: {}, requestTimeoutMs: config.requestTimeoutMs,
    protocolVersion: config.protocolVersion as SupportedProtocolVersion | undefined });
  const optionsFor = (options?: McpCallOptions) => ({
    signal: options?.signal, timeoutMs: options?.maxTotalTimeout ?? options?.timeout, onProgress: options?.onprogress,
  });
  const connection: HostMcpConnection = {
    backend: "pi", get pid() { return transport.pid; },
    async connect() { await client.connect(transport); },
    async listTools(options) { return await client.listTools(optionsFor(options)) as Tool[]; },
    async callTool(params, options) { return requireCompleteMcpResult(await client.request("tools/call", params, optionsFor(options))); },
    async close() { try { await client.close(); } finally { await transport.close(); } },
  };
  // Use the managed transport's close reason; the client's event can omit it.
  transport.onClose((error?: Error) => connection.onclose?.(error));
  client.onError(error => connection.onerror?.(error));
  return connection;
}

export function requireCompleteMcpResult(result: unknown): CallToolResult {
  if (!result || typeof result !== "object") throw new Error("MCP tool returned invalid result");
  const value = result as CallToolResult & { resultType?: string };
  if (value.resultType && value.resultType !== "complete")
    throw new Error(`MCP ${value.resultType} requires explicit host support; the operation was not replayed`);
  if (!Array.isArray(value.content)) throw new Error("MCP tool returned invalid content");
  return value;
}

/** Environment preparation is separate from the protocol handshake deadline. */
export async function connectMcpConnection(connection: HostMcpConnection, timeoutMs: number, message: string): Promise<void> {
  await connection.prepare?.();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([connection.connect(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}
