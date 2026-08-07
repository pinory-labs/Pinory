import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathKey } from "../../path-utils.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode, McpError, type CallToolResult, type Progress } from "@modelcontextprotocol/sdk/types.js";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type, Unsafe } from "typebox";
import { preferJsonSchemaConstrainedSampling } from "../constrained-sampling.ts";
import {
  collectSensitiveValues,
  externalizeMcpSensitiveValues,
  hydrateMcpSensitiveValues,
  mcpSecretReferencePrefix,
  redactMcpText,
  redactMcpValue
} from "../../mcp-security.ts";
import {
  acquireSharedMcpRuntime,
  forgetSharedMcpRuntime,
  releaseSharedMcpRuntimesForOwner,
  stopSharedMcpRuntime
} from "../../mcp-runtime-coordinator.ts";
import { registerMcpRuntime, waitForMcpProcessExit } from "../../mcp-runtime-registry.ts";
import { secretBroker, type SecretPermission } from "../../secret-broker.ts";
import { createMcpWorkerEnvironment } from "../../mcp-worker-env.ts";
import { agentDir, runtimeDir } from "../../paths.ts";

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
  requestTimeoutMs?: number;
  toolTimeouts?: Record<string, number>;
  idleTimeoutMs?: number;
  restartMaxAttempts?: number;
  restartBackoffMs?: number;
  tools?: McpToolPlan[];
  toolLoading?: "eager" | "deferred";
};

type McpToolPlan = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: JsonValue;
};

type McpServerPlan = {
  projectId?: string;
  pluginId: string;
  pluginName: string;
  pluginPath: string;
  pluginVersion?: string;
  manifestFingerprint?: string;
  serverName: string;
  toolPrefix: string;
  secrets?: {
    permissions: Array<{
      secretRef?: { source: "provider"; provider: string; id: string };
      provider?: string;
      actions: string[];
    }>;
  };
  config: McpServerConfig;
};

type McpRuntimePlan = {
  cwd: string;
  generatedAt: string;
  servers: McpServerPlan[];
};

type ActiveMcpServer = {
  runtimeId: string;
  plan: McpServerPlan;
  client: Client;
  transport: Transport;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
  closing: boolean;
  closePromise?: Promise<void>;
  sensitiveValues: Set<string>;
  unregisterRuntime?: (status: "stopped" | "crashed", lastError?: string) => Promise<void>;
  updateRuntimeError?: (lastError: string) => void;
  addRuntimeSensitiveValues?: (values: string[]) => void;
  revokeSecretBrokerRuntime?: () => void;
};

const defaultConnectionTimeoutMs = 15_000;
const defaultRequestTimeoutMs = 60_000;
const defaultIdleTimeoutMs = 3 * 60_000;
const defaultRestartMaxAttempts = 2;
const defaultRestartBackoffMs = 500;
const deferredToolSearchName = "piagentui_search_tools";
const defaultDeferredToolSearchLimit = 3;
const maxDeferredToolSearchLimit = 6;

class McpBusinessError extends Error {}

