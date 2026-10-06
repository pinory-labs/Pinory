import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { pathKey } from "../../path-utils.ts";
import { AgentSessionWrapper } from "../../rpc-manager.ts";
import type { AgentSessionLike } from "../../pi-types.ts";
import mcpBridge, { resolveExactDeferredToolReferences, searchDeferredTools } from "./index.ts";

test("deferred tool search is lexical, deterministic, and bounded", () => {
  const catalog = Array.from({ length: 10 }, (_, index) => ({
    name: `browser_action_${index}`,
    description: `Navigate browser page ${index}`
  }));
  const matches = searchDeferredTools(catalog, "navigate browser", 20);
  assert.equal(matches.length, 6);
  assert.deepEqual(matches, [...matches].sort());
});

test("exact tool references are resolved locally without fuzzy matching", () => {
  const catalog = [
    { name: "mcp__browser__main__browser_launch", localName: "browser_launch" },
    { name: "mcp__browser__main__workflow_replay", localName: "workflow_replay" }
  ];
  assert.deepEqual(
    resolveExactDeferredToolReferences(catalog, "Use browser_launch({ url: 'about:blank' }) and then workflow_replay({ id: 1 })."),
    ["mcp__browser__main__browser_launch", "mcp__browser__main__workflow_replay"]
  );
  assert.deepEqual(resolveExactDeferredToolReferences(catalog, "Do not call `browser_launch`."), []);
  assert.deepEqual(resolveExactDeferredToolReferences(catalog, "Launch a browser and replay it."), []);
});

test("exact local-name collisions activate every qualified candidate", () => {
  const catalog = [
    { name: "mcp__alpha__main__search", localName: "search" },
    { name: "mcp__beta__main__search", localName: "search" }
  ];
  assert.deepEqual(resolveExactDeferredToolReferences(catalog, "Call search({ query: 'task' })."), [
    "mcp__alpha__main__search",
    "mcp__beta__main__search"
  ]);
});

