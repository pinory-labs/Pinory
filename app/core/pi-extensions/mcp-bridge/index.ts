import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathKey } from "../../path-utils.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Unsafe } from "typebox";

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = Record<string, unknown>;

type McpTransportKind = "stdio" | "sse" | "streamable-http";

type McpServerConfig = {
  transport: McpTransportKind;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  connectionTimeoutMs?: number;
  idleTimeoutMs?: number;
  tools?: McpToolPlan[];
};

type McpToolPlan = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: JsonValue;
};

type McpServerPlan = {
  pluginId: string;
  pluginName: string;
  pluginPath: string;
  serverName: string;
  toolPrefix: string;
  config: McpServerConfig;
};

type McpRuntimePlan = {
  cwd: string;
  generatedAt: string;
  servers: McpServerPlan[];
};

type ActiveMcpServer = {
  plan: McpServerPlan;
  client: Client;
  transport: Transport;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
};

const defaultConnectionTimeoutMs = 15_000;
const defaultIdleTimeoutMs = 3 * 60_000;

export default function piAgentUiMcpBridge(pi: ExtensionAPI) {
  const activeServers = new Map<string, ActiveMcpServer>();
  const startingServers = new Map<string, Promise<ActiveMcpServer>>();
  const registeredTools = new Set<string>();
  let generation = 0;

  pi.on("session_start", async (_event, ctx) => {
    generation += 1;
    await stopAllMcpServers();
    startingServers.clear();
    registeredTools.clear();
    const plan = readRuntimePlan(ctx.cwd);
    if (!plan || plan.servers.length === 0) return;

    for (const serverPlan of plan.servers) {
      const tools = await resolveMcpToolsForSession(serverPlan);
      for (const tool of tools) {
        registerMcpTool(pi, registeredTools, serverPlan, tool, async () => getMcpServer(serverPlan), scheduleMcpIdleStop);
      }
    }
  });

  pi.on("session_shutdown", async () => {
    generation += 1;
    await stopAllMcpServers();
    startingServers.clear();
    registeredTools.clear();
  });

  async function getMcpServer(plan: McpServerPlan): Promise<ActiveMcpServer> {
    const key = mcpServerKey(plan);
    const active = activeServers.get(key);
    if (active) {
      clearMcpIdleTimer(active);
      return active;
    }
    const starting = startingServers.get(key);
    if (starting) return starting;

    const serverGeneration = generation;
    const serverPromise = startMcpServer(plan).then(async (server) => {
      if (serverGeneration !== generation) {
        await stopMcpServer(server);
        throw new Error(`MCP server was closed before it finished starting: ${plan.serverName}`);
      }
      activeServers.set(key, server);
      return server;
    }).finally(() => {
      if (startingServers.get(key) === serverPromise) {
        startingServers.delete(key);
      }
    });
    startingServers.set(key, serverPromise);
    return serverPromise;
  }

  async function stopAllMcpServers(): Promise<void> {
    const servers = [...activeServers.values()];
    activeServers.clear();
    await Promise.allSettled(servers.map((server) => stopMcpServer(server)));
  }

  function scheduleMcpIdleStop(server: ActiveMcpServer): void {
    clearMcpIdleTimer(server);
    server.idleTimer = setTimeout(() => {
      const key = mcpServerKey(server.plan);
      if (activeServers.get(key) !== server) return;
      activeServers.delete(key);
      void stopMcpServer(server);
    }, mcpIdleTimeoutMs(server.plan));
  }
}

async function resolveMcpToolsForSession(plan: McpServerPlan): Promise<McpToolPlan[]> {
  if ((plan.config.tools?.length ?? 0) > 0) return plan.config.tools ?? [];
  try {
    const server = await startMcpServer(plan);
    try {
      const listed = await server.client.listTools(
        {},
        { timeout: plan.config.connectionTimeoutMs ?? defaultConnectionTimeoutMs }
      );
      return listed.tools.map(toMcpToolPlan);
    } finally {
      await stopMcpServer(server);
    }
  } catch (error) {
    console.warn(`Could not list MCP tools for ${plan.pluginId}/${plan.serverName}: ${formatError(error)}`);
    return [];
  }
}

