import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { createMcpConnection, connectMcpConnection, type HostMcpConnection } from "./mcp-client.ts";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { agentDir, cacheDir, runtimeDir } from "./paths.ts";
import { writeJsonAtomic } from "./json-file.ts";
import { registerMcpRuntime, waitForMcpProcessExit } from "./mcp-runtime-registry.ts";
import { collectSensitiveValues, redactMcpText } from "./mcp-security.ts";
import type { McpRuntimePlan, McpServerPlan } from "./mcp-plan.ts";
import { pathKey } from "./path-utils.ts";
import { createMcpAuthorizer } from "./mcp-authorization.ts";
import { createMcpWorkerEnvironment } from "./mcp-worker-env.ts";
import type { JsonValue, UiMcpToolConfig } from "./types.ts";

type JsonObject = Record<string, unknown>;

type CachedMcpTools = {
  extensionKind?: "app" | "plugin";
  generatedAt: string;
  status: "fresh";
  projectPath: string;
  pluginId: string;
  pluginName: string;
  pluginPath: string;
  pluginVersion?: string;
  manifestFingerprint: string;
  serverName: string;
  configFingerprint: string;
  schemaFingerprint?: string;
  schemaHash: string;
  tools: UiMcpToolConfig[];
};

export type McpToolCacheRefreshResult = {
  extensionKind: "app" | "plugin";
  pluginId: string;
  serverName: string;
  success: boolean;
  skipped?: boolean;
  stale?: boolean;
  toolCount: number;
  cacheFile: string;
  error?: string;
};

const defaultConnectionTimeoutMs = 15_000;
const mcpToolCacheDir = join(cacheDir, "mcp-tools");
const toolRefreshes = new Map<string, Promise<McpToolCacheRefreshResult>>();

export function readCachedMcpTools(plan: McpServerPlan): UiMcpToolConfig[] | undefined {
  const cacheFile = mcpToolCacheFileForPlan(plan);
  if (existsSync(cacheFile)) {
    try {
      const parsed = JSON.parse(readFileSync(cacheFile, "utf8")) as unknown;
      const tools = readValidatedCachedTools(parsed);
      if (tools && isObject(parsed) && parsed.configFingerprint === mcpServerPlanFingerprint(plan)) return tools;
    } catch {
      // Fall through to a compatible schema produced for another project.
    }
  }
  return readCompatibleMcpTools(plan);
}

export async function refreshMcpToolCaches(plans: McpServerPlan[], options?: { force?: boolean }): Promise<McpToolCacheRefreshResult[]> {
  const results: McpToolCacheRefreshResult[] = [];
  for (const plan of plans) {
    if (!options?.force && shouldSkipMcpToolRefresh(plan)) {
      results.push({
        extensionKind: plan.extensionKind ?? "plugin",
        pluginId: plan.pluginId,
        serverName: plan.serverName,
        success: true,
        skipped: true,
        toolCount: plan.config.tools?.length ?? readCachedMcpTools(plan)?.length ?? 0,
        cacheFile: mcpToolCacheFileForPlan(plan)
      });
      continue;
    }
    results.push(await refreshMcpToolCache(plan));
  }
  return results;
}

