import { createHash, randomUUID } from "node:crypto";
import { closeSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openResultDirectory } from "../../project-temp-results.ts";
import { resultDay, resultDirectory, resultRetention } from "../../project-temp-layout.ts";
import { pathKey } from "../../path-utils.ts";
import type { CallToolResult, Progress } from "@modelcontextprotocol/sdk/types.js";
import { createMcpConnection, connectMcpConnection, isMcpTimeout, isMcpConnectionClosed, type HostMcpConnection } from "../../mcp-client.ts";
import { createMcpAuthorizer } from "../../mcp-authorization.ts";
import { listMcpToolMetadata, qualifiedMcpToolName } from "../../mcp-tool-definition.ts";
import { McpToolCatalog, deferredToolCallName, prepareMcpArguments, toJsonValue, type McpToolExecutor } from "../../mcp-tool-catalog.ts";
export { resolveExactDeferredToolReferences, searchDeferredTools } from "../../mcp-tool-catalog.ts";
import type { McpServerPlan } from "../../mcp-plan.ts";
import { writeMcpToolCache } from "../../mcp-cache.ts";
import type { UiMcpToolConfig } from "../../types.ts";
import { mcpWireDefinition } from "../../mcp-tool-definition.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  collectSensitiveValues,
  externalizeMcpSensitiveValues,
  hydrateMcpSensitiveValues,
  mcpSecretReferencePrefix,
  redactMcpText,
  redactMcpValue
} from "../../mcp-security.ts";
import {
  acquireSharedMcpRuntimeTask,
  forgetSharedMcpRuntime,
  releaseSharedMcpRuntimesForOwner,
  stopSharedMcpRuntime
} from "../../mcp-runtime-coordinator.ts";
import { registerMcpRuntime, waitForMcpProcessExit } from "../../mcp-runtime-registry.ts";
import { secretBroker, type SecretPermission } from "../../secret-broker.ts";
import { agentDir, runtimeDir } from "../../paths.ts";
import { currentProjectAgent } from "../../agent-context.ts";
import { createMcpWorkerEnvironment } from "../../mcp-worker-env.ts";
import { currentSecurityContext, withSecurityContext } from "../../security/context.ts";
import { watchDependencyPreparation } from "../../extension-preparation-events.ts";

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = Record<string, unknown>;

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
export const MCP_SINGLE_RESULT_MAX_BYTES = 50 * 1024;
export const MCP_TURN_RESULT_MAX_BYTES = 128 * 1024;
const mcpTurnBudgetRatio = 0.16;
const mcpTurnBudgetMinBytes = 16 * 1024;

class McpBusinessError extends Error {}

