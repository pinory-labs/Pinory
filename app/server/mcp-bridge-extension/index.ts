import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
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
};

const defaultConnectionTimeoutMs = 15_000;

export default function piAgentUiMcpBridge(pi: ExtensionAPI) {
  const activeServers = new Map<string, ActiveMcpServer>();
  const startingServers = new Map<string, Promise<ActiveMcpServer>>();
  const registeredTools = new Set<string>();

  pi.on("session_start", async (_event, ctx) => {
    await stopAllMcpServers();
    startingServers.clear();
    registeredTools.clear();
    const plan = readRuntimePlan(ctx.cwd);
    if (!plan || plan.servers.length === 0) return;

    for (const serverPlan of plan.servers) {
      for (const tool of serverPlan.config.tools ?? []) {
        registerMcpTool(pi, registeredTools, serverPlan, tool, async () => getMcpServer(serverPlan));
      }
    }
  });

  pi.on("session_shutdown", async () => {
    await stopAllMcpServers();
    startingServers.clear();
    registeredTools.clear();
  });

  async function getMcpServer(plan: McpServerPlan): Promise<ActiveMcpServer> {
    const key = mcpServerKey(plan);
    const active = activeServers.get(key);
    if (active) return active;
    const starting = startingServers.get(key);
    if (starting) return starting;

    const serverPromise = startMcpServer(plan).then((server) => {
      activeServers.set(key, server);
      startingServers.delete(key);
      return server;
    });
    startingServers.set(key, serverPromise);
    return serverPromise;
  }

  async function stopAllMcpServers(): Promise<void> {
    const servers = [...activeServers.values()];
    activeServers.clear();
    await Promise.allSettled(servers.map((server) => server.client.close()));
    await Promise.allSettled(servers.map((server) => server.transport.close()));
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
  return { plan, client, transport };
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
  getServer: () => Promise<ActiveMcpServer>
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
    async execute(_toolCallId, params, signal) {
      if (signal?.aborted) throw new Error("MCP tool call aborted");
      const server = await getServer();
      const result = await server.client.callTool(
        {
          name: tool.name,
          arguments: params as JsonObject
        },
        undefined,
        {
          timeout: server.plan.config.connectionTimeoutMs ?? defaultConnectionTimeoutMs,
          signal
        }
      );
      return toPiToolResult(normalizeCallToolResult(result), server.plan, tool.name);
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
  const hash = createHash("sha1").update(resolve(cwd).toLowerCase()).digest("hex").slice(0, 16);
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
