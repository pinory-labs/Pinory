import type { CallToolResult, Progress, Tool } from "@modelcontextprotocol/sdk/types.js";
import { createMcpWorkerEnvironment } from "./mcp-worker-env.ts";
import type { UiMcpServerConfig } from "./types.ts";
import { authorizeExecutionAsync, type ExecutionRequest } from "./execution-policy.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { RunnerPiStdioTransport, createRunnerSdkStdioTransport, type RunnerStdioOptions } from "./security/stdio-transport.ts";
import { prepareWindowsJob } from "./security/windows-job.ts";
import { RunnerUnavailableError, type AuthorizedExecution } from "./security/runner.ts";
import type { ExecutionConstraints } from "./security/types.ts";
import { createNetworkMcpClient } from "./mcp-network-client.ts";
import { createRunnerNetworkMcpConnection } from "./mcp-network-worker.ts";

export type McpCallOptions = {
  timeout?: number;
  maxTotalTimeout?: number;
  signal?: AbortSignal;
  onprogress?: (progress: Progress) => void;
};

export type HostMcpConnection = {
  backend: "pi" | "sdk2" | "legacy-sse";
  readonly pid: number | undefined;
  connect: () => Promise<void>;
  listTools: (options?: McpCallOptions) => Promise<Tool[]>;
  callTool: (params: { name: string; arguments?: Record<string, unknown>; _meta?: Record<string, unknown> }, options?: McpCallOptions) => Promise<CallToolResult>;
  close: () => Promise<void>;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onstderr?: (chunk: string) => void;
};

const identity = { name: "pinory", version: "0.1.0" };

export type McpExecutionOptions = {
  projectDir?: string;
  sessionId?: string;
  taskId?: string;
  authorization?: AuthorizedExecution;
  constraints?: ExecutionConstraints;
  /** Bind every authorization, including later calls, to the owning extension. */
  authorize?: (request: ExecutionRequest) => Promise<AuthorizedExecution>;
};

