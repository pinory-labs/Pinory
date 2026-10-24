import { createHash, randomUUID } from "node:crypto";
import { modelVisibleMcpTool } from "../../../shared/mcp-policy.ts";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { pathKey } from "../../path-utils.ts";
import type { CallToolResult, Progress } from "@modelcontextprotocol/sdk/types.js";
import { createMcpConnection, isMcpTimeout, isMcpConnectionClosed, type HostMcpConnection } from "../../mcp-client.ts";
import { createMcpAuthorizer } from "../../mcp-authorization.ts";
import type { UiMcpServerConfig } from "../../types.ts";
import { createToolSearchExtension, type ExtensionAPI, type ToolDefinition } from "@earendil-works/pi-coding-agent";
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
import { agentDir, runtimeDir } from "../../paths.ts";
import { createMcpWorkerEnvironment } from "../../mcp-worker-env.ts";
import { currentSecurityContext, withSecurityContext } from "../../security/context.ts";

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = Record<string, unknown>;

type McpTransportKind = "stdio" | "sse" | "streamable-http";

type McpServerConfig = {
  transport: McpTransportKind;
  protocolVersion?: UiMcpServerConfig["protocolVersion"];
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
  _meta?: Record<string, unknown>;
  name: string;
  title?: string;
  description?: string;
  inputSchema: JsonValue;
};

type McpServerPlan = {
  agentDir?: string;
  extensionKind?: "app" | "plugin";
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
  diagnostics: import("../../mcp-plan.ts").McpServerDiagnostic[];
};

type ActiveMcpServer = {
  runtimeId: string;
  plan: McpServerPlan;
  connection: HostMcpConnection;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
  closing: boolean;
  closePromise?: Promise<void>;
  sensitiveValues: Set<string>;
  unregisterRuntime?: (status: "stopped" | "crashed", lastError?: string) => Promise<void>;
  updateRuntimeError?: (lastError: string) => void;
  addRuntimeSensitiveValues?: (values: string[]) => void;
  revokeSecretBrokerRuntime?: () => void;
};

type McpToolExecutor = Parameters<ExtensionAPI["registerTool"]>[0]["execute"];

type McpToolCatalogEntry = {
  name: string;
  localName: string;
  description: string;
  pluginId: string;
  pluginName: string;
  serverName: string;
  deferred: boolean;
};

type McpModelToolResult = Awaited<ReturnType<McpToolExecutor>>;

export type McpResultBudget = {
  usedBytes: number;
  maxBytes: number;
};

const defaultConnectionTimeoutMs = 15_000;
const defaultRequestTimeoutMs = 60_000;
const defaultIdleTimeoutMs = 3 * 60_000;
const defaultRestartMaxAttempts = 2;
const defaultRestartBackoffMs = 500;
const deferredToolSearchName = "pinory_search_tools";
const defaultDeferredToolSearchLimit = 3;
const maxDeferredToolSearchLimit = 6;
export const MCP_SINGLE_RESULT_MAX_BYTES = 50 * 1024;
export const MCP_TURN_RESULT_MAX_BYTES = 128 * 1024;
const mcpTurnBudgetRatio = 0.16;
const mcpTurnBudgetMinBytes = 16 * 1024;
const mcpResultArtifactMaxAgeMs = 7 * 24 * 60 * 60 * 1000;
const mcpResultArtifactDirectory = join(".pi", "tmp", "mcp-results");

class McpBusinessError extends Error {}

