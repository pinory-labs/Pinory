import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { pathKey } from "../../path-utils.ts";
import mcpBridge, { searchDeferredTools } from "./index.ts";

test("deferred tool search is lexical, deterministic, and bounded", () => {
  const catalog = Array.from({ length: 10 }, (_, index) => ({
    name: `browser_action_${index}`,
    description: `Navigate browser page ${index}`
  }));
  const matches = searchDeferredTools(catalog, "navigate browser", 20);
  assert.equal(matches.length, 6);
  assert.deepEqual(matches, [...matches].sort());
});

test("session start keeps deferred MCP schemas inactive until the loader activates a match", async () => {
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
        pluginName: "Sample",
        pluginPath: planDir,
        serverName: "main",
        toolPrefix: "mcp__sample__main__",
        config: {
          transport: "stdio",
          command: "node",
          toolLoading: "deferred",
          tools: [
            { name: "navigate", description: "Navigate a browser page", inputSchema: { type: "object" } },
            { name: "capture", description: "Capture a screenshot", inputSchema: { type: "object" } }
          ]
        }
      }]
    }), "utf8");

    mcpBridge(pi);
    await handlers.get("session_start")?.({}, { cwd });
    assert.deepEqual(active.sort(), ["piagentui_search_tools", "read"]);
    assert.equal(tools.has("mcp__sample__main__navigate"), true);

    const loader = tools.get("piagentui_search_tools");
    assert.ok(loader);
    assert.deepEqual(loader.constrainedSampling, { type: "json_schema", strict: "prefer" });
    assert.equal(tools.get("mcp__sample__main__navigate")?.constrainedSampling, undefined);
    await loader.execute("call-1", { query: "navigate browser", limit: 2 }, undefined, undefined, {});
    assert.equal(active.includes("mcp__sample__main__navigate"), true);
    assert.equal(active.includes("mcp__sample__main__capture"), false);
  } finally {
    if (previousPlanDir === undefined) delete process.env.PIAGENTUI_MCP_PLAN_DIR;
    else process.env.PIAGENTUI_MCP_PLAN_DIR = previousPlanDir;
    rmSync(planDir, { recursive: true, force: true });
  }
});
