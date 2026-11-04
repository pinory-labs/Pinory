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
import { assertAppMcpConfig } from "../shared/mcp-policy.ts";
import { modernMcpClient, modernMcpConnection } from "./mcp-modern-client.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { createExtensionAuthorizer } from "./extension-authorization.ts";
import { agentDir } from "./paths.ts";
import { extensionExecutionRequest, prepareExtensionCommand } from "./extension-environment.ts";
import { ExecutionTimeoutError, withExecutionDeadline } from "./user-wait.ts";
import { runProjectTask } from "./project-execution-gate.ts";

export type McpCallOptions = {
  timeout?: number;
  maxTotalTimeout?: number;
  signal?: AbortSignal;
  onprogress?: (progress: Progress) => void;
};

export type HostMcpConnection = {
  backend: "pi" | "sdk2" | "legacy-sse";
  readonly pid: number | undefined;
  /** Authorized environment readiness, separate from protocol connection time. */
  prepare?: () => Promise<void>;
  connect: () => Promise<void>;
  ping?: (options?: McpCallOptions) => Promise<unknown>;
  listTools: (options?: McpCallOptions) => Promise<Tool[]>;
  callTool: (params: { name: string; arguments?: Record<string, unknown>; _meta?: Record<string, unknown> }, options?: McpCallOptions) => Promise<CallToolResult>;
  close: () => Promise<void>;
  readResource?: (params: { uri: string }, options?: McpCallOptions) => Promise<import("@modelcontextprotocol/client").ReadResourceResult>;
  listResources?: (options?: McpCallOptions) => Promise<import("@modelcontextprotocol/client").ListResourcesResult>;
  listen?: (uris: string[]) => Promise<() => Promise<void>>;
  onNotification?: (listener: (notification: { method: string; params?: Record<string, unknown> }) => void) => () => void;
  /** Called when the transport closes. An error is supplied for unexpected closure. */
  onclose?: (error?: Error) => void;
  onerror?: (error: Error) => void;
  onstderr?: (chunk: string) => void;
};

const identity = { name: "pinory", version: "0.1.0" };

export type McpExecutionOptions = {
  agentDir?: string;
  extensionKind?: "app" | "plugin";
  extensionId?: string;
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
  const connection = await createRawMcpConnection(config, extraEnv, execution);
  const call = connection.callTool.bind(connection);
  connection.callTool = (params, options) => {
    const caller = currentSecurityContext();
    const projectDir = execution?.projectDir ?? caller?.projectDir;
    const signal = options?.signal ?? caller?.signal;
    const invoke = () => withExecutionDeadline(options?.maxTotalTimeout ?? options?.timeout ?? config.requestTimeoutMs ?? 60_000,
      signal, deadline => call(params, { ...options, signal: deadline, timeout: 2_147_483_647, maxTotalTimeout: 2_147_483_647 }));
    const dispatch = () => projectDir ? runProjectTask(projectDir, invoke, signal) : invoke();
    // The project gate creates its own request context. Bind a standalone
    // connection's trusted origin first, or that new context would erase it.
    // An explicit caller without a session must never inherit a stale origin.
    return !caller && projectDir && (execution?.sessionId || execution?.taskId)
      ? withSecurityContext({ projectDir, sessionId: execution.sessionId, taskId: execution.taskId, signal }, dispatch)
      : dispatch();
  };
  return connection;
}