export default function pinoryMcpBridge(pi: ExtensionAPI, plans: readonly McpServerPlan[]) {
  const sensitiveToolSchemas = new Map<string, JsonValue>();
  const sensitiveValues = new Map<string, unknown>();
  const restartStates = new Map<string, { failures: number; nextAttemptAt: number }>();
  const catalog = new McpToolCatalog(pi);
  const instanceId = randomUUID();
  let generation = 0;
  let ownerId = `${instanceId}:0`;
  let currentCwd = process.cwd();
  let currentSessionId: string | undefined;
  let sourceAgentId: string | undefined;
  let resultBudget: McpResultBudget = createMcpResultBudget();
  let secretTaskId: string | undefined;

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
    sourceAgentId = currentProjectAgent(ctx.cwd)?.agentId;
    currentSessionId = ctx.sessionManager?.getSessionId?.();
    resultBudget = createMcpResultBudget(ctx.model?.contextWindow);
    await releaseSharedMcpRuntimesForOwner(previousOwnerId);
    catalog.reset();
    sensitiveToolSchemas.clear();
    sensitiveValues.clear();
    restartStates.clear();
    for (const serverPlan of plans) {
      catalog.add({ plan: serverPlan, tools: serverPlan.config.tools,
        discover: async signal => {
          signal?.throwIfAborted();
          let lease: Awaited<ReturnType<typeof getMcpServer>> | undefined;
          try {
            lease = await getMcpServer(serverPlan);
            signal?.throwIfAborted();
            const server = lease.value;
            const tools = await listMcpToolMetadata(server.connection, { signal,
              timeout: serverPlan.config.requestTimeoutMs ?? defaultRequestTimeoutMs });
            signal?.throwIfAborted();
            restartStates.delete(mcpServerKey(serverPlan));
            try { writeMcpToolCache(serverPlan, tools); }
            catch { /* A cache write must not prevent use of an available extension. */ }
            return tools;
          } catch (error) {
            signal?.throwIfAborted();
            const message = redactMcpText(formatError(error), [
              ...collectSensitiveValues(serverPlan.config.env, undefined),
              ...collectSensitiveValues(serverPlan.config.headers, undefined),
              ...(lease?.value.sensitiveValues ?? []),
            ]);
            lease?.value.updateRuntimeError?.(message);
            throw new Error(`无法读取扩展服务「${serverPlan.pluginName} / ${serverPlan.serverName}」的工具清单：${message}`);
          } finally {
            if (lease) {
              scheduleMcpIdleStop(lease.value);
              lease.release();
            }
          }
        },
        execute(tool) {
          sensitiveToolSchemas.set(qualifiedMcpToolName(serverPlan, tool.name), tool.inputSchema);
          return createMcpToolExecutor(serverPlan, tool, sensitiveValues, () => getMcpServer(serverPlan),
            scheduleMcpIdleStop, () => restartStates.delete(mcpServerKey(serverPlan)), () => currentCwd,
            () => currentSessionId, () => resultBudget, () => secretTaskId);
        },
      });
    }
    catalog.activate();
  });

  pi.on("session_shutdown", async () => {
    endSecretTask();
    const previousOwnerId = ownerId;
    generation += 1;
    ownerId = `${instanceId}:${generation}`;
    await releaseSharedMcpRuntimesForOwner(previousOwnerId);
    catalog.reset();
    sensitiveToolSchemas.clear();
    sensitiveValues.clear();
    restartStates.clear();
    resultBudget = createMcpResultBudget();
  });

  pi.on("message_end", async (event) => {
    const message = externalizeSensitiveToolCalls(event.message, sensitiveToolSchemas, sensitiveValues);
    return message === event.message ? undefined : { message: message as typeof event.message };
  });

  async function getMcpServer(plan: McpServerPlan): Promise<{ value: ActiveMcpServer; release(): void }> {
    const key = mcpServerKey(plan);
    await waitForMcpRestart(plan, restartStates.get(key));

    const serverGeneration = generation;
    const serverOwnerId = ownerId;
    const serverCwd = currentCwd;
    const ownerAgentId = plan.config.transport === "stdio" && plan.projectId ? sourceAgentId : undefined;
    const runtimeId = mcpRuntimeId(serverCwd, plan, ownerAgentId);
    try {
      const lease = await acquireSharedMcpRuntimeTask({
        id: runtimeId,
        ownerId: serverOwnerId,
        scope: pathKey(serverCwd),
        start: () => startMcpServer(plan, runtimeId, serverCwd, currentSessionId, ownerAgentId, () => {
          recordMcpRestartFailure(plan, restartStates, key);
        }),
        stop: stopMcpServer
      });
      if (serverGeneration !== generation || serverOwnerId !== ownerId) {
        lease.release();
        await releaseSharedMcpRuntimesForOwner(serverOwnerId);
        throw new Error(`MCP server was closed before it finished starting: ${plan.serverName}`);
      }
      clearMcpIdleTimer(lease.value);
      return lease;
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

async function startMcpServer(
  plan: McpServerPlan,
  runtimeId: string,
  cwd: string,
  sessionId: string | undefined,
  ownerAgentId: string | undefined,
  onCrashed: () => void
): Promise<ActiveMcpServer> {
  const configSensitiveValues = [
    ...collectSensitiveValues(plan.config.env, undefined),
    ...collectSensitiveValues(plan.config.headers, undefined)
  ];
  const brokerEnv = createSecretBrokerEnvironment(plan, runtimeId, cwd, ownerAgentId);
  const workerEnv = createMcpWorkerEnvironment(plan.config.env, {
    ...brokerEnv,
    PINORY_AGENT_DIR: agentDir,
    PINORY_PROJECT_DIR: cwd,
    PINORY_RUNTIME_DIR: runtimeDir
  });
  const executionConstraints = {
    cwd: plan.config.cwd ?? (plan.extensionKind ? undefined : cwd),
    network: plan.config.transport === "stdio" ? undefined : "allow" as const,
    // A connection deadline belongs to connect(), never to later tool calls.
    // Each invocation supplies its own execution budget and cancellation signal.
    maxOutputBytes: 4 * 1024 * 1024,
    allowedEnvironment: Object.keys(workerEnv)
  };
  let server: ActiveMcpServer | undefined;
  let runtime: ReturnType<typeof registerMcpRuntime> | undefined;
  let connection: HostMcpConnection | undefined;
  const revokeBroker = brokerEnv ? () => secretBroker().revokeRuntime(runtimeId) : undefined;
  const brokerToken = brokerEnv?.PINORY_SECRET_BROKER_TOKEN;
  if (brokerToken) configSensitiveValues.push(brokerToken);
  try {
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
    const registered = runtime = registerMcpRuntime({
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
    const connected = connection = await createMcpConnection(plan.config, workerEnv, {
      agentDir: plan.agentDir,
      extensionKind: plan.extensionKind, extensionId: plan.pluginId,
      projectDir: cwd,
      sessionId,
      authorization,
      authorize,
      constraints: executionConstraints
    });
    const active: ActiveMcpServer = server = {
      runtimeId, plan, connection: connected, idleTimer: undefined, closing: false,
      sensitiveValues: new Set(configSensitiveValues),
      revokeSecretBrokerRuntime: revokeBroker,
      unregisterRuntime: registered.unregister,
      updateRuntimeError: lastError => registered.update({ lastError }),
      addRuntimeSensitiveValues: registered.addSensitiveValues,
    };
    connected.onstderr = chunk => registered.appendStderr(chunk);
    await connectMcpConnection(
      connected,
      plan.config.connectionTimeoutMs ?? defaultConnectionTimeoutMs,
      `MCP server connection timed out: ${plan.serverName}`
    );
    registered.update({ status: "running", pid: connected.pid });
    observeMcpServer(active, {
      onClosed(error) {
        if (active.closing) return;
        revokeBroker?.();
        forgetSharedMcpRuntime(active.runtimeId, active);
        onCrashed();
        void active.unregisterRuntime?.("crashed", error);
      }
    });
    return active;
  } catch (error) {
    const failedPid = connection?.pid;
    if (failedPid) runtime?.update({ pid: failedPid });
    revokeBroker?.();
    await connection?.close().catch(() => {});
    await runtime?.unregister("crashed", redactMcpText(formatError(error), configSensitiveValues));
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
  server.connection.onclose = error => {
    previousClose?.(error);
    handlers.onClosed(error?.message);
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

function createMcpToolExecutor(
  plan: McpServerPlan,
  tool: UiMcpToolConfig,
  secrets: ReadonlyMap<string, unknown>,
  getServer: () => Promise<{ value: ActiveMcpServer; release(): void }>,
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
      const preparingAt = Date.now();
      const stopWatching = plan.extensionKind && onUpdate && watchDependencyPreparation(projectDir, plan.extensionKind, plan.pluginId, state => {
        if (!state || state.failure || signal?.aborted) return;
        const { phase, progress } = state;
        const message = progress?.stage === "packages" ? `Downloading dependencies: ${progress.completed}/${progress.total}`
          : progress?.stage === "runtime" ? `Downloading runtime: ${progress.received} bytes`
          : progress?.stage === "extracting" ? "Unpacking runtime"
          : progress?.stage === "installing" ? "Installing dependencies"
          : progress?.stage === "checking" ? "Checking dependencies"
          : progress?.stage === "lock-mismatch" ? `Dependency lock mismatch: ${progress.name}`
          : phase === "approval" ? "Checking installation permissions" : phase === "offline" ? "Preparing packaged dependencies" : "Preparing runtime dependencies";
        onUpdate(mcpProgressResult(plan, tool.name, { status: "running", elapsedMs: Date.now() - preparingAt, message }));
      });
      const serverLease = await getServer().finally(() => stopWatching?.());
      const server = serverLease.value;
      if (signal?.aborted || startedTaskId !== getSecretTaskId()) { serverLease.release(); throw new Error("MCP tool call task ended before it started"); }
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
            toolDefinition: mcpWireDefinition(tool),
            signal,
            onprogress(progress: any) {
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
        serverLease.release();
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
    const argumentKey = isObject(block.arguments) ? "arguments" : isObject(block.input) ? "input" : undefined;
    if (!argumentKey) return block;
    const envelope = block[argumentKey] as JsonObject;
    const nested = toolName === deferredToolCallName && typeof envelope.name === "string";
    const schema = schemas.get(nested ? String(envelope.name) : toolName);
    if (!schema) return block;
    const rawArguments = nested ? envelope.arguments : envelope;
    const nextArguments = externalizeMcpSensitiveValues(rawArguments, schema, (secret) => {
      const reference = `${mcpSecretReferencePrefix}${randomUUID()}`;
      secrets.set(reference, secret);
      return reference;
    });
    if (JSON.stringify(nextArguments) === JSON.stringify(rawArguments)) return block;
    changed = true;
    return { ...block, [argumentKey]: nested ? { ...envelope, arguments: nextArguments } : nextArguments };
  });
  return changed ? { ...message, content } : message;
}

function normalizeCallToolResult(result: unknown): CallToolResult {
  if (isObject(result) && Array.isArray(result.content)) return result as CallToolResult;
  return {
    content: [{ type: "text", text: JSON.stringify(result) }]
  };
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
    }, serialized);
  } catch (error) {
    artifactError = formatError(error);
  }

  const previewBudget = Math.max(0, Math.min(resultLimit, remainingBytes));
  const markerPrefix = [
    "[MCP result truncated before model context]",
    `Original size: ${formatByteCount(originalBytes)}.`,
    artifactPath ? `Full result: ${artifactPath}\nTemporary file, retained for ${resultRetention / resultDay} days.` : "Full result file: unavailable"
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
  value: { pluginId: string; serverName: string; toolName: string },
  serializedResult: string
): string {
  const fileName = `mcp-result-${randomUUID()}.json`;
  const metadata = JSON.stringify({
    version: 1,
    createdAt: new Date().toISOString(),
    pluginId: value.pluginId,
    serverName: value.serverName,
    toolName: value.toolName
  });
  const directory = openResultDirectory(cwd, "mcp-results", true);
  const target = join(directory.path, fileName);
  const temporary = join(directory.path, `.${fileName}.${process.pid}.tmp`);
  try {
    const fd = openSync(temporary, "wx", 0o600);
    try {
      // Avoid a second full-size string or UTF-8 buffer when saving the artifact.
      writeFileSync(fd, `${metadata.slice(0, -1)},"result":`);
      for (let start = 0; start < serializedResult.length;) {
        let end = Math.min(start + 1024 * 1024, serializedResult.length);
        const last = serializedResult.charCodeAt(end - 1), next = serializedResult.charCodeAt(end);
        if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end++;
        writeFileSync(fd, serializedResult.slice(start, end));
        start = end;
      }
      writeFileSync(fd, "}\n");
    } finally { closeSync(fd); }
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  } finally { directory.close(); }
  return `${resultDirectory("mcp-results")}/${fileName}`;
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
  if (value.length <= maxBytes && Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  if (maxBytes <= 0) return "";
  const notice = "\n... excerpt shortened ...\n";
  const noticeBytes = Buffer.byteLength(notice, "utf8");
  // UTF-8 uses at least one byte per code unit. Include one extra unit so
  // slicing the source cannot change a surrogate pair at the byte boundary.
  const head = (bytes: number) => Buffer.from(value.slice(0, bytes + 1), "utf8").subarray(0, bytes).toString("utf8");
  if (maxBytes <= noticeBytes) return head(maxBytes);
  const contentBytes = maxBytes - noticeBytes;
  const headBytes = Math.ceil(contentBytes / 2);
  const tailBytes = contentBytes - headBytes;
  const tail = Buffer.from(value.slice(-(tailBytes + 1)), "utf8");
  return `${head(headBytes)}${notice}${tail.subarray(tail.length - tailBytes).toString("utf8")}`;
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
  const cancellation = isObject(error) && error.cancellationAcknowledged === true
    ? "Worker acknowledged termination; earlier actions were not rolled back."
    : "Cancellation was sent; server termination was not confirmed; background state is unknown.";
  if (isMcpTimeout(error)) {
    return new Error(`MCP client timed out after ${context.timeoutMs} ms: ${context.serverName}/${context.toolName}. ${cancellation} Upstream: ${upstream}`);
  }
  if (context.aborted || isAbortError(error)) {
    return new Error(`MCP tool cancelled: ${context.serverName}/${context.toolName}. ${cancellation} Upstream: ${upstream}`);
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

function createSecretBrokerEnvironment(
  plan: McpServerPlan,
  runtimeId: string,
  projectPath: string,
  ownerAgentId?: string,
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
    agentId: ownerAgentId,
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

function mcpServerKey(plan: McpServerPlan): string {
  return `${plan.extensionKind ?? "core"}:${plan.pluginId}:${plan.serverName}`;
}

function mcpRuntimeId(cwd: string, plan: McpServerPlan, agentId?: string): string {
  // Discovering a schema does not change the worker that produced it.
  const { tools: _tools, ...config } = plan.config;
  const identity = JSON.stringify({
    agentDir: plan.agentDir,
    extensionKind: plan.extensionKind,
    cwd: pathKey(cwd),
    projectId: plan.projectId,
    agentId,
    pluginId: plan.pluginId,
    pluginPath: pathKey(plan.pluginPath),
    manifestFingerprint: plan.manifestFingerprint,
    serverName: plan.serverName,
    secrets: plan.secrets,
    config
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

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