export default function piAgentUiMcpBridge(pi: ExtensionAPI) {
  const registeredTools = new Set<string>();
  const sensitiveToolSchemas = new Map<string, JsonValue>();
  const sensitiveValues = new Map<string, unknown>();
  const restartStates = new Map<string, { failures: number; nextAttemptAt: number }>();
  const instanceId = randomUUID();
  let generation = 0;
  let ownerId = `${instanceId}:0`;
  let currentCwd = process.cwd();

  pi.on("session_start", async (_event, ctx) => {
    const previousOwnerId = ownerId;
    generation += 1;
    ownerId = `${instanceId}:${generation}`;
    currentCwd = ctx.cwd;
    await releaseSharedMcpRuntimesForOwner(previousOwnerId);
    registeredTools.clear();
    sensitiveToolSchemas.clear();
    sensitiveValues.clear();
    restartStates.clear();
    const plan = readRuntimePlan(ctx.cwd);
    if (!plan || plan.servers.length === 0) return;
    const deferredTools: Array<{ name: string; description: string }> = [];

    for (const serverPlan of plan.servers) {
      const tools = await resolveMcpToolsForSession(serverPlan);
      for (const tool of tools) {
        const qualifiedName = qualifiedMcpToolName(serverPlan, tool.name);
        sensitiveToolSchemas.set(qualifiedName, tool.inputSchema);
        if (serverPlan.config.toolLoading === "deferred") {
          deferredTools.push({ name: qualifiedName, description: tool.description ?? tool.title ?? tool.name });
        }
        registerMcpTool(
          pi,
          registeredTools,
          serverPlan,
          tool,
          sensitiveValues,
          async () => getMcpServer(serverPlan),
          scheduleMcpIdleStop,
          () => restartStates.delete(mcpServerKey(serverPlan))
        );
      }
    }
    if (deferredTools.length > 0) {
      registerDeferredToolSearch(pi, registeredTools, deferredTools);
      const deferredNames = new Set(deferredTools.map((tool) => tool.name));
      const initialTools = pi.getActiveTools().filter((name) => !deferredNames.has(name));
      pi.setActiveTools([...new Set([...initialTools, deferredToolSearchName])]);
    }
  });

  pi.on("session_shutdown", async () => {
    const previousOwnerId = ownerId;
    generation += 1;
    ownerId = `${instanceId}:${generation}`;
    await releaseSharedMcpRuntimesForOwner(previousOwnerId);
    registeredTools.clear();
    sensitiveToolSchemas.clear();
    sensitiveValues.clear();
    restartStates.clear();
  });

  pi.on("message_end", async (event) => {
    const message = externalizeSensitiveToolCalls(event.message, sensitiveToolSchemas, sensitiveValues);
    return message === event.message ? undefined : { message: message as typeof event.message };
  });

  async function getMcpServer(plan: McpServerPlan): Promise<ActiveMcpServer> {
    const key = mcpServerKey(plan);
    await waitForMcpRestart(plan, restartStates.get(key));

    const serverGeneration = generation;
    const serverOwnerId = ownerId;
    const serverCwd = currentCwd;
    const runtimeId = mcpRuntimeId(serverCwd, plan);
    try {
      const server = await acquireSharedMcpRuntime({
        id: runtimeId,
        ownerId: serverOwnerId,
        start: () => startMcpServer(plan, runtimeId, serverCwd, () => {
          recordMcpRestartFailure(plan, restartStates, key);
        }),
        stop: stopMcpServer
      });
      if (serverGeneration !== generation || serverOwnerId !== ownerId) {
        await releaseSharedMcpRuntimesForOwner(serverOwnerId);
        throw new Error(`MCP server was closed before it finished starting: ${plan.serverName}`);
      }
      clearMcpIdleTimer(server);
      return server;
    } catch (error) {
      if (serverGeneration === generation) recordMcpRestartFailure(plan, restartStates, key);
      throw error;
    }
  }

  function scheduleMcpIdleStop(server: ActiveMcpServer): void {
    clearMcpIdleTimer(server);
    server.idleTimer = setTimeout(() => {
      void stopSharedMcpRuntime(server.runtimeId, server).catch(() => {});
    }, mcpIdleTimeoutMs(server.plan));
  }
}

function registerDeferredToolSearch(
  pi: ExtensionAPI,
  registeredTools: Set<string>,
  catalog: Array<{ name: string; description: string }>
): void {
  if (registeredTools.has(deferredToolSearchName)) return;
  registeredTools.add(deferredToolSearchName);
  pi.registerTool({
    name: deferredToolSearchName,
    label: "搜索工具",
    description: "搜索并启用当前任务所需的扩展工具。仅在现有工具无法完成任务时调用。",
    parameters: Type.Object({
      query: Type.String({ description: "需要查找的能力或任务" }),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: maxDeferredToolSearchLimit }))
    }),
    constrainedSampling: preferJsonSchemaConstrainedSampling,
    async execute(_toolCallId, params) {
      const limit = Math.min(maxDeferredToolSearchLimit, Math.max(1, params.limit ?? defaultDeferredToolSearchLimit));
      const matches = searchDeferredTools(catalog, params.query, limit);
      if (matches.length === 0) {
        return {
          content: [{ type: "text", text: `未找到与“${params.query}”匹配的扩展工具。` }],
          details: { matches: [], added: [] }
        };
      }
      const active = pi.getActiveTools();
      const added = matches.filter((name) => !active.includes(name));
      pi.setActiveTools([...new Set([...active, ...added])]);
      return {
        content: [{
          type: "text",
          text: added.length > 0 ? `已启用工具：${added.join("、")}` : `匹配工具已启用：${matches.join("、")}`
        }],
        details: { matches, added }
      };
    }
  });
}