/** Construction does not start a worker; the coordinator owns connect and shutdown. */
export async function createMcpConnection(config: UiMcpServerConfig, extraEnv?: Record<string, string>, execution?: McpExecutionOptions): Promise<HostMcpConnection> {
  if (config.transport === "stdio" && !config.command) throw new Error("stdio MCP server is missing command");
  if (config.transport !== "stdio" && !config.url) throw new Error("HTTP MCP server is missing url");
  if (config.protocolVersion && config.protocolVersion !== "2026-07-28" && !["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"].includes(config.protocolVersion)) {
    throw new Error(`Unsupported MCP protocol version: ${config.protocolVersion}`);
  }
  if (config.transport === "sse" && config.protocolVersion === "2026-07-28") throw new Error("MCP 2026-07-28 requires stdio or Streamable HTTP");
  const env = config.transport === "stdio" ? createMcpWorkerEnvironment(config.env, extraEnv) : undefined;
  const projectDir = execution?.projectDir ?? config.cwd ?? process.cwd();
  const networkAuthorization = config.transport === "stdio" || execution?.authorization
    ? execution?.authorization
    : await (execution?.authorize ?? authorizeExecutionAsync)({
      projectDir,
      capability: "mcp-start",
      source: "mcp",
      operation: `${config.transport}.start`,
      resourceKind: "network",
      resource: config.url,
      networkHost: config.url,
      sessionId: execution?.sessionId,
      taskId: execution?.taskId,
      constraints: {
        ...(execution?.constraints ?? {}),
        network: execution?.constraints?.network ?? "allow",
        cwd: projectDir,
        roots: execution?.constraints?.roots ?? [projectDir],
        timeoutMs: execution?.constraints?.timeoutMs ?? config.connectionTimeoutMs ?? 120_000,
        maxOutputBytes: execution?.constraints?.maxOutputBytes ?? 4 * 1024 * 1024
      }
    });
  let connectionAuthorization = execution?.authorization ?? networkAuthorization;
  const authorizeToolCall = async (name: string, options?: McpCallOptions): Promise<void> => {
    await (execution?.authorize ?? authorizeExecutionAsync)({
      projectDir,
      capability: "mcp-invoke",
      source: "mcp",
      operation: `tools/call:${name}`,
      resourceKind: "mcp",
      resource: config.command ?? config.url ?? "mcp-server",
      sessionId: execution?.sessionId,
      taskId: execution?.taskId,
      parentRequestId: connectionAuthorization?.request.principal.requestId,
      chain: connectionAuthorization?.request.principal.chain,
      constraints: connectionAuthorization?.result.snapshot.effectiveConstraints,
      signal: options?.signal,
    });
  };
  if (config.transport !== "stdio") {
    const constraints = networkAuthorization!.result.snapshot.effectiveConstraints;
    const backend = constraints.runner ?? "restricted-local";
    if (constraints.network === "deny" || constraints.network === "proxy") {
      throw new RunnerUnavailableError(backend, "MCP HTTP/SSE 需要获准的网络出口；禁网或未配置代理时拒绝连接");
    }
    if (backend !== "local" && backend !== "restricted-local") {
      return createRunnerNetworkMcpConnection(config, projectDir, networkAuthorization!, getSecurityRuntime(projectDir).broker, authorizeToolCall);
    }
    const connection = await createNetworkMcpClient(config);
    const call = connection.callTool.bind(connection);
    connection.callTool = async (params, options) => { await authorizeToolCall(params.name, options); return await call(params, options); };
    return connection;
  }
  const stdioOptions = await createRunnerStdioOptions(config, env, projectDir, execution);
  connectionAuthorization = stdioOptions.authorization;
  if (config.protocolVersion !== "2026-07-28") {
    const pi = await import("@earendil-works/pi-mcp");
    const client = new pi.McpClient({ ...identity, capabilities: {}, requestTimeoutMs: config.requestTimeoutMs,
      protocolVersion: config.protocolVersion as import("@earendil-works/pi-mcp").SupportedProtocolVersion | undefined });
    const transport = new RunnerPiStdioTransport(stdioOptions);
    const requestOptions = (options?: McpCallOptions) => ({ signal: options?.signal,
      timeoutMs: options?.maxTotalTimeout ?? options?.timeout, onProgress: options?.onprogress });
    const connection: HostMcpConnection = {
      backend: "pi",
      get pid() { return transport instanceof RunnerPiStdioTransport ? transport.pid : undefined; },
      async connect() { await client.connect(transport); },
      async listTools(options) { return await client.listTools(requestOptions(options)) as Tool[]; },
      async callTool(params, options) {
        await authorizeToolCall(params.name, options);
        const result = await client.request<CallToolResult>("tools/call", params, requestOptions(options));
        return requireCompleteResult(result);
      },
      async close() { try { await client.close(); } finally { await transport.close(); } }
    };
    if (stdioOptions) stdioOptions.onStderr = (chunk) => connection.onstderr?.(chunk);
    client.onClose(() => connection.onclose?.());
    client.onError((error) => connection.onerror?.(error));
    return connection;
  }

  if (config.protocolVersion === "2026-07-28") {
    const sdk = await import("@modelcontextprotocol/client");
    const definitions = new Map<string, import("@modelcontextprotocol/client").Tool>();
    const client = new sdk.Client(identity, { capabilities: {}, inputRequired: { autoFulfill: false },
      versionNegotiation: { mode: { pin: "2026-07-28" }, probe: { timeoutMs: config.connectionTimeoutMs ?? 15_000, maxRetries: 0 } } });
    const transport = createRunnerSdkStdioTransport(stdioOptions);
    const connection: HostMcpConnection = {
      backend: "sdk2",
      get pid() { return "pid" in transport ? transport.pid ?? undefined : undefined; },
      async connect() { await client.connect(transport); },
      async listTools(options) {
        const tools = (await client.listTools({}, options)).tools;
        definitions.clear();
        for (const tool of tools) definitions.set(tool.name, tool);
        return tools as Tool[];
      },
      async callTool(params, options) {
        await authorizeToolCall(params.name, options);
        // Explicit definitions disable SDK schema-refresh retries after a submitted call.
        const toolDefinition = definitions.get(params.name) ?? { name: params.name, inputSchema: { type: "object" as const } };
        return requireCompleteResult(await client.callTool(params, { ...options, toolDefinition }));
      },
      async close() { try { await client.close(); } finally { await transport.close(); } }
    };
    client.onclose = () => connection.onclose?.();
    client.onerror = (error) => connection.onerror?.(error);
    if ("stderr" in transport) transport.stderr?.on("data", (chunk: Buffer | string) => connection.onstderr?.(String(chunk)));
    return connection;
  }

  throw new Error("Unsupported MCP protocol configuration");
}