async function startMcpServer(plan: McpServerPlan): Promise<ActiveMcpServer> {
  const transport = createTransport(plan.config);
  const client = new Client(
    {
      name: "piagentui",
      version: "0.1.0"
    },
    {
      capabilities: {}
    }
  );
  await withTimeout(
    client.connect(transport),
    plan.config.connectionTimeoutMs ?? defaultConnectionTimeoutMs,
    `MCP server connection timed out: ${plan.serverName}`
  );
  return { plan, client, transport, idleTimer: undefined };
}

async function stopMcpServer(server: ActiveMcpServer): Promise<void> {
  clearMcpIdleTimer(server);
  await Promise.allSettled([server.client.close(), server.transport.close()]);
}

function clearMcpIdleTimer(server: ActiveMcpServer): void {
  if (!server.idleTimer) return;
  clearTimeout(server.idleTimer);
  server.idleTimer = undefined;
}

function createTransport(config: McpServerConfig): Transport {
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

function registerMcpTool(
  pi: ExtensionAPI,
  registeredTools: Set<string>,
  plan: McpServerPlan,
  tool: McpToolPlan,
  getServer: () => Promise<ActiveMcpServer>,
  scheduleIdleStop: (server: ActiveMcpServer) => void
): void {
  const toolName = `${plan.toolPrefix}${sanitizeToolName(tool.name)}`;
  if (registeredTools.has(toolName)) return;
  registeredTools.add(toolName);

  pi.registerTool({
    name: toolName,
    label: tool.title ?? tool.name,
    description: tool.description ?? `MCP tool ${tool.name} from ${plan.serverName}`,
    promptSnippet: `Call MCP tool ${tool.name} from ${plan.serverName}`,
    parameters: Unsafe(normalizeInputSchema(tool.inputSchema)),
    prepareArguments(args) {
      return prepareMcpArguments(args, tool.inputSchema);
    },
    async execute(_toolCallId, params, signal) {
      if (signal?.aborted) throw new Error("MCP tool call aborted");
      const toolArguments = prepareMcpArguments(params, tool.inputSchema);
      const server = await getServer();
      try {
        const result = await server.client.callTool(
          {
            name: tool.name,
            arguments: toolArguments
          },
          undefined,
          {
            timeout: server.plan.config.connectionTimeoutMs ?? defaultConnectionTimeoutMs,
            signal
          }
        );
        return toPiToolResult(normalizeCallToolResult(result), server.plan, tool.name);
      } finally {
        scheduleIdleStop(server);
      }
    }
  });
}

function normalizeCallToolResult(result: unknown): CallToolResult {
  if (isObject(result) && Array.isArray(result.content)) return result as CallToolResult;
  return {
    content: [{ type: "text", text: JSON.stringify(result) }]
  };
}

function normalizeInputSchema(schema: JsonValue): Record<string, unknown> {
  if (!isObject(schema)) return { type: "object", properties: {} };
  return schema;
}

function prepareMcpArguments(args: unknown, schema: JsonValue): JsonObject {
  if (isObject(args)) return args;
  const propertyName = singleObjectSchemaProperty(schema);
  if (!propertyName) return {};
  return {
    [propertyName]: coerceMcpValue(args, objectSchemaProperty(schema, propertyName))
  };
}

function singleObjectSchemaProperty(schema: JsonValue): string | undefined {
  if (!isObject(schema) || !schemaHasType(schema, "object") || !isObject(schema.properties)) return undefined;
  const propertyNames = Object.keys(schema.properties);
  if (propertyNames.length === 0) return undefined;
  if (Array.isArray(schema.required)) {
    const requiredNames = schema.required.filter((item): item is string => typeof item === "string");
    if (requiredNames.length === 1 && propertyNames.includes(requiredNames[0])) return requiredNames[0];
  }
  return propertyNames.length === 1 ? propertyNames[0] : undefined;
}

function objectSchemaProperty(schema: JsonValue, propertyName: string): JsonValue | undefined {
  if (!isObject(schema) || !isObject(schema.properties)) return undefined;
  const value = schema.properties[propertyName];
  return isJsonValue(value) ? value : undefined;
}

function coerceMcpValue(value: unknown, schema: JsonValue | undefined): JsonValue {
  if (schema && isObject(schema)) {
    if (schemaHasType(schema, "string") && (typeof value === "number" || typeof value === "boolean")) return String(value);
    if (schemaHasType(schema, "number") || schemaHasType(schema, "integer")) {
      if (typeof value === "string" && value.trim() !== "") {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) return parsed;
      }
    }
    if (schemaHasType(schema, "boolean") && typeof value === "string") {
      const normalized = value.trim().toLowerCase();
      if (normalized === "true") return true;
      if (normalized === "false") return false;
    }
  }
  return toJsonValue(value) ?? null;
}

