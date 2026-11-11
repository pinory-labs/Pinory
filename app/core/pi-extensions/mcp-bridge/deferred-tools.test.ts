import { projectMcpPlanDir } from "../../paths.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createAgentSessionFromServices, createAgentSessionServices, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { discoverExtensionResources } from "../../extension-discovery.ts";
import { resolveExtensionRuntimeEntry } from "../../extension-assets.ts";
import { readPluginEnableState } from "../../plugin-manifest.ts";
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
  const cwd = mkdtempSync(join(tmpdir(), "pinory-deferred-mcp-"));
  const planDir = projectMcpPlanDir(cwd);
  const previousPlanDir = process.env.PINORY_MCP_PLAN_DIR;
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
    mkdirSync(planDir, { recursive: true });
    process.env.PINORY_MCP_PLAN_DIR = planDir;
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
      "pinory_search_tools",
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
    assert.equal(listed.tools.find((tool) => tool.name === "pinory_search_tools")?.active, true);
    assert.equal(listed.tools.some((tool) => tool.name === "pinory_describe_tools"), false);
    assert.equal(listed.tools.some((tool) => tool.name === "pinory_call_tool"), false);

    await handlers.get("before_agent_start")?.({
      messageType: "custom", message: { customType: "fixture", content: "background wakeup" },
      systemPromptOptions: { sections: {} }
    }, { cwd });
    assert.equal(active.includes("mcp__sample__main__browser_launch"), false, "custom turns must not read a missing user prompt");
    await handlers.get("before_agent_start")?.({
      messageType: "user",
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

    const loader = tools.get("pinory_search_tools");
    assert.ok(loader);
    assert.deepEqual(loader.constrainedSampling, { type: "json_schema", strict: "prefer" });
    assert.equal(tools.get("mcp__sample__main__browser_launch")?.constrainedSampling, undefined);
    pi.setActiveTools(["read", "pinory_search_tools"]);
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
    pi.setActiveTools(["read", "pinory_search_tools"]);
    const nativeResult = await loader.execute("call-3", { query: "workflows", limit: 1 }, undefined, undefined, {}) as { details: { loaded: string[] } };
    assert.deepEqual(nativeResult.details.loaded, ["mcp__sample__main__workflow_replay"]);
    assert.equal(active.includes("mcp__sample__main__workflow_replay"), true);
    pi.registerTool({ name: "native_lookup", description: "Native lookup", parameters: {}, execute: async () => ({ content: [] }) } as never);
    pi.registerTool({ name: "hidden_lookup", description: "Hidden lookup", exposure: "hidden", parameters: {}, execute: async () => ({ content: [] }) } as never);
    const beforeSearch = [...active];
    const nativeLookup = await loader.execute("call-4", { query: "native_lookup" }, undefined, undefined, {}) as { details: { matches: string[]; added: string[] } };
    assert.deepEqual(nativeLookup.details, { matches: ["native_lookup"], added: [] });
    assert.deepEqual(active, beforeSearch);
    const hiddenLookup = await loader.execute("call-5", { query: "hidden_lookup" }, undefined, undefined, {}) as { details: { matches: string[] } };
    assert.deepEqual(hiddenLookup.details.matches, []);
    await session.destroy();
  } finally {
    if (previousPlanDir === undefined) delete process.env.PINORY_MCP_PLAN_DIR;
    else process.env.PINORY_MCP_PLAN_DIR = previousPlanDir;
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("session start rejects a deferred MCP server whose tool metadata is unresolved", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-pending-mcp-"));
  const planDir = projectMcpPlanDir(cwd);
  const previousPlanDir = process.env.PINORY_MCP_PLAN_DIR;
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
    mkdirSync(planDir, { recursive: true });
    process.env.PINORY_MCP_PLAN_DIR = planDir;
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
    if (previousPlanDir === undefined) delete process.env.PINORY_MCP_PLAN_DIR;
    else process.env.PINORY_MCP_PLAN_DIR = previousPlanDir;
    rmSync(cwd, { recursive: true, force: true });
  }
});