export function searchDeferredTools(
  catalog: Array<{ name: string; description: string }>,
  query: string,
  limit = defaultDeferredToolSearchLimit
): string[] {
  const normalizedQuery = query.trim().toLowerCase();
  const terms = tokenizeToolSearch(normalizedQuery);
  if (!normalizedQuery || terms.length === 0) return [];
  return catalog
    .map((tool) => {
      const name = tool.name.toLowerCase();
      const description = tool.description.toLowerCase();
      let score = name === normalizedQuery ? 20 : name.includes(normalizedQuery) ? 10 : 0;
      for (const term of terms) {
        if (name === term) score += 8;
        else if (name.includes(term)) score += 4;
        if (description.includes(term)) score += 1;
      }
      return { name: tool.name, score };
    })
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.name.localeCompare(right.name))
    .slice(0, Math.min(maxDeferredToolSearchLimit, Math.max(1, Math.trunc(limit))))
    .map((item) => item.name);
}

function tokenizeToolSearch(value: string): string[] {
  return [...new Set(value.match(/[\p{L}\p{N}_]+/gu) ?? [])];
}

async function resolveMcpToolsForSession(plan: McpServerPlan): Promise<McpToolPlan[]> {
  if (plan.config.tools === undefined) {
    throw new Error(`MCP tool metadata is pending: ${plan.pluginId}/${plan.serverName}. Refresh tools/list before creating the Session.`);
  }
  return plan.config.tools;
}

async function startMcpServer(
  plan: McpServerPlan,
  runtimeId: string,
  cwd: string,
  onCrashed: () => void
): Promise<ActiveMcpServer> {
  const client = new Client(
    {
      name: "piagentui",
      version: "0.1.0"
    },
    {
      capabilities: {}
    }
  );
  const configSensitiveValues = [
    ...collectSensitiveValues(plan.config.env, undefined),
    ...collectSensitiveValues(plan.config.headers, undefined)
  ];
  let server: ActiveMcpServer | undefined;
  const runtime = registerMcpRuntime({
    id: runtimeId,
    ownerId: `shared:${runtimeId}`,
    cwd,
    pluginId: plan.pluginId,
    pluginPath: plan.pluginPath,
    serverName: plan.serverName,
    transport: plan.config.transport,
    executable: plan.config.transport === "stdio" ? plan.config.command : undefined,
    sensitiveValues: configSensitiveValues,
    onSensitiveValues(values) {
      for (const value of values) server?.sensitiveValues.add(value);
    },
    onSensitiveValuesRemoved(values) {
      for (const value of values) server?.sensitiveValues.delete(value);
    },
    stop: async () => {
      if (server) await stopMcpServer(server);
    }
  });
  const brokerEnv = createSecretBrokerEnvironment(plan, runtimeId, cwd);
  const workerEnv = {
    ...brokerEnv,
    PIAGENTUI_AGENT_DIR: agentDir,
    PIAGENTUI_PROJECT_DIR: cwd,
    PIAGENTUI_RUNTIME_DIR: runtimeDir
  };
  const brokerToken = brokerEnv?.PIAGENTUI_SECRET_BROKER_TOKEN;
  if (brokerToken) {
    configSensitiveValues.push(brokerToken);
    runtime.addSensitiveValues([brokerToken]);
  }
  const transport = createTransport(plan.config, workerEnv);
  server = {
    runtimeId,
    plan,
    client,
    transport,
    idleTimer: undefined,
    closing: false,
    sensitiveValues: new Set(configSensitiveValues),
    revokeSecretBrokerRuntime: brokerEnv ? () => secretBroker().revokeRuntime(runtimeId) : undefined
  };
  server.unregisterRuntime = runtime.unregister;
  server.updateRuntimeError = (lastError) => runtime.update({ lastError });
  server.addRuntimeSensitiveValues = runtime.addSensitiveValues;
  const stdio = transport instanceof StdioClientTransport ? transport : undefined;
  stdio?.stderr?.on("data", (chunk: Buffer | string) => runtime.appendStderr(String(chunk)));
  try {
    await withTimeout(
      client.connect(transport),
      plan.config.connectionTimeoutMs ?? defaultConnectionTimeoutMs,
      `MCP server connection timed out: ${plan.serverName}`
    );
    runtime.update({ status: "running", pid: stdio?.pid ?? undefined });
    observeMcpServer(server, {
      onClosed(error) {
        if (server.closing) return;
        server.revokeSecretBrokerRuntime?.();
        forgetSharedMcpRuntime(server.runtimeId, server);
        onCrashed();
        void server.unregisterRuntime?.("crashed", error);
      }
    });
    return server;
  } catch (error) {
    const failedPid = stdio?.pid ?? undefined;
    if (failedPid) runtime.update({ pid: failedPid });
    server?.revokeSecretBrokerRuntime?.();
    await runtime.unregister("crashed", formatError(error));
    await closeMcpClient(client, transport).catch(() => {});
    throw error;
  }
}