async function createRunnerStdioOptions(
  config: UiMcpServerConfig,
  env: Record<string, string> | undefined,
  projectDir: string,
  execution?: McpExecutionOptions
): Promise<RunnerStdioOptions> {
  const allowedEnvironment = Object.keys(env ?? {});
  const constraints: ExecutionConstraints = {
    ...(execution?.constraints ?? {
      cwd: config.cwd ?? projectDir,
      roots: [projectDir, ...(config.cwd ? [config.cwd] : [])],
      network: "deny" as const,
      timeoutMs: config.connectionTimeoutMs ?? 120_000,
      maxOutputBytes: 4 * 1024 * 1024
    }),
    allowedEnvironment: [...new Set([...(execution?.constraints?.allowedEnvironment ?? []), ...allowedEnvironment])]
  };
  const authorization = execution?.authorization ?? await (execution?.authorize ?? authorizeExecutionAsync)({
    projectDir,
    capability: "mcp-start",
    source: "mcp",
    operation: "stdio.start",
    resourceKind: "command",
    resource: config.command,
    command: config.command,
    sessionId: execution?.sessionId,
    taskId: execution?.taskId,
    constraints
  });
  const effectiveConstraints = authorization.result.snapshot.effectiveConstraints;
  if (process.platform === "win32" && (effectiveConstraints.runner ?? "restricted-local") === "restricted-local") {
    // Native Job Object compilation is runner startup work, not MCP protocol
    // handshake work, so prepare it before connectionTimeoutMs starts.
    await prepareWindowsJob();
  }
  return {
    broker: getSecurityRuntime(projectDir).broker,
    projectDir,
    command: config.command!,
    args: config.args,
    cwd: config.cwd ?? projectDir,
    env,
    authorization,
    constraints: effectiveConstraints,
    sessionId: execution?.sessionId,
    taskId: execution?.taskId,
    maxMessageBytes: Math.min(16 * 1024 * 1024, authorization.result.snapshot.effectiveConstraints.maxOutputBytes ?? 10 * 1024 * 1024)
  };
}

function requireCompleteResult(result: unknown): CallToolResult {
  if (!result || typeof result !== "object") throw new Error("MCP tool returned invalid result");
  const modern = result as CallToolResult & { resultType?: string };
  if (modern.resultType && modern.resultType !== "complete") {
    throw new Error(`MCP ${modern.resultType} requires explicit host support; the operation was not replayed`);
  }
  if (!Array.isArray(modern.content)) throw new Error("MCP tool returned invalid content");
  return modern;
}

export function isMcpTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "McpTimeoutError" || ("code" in error && (error.code === -32001 || error.code === "REQUEST_TIMEOUT")));
}

export function isMcpConnectionClosed(error: unknown): boolean {
  return error instanceof Error && (error.name === "McpConnectionClosedError" || ("code" in error && (error.code === -32000 || error.code === "CONNECTION_CLOSED")));
}