for (const withHealthyServer of [false, true]) {
  test(`failed extensions are reported to UI and Agent ${withHealthyServer ? "alongside healthy tools" : "without any healthy MCP server"}`, async () => {
    const root = mkdtempSync(join(tmpdir(), "pinory-mcp-diagnostics-"));
    const cwd = join(root, "project"), planDir = projectMcpPlanDir(cwd), previousPlanDir = process.env.PINORY_MCP_PLAN_DIR;
    const handlers = new Map<string, (event: any, context: any) => any>();
    const tools: string[] = [], notifications: string[] = [];
    const pi = {
      on: (name: string, handler: (event: any, context: any) => any) => handlers.set(name, handler),
      registerTool: (tool: { name: string }) => tools.push(tool.name),
      getActiveTools: () => ["read", ...tools], setActiveTools() {}
    } as unknown as ExtensionAPI;
    try {
      mkdirSync(planDir, { recursive: true });
      process.env.PINORY_MCP_PLAN_DIR = planDir;
      const file = join(planDir, `${createHash("sha1").update(pathKey(cwd)).digest("hex").slice(0, 16)}.json`);
      writeFileSync(file, JSON.stringify({ cwd, servers: withHealthyServer ? [{
        extensionKind: "plugin", pluginId: "sample", pluginName: "Healthy", pluginPath: planDir,
        serverName: "main", toolPrefix: "mcp__plugin__sample__main__",
        config: { transport: "stdio", command: "node", tools: [{ name: "healthy", inputSchema: { type: "object" } }] }
      }] : [], diagnostics: [{ extensionKind: "app", pluginId: "sample", serverName: "main", error: "Cannot find module missing-module.mjs; api_key=private-test-value" }] }));
      mcpBridge(pi);
      await handlers.get("session_start")?.({}, { cwd, ui: { notify: (text: string) => notifications.push(text) } });
      assert.deepEqual(tools, withHealthyServer ? ["mcp__plugin__sample__main__healthy"] : []);
      assert.match(notifications[0]!, /app:sample\/main.*missing-module/);
      assert.doesNotMatch(notifications[0]!, /private-test-value/);
      const promptEvent = { prompt: "hello", systemPromptOptions: { sections: {} as Record<string, string> } };
      handlers.get("before_agent_start")?.(promptEvent, { cwd });
      const prompt = promptEvent.systemPromptOptions.sections.pinory_mcp ?? "";
      assert.match(prompt, /app:sample\/main.*missing-module/);
      assert.doesNotMatch(prompt, /private-test-value/);
      // Diagnostics must reset when the same session loads a repaired runtime plan.
      writeFileSync(file, JSON.stringify({ cwd, servers: [], diagnostics: [] }));
      await handlers.get("session_start")?.({}, { cwd });
      assert.equal(handlers.get("before_agent_start")?.({ prompt: "hello" }, { cwd }), undefined);
    } finally {
      if (previousPlanDir === undefined) delete process.env.PINORY_MCP_PLAN_DIR;
      else process.env.PINORY_MCP_PLAN_DIR = previousPlanDir;
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("project-enabled lazy native tools remain active and searchable when a saved session resumes", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-native-tool-discovery-"));
  const cwd = join(root, "project");
  const agentDir = join(root, "agent");
  const planDir = projectMcpPlanDir(cwd);
  const previousPlanDir = process.env.PINORY_MCP_PLAN_DIR;
  let session: Awaited<ReturnType<typeof createAgentSessionFromServices>>["session"] | undefined;
  try {
    for (const dir of [join(cwd, ".pi"), agentDir, planDir]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ plugins: { entries: { "pi-secrets-local": { enabled: false } } } }));
    writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { "pi-secrets-local": { enabled: true } } } }));
    assert.equal(readPluginEnableState(cwd, agentDir, "pi-secrets-local").loadEnabled, true);
    const resource = discoverExtensionResources({ cwd, agentDir, kind: "plugin" }).find(item => item.manifest.id === "pi-secrets-local");
    assert.ok(resource);
    assert.equal(resource.manifest.lifecycle, "lazy");
    process.env.PINORY_MCP_PLAN_DIR = planDir;
    const hash = createHash("sha1").update(pathKey(cwd)).digest("hex").slice(0, 16);
    writeFileSync(join(planDir, `${hash}.json`), JSON.stringify({
      cwd, servers: [{
        pluginId: "sample", pluginName: "Sample", pluginPath: root, serverName: "main", toolPrefix: "mcp__sample__main__",
        config: { transport: "stdio", command: process.execPath, toolLoading: "deferred", tools: [
          { name: "browse", description: "Navigate a browser", inputSchema: { type: "object" } }
        ] }
      }]
    }));

    const fileManager = SessionManager.create(cwd, join(root, "sessions"));
    fileManager.appendMessage({ role: "user", content: [{ type: "text", text: "Resume fixture" }], timestamp: Date.now() });
    const sessionFile = fileManager.getSessionFile();
    assert.ok(sessionFile);
    const originalId = fileManager.getSessionId();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
      settingsManager.getCacheWarmingMode = () => "off";
      const services = await createAgentSessionServices({
        cwd, agentDir, settingsManager, resourceLoaderOptions: {
          noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
          additionalExtensionPaths: resource.manifest.runtimeEntries.map(entry => resolveExtensionRuntimeEntry(resource.path, entry).entryPath),
          extensionFactories: [mcpBridge]
        }
      });
      const created = await createAgentSessionFromServices({ services, sessionManager: SessionManager.open(sessionFile) });
      session = created.session;
      assert.deepEqual(created.extensionsResult.errors, []);
      await session.bindExtensions({});
      assert.equal(session.sessionId, originalId);
      assert.ok(session.getActiveToolNames().includes("local_credentials_get"));
      assert.ok(session.getActiveToolNames().includes("local_credentials_find"));
      const search = session.getToolDefinition("pinory_search_tools");
      assert.ok(search);
      for (const query of ["local_credentials_get", "local_credentials", "本地凭据", "pi-secrets-local", "credentials secret vault"]) {
        const before: string[] = session.getActiveToolNames();
        const result = await search.execute("search-only", { query, limit: 6 }, undefined, undefined, {} as never);
        const details = result.details as { matches: string[]; added: string[] };
        assert.ok(details.matches.includes("local_credentials_get"), query);
        assert.deepEqual(details.added, []);
        assert.deepEqual(session.getActiveToolNames(), before);
      }
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      session.dispose();
      session = undefined;
    }
    writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { "pi-secrets-local": { enabled: false } } } }));
    assert.equal(discoverExtensionResources({ cwd, agentDir, kind: "plugin" }).some(item => item.manifest.id === "pi-secrets-local"), false);
  } finally {
    if (session) { await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); session.dispose(); }
    if (previousPlanDir === undefined) delete process.env.PINORY_MCP_PLAN_DIR;
    else process.env.PINORY_MCP_PLAN_DIR = previousPlanDir;
    rmSync(root, { recursive: true, force: true });
  }
});