function schemaHasType(schema: JsonObject, typeName: string): boolean {
  return schema.type === typeName || (Array.isArray(schema.type) && schema.type.includes(typeName));
}

function isJsonValue(value: unknown): value is JsonValue {
  return toJsonValue(value) !== undefined;
}

function toMcpToolPlan(tool: Tool): McpToolPlan {
  return {
    name: tool.name,
    title: typeof tool.title === "string" ? tool.title : undefined,
    description: typeof tool.description === "string" ? tool.description : undefined,
    inputSchema: toJsonValue(tool.inputSchema) ?? { type: "object", properties: {} }
  };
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

function toPiToolResult(result: CallToolResult, plan: McpServerPlan, toolName: string) {
  const content = result.content.map((item) => {
    if (item.type === "text") return { type: "text" as const, text: item.text };
    if (item.type === "image") return { type: "image" as const, data: item.data, mimeType: item.mimeType };
    if (item.type === "audio") return { type: "text" as const, text: `[MCP audio result: ${item.mimeType}]` };
    if (item.type === "resource") {
      const resource = item.resource;
      if ("text" in resource) return { type: "text" as const, text: resource.text };
      return { type: "text" as const, text: `[MCP resource result: ${resource.uri}]` };
    }
    if (item.type === "resource_link") return { type: "text" as const, text: `[MCP resource link: ${item.uri}]` };
    return { type: "text" as const, text: JSON.stringify(item) };
  });
  return {
    content: content.length > 0 ? content : [{ type: "text" as const, text: "" }],
    details: {
      mcp: true,
      server: plan.serverName,
      pluginId: plan.pluginId,
      tool: toolName,
      isError: result.isError === true,
      structuredContent: result.structuredContent
    }
  };
}

function readRuntimePlan(cwd: string): McpRuntimePlan | undefined {
  const filePath = runtimePlanFileForCwd(cwd);
  if (!filePath || !existsSync(filePath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (!isObject(parsed) || !Array.isArray(parsed.servers)) return undefined;
    return {
      cwd: typeof parsed.cwd === "string" ? parsed.cwd : cwd,
      generatedAt: typeof parsed.generatedAt === "string" ? parsed.generatedAt : "",
      servers: parsed.servers.filter(isMcpServerPlan)
    };
  } catch {
    return undefined;
  }
}

function runtimePlanFileForCwd(cwd: string): string {
  const planDir = process.env.PIAGENTUI_MCP_PLAN_DIR;
  if (!planDir) return "";
  const hash = createHash("sha1").update(pathKey(cwd)).digest("hex").slice(0, 16);
  return join(planDir, `${hash}.json`);
}

function isMcpServerPlan(value: unknown): value is McpServerPlan {
  if (!isObject(value) || !isObject(value.config)) return false;
  return (
    typeof value.pluginId === "string" &&
    typeof value.pluginName === "string" &&
    typeof value.pluginPath === "string" &&
    typeof value.serverName === "string" &&
    typeof value.toolPrefix === "string" &&
    isMcpServerConfig(value.config)
  );
}

function isMcpServerConfig(value: JsonObject): value is McpServerConfig {
  return value.transport === "stdio" || value.transport === "sse" || value.transport === "streamable-http";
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

function sanitizeToolName(name: string): string {
  return name.trim().replace(/[^a-zA-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "tool";
}

function mcpServerKey(plan: McpServerPlan): string {
  return `${plan.pluginId}:${plan.serverName}`;
}

function mcpIdleTimeoutMs(plan: McpServerPlan): number {
  const value = plan.config.idleTimeoutMs;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : defaultIdleTimeoutMs;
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

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