function stopMcpServer(server: ActiveMcpServer): Promise<void> {
  if (server.closePromise) return server.closePromise;
  server.closing = true;
  forgetSharedMcpRuntime(server.runtimeId, server);
  server.closePromise = (async () => {
    clearMcpIdleTimer(server);
    server.revokeSecretBrokerRuntime?.();
    const pid = server.transport instanceof StdioClientTransport ? server.transport.pid ?? undefined : undefined;
    await closeMcpClient(server.client, server.transport);
    if (pid && !(await waitForMcpProcessExit(pid))) {
      throw new Error(`MCP worker did not exit after shutdown: PID ${pid}`);
    }
    await server.unregisterRuntime?.("stopped");
  })();
  return server.closePromise;
}

function observeMcpServer(server: ActiveMcpServer, handlers: { onClosed: (error?: string) => void }): void {
  const previousClose = server.transport.onclose;
  const previousError = server.transport.onerror;
  server.transport.onclose = () => {
    previousClose?.();
    handlers.onClosed();
  };
  server.transport.onerror = (error) => {
    previousError?.(error);
    if (server.closing) return;
    server.updateRuntimeError?.(redactMcpText(error.message));
  };
}

async function closeMcpClient(client: Client, transport: Transport): Promise<void> {
  try {
    await client.close();
  } catch (clientError) {
    try {
      await transport.close();
    } catch (transportError) {
      throw new AggregateError([clientError, transportError], "Failed to close MCP client and transport");
    }
    throw clientError;
  }
}

function clearMcpIdleTimer(server: ActiveMcpServer): void {
  if (!server.idleTimer) return;
  clearTimeout(server.idleTimer);
  server.idleTimer = undefined;
}