test("get_tools exposes deferred search and exact searches activate upgraded browser tools", async () => {
  const planDir = mkdtempSync(join(tmpdir(), "piagentui-deferred-mcp-"));
  const cwd = join(planDir, "project");
  const previousPlanDir = process.env.PIAGENTUI_MCP_PLAN_DIR;
  const handlers = new Map<string, (event: unknown, context: unknown) => unknown>();
  const tools = new Map<string, { constrainedSampling?: unknown; execute: (...args: any[]) => Promise<unknown> }>();
  let active = ["read"];
  const pi = {
    on(name: string, handler: (event: unknown, context: unknown) => unknown) {
      handlers.set(name, handler);
    },
    registerTool(tool: { name: string; constrainedSampling?: unknown; execute: (...args: any[]) => Promise<unknown> }) {
      tools.set(tool.name, tool);
      active = [...new Set([...active, tool.name])];
    },
    getActiveTools() {
      return [...active];
    },
    getAllTools() {
      return [...tools.values()];
    },
    setActiveTools(names: string[]) {
      active = [...names];
    }
  } as unknown as ExtensionAPI;

  try {
    process.env.PIAGENTUI_MCP_PLAN_DIR = planDir;
    const hash = createHash("sha1").update(pathKey(cwd)).digest("hex").slice(0, 16);
    writeFileSync(join(planDir, `${hash}.json`), JSON.stringify({
      cwd,
      generatedAt: new Date().toISOString(),
      servers: [{
        pluginId: "sample",
        pluginName: "浏览器自动化",
        pluginPath: planDir,
        serverName: "main",
        toolPrefix: "mcp__sample__main__",
        config: {
          transport: "stdio",
          command: "node",
          toolLoading: "deferred",
          tools: [
            {
              name: "browser_launch",
              description: "Launch a browser",
              inputSchema: {
                type: "object",
                properties: { url: { type: "string" } },
                required: ["url"]
              }
            },
            { name: "workflow_replay", description: "Replay a workflow", inputSchema: { type: "object" } }
          ]
        }
      }]
    }), "utf8");

    mcpBridge(pi);
    await handlers.get("session_start")?.({}, { cwd });
    assert.deepEqual(active.sort(), [
      "piagentui_search_tools",
      "read"
    ]);
    assert.equal(tools.has("mcp__sample__main__browser_launch"), true);

    const inner = {
      sessionId: "deferred-tools-session",
      sessionFile: "session.jsonl",
      isStreaming: false,
      isCompacting: false,
      messages: [],
      extensionRunner: { hasHandlers() { return false; } },
      getAllTools() { return [...tools.entries()].map(([name, tool]) => ({ name, ...tool })); },
      getActiveToolNames() { return [...active]; },
      dispose() {}
    } as unknown as AgentSessionLike;
    const session = new AgentSessionWrapper(inner);
    const listed = await session.send({ type: "get_tools" }) as { tools: Array<{ name: string; active: boolean }> };
    assert.equal(listed.tools.find((tool) => tool.name === "piagentui_search_tools")?.active, true);
    assert.equal(listed.tools.some((tool) => tool.name === "piagentui_describe_tools"), false);
    assert.equal(listed.tools.some((tool) => tool.name === "piagentui_call_tool"), false);

    await handlers.get("before_agent_start")?.({
      prompt: "<skill>Call browser_launch({ url: requestedUrl }).</skill>"
    }, { cwd });
    assert.equal(active.includes("mcp__sample__main__browser_launch"), true);
    assert.equal(active.includes("mcp__sample__main__workflow_replay"), false);

    await handlers.get("tool_result")?.({
      toolName: "read",
      input: { path: "C:/project/.pi/skills/example/SKILL.md" },
      content: [{ type: "text", text: "Continue with workflow_replay({}) after launch." }]
    }, { cwd });
    assert.equal(active.includes("mcp__sample__main__workflow_replay"), true);

    const loader = tools.get("piagentui_search_tools");
    assert.ok(loader);
    assert.deepEqual(loader.constrainedSampling, { type: "json_schema", strict: "prefer" });
    assert.equal(tools.get("mcp__sample__main__browser_launch")?.constrainedSampling, undefined);
    pi.setActiveTools(["read", "piagentui_search_tools"]);
    await handlers.get("tool_result")?.({
      toolName: "read",
      input: { path: "C:/project/README.md" },
      content: [{ type: "text", text: "workflow_replay" }]
    }, { cwd });
    assert.equal(active.includes("mcp__sample__main__workflow_replay"), false);
    await loader.execute("call-1", { query: "打开浏览器", limit: 1 }, undefined, undefined, {});
    assert.equal(active.includes("mcp__sample__main__browser_launch"), true);
    assert.equal(active.includes("mcp__sample__main__workflow_replay"), false);
    await loader.execute("call-2", { query: "workflow_replay", limit: 1 }, undefined, undefined, {});
    assert.equal(active.includes("mcp__sample__main__workflow_replay"), true);
    pi.setActiveTools(["read", "piagentui_search_tools"]);
    const nativeResult = await loader.execute("call-3", { query: "workflows", limit: 1 }, undefined, undefined, {}) as { details: { loaded: string[] } };
    assert.deepEqual(nativeResult.details.loaded, ["mcp__sample__main__workflow_replay"]);
    assert.equal(active.includes("mcp__sample__main__workflow_replay"), true);
    await session.destroy();
  } finally {
    if (previousPlanDir === undefined) delete process.env.PIAGENTUI_MCP_PLAN_DIR;
    else process.env.PIAGENTUI_MCP_PLAN_DIR = previousPlanDir;
    rmSync(planDir, { recursive: true, force: true });
  }
});

test("session start rejects a deferred MCP server whose tool metadata is unresolved", async () => {
  const planDir = mkdtempSync(join(tmpdir(), "piagentui-pending-mcp-"));
  const cwd = join(planDir, "project");
  const previousPlanDir = process.env.PIAGENTUI_MCP_PLAN_DIR;
  const handlers = new Map<string, (event: unknown, context: unknown) => unknown>();
  const pi = {
    on(name: string, handler: (event: unknown, context: unknown) => unknown) {
      handlers.set(name, handler);
    },
    registerTool() {},
    getActiveTools() { return ["read"]; },
    setActiveTools() {}
  } as unknown as ExtensionAPI;

  try {
    process.env.PIAGENTUI_MCP_PLAN_DIR = planDir;
    const hash = createHash("sha1").update(pathKey(cwd)).digest("hex").slice(0, 16);
    writeFileSync(join(planDir, `${hash}.json`), JSON.stringify({
      cwd,
      generatedAt: new Date().toISOString(),
      servers: [{
        pluginId: "pending",
        pluginName: "Pending",
        pluginPath: planDir,
        serverName: "main",
        toolPrefix: "mcp__pending__main__",
        config: { transport: "stdio", command: "node", toolLoading: "deferred" }
      }]
    }), "utf8");

    mcpBridge(pi);
    await assert.rejects(
      async () => handlers.get("session_start")?.({}, { cwd }),
      /MCP tool metadata is pending: pending\/main/
    );
  } finally {
    if (previousPlanDir === undefined) delete process.env.PIAGENTUI_MCP_PLAN_DIR;
    else process.env.PIAGENTUI_MCP_PLAN_DIR = previousPlanDir;
    rmSync(planDir, { recursive: true, force: true });
  }
});