export async function prepareMcpToolMetadata(plans: McpServerPlan[]): Promise<Pick<McpRuntimePlan, "servers" | "diagnostics">> {
  const resolved = plans.map(plan => ({ plan, tools: plan.config.tools ?? readCachedMcpTools(plan) }));
  const pending = resolved.filter(entry => entry.tools === undefined).map(entry => entry.plan);
  // These plans already had their cache miss checked above. Force the refresh
  // to avoid rescanning the full compatibility cache directory per plan.
  const results = await refreshMcpToolCaches(pending, { force: true });
  const key = (value: { extensionKind?: "app" | "plugin"; pluginId: string; serverName: string }) =>
    JSON.stringify([value.extensionKind ?? "plugin", value.pluginId, value.serverName]);
  const failures = new Map(results.filter(result => !result.success).map(result => [key(result), result]));
  const refreshed = new Set(results.filter(result => result.success).map(key));
  const servers: McpRuntimePlan["servers"] = [];
  const diagnostics: McpRuntimePlan["diagnostics"] = [];
  for (const entry of resolved) {
    const { plan } = entry;
    const failure = failures.get(key(plan));
    const tools = entry.tools ?? (refreshed.has(key(plan)) ? readCachedMcpTools(plan) : undefined);
    if (failure || tools === undefined) {
      diagnostics.push({
        extensionKind: plan.extensionKind ?? "plugin", pluginId: plan.pluginId, serverName: plan.serverName,
        error: failure?.error ?? "MCP tools/list did not provide tool metadata"
      });
    } else {
      servers.push({ ...plan, config: { ...plan.config, tools } });
    }
  }
  return { servers, diagnostics };
}

function shouldSkipMcpToolRefresh(plan: McpServerPlan): boolean {
  return plan.config.tools !== undefined || readCachedMcpTools(plan) !== undefined;
}

function refreshMcpToolCache(plan: McpServerPlan): Promise<McpToolCacheRefreshResult> {
  const key = mcpServerPlanFingerprint(plan);
  const existing = toolRefreshes.get(key);
  if (existing) return existing;
  const refreshing = performMcpToolCacheRefresh(plan).finally(() => {
    if (toolRefreshes.get(key) === refreshing) toolRefreshes.delete(key);
  });
  toolRefreshes.set(key, refreshing);
  return refreshing;
}

async function performMcpToolCacheRefresh(plan: McpServerPlan): Promise<McpToolCacheRefreshResult> {
  const cacheFile = mcpToolCacheFileForPlan(plan);
  let connection: HostMcpConnection | undefined;
  let runtime: ReturnType<typeof registerMcpRuntime> | undefined;
  let closePromise: Promise<void> | undefined;
  const close = () => {
    closePromise ??= (async () => {
      const pid = connection?.pid;
      await connection?.close();
      if (pid && !(await waitForMcpProcessExit(pid))) {
        throw new Error(`MCP worker did not exit after shutdown: PID ${pid}`);
      }
    })();
    return closePromise;
  };
  let result: McpToolCacheRefreshResult;
  try {
    const workerEnv = createMcpWorkerEnvironment(plan.config.env, {
      PINORY_AGENT_DIR: plan.agentDir ?? agentDir,
      PINORY_PROJECT_DIR: plan.projectPath,
      PINORY_RUNTIME_DIR: runtimeDir
    });
    const executionConstraints = {
      cwd: plan.config.cwd ?? (plan.extensionKind ? undefined : plan.projectPath),
      network: plan.config.transport === "stdio" ? undefined : "allow" as const,
      maxOutputBytes: 4 * 1024 * 1024,
      allowedEnvironment: Object.keys(workerEnv)
    };
    const authorize = createMcpAuthorizer(plan, plan.projectPath);
    const authorization = await authorize({
      projectDir: plan.projectPath,
      capability: "mcp-start",
      source: "mcp",
      operation: "metadata-refresh",
      networkHost: plan.config.url,
      resourceKind: plan.config.transport === "stdio" ? "command" : "network",
      resource: plan.config.transport === "stdio" ? plan.config.command : plan.config.url,
      command: plan.config.transport === "stdio" ? plan.config.command : undefined,
      constraints: executionConstraints
    });
    connection = await createMcpConnection(plan.config, workerEnv, { agentDir: plan.agentDir, extensionKind: plan.extensionKind, extensionId: plan.pluginId, projectDir: plan.projectPath, authorization, constraints: executionConstraints, authorize });
    const configSensitiveValues = [
      ...collectSensitiveValues(plan.config.env, undefined),
      ...collectSensitiveValues(plan.config.headers, undefined)
    ];
    runtime = registerMcpRuntime({
      id: `mcp-cache-refresh:${randomUUID()}`,
      ownerId: `mcp-cache-refresh:${pathKey(plan.projectPath)}`,
      cwd: plan.projectPath,
      pluginId: plan.pluginId,
      pluginPath: plan.pluginPath,
      extensionKind: plan.extensionKind,
      serverName: plan.serverName,
      transport: plan.config.transport,
      executable: plan.config.transport === "stdio" ? plan.config.command : undefined,
      sensitiveValues: configSensitiveValues,
      stop: close
    });
    connection.onstderr = (chunk) => runtime?.appendStderr(chunk);
    const timeout = plan.config.connectionTimeoutMs ?? defaultConnectionTimeoutMs;
    await connectMcpConnection(connection, timeout, `MCP server connection timed out: ${plan.serverName}`);
    runtime.update({ status: "running", pid: connection.pid });
    const listed = await connection.listTools({ timeout });
    const tools = listed.map(toUiMcpToolConfig);
    writeMcpToolCache(plan, tools);
    result = {
      extensionKind: plan.extensionKind ?? "plugin",
      pluginId: plan.pluginId,
      serverName: plan.serverName,
      success: true,
      toolCount: tools.length,
      cacheFile
    };
  } catch (error) {
    const failedPid = connection?.pid;
    if (failedPid) runtime?.update({ pid: failedPid });
    await runtime?.unregister("crashed", formatError(error));
    const staleTools = readCachedMcpTools(plan) ?? readLatestStaleMcpTools(plan);
    result = mcpRefreshFailure(plan, cacheFile, error, staleTools);
  }
  try {
    await close();
    await runtime?.unregister("stopped");
  } catch (closeError) {
    await runtime?.unregister("crashed", formatError(closeError));
    const staleTools = readCachedMcpTools(plan) ?? readLatestStaleMcpTools(plan);
    const detail = result.success
      ? formatError(closeError)
      : `${result.error ?? "MCP refresh failed"}; shutdown failed: ${formatError(closeError)}`;
    result = mcpRefreshFailure(plan, cacheFile, detail, staleTools);
  }
  return result;
}