function createTransport(config: McpServerConfig, extraEnv?: Record<string, string>): Transport {
  if (config.transport === "stdio") {
    if (!config.command) throw new Error("stdio MCP server is missing command");
    return new StdioClientTransport({
      command: config.command,
      args: config.args ?? [],
      env: createMcpWorkerEnvironment(config.env, extraEnv),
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
  secrets: ReadonlyMap<string, unknown>,
  getServer: () => Promise<ActiveMcpServer>,
  scheduleIdleStop: (server: ActiveMcpServer) => void,
  markServerHealthy: () => void
): void {
  const toolName = qualifiedMcpToolName(plan, tool.name);
  if (registeredTools.has(toolName)) return;
  registeredTools.add(toolName);

  pi.registerTool({
    name: toolName,
    label: tool.title ?? tool.name,
    description: tool.description ?? `MCP tool ${tool.name} from ${plan.serverName}`,
    parameters: Unsafe(normalizeInputSchema(tool.inputSchema)),
    prepareArguments(args) {
      return prepareMcpArguments(args, tool.inputSchema);
    },
    async execute(_toolCallId, params, signal, onUpdate) {
      if (signal?.aborted) throw new Error("MCP tool call cancelled before it started");
      const preparedArguments = prepareMcpArguments(params, tool.inputSchema);
      const hydratedArguments = hydrateMcpSensitiveValues(preparedArguments, secrets);
      const toolArguments = isObject(hydratedArguments) ? hydratedArguments : {};
      const sensitivePlaintext = collectSensitiveValues(toolArguments, tool.inputSchema);
      const server = await getServer();
      for (const value of sensitivePlaintext) server.sensitiveValues.add(value);
      server.addRuntimeSensitiveValues?.(sensitivePlaintext);
      const redactionValues = [...server.sensitiveValues];
      const startedAt = Date.now();
      const timeoutMs = mcpRequestTimeoutMs(server.plan, tool.name);
      onUpdate?.(mcpProgressResult(server.plan, tool.name, {
        status: "running",
        message: "Running",
        elapsedMs: 0
      }));
      let cancelling = false;
      const onAbort = () => {
        cancelling = true;
        onUpdate?.(mcpProgressResult(server.plan, tool.name, {
          status: "cancelling",
          message: "Cancelling",
          elapsedMs: Date.now() - startedAt
        }));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const result = await server.client.callTool(
          {
            name: tool.name,
            arguments: toolArguments
          },
          undefined,
          {
            timeout: timeoutMs,
            maxTotalTimeout: timeoutMs,
            signal,
            onprogress(progress) {
              onUpdate?.(mcpProgressResult(server.plan, tool.name, {
                status: cancelling ? "cancelling" : "running",
                message: cancelling ? "Cancelling" : typeof progress.message === "string" ? redactMcpText(progress.message, redactionValues) : "Running",
                elapsedMs: Date.now() - startedAt,
                progress: normalizeProgress(progress.progress),
                total: normalizeProgress(progress.total)
              }));
            }
          }
        );
        const normalized = normalizeCallToolResult(result);
        if (normalized.isError === true) {
          throw new McpBusinessError(mcpResultText(normalized, sensitivePlaintext) || "MCP server returned an error result");
        }
        markServerHealthy();
        return toPiToolResult(normalized, server.plan, tool.name, redactionValues);
      } catch (error) {
        throw classifyMcpCallError(error, {
          serverName: server.plan.serverName,
          toolName: tool.name,
          timeoutMs,
          aborted: signal?.aborted === true,
          sensitiveValues: redactionValues
        });
      } finally {
        signal?.removeEventListener("abort", onAbort);
        scheduleIdleStop(server);
      }
    }
  });
}

function externalizeSensitiveToolCalls(
  message: unknown,
  schemas: ReadonlyMap<string, JsonValue>,
  secrets: Map<string, unknown>
): unknown {
  if (!isObject(message) || message.role !== "assistant" || !Array.isArray(message.content)) return message;
  let changed = false;
  const content = message.content.map((block) => {
    if (!isObject(block) || block.type !== "toolCall") return block;
    const toolName = typeof block.name === "string" ? block.name : typeof block.toolName === "string" ? block.toolName : "";
    const schema = schemas.get(toolName);
    if (!schema) return block;
    const argumentKey = isObject(block.arguments) ? "arguments" : isObject(block.input) ? "input" : undefined;
    if (!argumentKey) return block;
    const nextArguments = externalizeMcpSensitiveValues(block[argumentKey], schema, (secret) => {
      const reference = `${mcpSecretReferencePrefix}${randomUUID()}`;
      secrets.set(reference, secret);
      return reference;
    });
    if (JSON.stringify(nextArguments) === JSON.stringify(block[argumentKey])) return block;
    changed = true;
    return { ...block, [argumentKey]: nextArguments };
  });
  return changed ? { ...message, content } : message;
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

function toPiToolResult(result: CallToolResult, plan: McpServerPlan, toolName: string, sensitiveValues: string[]) {
  const content = result.content.map((item) => {
    if (item.type === "text") return { type: "text" as const, text: redactMcpText(item.text, sensitiveValues) };
    if (item.type === "image") return { type: "image" as const, data: item.data, mimeType: item.mimeType };
    if (item.type === "audio") return { type: "text" as const, text: `[MCP audio result: ${item.mimeType}]` };
    if (item.type === "resource") {
      const resource = item.resource;
      if ("text" in resource) return { type: "text" as const, text: redactMcpText(resource.text, sensitiveValues) };
      return { type: "text" as const, text: `[MCP resource result: ${resource.uri}]` };
    }
    if (item.type === "resource_link") return { type: "text" as const, text: `[MCP resource link: ${item.uri}]` };
    return { type: "text" as const, text: JSON.stringify(redactMcpValue(item, undefined, sensitiveValues)) };
  });
  return {
    content: content.length > 0 ? content : [{ type: "text" as const, text: "" }],
    details: {
      mcp: true,
      server: plan.serverName,
      pluginId: plan.pluginId,
      tool: toolName,
      isError: result.isError === true,
      status: result.isError === true ? "failed" : "completed",
      structuredContent: redactMcpValue(result.structuredContent, undefined, sensitiveValues)
    }
  };
}

function mcpProgressResult(
  plan: McpServerPlan,
  toolName: string,
  progress: { status: "running" | "cancelling"; message: string; elapsedMs: number; progress?: number; total?: number }
) {
  return {
    content: [{ type: "text" as const, text: progress.message }],
    details: {
      mcp: true,
      server: plan.serverName,
      pluginId: plan.pluginId,
      tool: toolName,
      ...progress
    }
  };
}

function classifyMcpCallError(error: unknown, context: {
  serverName: string;
  toolName: string;
  timeoutMs: number;
  aborted: boolean;
  sensitiveValues: string[];
}): Error {
  const upstream = redactMcpText(formatError(error), context.sensitiveValues);
  if (context.aborted || isAbortError(error)) {
    return new Error(`MCP tool cancelled: ${context.serverName}/${context.toolName}. Cancellation was sent; server termination was not confirmed. Upstream: ${upstream}`);
  }
  if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) {
    return new Error(`MCP client timed out after ${context.timeoutMs} ms: ${context.serverName}/${context.toolName}. Cancellation was sent; background state is unknown. Upstream: ${upstream}`);
  }
  if (error instanceof McpError && error.code === ErrorCode.ConnectionClosed) {
    return new Error(`MCP worker exited while running ${context.serverName}/${context.toolName}. Upstream: ${upstream}`);
  }
  if (error instanceof McpBusinessError) {
    return new Error(`MCP tool returned a business error: ${context.serverName}/${context.toolName}. Upstream: ${upstream}`);
  }
  return new Error(`MCP tool failed: ${context.serverName}/${context.toolName}. Upstream: ${upstream}`);
}

function mcpResultText(result: CallToolResult, sensitiveValues: string[]): string {
  return result.content
    .filter((item): item is Extract<CallToolResult["content"][number], { type: "text" }> => item.type === "text")
    .map((item) => redactMcpText(item.text, sensitiveValues))
    .join("\n")
    .trim();
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || /\babort(?:ed)?\b|\bcancelled\b/i.test(error.message));
}

function normalizeProgress(value: Progress["progress"] | Progress["total"]): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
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
    (value.projectId === undefined || typeof value.projectId === "string") &&
    typeof value.pluginId === "string" &&
    typeof value.pluginName === "string" &&
    typeof value.pluginPath === "string" &&
    typeof value.serverName === "string" &&
    typeof value.toolPrefix === "string" &&
    (value.secrets === undefined || isSecretDeclaration(value.secrets)) &&
    isMcpServerConfig(value.config)
  );
}