export default function pinoryMcpBridge(pi: ExtensionAPI) {
  const registeredTools = new Set<string>();
  const sensitiveToolSchemas = new Map<string, JsonValue>();
  const sensitiveValues = new Map<string, unknown>();
  const restartStates = new Map<string, { failures: number; nextAttemptAt: number }>();
  let toolCatalog: McpToolCatalogEntry[] = [];
  let unavailableServers: McpRuntimePlan["diagnostics"] = [];
  const instanceId = randomUUID();
  let generation = 0;
  let ownerId = `${instanceId}:0`;
  let currentCwd = process.cwd();
  let currentSessionId: string | undefined;
  let resultBudget: McpResultBudget = createMcpResultBudget();
  let secretTaskId: string | undefined;
  let promptGuidanceInstalled = false;

  function endSecretTask() {
    if (secretTaskId) globalThis.__pinorySecretBroker?.revokeTask(secretTaskId);
    secretTaskId = undefined;
  }

  pi.on("agent_start", () => {
    endSecretTask();
    secretTaskId = randomUUID();
  });
  pi.on("agent_end", endSecretTask);

  pi.on("turn_start", (_event, ctx) => {
    resultBudget = createMcpResultBudget(ctx.model?.contextWindow);
  });

  pi.on("session_start", async (_event, ctx) => {
    endSecretTask();
    const previousOwnerId = ownerId;
    generation += 1;
    ownerId = `${instanceId}:${generation}`;
    currentCwd = ctx.cwd;
    currentSessionId = ctx.sessionManager?.getSessionId?.();
    promptGuidanceInstalled = false;
    resultBudget = createMcpResultBudget(ctx.model?.contextWindow);
    cleanupMcpResultArtifacts(currentCwd);
    await releaseSharedMcpRuntimesForOwner(previousOwnerId);
    registeredTools.clear();
    sensitiveToolSchemas.clear();
    sensitiveValues.clear();
    restartStates.clear();
    toolCatalog = [];
    unavailableServers = [];
    const plan = readRuntimePlan(ctx.cwd);
    if (!plan) return;
    unavailableServers = plan.diagnostics;
    for (const diagnostic of unavailableServers) {
      ctx.ui?.notify(`扩展工具暂不可用 [${diagnostic.extensionKind}:${diagnostic.pluginId}/${diagnostic.serverName}]：${diagnostic.error}`, "warning");
    }

    for (const serverPlan of plan.servers) {
      const tools = await resolveMcpToolsForSession(serverPlan);
      for (const tool of tools) {
        if (!modelVisibleMcpTool(tool)) continue;
        const qualifiedName = qualifiedMcpToolName(serverPlan, tool.name);
        sensitiveToolSchemas.set(qualifiedName, tool.inputSchema);
        const execute = createMcpToolExecutor(
          serverPlan,
          tool,
          sensitiveValues,
          async () => getMcpServer(serverPlan),
          scheduleMcpIdleStop,
          () => restartStates.delete(mcpServerKey(serverPlan)),
          () => currentCwd,
          () => currentSessionId,
          () => resultBudget,
          () => secretTaskId
        );
        toolCatalog.push({
          name: qualifiedName,
          localName: tool.name,
          description: tool.description ?? tool.title ?? tool.name,
          pluginId: serverPlan.pluginId,
          pluginName: serverPlan.pluginName,
          serverName: serverPlan.serverName,
          deferred: serverPlan.config.toolLoading === "deferred"
        });
        registerMcpTool(pi, registeredTools, serverPlan, tool, execute);
      }
    }
    const deferredCatalog = toolCatalog.filter((tool) => tool.deferred);
    const deferredNames = new Set(deferredCatalog.map((tool) => tool.name));
    if (deferredNames.size > 0) {
      registerDeferredToolSearch(pi, registeredTools, deferredCatalog);
      const initialTools = pi.getActiveTools().filter((name) => !deferredNames.has(name));
      pi.setActiveTools([...new Set([...initialTools, deferredToolSearchName])]);
    }
  });

  pi.on("before_agent_start", (event) => {
    if (event.messageType === "user") activateReferencedDeferredTools(pi, toolCatalog, event.prompt);
    if (!toolCatalog.length && !unavailableServers.length) return;
    if (promptGuidanceInstalled) return;
    promptGuidanceInstalled = true;
    const discovery = registeredTools.has(deferredToolSearchName)
      ? "未提供的能力先用 pinory_search_tools 按本地工具名或能力搜索，再使用返回的准确全名调用。"
      : "请使用本轮工具列表中的准确名称。";
    const unavailable = unavailableServers.length
      ? `\n以下扩展服务初始化失败，其工具本轮不可用。涉及这些能力时说明错误，不声称已执行：\n${unavailableServers.map(item => `[${item.extensionKind}:${item.pluginId}/${item.serverName}] ${item.error}`).join("\n")}`
      : "";
    const sections = event.systemPromptOptions?.sections;
    if (!sections) return;
    sections.pinory_mcp = `扩展工具以本轮工具列表为准。历史会话和 Skill 中的名称不能代替当前注册名；${discovery}Tool not found 表示该名称不可调用，不表示浏览器或 MCP 服务断开；不要反复调用同一失效名称。${unavailable}`;
  });

  pi.on("context", (event) => {
    // Unknown calls bypass Pi's tool_result hook. Supply recovery guidance in
    // model context without rewriting history or registering obsolete aliases.
    for (let index = event.messages.length - 1; index >= 0; index -= 1) {
      const message = event.messages[index]!;
      if (message.role === "user" || message.role === "toolResult" && !message.isError) break;
      if (message.role !== "toolResult" || !message.isError || !message.toolName.startsWith("mcp__")) continue;
      if (toolResultText(message.content).trim() !== `Tool ${message.toolName} not found`) continue;
      const matches = searchDeferredTools(toolCatalog, message.toolName);
      const discovery = registeredTools.has(deferredToolSearchName)
        ? "先用 pinory_search_tools 搜索并激活所需工具，按返回的准确名称调用。"
        : "请按本轮工具列表中的准确名称调用。";
      const guidance = `${matches.length ? `当前候选工具：${matches.join(", ")}。` : ""}${discovery}不要重试这个未注册名称。`;
      const messages = [...event.messages];
      messages[index] = { ...message, content: [...message.content, { type: "text", text: guidance }] };
      return { messages };
    }
  });

  pi.on("tool_result", (event) => {
    if (event.toolName !== "read" || !isSkillPath(event.input.path ?? event.input.file_path)) return;
    activateReferencedDeferredTools(pi, toolCatalog, toolResultText(event.content));
  });

  pi.on("session_shutdown", async () => {
    endSecretTask();
    const previousOwnerId = ownerId;
    generation += 1;
    ownerId = `${instanceId}:${generation}`;
    await releaseSharedMcpRuntimesForOwner(previousOwnerId);
    registeredTools.clear();
    sensitiveToolSchemas.clear();
    sensitiveValues.clear();
    restartStates.clear();
    toolCatalog = [];
    unavailableServers = [];
    resultBudget = createMcpResultBudget();
    promptGuidanceInstalled = false;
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
        start: () => startMcpServer(plan, runtimeId, serverCwd, currentSessionId, () => {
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
  catalog: McpToolCatalogEntry[]
): void {
  const directory = buildDeferredPluginDirectory(catalog);

  if (!registeredTools.has(deferredToolSearchName)) {
    registeredTools.add(deferredToolSearchName);
    const nativeSearch = createToolSearchExtension();
    const catalogNames = new Set(catalog.map(tool => tool.name));
    // Search the live session registry, including native and already-active tools.
    // The MCP catalog adds local names and package metadata, not an allowlist.
    nativeSearch(new Proxy(pi, { get(target, key) {
      if (key === "getAllTools") return () => target.getAllTools().filter(tool => tool.exposure !== "hidden" && tool.name !== deferredToolSearchName);
      if (key !== "registerTool") return Reflect.get(target, key);
      return (nativeTool: ToolDefinition) => target.registerTool({
        name: deferredToolSearchName,
        exposure: nativeTool.exposure,
        reachesTools: () => "all",
        defaultActive: true,
        label: "搜索工具",
        description: `搜索当前会话的工具，包括原生插件、App、MCP 和已经启用的工具；未启用的匹配工具会被激活。指令或 Skill 提到准确工具名时，按该名称搜索；能力未知时按任务搜索。MCP 插件：${directory}`,
        parameters: Type.Object({
          query: Type.String({ description: "需要查找的能力或任务" }),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: maxDeferredToolSearchLimit }))
        }),
        constrainedSampling: preferJsonSchemaConstrainedSampling,
        async execute(_toolCallId, params, signal, onUpdate, ctx) {
          const limit = Math.min(maxDeferredToolSearchLimit, Math.max(1, params.limit ?? defaultDeferredToolSearchLimit));
          const query = params.query.trim().toLowerCase();
          const localQuery = query.includes("__") ? query.split("__").at(-1)! : query;
          const liveCatalog = target.getAllTools()
            .filter(tool => tool.exposure !== "hidden" && tool.name !== deferredToolSearchName)
            .map(tool => catalog.find(entry => entry.name === tool.name) ?? {
              name: tool.name, localName: tool.name, description: tool.description ?? "",
              pluginId: tool.sourceInfo?.path ?? "", pluginName: "", serverName: "", deferred: false
            });
          const matches = searchDeferredTools(liveCatalog, params.query, limit);
          const exact = liveCatalog.some(tool => tool.name.toLowerCase() === query || tool.localName.toLowerCase() === localQuery);
          const hasNativeMatch = matches.some(name => !catalogNames.has(name));
          if (!exact && !hasNativeMatch && !/[\p{Script=Han}]/u.test(query)) {
            const result = await nativeTool.execute(_toolCallId, { query: params.query, limit }, signal, onUpdate, ctx);
            if ((result.details as { loaded?: string[] } | undefined)?.loaded?.length) return result;
          }
          if (matches.length === 0) {
            return {
              content: [{ type: "text", text: `当前会话工具列表中未找到与“${params.query}”匹配的工具。搜索未命中不能判断插件是否启用、保险库是否解锁或服务是否运行。` }],
              details: { matches: [], added: [] }
            };
          }
          const active = pi.getActiveTools();
          const added = matches.filter((name) => !active.includes(name));
          pi.setActiveTools([...new Set([...active, ...added])]);
          const summaries = matches.map((name) => formatDeferredToolMatch(requireCatalogToolByName(liveCatalog, name)));
          return {
            content: [{ type: "text", text: summaries.join("\n") }],
            details: { matches, added }
          };
        }
      });
    } }));
  }
}

export function searchDeferredTools(
  catalog: Array<{
    name: string;
    description: string;
    localName?: string;
    pluginId?: string;
    pluginName?: string;
    serverName?: string;
  }>,
  query: string,
  limit = defaultDeferredToolSearchLimit
): string[] {
  const normalizedQuery = query.trim().toLowerCase();
  const terms = tokenizeToolSearch(normalizedQuery);
  if (!normalizedQuery || terms.length === 0) return [];
  return catalog
    .map((tool) => {
      const name = tool.name.toLowerCase();
      const localName = (tool.localName ?? tool.name).toLowerCase();
      const description = tool.description.toLowerCase();
      const plugin = `${tool.pluginName ?? ""} ${tool.pluginId ?? ""} ${tool.serverName ?? ""}`.toLowerCase();
      let score = name === normalizedQuery || localName === normalizedQuery
        ? 20
        : name.includes(normalizedQuery) || localName.includes(normalizedQuery)
          ? 10
          : 0;
      for (const term of terms) {
        if (name === term || localName === term) score += 8;
        else if (name.includes(term) || localName.includes(term)) score += 4;
        if (description.includes(term)) score += 1;
        if (plugin.includes(term)) score += 2;
      }
      return { name: tool.name, score };
    })
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.name.localeCompare(right.name))
    .slice(0, Math.min(maxDeferredToolSearchLimit, Math.max(1, Math.trunc(limit))))
    .map((item) => item.name);
}