async function createRawMcpConnection(config: UiMcpServerConfig, extraEnv?: Record<string, string>, execution?: McpExecutionOptions): Promise<HostMcpConnection> {
  if (execution?.extensionKind === "app") assertAppMcpConfig(config);
  if (config.entry || config.adapter) {
    assertAppMcpConfig(config);
    if (!execution?.extensionId || !execution.projectDir) throw new Error("Package MCP requires an owning extension and project");
    const { extensionMcpFetch } = await import("./extension-mcp-server.ts");
    const packageFetch = extensionMcpFetch(config, execution);
    const connection = await createNetworkMcpClient({ ...config, url: "http://pinory.extension/mcp" }, packageFetch);
    let preparing: Promise<void> | undefined;
    const prepare = () => preparing ??= packageFetch.prepare().catch(error => { preparing = undefined; throw error; });
    connection.prepare = prepare;
    const connect = connection.connect.bind(connection);
    connection.connect = async () => { try { await prepare(); await connect(); } finally { preparing = undefined; } };
    return connection;
  }
  if (config.transport === "stdio" && !config.command) throw new Error("stdio MCP server is missing command");
  if (config.transport !== "stdio" && !config.url) throw new Error("HTTP MCP server is missing url");
  if (config.protocolVersion && config.protocolVersion !== "2026-07-28" && !["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"].includes(config.protocolVersion)) {
    throw new Error(`Unsupported MCP protocol version: ${config.protocolVersion}`);
  }
  if (config.transport === "sse" && config.protocolVersion === "2026-07-28") throw new Error("MCP 2026-07-28 requires stdio or Streamable HTTP");
  const env = config.transport === "stdio" ? createMcpWorkerEnvironment(config.env, extraEnv) : undefined;
  const projectDir = execution?.projectDir ?? config.cwd ?? process.cwd();
  if (execution?.extensionId && !execution.authorize) execution = { ...execution,
    authorize: createExtensionAuthorizer({ cwd: projectDir, agentDir: execution.agentDir ?? agentDir,
      extensionId: execution.extensionId, extensionKind: execution.extensionKind ?? "plugin" }) };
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
        cwd: config.cwd ?? execution?.constraints?.cwd ?? (execution?.extensionId ? undefined : projectDir),
        roots: execution?.constraints?.roots ?? (execution?.extensionId ? undefined : [projectDir]),
        maxOutputBytes: execution?.constraints?.maxOutputBytes ?? 4 * 1024 * 1024
      }
    });
  let connectionAuthorization = execution?.authorization ?? networkAuthorization;
  const authorizeToolCall = async (name: string, options?: McpCallOptions): Promise<void> => {
    const context = currentSecurityContext();
    await (execution?.authorize ?? authorizeExecutionAsync)({
      projectDir,
      capability: "mcp-invoke",
      source: "mcp",
      operation: `tools/call:${name}`,
      resourceKind: "mcp",
      resource: config.command ?? config.url ?? "mcp-server",
      sessionId: context ? context.sessionId : execution?.sessionId,
      taskId: context ? context.taskId : execution?.taskId,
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
    // Read the managed process' close reason directly. The protocol client's
    // close callback has no exit metadata and can otherwise mask a Worker
    // failure as the generic "disconnected" error.
    transport.onClose(error => connection.onclose?.(error));
    client.onError((error) => connection.onerror?.(error));
    return connection;
  }

  if (config.protocolVersion === "2026-07-28") {
    const transport = createRunnerSdkStdioTransport(stdioOptions);
    const connection = modernMcpConnection(await modernMcpClient(config.connectionTimeoutMs), transport);
    const transportClose = transport.onclose;
    transport.onclose = error => { transportClose?.(error); connection.onclose?.(error); };
    const call = connection.callTool.bind(connection);
    connection.callTool = async (params, options) => { await authorizeToolCall(params.name, options); return call(params, options); };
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
      cwd: config.cwd ?? (execution?.extensionId ? undefined : projectDir),
      roots: execution?.extensionId ? undefined : [projectDir, ...(config.cwd ? [config.cwd] : [])],
      // Isolated adapters deny network unless explicitly allowed. Native mode
      // follows host permissions; do not claim a network boundary it lacks.
      maxOutputBytes: 4 * 1024 * 1024
    }),
    cwd: config.cwd ?? execution?.constraints?.cwd ?? (execution?.extensionId ? undefined : projectDir),
    allowedEnvironment: [...new Set([...(execution?.constraints?.allowedEnvironment ?? []), ...allowedEnvironment])]
  };
  let authorization = execution?.authorization ?? await (execution?.authorize ?? authorizeExecutionAsync)({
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
  let effectiveConstraints = authorization.result.snapshot.effectiveConstraints;
  if (process.platform === "win32" && (effectiveConstraints.runner ?? "restricted-local") === "restricted-local") {
    // Native Job Object compilation is runner startup work, not MCP protocol
    // handshake work, so prepare it before connectionTimeoutMs starts.
    await prepareWindowsJob();
  }
  const prepared = await prepareExtensionCommand({ projectDir, extensionId: execution?.extensionId, extensionKind: execution?.extensionKind,
    agentDir: execution?.agentDir, command: config.command!, args: config.args, cwd: config.cwd,
    env, environment: config.environment, authorization });
  const launch = extensionExecutionRequest(prepared);
  authorization = launch.authorization;
  effectiveConstraints = launch.constraints;
  return {
    broker: getSecurityRuntime(projectDir).broker,
    projectDir,
    command: launch.executable,
    args: launch.arguments,
    cwd: launch.cwd,
    env: launch.env,
    readOnlyMounts: launch.readOnlyMounts,
    writableMounts: launch.writableMounts,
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
  return error instanceof ExecutionTimeoutError || error instanceof Error && (error.name === "McpTimeoutError" || ("code" in error && (error.code === -32001 || error.code === "REQUEST_TIMEOUT")));
}

/** Shared connection deadline starts after execution-environment preparation. */
export async function connectMcpConnection(connection: HostMcpConnection, timeoutMs: number, message: string): Promise<void> {
  await connection.prepare?.();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([connection.connect(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

export function isMcpConnectionClosed(error: unknown): boolean {
  return error instanceof Error && (error.name === "McpConnectionClosedError" || ("code" in error && (error.code === -32000 || error.code === "CONNECTION_CLOSED")));
}
