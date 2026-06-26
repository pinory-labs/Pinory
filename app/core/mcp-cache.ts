import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { appHomeDir } from "./paths.ts";
import type { McpServerPlan } from "./mcp-plan.ts";
import { pathKey } from "./path-utils.ts";
import type { JsonValue, UiMcpServerConfig, UiMcpToolConfig } from "./types.ts";

type JsonObject = Record<string, unknown>;

type CachedMcpTools = {
  generatedAt: string;
  pluginId: string;
  pluginName: string;
  serverName: string;
  tools: UiMcpToolConfig[];
};

export type McpToolCacheRefreshResult = {
  pluginId: string;
  serverName: string;
  success: boolean;
  skipped?: boolean;
  toolCount: number;
  cacheFile: string;
  error?: string;
};

const defaultConnectionTimeoutMs = 15_000;
const mcpToolCacheDir = join(appHomeDir, ".piagentui", "mcp-tools");

export function readCachedMcpTools(plan: McpServerPlan): UiMcpToolConfig[] | undefined {
  const cacheFile = mcpToolCacheFileForPlan(plan);
  if (!existsSync(cacheFile)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(cacheFile, "utf8")) as unknown;
    if (!isObject(parsed) || !Array.isArray(parsed.tools)) return undefined;
    const tools = parsed.tools.filter(isMcpToolConfig);
    return tools.length > 0 ? tools : undefined;
  } catch {
    return undefined;
  }
}

export async function refreshMcpToolCaches(plans: McpServerPlan[], options?: { force?: boolean }): Promise<McpToolCacheRefreshResult[]> {
  const results: McpToolCacheRefreshResult[] = [];
  for (const plan of plans) {
    if (!options?.force && shouldSkipMcpToolRefresh(plan)) {
      results.push({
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

function shouldSkipMcpToolRefresh(plan: McpServerPlan): boolean {
  return (plan.config.tools?.length ?? 0) > 0 || readCachedMcpTools(plan) !== undefined;
}

async function refreshMcpToolCache(plan: McpServerPlan): Promise<McpToolCacheRefreshResult> {
  const cacheFile = mcpToolCacheFileForPlan(plan);
  let client: Client | undefined;
  let transport: Transport | undefined;
  try {
    transport = createTransport(plan.config);
    client = new Client(
      {
        name: "piagentui",
        version: "0.1.0"
      },
      {
        capabilities: {}
      }
    );
    const timeout = plan.config.connectionTimeoutMs ?? defaultConnectionTimeoutMs;
    await withTimeout(client.connect(transport), timeout, `MCP server connection timed out: ${plan.serverName}`);
    const listed = await client.listTools({}, { timeout });
    const tools = listed.tools.map(toUiMcpToolConfig);
    writeMcpToolCache(plan, tools);
    return {
      pluginId: plan.pluginId,
      serverName: plan.serverName,
      success: true,
      toolCount: tools.length,
      cacheFile
    };
  } catch (error) {
    return {
      pluginId: plan.pluginId,
      serverName: plan.serverName,
      success: false,
      toolCount: 0,
      cacheFile,
      error: formatError(error)
    };
  } finally {
    await Promise.allSettled([
      client ? client.close() : Promise.resolve(),
      transport ? transport.close() : Promise.resolve()
    ]);
  }
}

function writeMcpToolCache(plan: McpServerPlan, tools: UiMcpToolConfig[]): void {
  const cache: CachedMcpTools = {
    generatedAt: new Date().toISOString(),
    pluginId: plan.pluginId,
    pluginName: plan.pluginName,
    serverName: plan.serverName,
    tools
  };
  const cacheFile = mcpToolCacheFileForPlan(plan);
  mkdirSync(dirname(cacheFile), { recursive: true });
  writeFileSync(cacheFile, `${JSON.stringify(cache, null, 2)}\n`, "utf8");
}

function createTransport(config: UiMcpServerConfig): Transport {
  if (config.transport === "stdio") {
    if (!config.command) throw new Error("stdio MCP server is missing command");
    return new StdioClientTransport({
      command: config.command,
      args: config.args ?? [],
      env: config.env ? { ...readProcessEnv(), ...config.env } : undefined,
      cwd: config.cwd,
      stderr: "pipe"
    });
  }

  if (!config.url) throw new Error("HTTP MCP server is missing url");
  const requestInit = createRequestInit(config.headers);
  if (config.transport === "streamable-http") {
    return new StreamableHTTPClientTransport(new URL(config.url), { requestInit });
  }
  return new SSEClientTransport(new URL(config.url), {
    eventSourceInit: requestInit ? { fetch: (input, init) => fetch(input, { ...init, ...requestInit }) } : undefined,
    requestInit
  });
}

function toUiMcpToolConfig(tool: Tool): UiMcpToolConfig {
  return {
    name: tool.name,
    title: typeof tool.title === "string" ? tool.title : undefined,
    description: typeof tool.description === "string" ? tool.description : undefined,
    inputSchema: toJsonValue(tool.inputSchema) ?? { type: "object", properties: {} }
  };
}

function mcpToolCacheFileForPlan(plan: McpServerPlan): string {
  return join(mcpToolCacheDir, `${mcpServerPlanHash(plan)}.json`);
}

function mcpServerPlanHash(plan: McpServerPlan): string {
  const hashInput = JSON.stringify({
    pluginId: plan.pluginId,
    pluginPath: pathKey(plan.pluginPath),
    serverName: plan.serverName,
    transport: plan.config.transport,
    command: plan.config.command,
    args: plan.config.args,
    cwd: plan.config.cwd ? pathKey(plan.config.cwd) : undefined,
    url: plan.config.url,
    headers: plan.config.headers,
    env: plan.config.env
  });
  return createHash("sha1").update(hashInput).digest("hex").slice(0, 16);
}

function createRequestInit(headers: Record<string, string> | undefined): RequestInit | undefined {
  return headers ? { headers } : undefined;
}

function readProcessEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  return env;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolvePromise(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        rejectPromise(error);
      }
    );
  });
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