function tokenizeToolSearch(value: string): string[] {
  const tokens = value.match(/[\p{L}\p{N}_]+/gu) ?? [];
  const expanded = [...tokens, ...tokens.flatMap(token => token.includes("__") ? token.split("__").filter(Boolean) : [])];
  for (const token of tokens) {
    const sequences = token.match(/[\p{Script=Han}]+/gu) ?? [];
    for (const sequence of sequences) {
      const chars = [...sequence];
      for (let index = 0; index < chars.length - 1; index += 1) {
        expanded.push(`${chars[index]}${chars[index + 1]}`);
      }
    }
  }
  return [...new Set(expanded)];
}

export function resolveExactDeferredToolReferences(
  catalog: Array<{ name: string; localName: string }>,
  text: string
): string[] {
  if (!text.trim()) return [];
  const matches: Array<{ name: string; index: number }> = [];
  for (const tool of catalog) {
    const aliases = [...new Set([tool.localName, tool.name])];
    let firstIndex = -1;
    for (const alias of aliases) {
      const escaped = escapeRegExp(alias);
      const patterns = [
        new RegExp(`(?:^|[^\\p{L}\\p{N}_])${escaped}\\s*\\(`, "u"),
        new RegExp(`\"tool\"\\s*:\\s*\"${escaped}\"`)
      ];
      for (const pattern of patterns) {
        const index = text.search(pattern);
        if (index >= 0 && (firstIndex < 0 || index < firstIndex)) firstIndex = index;
      }
    }
    if (firstIndex >= 0) matches.push({ name: tool.name, index: firstIndex });
  }
  return matches
    .sort((left, right) => left.index - right.index || left.name.localeCompare(right.name))
    .map((match) => match.name);
}