function isSecretDeclaration(value: unknown): boolean {
  if (!isObject(value) || !Array.isArray(value.permissions)) return false;
  return value.permissions.every((item) =>
    isObject(item)
    && (
      (isObject(item.secretRef)
        && item.secretRef.source === "provider"
        && typeof item.secretRef.provider === "string"
        && typeof item.secretRef.id === "string")
      || (typeof item.provider === "string" && (item.provider === "*" || /^[a-z0-9][a-z0-9-]{0,63}$/.test(item.provider)))
    )
    && Array.isArray(item.actions)
    && item.actions.every((action) => typeof action === "string")
  );
}

function createSecretBrokerEnvironment(
  plan: McpServerPlan,
  runtimeId: string,
  projectPath: string
): Record<string, string> | undefined {
  if (plan.config.transport !== "stdio" || !plan.projectId) return undefined;
  const permissions = readSecretPermissions(plan.secrets);
  const brokerUrl = process.env.PIAGENTUI_SECRET_BROKER_URL;
  if (permissions.length === 0 || !brokerUrl) return undefined;
  const token = secretBroker().registerRuntime({
    projectId: plan.projectId,
    projectPath,
    pluginId: plan.pluginId,
    runtimeId,
    permissions
  });
  return {
    PIAGENTUI_SECRET_BROKER_URL: brokerUrl,
    PIAGENTUI_SECRET_BROKER_RUNTIME_ID: runtimeId,
    PIAGENTUI_SECRET_BROKER_TOKEN: token,
    PIAGENTUI_SECRET_BROKER_PROJECT_ID: plan.projectId,
    PIAGENTUI_SECRET_BROKER_PLUGIN_ID: plan.pluginId
  };
}