function mcpRefreshFailure(
  plan: McpServerPlan,
  cacheFile: string,
  error: unknown,
  staleTools: UiMcpToolConfig[] | undefined
): McpToolCacheRefreshResult {
  return {
    extensionKind: plan.extensionKind ?? "plugin",
    pluginId: plan.pluginId,
    serverName: plan.serverName,
    success: false,
    stale: staleTools !== undefined,
    toolCount: staleTools?.length ?? 0,
    cacheFile,
    error: redactMcpText(formatError(error), [
      ...collectSensitiveValues(plan.config.env, undefined),
      ...collectSensitiveValues(plan.config.headers, undefined)
    ])
  };
}

function writeMcpToolCache(plan: McpServerPlan, tools: UiMcpToolConfig[]): void {
  const cache: CachedMcpTools = {
    extensionKind: plan.extensionKind,
    generatedAt: new Date().toISOString(),
    status: "fresh",
    projectPath: plan.projectPath,
    pluginId: plan.pluginId,
    pluginName: plan.pluginName,
    pluginPath: plan.pluginPath,
    pluginVersion: plan.pluginVersion,
    manifestFingerprint: plan.manifestFingerprint,
    serverName: plan.serverName,
    configFingerprint: mcpServerPlanFingerprint(plan),
    schemaFingerprint: mcpServerSchemaFingerprint(plan),
    schemaHash: hashJson(tools),
    tools
  };
  const cacheFile = mcpToolCacheFileForPlan(plan);
  mkdirSync(dirname(cacheFile), { recursive: true });
  writeJsonAtomic(cacheFile, cache);
  removeSupersededMcpToolCaches(plan, cacheFile);
}

function toUiMcpToolConfig(tool: Tool): UiMcpToolConfig {
  return {
    name: tool.name,
    title: typeof tool.title === "string" ? tool.title : undefined,
    description: typeof tool.description === "string" ? tool.description : undefined,
    inputSchema: toJsonValue(tool.inputSchema) ?? { type: "object", properties: {} },
    _meta: tool._meta, outputSchema: tool.outputSchema, annotations: tool.annotations
  };
}