function activateReferencedDeferredTools(
  pi: ExtensionAPI,
  catalog: McpToolCatalogEntry[],
  text: string
): string[] {
  const deferredCatalog = catalog.filter((tool) => tool.deferred);
  if (deferredCatalog.length === 0 || !text.trim()) return [];
  const referenced = resolveExactDeferredToolReferences(deferredCatalog, text);
  if (referenced.length === 0) return [];
  const active = pi.getActiveTools();
  const added = referenced.filter((name) => !active.includes(name));
  if (added.length > 0) pi.setActiveTools([...new Set([...active, ...added])]);
  return added;
}

function isSkillPath(value: unknown): boolean {
  return typeof value === "string" && basename(value).toLowerCase() === "skill.md";
}

function toolResultText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => isObject(block) && block.type === "text" && typeof block.text === "string" ? block.text : "")
    .filter(Boolean)
    .join("\n");
}

function buildDeferredPluginDirectory(catalog: McpToolCatalogEntry[]): string {
  const plugins = new Map<string, { name: string; count: number }>();
  for (const tool of catalog) {
    const current = plugins.get(tool.pluginId);
    if (current) current.count += 1;
    else plugins.set(tool.pluginId, { name: compactDirectoryLabel(tool.pluginName || tool.pluginId), count: 1 });
  }
  return [...plugins.values()]
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((plugin) => `${plugin.name}(${plugin.count})`)
    .join("；");
}

function compactDirectoryLabel(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length <= 64 ? normalized : `${normalized.slice(0, 61)}...`;
}

function formatDeferredToolMatch(tool: McpToolCatalogEntry): string {
  return `${tool.localName} [${tool.name}] - ${tool.description}`;
}

