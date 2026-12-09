import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { createMcpConnection, connectMcpConnection, type HostMcpConnection } from "./mcp-client.ts";
import { agentDir, cacheDir, runtimeDir } from "./paths.ts";
import { writeJsonAtomic } from "./json-file.ts";
import { registerMcpRuntime, waitForMcpProcessExit } from "./mcp-runtime-registry.ts";
import { collectSensitiveValues, redactMcpText } from "./mcp-security.ts";
import type { McpServerPlan } from "./mcp-plan.ts";
import { listMcpToolMetadata } from "./mcp-tool-definition.ts";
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
  return readCachedMcpToolLists([plan]).get(plan);
}

/** Prefer exact project caches; inspect the fallback directory at most once per catalog. */
export function readCachedMcpToolLists(plans: readonly McpServerPlan[]) {
  const result = new Map<McpServerPlan, UiMcpToolConfig[]>();
  const missing = new Map<string, McpServerPlan[]>();
  for (const plan of plans) {
    const schemaFingerprint = mcpServerSchemaFingerprint(plan);
    const configFingerprint = projectMcpFingerprint(plan.projectPath, schemaFingerprint);
    try {
      const parsed: unknown = JSON.parse(readFileSync(mcpToolCacheFile(configFingerprint), "utf8"));
      if (isObject(parsed) && parsed.configFingerprint === configFingerprint) {
        const tools = readValidatedCachedTools(parsed);
        if (tools) { result.set(plan, tools); continue; }
      }
    } catch { /* Fall through to the compatible cache. */ }
    const pending = missing.get(schemaFingerprint);
    if (pending) pending.push(plan);
    else missing.set(schemaFingerprint, [plan]);
  }
  if (!missing.size) return result;
  let entries: string[];
  try { entries = readdirSync(mcpToolCacheDir); } catch { return result; }
  const latest = new Map<McpServerPlan, string>();
  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    try {
      const cached: unknown = JSON.parse(readFileSync(join(mcpToolCacheDir, name), "utf8"));
      if (!isObject(cached) || typeof cached.schemaFingerprint !== "string") continue;
      const candidates = missing.get(cached.schemaFingerprint);
      if (!candidates?.length || typeof cached.pluginPath !== "string") continue;
      const pluginPath = pathKey(cached.pluginPath);
      const generatedAt = typeof cached.generatedAt === "string" ? cached.generatedAt : "";
      const matching = candidates.filter(plan => cached.pluginId === plan.pluginId && cached.serverName === plan.serverName &&
        cached.extensionKind === plan.extensionKind && pluginPath === pathKey(plan.pluginPath) &&
        cached.pluginVersion === plan.pluginVersion && cached.manifestFingerprint === plan.manifestFingerprint &&
        (!latest.has(plan) || generatedAt > latest.get(plan)!));
      if (!matching.length) continue;
      const tools = readValidatedCachedTools(cached);
      if (!tools) continue;
      for (const plan of matching) { result.set(plan, tools); latest.set(plan, generatedAt); }
    } catch { /* Ignore unreadable or invalid cache entries. */ }
  }
  return result;
}

export async function refreshMcpToolCaches(plans: McpServerPlan[], options?: { force?: boolean }): Promise<McpToolCacheRefreshResult[]> {
  const results: McpToolCacheRefreshResult[] = [];
  const cached = options?.force ? undefined : readCachedMcpToolLists(plans.filter(plan => plan.config.tools === undefined));
  for (const plan of plans) {
    const tools = plan.config.tools ?? cached?.get(plan);
    if (!options?.force && tools !== undefined) {
      results.push({
        extensionKind: plan.extensionKind ?? "plugin",
        pluginId: plan.pluginId,
        serverName: plan.serverName,
        success: true,
        skipped: true,
        toolCount: tools.length,
        cacheFile: mcpToolCacheFileForPlan(plan)
      });
      continue;
    }
    results.push(await refreshMcpToolCache(plan));
  }
  return results;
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
    const tools = await listMcpToolMetadata(connection, { timeout });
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

export function writeMcpToolCache(plan: McpServerPlan, tools: UiMcpToolConfig[]): void {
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

function mcpToolCacheFileForPlan(plan: McpServerPlan): string {
  return mcpToolCacheFile(mcpServerPlanFingerprint(plan));
}

function mcpToolCacheFile(configFingerprint: string) {
  return join(mcpToolCacheDir, `${configFingerprint.slice(0, 16)}.json`);
}

function projectMcpFingerprint(projectPath: string, schemaFingerprint: string) {
  return hashJson({ projectPath: pathKey(projectPath), schemaFingerprint });
}

export function mcpServerPlanFingerprint(plan: McpServerPlan): string {
  return projectMcpFingerprint(plan.projectPath, mcpServerSchemaFingerprint(plan));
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