function readSecretPermissions(value: McpServerPlan["secrets"]): SecretPermission[] {
  if (!value || !Array.isArray(value.permissions)) return [];
  const seen = new Set<string>();
  const permissions: SecretPermission[] = [];
  for (const item of value.permissions) {
    if (!item || (item.secretRef?.source !== "provider" && typeof item.provider !== "string")) continue;
    const actions = [...new Set(item.actions.filter((action) => typeof action === "string" && action.length > 0))];
    const ref = item.secretRef;
    const provider = typeof item.provider === "string" ? item.provider.toLowerCase() : undefined;
    const key = ref ? `${ref.source}:${ref.provider}:${ref.id}` : `provider:${provider}`;
    if (ref && (!ref.provider || !ref.id) || !provider && !ref || actions.length === 0 || seen.has(key)) continue;
    seen.add(key);
    permissions.push(ref
      ? { secretRef: { source: "provider", provider: ref.provider, id: ref.id }, actions }
      : { provider, actions });
  }
  return permissions;
}

function isMcpServerConfig(value: JsonObject): value is McpServerConfig {
  return value.transport === "stdio" || value.transport === "sse" || value.transport === "streamable-http";
}

function createRequestInit(headers: Record<string, string> | undefined): RequestInit | undefined {
  return headers ? { headers } : undefined;
}

function sanitizeToolName(name: string): string {
  return name.trim().replace(/[^a-zA-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "tool";
}

function qualifiedMcpToolName(plan: McpServerPlan, name: string): string {
  return `${plan.toolPrefix}${sanitizeToolName(name)}`;
}

function mcpServerKey(plan: McpServerPlan): string {
  return `${plan.pluginId}:${plan.serverName}`;
}

function mcpRuntimeId(cwd: string, plan: McpServerPlan): string {
  const identity = JSON.stringify({
    cwd: pathKey(cwd),
    projectId: plan.projectId,
    pluginId: plan.pluginId,
    pluginPath: pathKey(plan.pluginPath),
    serverName: plan.serverName,
    secrets: plan.secrets,
    config: plan.config
  });
  return `mcp:${createHash("sha256").update(identity).digest("hex").slice(0, 32)}`;
}

function mcpIdleTimeoutMs(plan: McpServerPlan): number {
  const value = plan.config.idleTimeoutMs;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : defaultIdleTimeoutMs;
}

function mcpRequestTimeoutMs(plan: McpServerPlan, toolName: string): number {
  const toolTimeout = plan.config.toolTimeouts?.[toolName];
  if (typeof toolTimeout === "number" && Number.isFinite(toolTimeout) && toolTimeout > 0) return toolTimeout;
  const requestTimeout = plan.config.requestTimeoutMs;
  return typeof requestTimeout === "number" && Number.isFinite(requestTimeout) && requestTimeout > 0
    ? requestTimeout
    : defaultRequestTimeoutMs;
}

async function waitForMcpRestart(
  plan: McpServerPlan,
  state: { failures: number; nextAttemptAt: number } | undefined
): Promise<void> {
  if (!state) return;
  const maxAttempts = plan.config.restartMaxAttempts ?? defaultRestartMaxAttempts;
  if (state.failures > maxAttempts) {
    throw new Error(`MCP worker restart limit reached: ${plan.serverName} (${maxAttempts} retries)`);
  }
  const delayMs = state.nextAttemptAt - Date.now();
  if (delayMs > 0) await delay(delayMs);
}

function recordMcpRestartFailure(
  plan: McpServerPlan,
  states: Map<string, { failures: number; nextAttemptAt: number }>,
  key: string
): void {
  const failures = (states.get(key)?.failures ?? 0) + 1;
  const baseDelay = plan.config.restartBackoffMs ?? defaultRestartBackoffMs;
  states.set(key, {
    failures,
    nextAttemptAt: Date.now() + Math.min(30_000, baseDelay * (2 ** Math.max(0, failures - 1)))
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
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