function requireCatalogToolByName(catalog: McpToolCatalogEntry[], name: string): McpToolCatalogEntry {
  const tool = catalog.find((entry) => entry.name === name);
  if (!tool) throw new Error(`Deferred tool catalog entry disappeared: ${name}`);
  return tool;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
  sessionId: string | undefined,
  onCrashed: () => void
): Promise<ActiveMcpServer> {
  const configSensitiveValues = [
    ...collectSensitiveValues(plan.config.env, undefined),
    ...collectSensitiveValues(plan.config.headers, undefined)
  ];
  const brokerEnv = createSecretBrokerEnvironment(plan, runtimeId, cwd);
  const workerEnv = createMcpWorkerEnvironment(plan.config.env, {
    ...brokerEnv,
    PINORY_AGENT_DIR: agentDir,
    PINORY_PROJECT_DIR: cwd,
    PINORY_RUNTIME_DIR: runtimeDir
  });
  const executionConstraints = {
    cwd: plan.config.cwd ?? (plan.extensionKind ? undefined : cwd),
    network: plan.config.transport === "stdio" ? "deny" as const : "allow" as const,
    timeoutMs: plan.config.connectionTimeoutMs ?? defaultConnectionTimeoutMs,
    maxOutputBytes: 4 * 1024 * 1024,
    allowedEnvironment: Object.keys(workerEnv)
  };
  const authorize = createMcpAuthorizer(plan, cwd);
  const authorization = await authorize({
    projectDir: cwd,
    capability: "mcp-start",
    source: "mcp",
    operation: "start",
    networkHost: plan.config.url,
    resourceKind: plan.config.transport === "stdio" ? "command" : "network",
    resource: plan.config.transport === "stdio" ? plan.config.command : plan.config.url,
    command: plan.config.transport === "stdio" ? plan.config.command : undefined,
    usesSecret: Boolean(plan.secrets),
    sessionId,
    constraints: executionConstraints
  });
  let server: ActiveMcpServer | undefined;
  const runtime = registerMcpRuntime({
    id: runtimeId,
    ownerId: `shared:${runtimeId}`,
    cwd,
    pluginId: plan.pluginId,
    pluginPath: plan.pluginPath,
    extensionKind: plan.extensionKind,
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
  const brokerToken = brokerEnv?.PINORY_SECRET_BROKER_TOKEN;
  if (brokerToken) {
    configSensitiveValues.push(brokerToken);
    runtime.addSensitiveValues([brokerToken]);
  }
  const connection = await createMcpConnection(plan.config, workerEnv, {
    agentDir: plan.agentDir,
    extensionKind: plan.extensionKind, extensionId: plan.pluginId,
    projectDir: cwd,
    sessionId,
    authorization,
    authorize,
    constraints: executionConstraints
  });
  server = {
    runtimeId,
    plan,
    connection,
    idleTimer: undefined,
    closing: false,
    sensitiveValues: new Set(configSensitiveValues),
    revokeSecretBrokerRuntime: brokerEnv ? () => secretBroker().revokeRuntime(runtimeId) : undefined
  };
  server.unregisterRuntime = runtime.unregister;
  server.updateRuntimeError = (lastError) => runtime.update({ lastError });
  server.addRuntimeSensitiveValues = runtime.addSensitiveValues;
  connection.onstderr = (chunk) => runtime.appendStderr(chunk);
  try {
    await withTimeout(
      connection.connect(),
      plan.config.connectionTimeoutMs ?? defaultConnectionTimeoutMs,
      `MCP server connection timed out: ${plan.serverName}`
    );
    runtime.update({ status: "running", pid: connection.pid });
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
    const failedPid = connection.pid;
    if (failedPid) runtime.update({ pid: failedPid });
    server?.revokeSecretBrokerRuntime?.();
    await runtime.unregister("crashed", formatError(error));
    await connection.close().catch(() => {});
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
    const pid = server.connection.pid;
    await server.connection.close();
    if (pid && !(await waitForMcpProcessExit(pid))) {
      throw new Error(`MCP worker did not exit after shutdown: PID ${pid}`);
    }
    await server.unregisterRuntime?.("stopped");
  })();
  return server.closePromise;
}

function observeMcpServer(server: ActiveMcpServer, handlers: { onClosed: (error?: string) => void }): void {
  const previousClose = server.connection.onclose;
  const previousError = server.connection.onerror;
  server.connection.onclose = () => {
    previousClose?.();
    handlers.onClosed();
  };
  server.connection.onerror = (error) => {
    previousError?.(error);
    if (server.closing) return;
    server.updateRuntimeError?.(redactMcpText(error.message));
  };
}

function clearMcpIdleTimer(server: ActiveMcpServer): void {
  if (!server.idleTimer) return;
  clearTimeout(server.idleTimer);
  server.idleTimer = undefined;
}

function registerMcpTool(
  pi: ExtensionAPI,
  registeredTools: Set<string>,
  plan: McpServerPlan,
  tool: McpToolPlan,
  execute: McpToolExecutor
): void {
  const toolName = qualifiedMcpToolName(plan, tool.name);
  if (registeredTools.has(toolName)) return;
  registeredTools.add(toolName);

  pi.registerTool({
    name: toolName,
    label: tool.title ?? tool.name,
    description: tool.description ?? `MCP tool ${tool.name} from ${plan.serverName}`,
    exposure: plan.config.toolLoading === "deferred" ? "deferred" : "direct",
    namespace: { name: plan.toolPrefix.replace(/__$/, ""), aliases: [plan.pluginId, plan.serverName, plan.pluginName],
      description: `Tools from ${plan.pluginId} / ${plan.serverName}` },
    outputSchema: Unsafe({ type: "object", properties: { content: { type: "array", items: { type: "object" } },
      structuredContent: {}, isError: { type: "boolean" } }, required: ["content"], additionalProperties: true }),
    parameters: Unsafe(normalizeInputSchema(tool.inputSchema)),
    prepareArguments(args) {
      return prepareMcpArguments(args, tool.inputSchema);
    },
    execute
  });
}

function createMcpToolExecutor(
  plan: McpServerPlan,
  tool: McpToolPlan,
  secrets: ReadonlyMap<string, unknown>,
  getServer: () => Promise<ActiveMcpServer>,
  scheduleIdleStop: (server: ActiveMcpServer) => void,
  markServerHealthy: () => void,
  getCwd: () => string,
  getSessionId: () => string | undefined,
  getResultBudget: () => McpResultBudget,
  getSecretTaskId: () => string | undefined
): McpToolExecutor {
  return async (_toolCallId, params, signal, onUpdate) => {
    const projectDir = getCwd(), sessionId = getSessionId(), parent = currentSecurityContext();
    if (parent && pathKey(parent.projectDir) !== pathKey(projectDir)) throw new Error("MCP tool call belongs to another project");
    // Connections are shared; the return address belongs to this invocation.
    return withSecurityContext({ ...parent, projectDir, sessionId, signal: parent?.signal && signal ? AbortSignal.any([parent.signal, signal]) : signal ?? parent?.signal }, async () => {
      if (signal?.aborted) throw new Error("MCP tool call cancelled before it started");
      const preparedArguments = prepareMcpArguments(params, tool.inputSchema);
      const hydratedArguments = hydrateMcpSensitiveValues(preparedArguments, secrets);
      const toolArguments = isObject(hydratedArguments) ? hydratedArguments : {};
      await createMcpAuthorizer(plan, projectDir)({
        projectDir, capability: "mcp-invoke", source: "mcp", operation: "invoke",
        resource: `${plan.serverName}:${tool.name}`, sessionId, signal,
        usesSecret: collectSensitiveValues(toolArguments, tool.inputSchema).length > 0
      });
      const sensitivePlaintext = collectSensitiveValues(toolArguments, tool.inputSchema);
      const startedTaskId = getSecretTaskId();
      const server = await getServer();
      if (signal?.aborted || startedTaskId !== getSecretTaskId()) throw new Error("MCP tool call task ended before it started");
      const taskId = server.revokeSecretBrokerRuntime ? startedTaskId : undefined;
      if (taskId) secretBroker().registerTask(server.runtimeId, taskId);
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
        if (taskId) secretBroker().revokeTask(taskId, server.runtimeId);
        cancelling = true;
        onUpdate?.(mcpProgressResult(server.plan, tool.name, {
          status: "cancelling",
          message: "Cancelling",
          elapsedMs: Date.now() - startedAt
        }));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const result = await server.connection.callTool(
          {
            name: tool.name,
            arguments: toolArguments,
            ...(taskId ? { _meta: { pinorySecretTaskId: taskId } } : {})
          },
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
        const toolResult = toPiToolResult(normalized, server.plan, tool.name, redactionValues);
        const bounded = limitMcpResultForModel(toolResult, {
          cwd: projectDir,
          pluginId: plan.pluginId,
          serverName: plan.serverName,
          toolName: tool.name,
          budget: getResultBudget()
        });
        const details = isObject(bounded.details) ? bounded.details : {};
        return { ...bounded, structuredContent: toJsonValue({ content: bounded.content,
          ...(details.structuredContent !== undefined ? { structuredContent: details.structuredContent } : {}) }) };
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
    });
  };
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
    const rawArguments = block[argumentKey];
    const nextArguments = externalizeMcpSensitiveValues(rawArguments, schema, (secret) => {
      const reference = `${mcpSecretReferencePrefix}${randomUUID()}`;
      secrets.set(reference, secret);
      return reference;
    });
    if (JSON.stringify(nextArguments) === JSON.stringify(rawArguments)) return block;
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

function createMcpResultBudget(contextWindow?: number): McpResultBudget {
  if (typeof contextWindow !== "number" || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return { usedBytes: 0, maxBytes: MCP_TURN_RESULT_MAX_BYTES };
  }
  const estimatedContextBytes = contextWindow * 4;
  const maxBytes = Math.min(
    MCP_TURN_RESULT_MAX_BYTES,
    Math.max(mcpTurnBudgetMinBytes, Math.floor(estimatedContextBytes * mcpTurnBudgetRatio))
  );
  return { usedBytes: 0, maxBytes };
}

export type McpResultLimitOptions = {
  cwd: string;
  pluginId: string;
  serverName: string;
  toolName: string;
  budget: McpResultBudget;
};

export function limitMcpResultForModel(
  result: McpModelToolResult,
  options: McpResultLimitOptions
): McpModelToolResult {
  const serialized = JSON.stringify(result);
  const originalBytes = Buffer.byteLength(serialized, "utf8");
  const remainingBytes = Math.max(0, options.budget.maxBytes - options.budget.usedBytes);
  const resultLimit = Math.min(MCP_SINGLE_RESULT_MAX_BYTES, options.budget.maxBytes);
  if (originalBytes <= resultLimit && originalBytes <= remainingBytes) {
    options.budget.usedBytes += originalBytes;
    return result;
  }

  let artifactPath: string | undefined;
  let artifactError: string | undefined;
  try {
    artifactPath = writeMcpResultArtifact(options.cwd, {
      pluginId: options.pluginId,
      serverName: options.serverName,
      toolName: options.toolName,
      result
    });
  } catch (error) {
    artifactError = formatError(error);
  }

  const previewBudget = Math.max(0, Math.min(resultLimit, remainingBytes));
  const markerPrefix = [
    "[MCP result truncated before model context]",
    `Original size: ${formatByteCount(originalBytes)}.`,
    artifactPath ? `Full result: ${artifactPath}` : "Full result file: unavailable"
  ];
  if (artifactError) markerPrefix.push(`Artifact write failed: ${artifactError}`);
  const markerSuffix = "Use read on the full result path for targeted inspection.";
  const markerOverhead = Buffer.byteLength(`${markerPrefix.join("\n")}\n\n${markerSuffix}`, "utf8");
  const excerpt = extractMcpResultText(result);
  const excerptText = excerpt
    ? truncateUtf8HeadTail(excerpt, Math.max(0, previewBudget - markerOverhead))
    : "[MCP result contains non-text content; inspect the saved JSON file.]";
  const text = [markerPrefix.join("\n"), excerptText, markerSuffix].filter(Boolean).join("\n\n");
  const details = isObject(result.details) ? result.details : {};
  const modelDetails = Object.fromEntries(
    Object.entries(details).filter(([key]) => key !== "structuredContent")
  );
  const limitedResult: McpModelToolResult = {
    ...result,
    content: [{ type: "text" as const, text }],
    details: {
      ...modelDetails,
      mcpResultLimited: true,
      mcpResultOriginalBytes: originalBytes,
      mcpResultArtifactPath: artifactPath,
      mcpResultArtifactError: artifactError
    }
  };
  options.budget.usedBytes = Math.min(
    options.budget.maxBytes,
    options.budget.usedBytes + Buffer.byteLength(text, "utf8")
  );
  return limitedResult;
}

function writeMcpResultArtifact(
  cwd: string,
  value: { pluginId: string; serverName: string; toolName: string; result: McpModelToolResult }
): string {
  const directory = resolve(cwd, mcpResultArtifactDirectory);
  mkdirSync(directory, { recursive: true });
  cleanupMcpResultArtifacts(cwd);
  const fileName = `mcp-result-${randomUUID()}.json`;
  const target = join(directory, fileName);
  const temporary = join(directory, `.${fileName}.${process.pid}.tmp`);
  const payload = `${JSON.stringify({
    version: 1,
    createdAt: new Date().toISOString(),
    pluginId: value.pluginId,
    serverName: value.serverName,
    toolName: value.toolName,
    result: value.result
  }, null, 2)}\n`;
  try {
    writeFileSync(temporary, payload, { encoding: "utf8", mode: 0o600, flag: "wx" });
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return relative(cwd, target).split("\\").join("/");
}

function cleanupMcpResultArtifacts(cwd: string): void {
  const directory = resolve(cwd, mcpResultArtifactDirectory);
  const cutoff = Date.now() - mcpResultArtifactMaxAgeMs;
  try {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.startsWith("mcp-result-") || !entry.name.endsWith(".json")) continue;
      const filePath = join(directory, entry.name);
      try {
        if (statSync(filePath).mtimeMs < cutoff) rmSync(filePath, { force: true });
      } catch {
        // Best-effort cleanup must not block an MCP result.
      }
    }
  } catch {
    // The result directory is created lazily when the first large result arrives.
  }
}

function extractMcpResultText(result: McpModelToolResult): string {
  return result.content
    .map((item) => {
      if (item.type === "text" && typeof item.text === "string") return item.text;
      return "";
    })
    .filter(Boolean)
    .join("\n")
    .trim();
}

function truncateUtf8HeadTail(value: string, maxBytes: number): string {
  const source = Buffer.from(value, "utf8");
  if (source.length <= maxBytes) return value;
  if (maxBytes <= 0) return "";
  const notice = "\n... excerpt shortened ...\n";
  const noticeBytes = Buffer.byteLength(notice, "utf8");
  if (maxBytes <= noticeBytes) return source.subarray(0, maxBytes).toString("utf8");
  const contentBytes = maxBytes - noticeBytes;
  const headBytes = Math.ceil(contentBytes / 2);
  const tailBytes = contentBytes - headBytes;
  return `${source.subarray(0, headBytes).toString("utf8")}${notice}${source.subarray(source.length - tailBytes).toString("utf8")}`;
}

function formatByteCount(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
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
  if (isMcpTimeout(error)) {
    return new Error(`MCP client timed out after ${context.timeoutMs} ms: ${context.serverName}/${context.toolName}. Cancellation was sent; background state is unknown. Upstream: ${upstream}`);
  }
  if (isMcpConnectionClosed(error)) {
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
      servers: parsed.servers.filter(isMcpServerPlan),
      diagnostics: Array.isArray(parsed.diagnostics) ? parsed.diagnostics.filter(isMcpServerDiagnostic).map(item => ({ ...item, error: redactMcpText(item.error) })) : []
    };
  } catch {
    return undefined;
  }
}

function isMcpServerDiagnostic(value: unknown): value is McpRuntimePlan["diagnostics"][number] {
  return isObject(value) && (value.extensionKind === "app" || value.extensionKind === "plugin")
    && typeof value.pluginId === "string" && typeof value.serverName === "string" && typeof value.error === "string";
}

function runtimePlanFileForCwd(cwd: string): string {
  const planDir = process.env.PINORY_MCP_PLAN_DIR;
  if (!planDir) return "";
  const hash = createHash("sha1").update(pathKey(cwd)).digest("hex").slice(0, 16);
  return join(planDir, `${hash}.json`);
}

function isMcpServerPlan(value: unknown): value is McpServerPlan {
  if (!isObject(value) || !isObject(value.config)) return false;
  return (
    (value.extensionKind === undefined || value.extensionKind === "plugin" || value.extensionKind === "app") &&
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
  const brokerUrl = process.env.PINORY_SECRET_BROKER_URL;
  if (!brokerUrl) return undefined;
  // Secret access belongs to the current Agent execution context.  A worker
  // must receive a broker identity whenever it is started; a manifest is not a
  // second capability grant.  An optional declaration can still narrow the
  // provider/action set for a deliberately restricted extension.
  const declaredPermissions = readSecretPermissions(plan.secrets);
  const permissions: SecretPermission[] = declaredPermissions.length > 0
    ? declaredPermissions
    : [{ provider: "*", actions: ["*"] }];
  const token = secretBroker().registerRuntime({
    projectId: plan.projectId,
    projectPath,
    pluginId: plan.pluginId,
    runtimeId,
    chain: [{ kind: "project", id: projectPath }, ...(plan.extensionKind ? [{ kind: plan.extensionKind, id: plan.pluginId, label: plan.pluginName }] : [])],
    permissions
  });
  return {
    PINORY_SECRET_BROKER_URL: brokerUrl,
    PINORY_SECRET_BROKER_RUNTIME_ID: runtimeId,
    PINORY_SECRET_BROKER_TOKEN: token,
    PINORY_SECRET_BROKER_PROJECT_ID: plan.projectId,
    PINORY_SECRET_BROKER_PLUGIN_ID: plan.pluginId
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



function sanitizeToolName(name: string): string {
  return name.trim().replace(/[^a-zA-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "tool";
}

function qualifiedMcpToolName(plan: McpServerPlan, name: string): string {
  return `${plan.toolPrefix}${sanitizeToolName(name)}`;
}

function mcpServerKey(plan: McpServerPlan): string {
  return `${plan.extensionKind ?? "core"}:${plan.pluginId}:${plan.serverName}`;
}

function mcpRuntimeId(cwd: string, plan: McpServerPlan): string {
  const identity = JSON.stringify({
    agentDir: plan.agentDir,
    extensionKind: plan.extensionKind,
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