function mcpToolCacheFileForPlan(plan: McpServerPlan): string {
  return join(mcpToolCacheDir, `${mcpServerPlanFingerprint(plan).slice(0, 16)}.json`);
}

export function mcpServerPlanFingerprint(plan: McpServerPlan): string {
  return hashJson({
    projectPath: pathKey(plan.projectPath),
    schemaFingerprint: mcpServerSchemaFingerprint(plan)
  });
}

export function mcpServerSchemaFingerprint(plan: McpServerPlan): string {
  const hashInput = JSON.stringify({
    agentDir: plan.agentDir,
    extensionKind: plan.extensionKind,
    pluginId: plan.pluginId,
    pluginPath: pathKey(plan.pluginPath),
    pluginVersion: plan.pluginVersion,
    manifestFingerprint: plan.manifestFingerprint,
    serverName: plan.serverName,
    transport: plan.config.transport,
    protocolVersion: plan.config.protocolVersion,
    entry: plan.config.entry,
    handler: plan.config.handler,
    adapter: plan.config.adapter,
    authenticationScope: plan.config.transport !== "stdio" || plan.secrets?.permissions.length ? pathKey(plan.projectPath) : undefined,
    command: plan.config.command,
    args: plan.config.args,
    cwd: plan.config.cwd ? pathKey(plan.config.cwd) : undefined,
    url: plan.config.url,
    headers: plan.config.headers,
    env: plan.config.env,
    connectionTimeoutMs: plan.config.connectionTimeoutMs,
    requestTimeoutMs: plan.config.requestTimeoutMs,
    toolTimeouts: plan.config.toolTimeouts,
    idleTimeoutMs: plan.config.idleTimeoutMs,
    restartMaxAttempts: plan.config.restartMaxAttempts,
    restartBackoffMs: plan.config.restartBackoffMs,
    tools: plan.config.tools
  });
  return createHash("sha256").update(hashInput).digest("hex");
}

function readCompatibleMcpTools(plan: McpServerPlan): UiMcpToolConfig[] | undefined {
  if (!existsSync(mcpToolCacheDir)) return undefined;
  const schemaFingerprint = mcpServerSchemaFingerprint(plan);
  let latest: { generatedAt: string; tools: UiMcpToolConfig[] } | undefined;
  for (const name of readdirSync(mcpToolCacheDir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(readFileSync(join(mcpToolCacheDir, name), "utf8")) as unknown;
      if (!isObject(parsed)) continue;
      if (parsed.pluginId !== plan.pluginId || parsed.serverName !== plan.serverName) continue;
      if (parsed.extensionKind !== plan.extensionKind) continue;
      if (typeof parsed.pluginPath !== "string" || pathKey(parsed.pluginPath) !== pathKey(plan.pluginPath)) continue;
      if (parsed.pluginVersion !== plan.pluginVersion || parsed.manifestFingerprint !== plan.manifestFingerprint) continue;
      if (parsed.schemaFingerprint !== schemaFingerprint) continue;
      const tools = readValidatedCachedTools(parsed);
      if (!tools) continue;
      const generatedAt = typeof parsed.generatedAt === "string" ? parsed.generatedAt : "";
      if (!latest || generatedAt > latest.generatedAt) latest = { generatedAt, tools };
    } catch {
      continue;
    }
  }
  return latest?.tools;
}

function readValidatedCachedTools(value: unknown): UiMcpToolConfig[] | undefined {
  if (!isObject(value) || value.status !== "fresh" || !Array.isArray(value.tools)) return undefined;
  if (value.schemaHash !== hashJson(value.tools)) return undefined;
  const tools = value.tools.filter(isMcpToolConfig);
  return tools.length === value.tools.length ? tools : undefined;
}

