import { projectMcpPlanDir } from "../../paths.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { listMcpRuntimes, stopMcpRuntimes } from "../../mcp-runtime-registry.ts";
import { pathKey } from "../../path-utils.ts";
import { SecretBroker, configureSecretBroker } from "../../secret-broker.ts";
import {
  limitMcpResultForModel,
  MCP_SINGLE_RESULT_MAX_BYTES,
  MCP_TURN_RESULT_MAX_BYTES
} from "./index.ts";
import mcpBridge from "./index.ts";
import { withSecurityContext } from "../../security/context.ts";
import { disposeExtensionModules } from "../../extension-module-host.ts";
import { writeProjectRuntimeSettings } from "../../project-settings.ts";
import { flushSecurityAuditLogs } from "../../security/audit.ts";

type Handler = (event: Record<string, unknown>, context: { cwd: string }) => unknown | Promise<unknown>;
type RegisteredTool = {
  name: string;
  promptSnippet?: string;
  constrainedSampling?: unknown;
  execute: (
    id: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    onUpdate?: (result: unknown) => void,
    context?: unknown
  ) => Promise<{ content: Array<{ type: string; text?: string }>; details?: unknown }>;
};

test("MCP bridge package calls keep connection and per-invocation budgets separate", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-mcp-package-budget-"));
  const planDir = projectMcpPlanDir(root), serverFile = join(root, "unused.mjs");
  mkdirSync(planDir, { recursive: true }); writeRuntimePlan(planDir, root, serverFile);
  const planFile = join(planDir, createHash("sha1").update(pathKey(root)).digest("hex").slice(0, 16) + ".json");
  const plan = JSON.parse(readFileSync(planFile, "utf8")), item = plan.servers[0], entry = join(item.pluginPath, "handler.mjs");
  const config = { transport: "streamable-http", protocolVersion: "2026-07-28", entry, handler: "handle",
    connectionTimeoutMs: 5000, requestTimeoutMs: 10000, tools: [{ name: "quick", inputSchema: { type: "object" } }] };
  item.config = config; writeFileSync(planFile, JSON.stringify(plan));
  writeFileSync(join(item.pluginPath, "plugin.json"), JSON.stringify({ id: "demo", name: "Demo", version: "1.0.0",
    mcp: { servers: { worker: { ...config, entry: "./handler.mjs" } } } }));
  writeFileSync(entry,
    'import {Server,createMcpHandler} from ' + JSON.stringify(import.meta.resolve("@modelcontextprotocol/server")) + ';' +
    'import {currentSecurityContext} from ' + JSON.stringify(new URL("../../security/context.ts", import.meta.url).href) + ';' +
    'export async function handle(request){return createMcpHandler(()=>{const server=new Server({name:"fixture",version:"1"},{supportedProtocolVersions:["2026-07-28"],capabilities:{tools:{}}});' +
    'server.setRequestHandler("tools/list",async()=>({tools:[{name:"quick",inputSchema:{type:"object"}}]}));' +
    'server.setRequestHandler("tools/call",async({params})=>{await new Promise(resolve=>setTimeout(resolve,params.arguments?.delayMs??80));return {content:[{type:"text",text:JSON.stringify({timeoutMs:currentSecurityContext()?.constraints?.timeoutMs})}]};});return server;},{legacy:"reject",keepAliveMs:0}).fetch(request);}');
  const extension = createTestExtension(); mcpBridge(extension.pi);
  try {
    await emit(extension.handlers, "session_start", {}, root);
    const quick = requireTool(extension.tools, "mcp__demo__worker__quick");
    const first = await quick.execute("first", { delayMs: 5200 });
    assert.deepEqual(JSON.parse(first.content[0]!.text!), {});
    const second = await withSecurityContext({ projectDir: root, constraints: { timeoutMs: 2500 } }, () => quick.execute("second", {}));
    assert.deepEqual(JSON.parse(second.content[0]!.text!), { timeoutMs: 2500 });
  } finally {
    await emit(extension.handlers, "session_shutdown", {}, root).catch(() => {});
    await disposeExtensionModules(); await flushSecurityAuditLogs();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("MCP bridge streams progress, honors per-tool timeout, cancels, and redacts sensitive values", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-mcp-bridge-"));
  const planDir = projectMcpPlanDir(root);
  const serverFile = join(root, "server.mjs");
  const previousPlanDir = process.env.PINORY_MCP_PLAN_DIR;
  mkdirSync(planDir, { recursive: true });
  writeFileSync(serverFile, testMcpServerSource(), "utf8");

  const handlers = new Map<string, Handler[]>();
  const tools: RegisteredTool[] = [];
  const pi = {
    on(name: string, handler: Handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    },
    registerTool(tool: RegisteredTool) {
      tools.push(tool);
    }
  } as unknown as ExtensionAPI;

  try {
    process.env.PINORY_MCP_PLAN_DIR = join(root, "foreign-plans");
    writeRuntimePlan(planDir, root, serverFile);
    mcpBridge(pi);
    await emit(handlers, "session_start", {}, root);
    const guidance: string[] = [];
    for (let round = 0; round < 4; round++) {
      for (const handler of handlers.get("before_agent_start") ?? []) {
        const event = { systemPromptOptions: { sections: {} as Record<string, string> } };
        await handler(event, { cwd: root });
        if (event.systemPromptOptions.sections.pinory_mcp) guidance.push(event.systemPromptOptions.sections.pinory_mcp);
      }
    }
    assert.equal(guidance.length, 4, "provide the MCP section every turn so Pi can diff it");
    assert.equal(new Set(guidance).size, 1);

    const quick = requireTool(tools, "mcp__demo__worker__quick");
    assert.equal(quick.promptSnippet, undefined);
    assert.equal(quick.constrainedSampling, undefined);
    const updates: unknown[] = [];
    const quickResult = await quick.execute("quick-1", { delayMs: 120 }, undefined, (update) => updates.push(update));
    assert.match(quickResult.content[0]?.text ?? "", /120/);
    assert.equal(updates.length > 1, true);
    assert.equal(JSON.stringify(updates).includes("halfway"), true);

    const slow = requireTool(tools, "mcp__demo__worker__slow");
    await assert.rejects(
      slow.execute("slow-1", { delayMs: 250 }),
      /client timed out after 60 ms.*background state is unknown/i
    );

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);
    await assert.rejects(
      quick.execute("quick-cancel", { delayMs: 250 }, controller.signal),
      /cancelled.*termination was not confirmed/i
    );

    const secretMessage = {
      role: "assistant",
      content: [{
        type: "toolCall",
        id: "secret-1",
        name: "mcp__demo__worker__secure",
        arguments: { password: "top-secret" }
      }]
    };
    const messageResult = await emit(handlers, "message_end", { message: secretMessage }, root) as {
      message?: { content?: Array<{ arguments?: Record<string, unknown> }> };
    } | undefined;
    const externalized = messageResult?.message?.content?.[0]?.arguments?.password;
    assert.equal(typeof externalized === "string" && externalized.startsWith("pinory-secret://"), true);

    const secure = requireTool(tools, "mcp__demo__worker__secure");
    const secureResult = await secure.execute("secure-1", { password: externalized });
    const secureText = secureResult.content[0]?.text ?? "";
    assert.equal(secureText.includes("top-secret"), false);
    assert.equal(secureText.includes("config-secret"), false);
    assert.equal(secureText.includes("[REDACTED]"), true);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
    const runtimeText = JSON.stringify(listMcpRuntimes({ cwd: root }));
    assert.equal(runtimeText.includes("top-secret"), false);
    assert.equal(runtimeText.includes("[REDACTED]"), true);
  } finally {
    await emit(handlers, "session_shutdown", {}, root).catch(() => {});
    if (previousPlanDir === undefined) delete process.env.PINORY_MCP_PLAN_DIR;
    else process.env.PINORY_MCP_PLAN_DIR = previousPlanDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test("two extension instances share one worker during concurrent first tool calls", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-mcp-shared-start-"));
  const planDir = projectMcpPlanDir(root);
  const serverFile = join(root, "server.mjs");
  const startMarker = join(root, "worker-starts.log");
  const previousPlanDir = process.env.PINORY_MCP_PLAN_DIR;
  const first = createTestExtension();
  const second = createTestExtension();
  mkdirSync(planDir, { recursive: true });
  writeFileSync(serverFile, testMcpServerSource(), "utf8");

  try {
    process.env.PINORY_MCP_PLAN_DIR = planDir;
    writeRuntimePlan(planDir, root, serverFile, startMarker);
    mcpBridge(first.pi);
    mcpBridge(second.pi);
    await Promise.all([
      emit(first.handlers, "session_start", {}, root),
      emit(second.handlers, "session_start", {}, root)
    ]);

    const firstTool = requireTool(first.tools, "mcp__demo__worker__quick");
    const secondTool = requireTool(second.tools, "mcp__demo__worker__quick");
    await Promise.all([
      firstTool.execute("shared-1", { delayMs: 120 }),
      secondTool.execute("shared-2", { delayMs: 120 })
    ]);

    const starts = readFileSync(startMarker, "utf8").trim().split(/\r?\n/).filter(Boolean);
    const runtimes = listMcpRuntimes({ cwd: root });
    assert.equal(starts.length, 1);
    assert.equal(runtimes.length, 1);
    assert.equal(String(runtimes[0]?.pid), starts[0]);

    await emit(first.handlers, "session_shutdown", {}, root);
    assert.equal(listMcpRuntimes({ cwd: root }).length, 1);
    await emit(second.handlers, "session_shutdown", {}, root);
    assert.equal(listMcpRuntimes({ cwd: root }).length, 0);
  } finally {
    await Promise.allSettled([
      emit(first.handlers, "session_shutdown", {}, root),
      emit(second.handlers, "session_shutdown", {}, root)
    ]);
    if (previousPlanDir === undefined) delete process.env.PINORY_MCP_PLAN_DIR;
    else process.env.PINORY_MCP_PLAN_DIR = previousPlanDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test("registry stop reconnects the current session on its next tool call", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-mcp-registry-restart-"));
  const planDir = projectMcpPlanDir(root);
  const serverFile = join(root, "server.mjs");
  const startMarker = join(root, "worker-starts.log");
  const previousPlanDir = process.env.PINORY_MCP_PLAN_DIR;
  const extension = createTestExtension();
  mkdirSync(planDir, { recursive: true });
  writeFileSync(serverFile, testMcpServerSource(), "utf8");

  try {
    process.env.PINORY_MCP_PLAN_DIR = planDir;
    writeRuntimePlan(planDir, root, serverFile, startMarker);
    mcpBridge(extension.pi);
    await emit(extension.handlers, "session_start", {}, root);

    const tool = requireTool(extension.tools, "mcp__demo__worker__quick");
    const firstResult = await tool.execute("before-replace", { delayMs: 20 });
    assert.match(firstResult.content[0]?.text ?? "", /20/);
    assert.equal(listMcpRuntimes({ cwd: root }).length, 1);

    await stopMcpRuntimes({ cwd: root, pluginId: "demo", pluginPath: join(root, ".pi", "extensions", "demo") }, "plugin-replace");
    assert.equal(listMcpRuntimes({ cwd: root }).length, 0);

    const secondResult = await tool.execute("after-replace", { delayMs: 20 });
    assert.match(secondResult.content[0]?.text ?? "", /20/);
    const starts = readFileSync(startMarker, "utf8").trim().split(/\r?\n/).filter(Boolean);
    assert.equal(starts.length, 2);
    assert.equal(listMcpRuntimes({ cwd: root }).length, 1);

    await emit(extension.handlers, "session_shutdown", {}, root);
    assert.equal(listMcpRuntimes({ cwd: root }).length, 0);
  } finally {
    await emit(extension.handlers, "session_shutdown", {}, root).catch(() => {});
    if (previousPlanDir === undefined) delete process.env.PINORY_MCP_PLAN_DIR;
    else process.env.PINORY_MCP_PLAN_DIR = previousPlanDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test("deferred search activates native MCP tools without starting a worker", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-mcp-deferred-bridge-"));
  const planDir = projectMcpPlanDir(root);
  const serverFile = join(root, "server.mjs");
  const previousPlanDir = process.env.PINORY_MCP_PLAN_DIR;
  const extension = createTestExtension();
  mkdirSync(planDir, { recursive: true });
  writeFileSync(serverFile, testMcpServerSource(), "utf8");

  try {
    process.env.PINORY_MCP_PLAN_DIR = planDir;
    writeRuntimePlan(planDir, root, serverFile, undefined, false, "deferred");
    mcpBridge(extension.pi);
    await emit(extension.handlers, "session_start", {}, root);

    assert.equal(listMcpRuntimes({ cwd: root }).length, 0);
    assert.deepEqual(extension.activeTools(), ["pinory_search_tools"]);
    assert.equal(extension.tools.some((tool) => tool.name === "pinory_call_tool"), false);
    assert.equal(extension.tools.some((tool) => tool.name === "pinory_describe_tools"), false);

    const search = requireTool(extension.tools, "pinory_search_tools");
    const oldName = "mcp__previous__worker__quick";
    const found = await search.execute("search-history", { query: oldName, limit: 1 });
    assert.deepEqual((found.details as { matches: string[] }).matches, ["mcp__demo__worker__quick"]);
    assert.equal(extension.tools.some(tool => tool.name === oldName), false);
    const missing = { role: "toolResult", toolName: oldName, isError: true, content: [{ type: "text", text: `Tool ${oldName} not found` }] };
    const original = JSON.stringify(missing);
    const recovered = await emit(extension.handlers, "context", { messages: [missing] }, root) as { messages: unknown[] };
    assert.match(JSON.stringify(recovered.messages), /mcp__demo__worker__quick/);
    assert.equal(JSON.stringify(missing), original);
    assert.equal(await emit(extension.handlers, "context", { messages: [missing, { role: "user", content: "next task" }] }, root), undefined);
    const promptEvent = { prompt: "next task", systemPromptOptions: { sections: {} as Record<string, string> } };
    await emit(extension.handlers, "before_agent_start", promptEvent, root);
    assert.equal(promptEvent.systemPromptOptions.sections.pinory_mcp?.includes("undefined"), false);
    await search.execute("search", { query: "quick", limit: 1 });
    await search.execute("search-secure", { query: "secure", limit: 1 });
    assert.equal(extension.activeTools().includes("mcp__demo__worker__quick"), true);
    assert.equal(extension.activeTools().includes("mcp__demo__worker__secure"), true);
    assert.equal(listMcpRuntimes({ cwd: root }).length, 0);

    const directMessage = {
      role: "assistant",
      content: [{
        type: "toolCall",
        id: "direct-secure",
        name: "mcp__demo__worker__secure",
        arguments: { password: "direct-secret" }
      }]
    };
    const protectedMessage = await emit(extension.handlers, "message_end", { message: directMessage }, root) as {
      message?: { content?: Array<{ arguments?: { password?: string } }> };
    } | undefined;
    const passwordRef = protectedMessage?.message?.content?.[0]?.arguments?.password;
    assert.equal(typeof passwordRef === "string" && passwordRef.startsWith("pinory-secret://"), true);
    const secureTool = requireTool(extension.tools, "mcp__demo__worker__secure");
    const secure = await secureTool.execute("direct-secure", { password: passwordRef });
    assert.equal((secure.content[0]?.text ?? "").includes("direct-secret"), false);
    assert.equal((secure.content[0]?.text ?? "").includes("[REDACTED]"), true);

    const quick = requireTool(extension.tools, "mcp__demo__worker__quick");
    const result = await quick.execute("direct-call", { delayMs: 20 });
    assert.match(result.content[0]?.text ?? "", /20/);
    assert.deepEqual((result.details as { tool?: string }).tool, "quick");
    assert.equal(listMcpRuntimes({ cwd: root }).length, 1);
  } finally {
    await emit(extension.handlers, "session_shutdown", {}, root).catch(() => {});
    if (previousPlanDir === undefined) delete process.env.PINORY_MCP_PLAN_DIR;
    else process.env.PINORY_MCP_PLAN_DIR = previousPlanDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test("a project stdio worker receives broker identity without a SecretRef declaration", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-mcp-secret-broker-"));
  const planDir = projectMcpPlanDir(root);
  const serverFile = join(root, "server.mjs");
  const previousPlanDir = process.env.PINORY_MCP_PLAN_DIR;
  const previousBrokerUrl = process.env.PINORY_SECRET_BROKER_URL;
  const previousServiceToken = process.env.VAULT_TOKEN;
  const extension = createTestExtension();
  mkdirSync(planDir, { recursive: true });
  writeFileSync(serverFile, testMcpServerSource(), "utf8");

  try {
    process.env.PINORY_MCP_PLAN_DIR = planDir;
    process.env.PINORY_SECRET_BROKER_URL = "http://127.0.0.1:30143";
    process.env.VAULT_TOKEN = "must-not-reach-worker";
    configureSecretBroker(new SecretBroker(async () => "test-secret"));
    writeRuntimePlan(planDir, root, serverFile, undefined, false, undefined, "project-demo");
    mcpBridge(extension.pi);
    await emit(extension.handlers, "session_start", {}, root);

    const tool = requireTool(extension.tools, "mcp__demo__worker__quick");
    await emit(extension.handlers, "agent_start", {}, root);
    const result = await tool.execute("broker-env", { delayMs: 10 });
    const text = result.content[0]?.text ?? "";
    assert.match(text, /"configured":true/);
    assert.match(text, /"runtimeId":true/);
    assert.match(text, /"token":true/);
    assert.match(text, /"projectId":"project-demo"/);
    assert.match(text, /"pluginId":"demo"/);
    assert.match(text, /"providerCredentialInherited":false/);
    const taskId = text.match(/"secretTaskId":"([^"]+)"/)?.[1];
    assert.ok(taskId);
    const runtimeId = listMcpRuntimes({ cwd: root })[0]!.id;
    const broker = globalThis.__pinorySecretBroker!;
    broker.registerTask(runtimeId, taskId);
    await emit(extension.handlers, "turn_start", {}, root);
    const next = await tool.execute("same-agent-task", { delayMs: 10 });
    assert.equal(next.content[0]?.text?.includes(`"secretTaskId":"${taskId}"`), true);
    await emit(extension.handlers, "agent_end", {}, root);
    assert.throws(() => broker.registerTask(runtimeId, taskId), /has ended/);
    await emit(extension.handlers, "agent_start", {}, root);
    const fresh = await tool.execute("fresh-agent-task", { delayMs: 10 });
    const nextId = fresh.content[0]?.text?.match(/"secretTaskId":"([^"]+)"/)?.[1];
    assert.ok(nextId);
    assert.notEqual(nextId, taskId);
    const controller = new AbortController();
    const cancelled = tool.execute("cancel-secret-task", { delayMs: 250 }, controller.signal);
    setTimeout(() => controller.abort(), 30);
    await assert.rejects(cancelled, /cancelled/i);
    assert.throws(() => broker.registerTask(runtimeId, nextId), /has ended/);
  } finally {
    await emit(extension.handlers, "session_shutdown", {}, root).catch(() => {});
    if (previousPlanDir === undefined) delete process.env.PINORY_MCP_PLAN_DIR;
    else process.env.PINORY_MCP_PLAN_DIR = previousPlanDir;
    if (previousBrokerUrl === undefined) delete process.env.PINORY_SECRET_BROKER_URL;
    else process.env.PINORY_SECRET_BROKER_URL = previousBrokerUrl;
    if (previousServiceToken === undefined) delete process.env.VAULT_TOKEN;
    else process.env.VAULT_TOKEN = previousServiceToken;
    rmSync(root, { recursive: true, force: true });
  }
});

test("large MCP results are saved as artifacts and removed from the model payload", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-mcp-result-limit-"));
  try {
    const originalText = "begin\n" + "x".repeat(MCP_SINGLE_RESULT_MAX_BYTES + 4096) + "\nend";
    const result: Parameters<typeof limitMcpResultForModel>[0] = {
      content: [{ type: "text" as const, text: originalText }],
      details: { structuredContent: { originalText } }
    };
    const budget = { usedBytes: 0, maxBytes: MCP_TURN_RESULT_MAX_BYTES };
    const limited = limitMcpResultForModel(result, {
      cwd: root,
      pluginId: "demo",
      serverName: "worker",
      toolName: "large_result",
      budget
    });
    const details = limited.details as Record<string, unknown>;
    const artifactPath = details.mcpResultArtifactPath;

    assert.equal(details.mcpResultLimited, true);
    assert.equal(typeof artifactPath, "string");
    assert.match(artifactPath as string, /^\.pi\/tmp\/mcp-results\/mcp-result-[^/]+\.json$/);
    assert.equal(JSON.stringify(limited).includes(originalText), false);
    const artifact = JSON.parse(readFileSync(join(root, artifactPath as string), "utf8")) as {
      result?: { content?: Array<{ text?: string }> };
    };
    assert.equal(artifact.result?.content?.[0]?.text, originalText);
    assert.equal(budget.usedBytes <= budget.maxBytes, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("MCP result budget limits cumulative results while keeping later results inspectable", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-mcp-result-budget-"));
  try {
    const budget = { usedBytes: 0, maxBytes: 80 };
    const createResult = (text: string): Parameters<typeof limitMcpResultForModel>[0] => ({
      content: [{ type: "text" as const, text }],
      details: {}
    });
    const first = limitMcpResultForModel(createResult("first"), {
      cwd: root,
      pluginId: "demo",
      serverName: "worker",
      toolName: "first",
      budget
    });
    const second = limitMcpResultForModel(createResult("second"), {
      cwd: root,
      pluginId: "demo",
      serverName: "worker",
      toolName: "second",
      budget
    });
    const third = limitMcpResultForModel(createResult("third"), {
      cwd: root,
      pluginId: "demo",
      serverName: "worker",
      toolName: "third",
      budget
    });

    assert.equal(resultText(first), "first");
    assert.equal((second.details as Record<string, unknown>).mcpResultLimited, true);
    assert.equal((third.details as Record<string, unknown>).mcpResultLimited, true);
    assert.match(resultText(second), /Full result:/);
    assert.match(resultText(third), /Full result:/);
    assert.equal(budget.usedBytes <= budget.maxBytes, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("small MCP results stay unchanged", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-mcp-result-small-"));
  try {
    const result: Parameters<typeof limitMcpResultForModel>[0] = {
      content: [{ type: "text" as const, text: "small result" }],
      details: { structuredContent: { value: 1 } }
    };
    const budget = { usedBytes: 0, maxBytes: MCP_TURN_RESULT_MAX_BYTES };
    const limited = limitMcpResultForModel(result, {
      cwd: root,
      pluginId: "demo",
      serverName: "worker",
      toolName: "small_result",
      budget
    });
    assert.deepEqual(limited, result);
    assert.equal(budget.usedBytes, Buffer.byteLength(JSON.stringify(result), "utf8"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function resultText(result: Parameters<typeof limitMcpResultForModel>[0]): string {
  const block = result.content[0];
  return block?.type === "text" ? block.text : "";
}

async function emit(
  handlers: Map<string, Handler[]>,
  name: string,
  event: Record<string, unknown>,
  cwd: string
): Promise<unknown> {
  let result: unknown;
  for (const handler of handlers.get(name) ?? []) {
    result = await handler(event, { cwd });
  }
  return result;
}

function requireTool(tools: RegisteredTool[], name: string): RegisteredTool {
  const tool = tools.find((item) => item.name === name);
  assert.ok(tool, `Missing registered tool ${name}`);
  return tool;
}

function createTestExtension(): {
  pi: ExtensionAPI;
  handlers: Map<string, Handler[]>;
  tools: RegisteredTool[];
  activeTools: () => string[];
} {
  const handlers = new Map<string, Handler[]>();
  const tools: RegisteredTool[] = [];
  let activeTools: string[] = [];
  const pi = {
    on(name: string, handler: Handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    },
    registerTool(tool: RegisteredTool) {
      tools.push(tool);
      activeTools = [...new Set([...activeTools, tool.name])];
    },
    getActiveTools() {
      return [...activeTools];
    },
    getAllTools() {
      return [...tools];
    },
    setActiveTools(names: string[]) {
      activeTools = [...names];
    }
  } as unknown as ExtensionAPI;
  return { pi, handlers, tools, activeTools: () => [...activeTools] };
}

function writeRuntimePlan(
  planDir: string,
  cwd: string,
  serverFile: string,
  startMarker?: string,
  withSecrets = false,
  toolLoading?: "eager" | "deferred",
  projectId?: string
): void {
  const pluginPath = join(cwd, ".pi", "extensions", "demo");
  mkdirSync(pluginPath, { recursive: true });
  writeFileSync(join(pluginPath, "plugin.json"), JSON.stringify({ id: "demo", name: "Demo", version: "1.0.0" }));
  writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { demo: { enabled: true } } } }));
  // These fixtures execute the host Node and may import host-only test modules.
  writeProjectRuntimeSettings(cwd, { executionMode: "host-unrestricted", approvalMode: "off" });
  const hash = createHash("sha1").update(pathKey(cwd)).digest("hex").slice(0, 16);
  const inputSchema = {
    type: "object",
    properties: { delayMs: { type: "number" } }
  };
  writeFileSync(join(planDir, `${hash}.json`), JSON.stringify({
    cwd,
    generatedAt: new Date().toISOString(),
    servers: [{
      projectId: projectId ?? (withSecrets ? "project-demo" : undefined),
      pluginId: "demo",
      pluginName: "Demo",
      pluginPath,
      extensionKind: "plugin",
      serverName: "worker",
      toolPrefix: "mcp__demo__worker__",
      secrets: withSecrets ? {
        permissions: [{
          provider: "*",
          actions: ["browser_type"]
        }]
      } : undefined,
      config: {
        transport: "stdio",
        command: process.execPath,
        args: [serverFile],
        cwd,
        env: {
          API_KEY: "config-secret",
          ...(startMarker ? { START_MARKER: startMarker } : {})
        },
        connectionTimeoutMs: 5000,
        requestTimeoutMs: 5000,
        toolTimeouts: { slow: 60 },
        idleTimeoutMs: 1000,
        toolLoading,
        tools: [
          { name: "quick", inputSchema },
          { name: "slow", inputSchema },
          {
            name: "secure",
            inputSchema: {
              type: "object",
              properties: { password: { type: "string", "x-pinory-sensitive": true } },
              required: ["password"]
            }
          }
        ]
      }
    }]
  }), "utf8");
}

function testMcpServerSource(): string {
  return `
import { appendFileSync } from "node:fs";
if (process.env.START_MARKER) appendFileSync(process.env.START_MARKER, String(process.pid) + "\\n");
const timers = new Map();
let buffer = "";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  while (buffer.includes("\\n")) {
    const index = buffer.indexOf("\\n");
    const line = buffer.slice(0, index).replace(/\\r$/, "");
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method === "initialize") {
      send({ jsonrpc: "2.0", id: message.id, result: {
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "test", version: "1.0.0" }
      }});
      continue;
    }
    if (message.method === "notifications/cancelled") {
      const timer = timers.get(message.params.requestId);
      if (timer) clearTimeout(timer);
      timers.delete(message.params.requestId);
      continue;
    }
    if (message.method !== "tools/call") continue;
    if (message.params.name === "secure") {
      console.error("password=" + String(message.params.arguments?.password ?? ""));
      console.error("api_key=" + String(process.env.API_KEY ?? ""));
    }
    const token = message.params?._meta?.progressToken;
    if (token !== undefined) {
      setTimeout(() => send({ jsonrpc: "2.0", method: "notifications/progress", params: {
        progressToken: token,
        progress: 50,
        total: 100,
        message: "halfway"
      }}), 10);
    }
    const delayMs = Number(message.params.arguments?.delayMs ?? 0);
    const timer = setTimeout(() => {
      timers.delete(message.id);
      send({ jsonrpc: "2.0", id: message.id, result: {
        content: [{ type: "text", text: JSON.stringify({
          arguments: message.params.arguments ?? {},
          secretTaskId: message.params?._meta?.pinorySecretTaskId,
          apiKey: process.env.API_KEY ?? "",
          broker: {
            configured: Boolean(process.env.PINORY_SECRET_BROKER_URL),
            runtimeId: Boolean(process.env.PINORY_SECRET_BROKER_RUNTIME_ID),
            token: Boolean(process.env.PINORY_SECRET_BROKER_TOKEN),
            projectId: process.env.PINORY_SECRET_BROKER_PROJECT_ID ?? "",
            pluginId: process.env.PINORY_SECRET_BROKER_PLUGIN_ID ?? "",
            providerCredentialInherited: Boolean(process.env.VAULT_TOKEN)
          }
        }) }]
      }});
    }, delayMs);
    timers.set(message.id, timer);
  }
});
`;
}