export function invalidateMcpToolCaches(filter: { projectPath?: string; pluginId?: string; pluginPath?: string; extensionKind?: "app" | "plugin" }): string[] {
  if (!existsSync(mcpToolCacheDir)) return [];
  const removed: string[] = [];
  for (const name of readdirSync(mcpToolCacheDir)) {
    if (!name.endsWith(".json")) continue;
    const filePath = join(mcpToolCacheDir, name);
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      if (!isObject(parsed)) continue;
      if (filter.projectPath && (typeof parsed.projectPath !== "string" || pathKey(parsed.projectPath) !== pathKey(filter.projectPath))) continue;
      if (filter.pluginId && parsed.pluginId !== filter.pluginId) continue;
      if (filter.extensionKind && parsed.extensionKind !== filter.extensionKind) continue;
      if (filter.pluginPath && (typeof parsed.pluginPath !== "string" || pathKey(parsed.pluginPath) !== pathKey(filter.pluginPath))) continue;
      rmSync(filePath, { force: true });
      removed.push(filePath);
    } catch {
      continue;
    }
  }
  return removed;
}

function readLatestStaleMcpTools(plan: McpServerPlan): UiMcpToolConfig[] | undefined {
  if (!existsSync(mcpToolCacheDir)) return undefined;
  let latest: { generatedAt: string; tools: UiMcpToolConfig[] } | undefined;
  for (const name of readdirSync(mcpToolCacheDir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(readFileSync(join(mcpToolCacheDir, name), "utf8")) as unknown;
      if (!isObject(parsed) || parsed.status !== "fresh" || !Array.isArray(parsed.tools)) continue;
      if (typeof parsed.projectPath !== "string" || pathKey(parsed.projectPath) !== pathKey(plan.projectPath)) continue;
      if (parsed.pluginId !== plan.pluginId || parsed.serverName !== plan.serverName) continue;
      if (parsed.extensionKind !== plan.extensionKind) continue;
      if (typeof parsed.pluginPath !== "string" || pathKey(parsed.pluginPath) !== pathKey(plan.pluginPath)) continue;
      if (parsed.schemaHash !== hashJson(parsed.tools)) continue;
      const tools = parsed.tools.filter(isMcpToolConfig);
      if (tools.length !== parsed.tools.length) continue;
      const generatedAt = typeof parsed.generatedAt === "string" ? parsed.generatedAt : "";
      if (!latest || generatedAt > latest.generatedAt) latest = { generatedAt, tools };
    } catch {
      continue;
    }
  }
  return latest?.tools;
}

function removeSupersededMcpToolCaches(plan: McpServerPlan, currentFile: string): void {
  if (!existsSync(mcpToolCacheDir)) return;
  for (const name of readdirSync(mcpToolCacheDir)) {
    const filePath = join(mcpToolCacheDir, name);
    if (!name.endsWith(".json") || filePath === currentFile) continue;
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      if (!isObject(parsed) || parsed.pluginId !== plan.pluginId || parsed.serverName !== plan.serverName) continue;
      if (parsed.extensionKind !== plan.extensionKind) continue;
      if (typeof parsed.projectPath !== "string" || pathKey(parsed.projectPath) !== pathKey(plan.projectPath)) continue;
      if (typeof parsed.pluginPath !== "string" || pathKey(parsed.pluginPath) !== pathKey(plan.pluginPath)) continue;
      rmSync(filePath, { force: true });
    } catch {
      continue;
    }
  }
}

function hashJson(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}



function isMcpToolConfig(value: unknown): value is UiMcpToolConfig {
  return isObject(value) && typeof value.name === "string" && isJsonValue(value.inputSchema);
}

function toJsonValue(value: unknown): JsonValue | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") return value;
  if (Array.isArray(value)) {
    const items = value
      .map((item) => toJsonValue(item))
      .filter((item): item is JsonValue => item !== undefined);
    return items;
  }
  if (!isObject(value)) return undefined;
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    const jsonValue = toJsonValue(item);
    if (jsonValue !== undefined) result[key] = jsonValue;
  }
  return result;
}

function isJsonValue(value: unknown): value is JsonValue {
  return toJsonValue(value) !== undefined;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
