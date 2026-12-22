import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSessionFromServices, createAgentSessionServices, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { discoverExtensionResources } from "../../extension-discovery.ts";
import { resolveExtensionRuntimeEntry } from "../../extension-assets.ts";
import { readPluginEnableState } from "../../plugin-manifest.ts";
import type { McpServerPlan } from "../../mcp-plan.ts";
import { AgentSessionWrapper } from "../../rpc-manager.ts";
import type { AgentSessionLike } from "../../pi-types.ts";
import mcpBridge, { resolveExactDeferredToolReferences, searchDeferredTools } from "./index.ts";
import { McpToolCatalog } from "../../mcp-tool-catalog.ts";
import { requestedAgentTools } from "../../agent-tool-policy.ts";
import { withSecurityContext } from "../../security/context.ts";

test("Pi dispatches one of 82 tools through its own validation and permission hooks without changing the tool prefix", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-fixed-tools-"));
  const agentDir = join(cwd, ".pi");
  const calls: unknown[] = [];
  const prefix = "mcp__app__paint__main__";
  const name = `${prefix}paint_73`;
  let session: Awaited<ReturnType<typeof createAgentSessionFromServices>>["session"] | undefined;
  try {
    mkdirSync(agentDir);
    const services = await createAgentSessionServices({ cwd, agentDir, resourceLoaderOptions: {
      noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
      extensionFactories: [pi => {
        const catalog = new McpToolCatalog(pi);
        pi.on("tool_call", event => {
          if (event.toolName === `${prefix}paint_7`) return { block: true, reason: "denied by fixture" };
        });
        pi.on("session_start", () => {
          catalog.add({ plan: { pluginId: "paint", pluginName: "Paint", serverName: "main", toolPrefix: prefix },
            tools: Array.from({ length: 82 }, (_, i) => ({ name: `paint_${i}`, description: `Paint ${i}`,
              inputSchema: { type: "object", properties: { size: { type: "integer" } }, required: ["size"] } })),
            execute: tool => async (_id, params) => {
              calls.push([tool.name, params]);
              return { content: [{ type: "text", text: "painted" }], details: {} };
            } });
          catalog.activate();
        });
      }] } });
    ({ session } = await createAgentSessionFromServices({ services, sessionManager: SessionManager.inMemory(cwd) }));
    await session.bindExtensions({});
    const names = session.getActiveToolNames();
    assert.ok(!names.some(tool => tool.startsWith(prefix)));
    const search = session.agent.state.tools.find(tool => tool.name === "pinory_search_tools")!;
    const call = session.agent.state.tools.find(tool => tool.name === "pinory_call_tool")!;
    const page = await search.execute("list", { server: prefix.slice(0, -2), query: "", offset: 72, limit: 2 });
    assert.match(JSON.stringify(page), /paint_73/);
    assert.match(JSON.stringify(await search.execute("exact", { query: name })), /inputSchema/);
    const invoke = (name: string, args: Parameters<typeof fauxToolCall>[1], signal?: AbortSignal) => {
      const input = { name, arguments: args };
      session!.agent.state.messages = [fauxAssistantMessage(fauxToolCall(call.name, input, { id: "call" }), { stopReason: "toolUse" })];
      return call.execute("call", input, signal);
    };
    const failed = async (result: Promise<unknown>) => {
      const value = await result.catch(error => ({ isError: true, error }));
      assert.ok((value as { isError?: boolean }).isError, JSON.stringify(value));
    };
    await failed(invoke(name, {}));
    await failed(invoke(`${prefix}paint_7`, { size: 10 }));
    await failed(invoke(name, { size: 11 }, AbortSignal.abort()));
    const agentToolNames = requestedAgentTools(names, session.getAllTools(), [name]);
    await withSecurityContext({ projectDir: cwd, sessionId: session.sessionId, agentToolNames }, async () => {
      const restricted = await search.execute("private", { query: "paint_42" });
      assert.doesNotMatch(JSON.stringify(restricted), /paint_42/);
      await failed(invoke(`${prefix}paint_42`, { size: 13 }));
      const result = await invoke(name, { size: 12 });
      assert.match(JSON.stringify(result), /painted/);
    });
    assert.deepEqual(calls, [["paint_73", { size: 12 }]]);
    assert.deepEqual(session.getActiveToolNames(), names);
  } finally {
    session?.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("invalid tool inputs cannot be registered, searched or activated; reloading a repair restores the tool", async () => {
  const registered = new Map<string, Parameters<ExtensionAPI["registerTool"]>[0]>();
  let active = ["read"];
  const pi = {
    on() {},
    registerTool(tool: Parameters<ExtensionAPI["registerTool"]>[0]) { registered.set(tool.name, tool); active.push(tool.name); },
    getActiveTools: () => [...active], setActiveTools: (names: string[]) => { active = [...names]; },
    getAllTools: () => [...registered.values()]
  } as unknown as ExtensionAPI;
  const catalog = new McpToolCatalog(pi);
  const source = { pluginId: "demo", pluginName: "Demo", serverName: "main", toolPrefix: "mcp__app__demo__main__" };
  const broken = { name: "report_issue", inputSchema: { type: "object", properties: {}, required: ["title"], additionalProperties: false } };
  const good = { name: "open_document", inputSchema: { type: "object" } };
  const created: string[] = [];
  catalog.add({ plan: source, tools: [broken, good], execute(tool) {
    created.push(tool.name);
    return async () => ({ content: [{ type: "text", text: "ok" }], details: {} });
  } });
  catalog.activate();
  assert.equal(registered.has(source.toolPrefix + broken.name), false);
  assert.equal(active.includes(source.toolPrefix + broken.name), false);
  assert.ok(active.includes("read"));
  assert.ok(active.includes("pinory_search_tools"));
  assert.ok(!active.includes(source.toolPrefix + good.name), "extension tools are not sent before selection");
  const search = registered.get("pinory_search_tools")!;
  const result = await search.execute("search", { query: broken.name }, undefined, undefined, {} as never);
  assert.deepEqual(result.details, { matches: [], added: [] });
  await search.execute("search", { query: good.name }, undefined, undefined, {} as never);
  assert.ok(!active.includes(source.toolPrefix + good.name));
  const invocation = await registered.get(source.toolPrefix + good.name)!.execute("invoke", {}, undefined, undefined, {} as never);
  assert.deepEqual(invocation.content, [{ type: "text", text: "ok" }]);
  assert.deepEqual(created, [good.name]);
  catalog.reset();
  catalog.add({ plan: source, tools: [{ ...broken, inputSchema: { ...broken.inputSchema,
    properties: { title: { type: "string" } } } }], execute: () => async () => ({ content: [], details: {} }) });
  assert.ok(registered.has(source.toolPrefix + broken.name));
});

test("cancelling the first or a later search does not cancel shared service discovery", async () => {
  const registered = new Map<string, Parameters<ExtensionAPI["registerTool"]>[0]>();
  const catalog = new McpToolCatalog({
    on() {}, registerTool(tool: Parameters<ExtensionAPI["registerTool"]>[0]) { registered.set(tool.name, tool); },
    getAllTools: () => [...registered.values()], getActiveTools: () => [], setActiveTools() {}
  } as unknown as ExtensionAPI);
  let loads = 0;
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  catalog.add({ plan: { pluginName: "Demo", pluginId: "demo", serverName: "main", toolPrefix: "mcp__demo__main__" },
    discover: async signal => {
      loads++;
      await ready;
      signal?.throwIfAborted();
      return [{ name: "test_tool", inputSchema: { type: "object" } }];
    }, execute: () => async () => ({ content: [], details: {} }) });
  catalog.activate();
  const search = (signal?: AbortSignal) => registered.get("pinory_search_tools")!.execute("query",
    { query: "", server: "demo" }, signal, undefined, {} as never);
  const first = new AbortController(), last = new AbortController();
  const cancelled = [search(first.signal), search(), search(last.signal)];
  first.abort();
  last.abort();
  await Promise.all([0, 2].map(i => assert.rejects(cancelled[i]!, { name: "AbortError" })));
  release();
  assert.match(JSON.stringify(await cancelled[1]), /test_tool/);
  assert.equal(loads, 1);
});

function searchFixture() {
  type Provision = Parameters<McpToolCatalog["add"]>[0];
  type SearchRow = { name: string; inputSchema?: unknown; server?: string; catalog?: string; ambiguous?: boolean };
  const registered = new Map<string, Parameters<ExtensionAPI["registerTool"]>[0]>();
  let active = ["read"];
  const catalog = new McpToolCatalog({
    on() {}, registerTool(tool: Parameters<ExtensionAPI["registerTool"]>[0]) { registered.set(tool.name, tool); },
    getAllTools: () => [...registered.values()], getActiveTools: () => active, setActiveTools: (names: string[]) => { active = names; }
  } as unknown as ExtensionAPI);
  const reads: string[] = [];
  return {
    reads, active: () => [...active], activate: () => catalog.activate(),
    add(id: string, pluginName: string, tools: NonNullable<Provision["tools"]>, options: { cold?: boolean; failOnce?: boolean } = {}) {
      const toolPrefix = `mcp__app__${id}__${id === "pinory_browser" ? "browser" : "main"}__`;
      catalog.add({ plan: { pluginId: id, pluginName, serverName: toolPrefix.split("__")[3]!, toolPrefix },
        tools: options.cold ? undefined : tools,
        discover: async () => { reads.push(id); if (options.failOnce) { options.failOnce = false; throw new Error("offline"); } return tools; },
        execute: () => async () => assert.fail("search must not execute a tool") });
      return toolPrefix;
    },
    async search(params: Record<string, unknown>) {
      const result = await registered.get("pinory_search_tools")!.execute("search", params, undefined, undefined, {} as never);
      const content = result.content[0]!;
      assert.equal(content.type, "text");
      return JSON.parse(content.text) as { tools?: SearchRow[]; services?: SearchRow[]; message?: string };
    },
    call(name: string) {
      return registered.get("pinory_call_tool")!.execute("call", { name, arguments: {} }, undefined, undefined, {} as never);
    }
  };
}

const simpleTool = (name: string, description = name) => ({ name, description, inputSchema: { type: "object" } });

test("the browser's three qualified names load one cold catalog and return all schemas without running tools", async () => {
  const fixture = searchFixture();
  const browser = JSON.parse(readFileSync(new URL("../../../../resources/apps/pinory-browser/tools.json", import.meta.url), "utf8"));
  const prefix = fixture.add("pinory_browser", "Pinory Browser", browser, { cold: true });
  fixture.add("unrelated", "Unrelated", [simpleTool("browser_launch")], { cold: true });
  fixture.activate();
  const active = fixture.active();
  const names = ["browser_launch", "workflow_replay", "browser_open"].map(name => prefix + name);
  await assert.rejects(fixture.call(names[0]!), /Tool catalog not loaded/);
  assert.deepEqual(fixture.reads, []);
  const search = await fixture.search({ query: "", names });
  assert.deepEqual(search.tools?.map(tool => tool.name), names);
  for (const tool of search.tools!) assert.ok(tool.inputSchema, tool.name);
  assert.deepEqual(fixture.reads, ["pinory_browser"]);
  assert.deepEqual(fixture.active(), active);
  await assert.rejects(fixture.call(prefix + "missing"), /Tool unavailable/);
  assert.deepEqual((await fixture.search({ query: prefix + "missing" })).tools, []);
});

test("short names and task text use known catalogs or suggest a cold service without starting it", async () => {
  const fixture = searchFixture();
  const warm = fixture.add("documents", "Documents", [simpleTool("open_document", "Open a text document 打开文档")]);
  const cold = fixture.add("browser", "Pinory Browser", [simpleTool("browser_launch", "Open browser 启动浏览器")], { cold: true });
  fixture.activate();
  for (const input of [{ query: "open_document" }, { query: "", names: ["open_document"] }, { query: "打开文档" }, { query: "open text document" }])
    assert.equal((await fixture.search(input)).tools?.[0]?.name, warm + "open_document");
  const directory = await fixture.search({ query: "" });
  assert.equal(directory.services?.find(service => service.server === cold.slice(0, -2))?.catalog, "pending");
  for (const input of [{ query: "launch browser" }, { query: "browser_launch" }, { query: "", names: ["browser_launch"] }]) {
    const suggested = await fixture.search(input);
    assert.deepEqual(suggested.services?.map(service => service.server), [cold.slice(0, -2)]);
    assert.match(suggested.message ?? "", /unread catalogs/);
  }
  const partial = await fixture.search({ query: "open browser" });
  assert.equal(partial.tools?.[0]?.name, warm + "open_document");
  assert.deepEqual(partial.services?.map(service => [service.server, service.catalog]), [[cold.slice(0, -2), "pending"]]);
  assert.deepEqual((await fixture.search({ query: "mcp__app__other__main__open_document" })).tools, []);
  assert.deepEqual(fixture.reads, []);
  assert.equal((await fixture.search({ server: cold.slice(0, -2), query: "browser_launch" })).tools?.[0]?.name, cold + "browser_launch");
  assert.equal((await fixture.search({ query: "启动浏览器" })).tools?.[0]?.name, cold + "browser_launch");
  assert.deepEqual(fixture.reads, ["browser"]);
});

test("qualified batch search is scoped and permission-filtered, with successful results retained on discovery failure", async () => {
  const fixture = searchFixture();
  const alpha = fixture.add("alpha", "Alpha", [simpleTool("lookup"), simpleTool("private")], { cold: true });
  const beta = fixture.add("beta", "Beta", [simpleTool("lookup")], { cold: true, failOnce: true });
  const gamma = fixture.add("gamma", "Gamma", [simpleTool("lookup")], { cold: true });
  fixture.activate();
  const names = [alpha + "lookup", alpha + "lookup", alpha + "private", beta + "lookup", gamma + "lookup"];
  await withSecurityContext({ projectDir: "fixture", sessionId: "fixture", agentToolNames: [alpha + "lookup", beta + "lookup"] }, async () => {
    await assert.rejects(fixture.call(alpha + "private"), /Tool unavailable/);
    await assert.rejects(fixture.call(gamma + "lookup"), /Tool unavailable/);
    assert.deepEqual((await fixture.search({ query: "", names: [alpha + "private", gamma + "lookup"] })).tools, []);
    assert.deepEqual(fixture.reads, []);
    const partial = await fixture.search({ query: "", names });
    assert.deepEqual(partial.tools?.map(tool => tool.name), [alpha + "lookup"]);
    assert.match(partial.message ?? "", /could not be read/);
    assert.deepEqual(fixture.reads, ["alpha", "beta"]);
    const complete = await fixture.search({ query: "", names });
    assert.deepEqual(complete.tools?.map(tool => tool.name), [alpha + "lookup", beta + "lookup"]);
    assert.deepEqual(fixture.reads, ["alpha", "beta", "beta"]);
    const scoped = await fixture.search({ query: "", names, server: "Alpha" });
    assert.deepEqual(scoped.tools?.map(tool => tool.name), [alpha + "lookup"]);
    const collision = await fixture.search({ query: "lookup" });
    assert.deepEqual(collision.tools?.map(tool => [tool.server, tool.ambiguous]), [[alpha.slice(0, -2), true], [beta.slice(0, -2), true]]);
    assert.equal((await fixture.search({ query: alpha + "private" })).tools?.length, 0);
    assert.deepEqual(fixture.reads, ["alpha", "beta", "beta"]);
  });
});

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

test("exact local-name collisions require a qualified name", () => {
  const catalog = [
    { name: "mcp__alpha__main__search", localName: "search" },
    { name: "mcp__beta__main__search", localName: "search" }
  ];
  assert.deepEqual(resolveExactDeferredToolReferences(catalog, "Call search({ query: 'task' })."), []);
  assert.deepEqual(resolveExactDeferredToolReferences(catalog, "Call mcp__alpha__main__search({ query: 'task' })."), [
    "mcp__alpha__main__search"
  ]);
});

test("service discovery stays lazy and paginated collisions and large signatures remain actionable", async () => {
  const registered = new Map<string, Parameters<ExtensionAPI["registerTool"]>[0]>();
  const catalog = new McpToolCatalog({
    on() {}, registerTool(tool: Parameters<ExtensionAPI["registerTool"]>[0]) { registered.set(tool.name, tool); },
    getAllTools: () => [...registered.values()], getActiveTools: () => [], setActiveTools() {}
  } as unknown as ExtensionAPI);
  const calls: string[] = [];
  for (const id of ["alpha", "beta", "cold"]) {
    const tools = [{ name: "search", inputSchema: { type: "object",
      properties: Object.fromEntries(Array.from({ length: 40 }, (_, i) => ["item".repeat(24) + i, { type: "string" }])) } }];
    catalog.add({ plan: { pluginName: id, pluginId: id, serverName: "main", toolPrefix: `mcp__${id}__main__` },
      tools: id === "cold" ? undefined : tools,
      discover: async () => { calls.push(id); return tools; }, execute: () => async () => ({ content: [], details: {} }) });
  }
  catalog.activate();
  const search = async (input: Record<string, unknown>) => {
    const response = await registered.get("pinory_search_tools")!.execute("query", input, undefined, undefined,
      { model: { contextWindow: 4096 } } as never);
    const content = response.content[0]!;
    assert.ok(content.type === "text");
    assert.ok(Buffer.byteLength(content.text) <= 2048);
    return JSON.parse(content.text);
  };
  assert.equal((await search({ query: "" })).services.length, 3);
  const first = await search({ query: "search", limit: 1 });
  assert.equal(first.tools[0].ambiguous, true);
  assert.equal(first.nextOffset, 1);
  assert.equal((await search({ query: "search", offset: first.nextOffset })).tools[0].server, "mcp__beta__main");
  const large = await search({ query: first.tools[0].name });
  assert.equal(large.tools[0].truncated, true);
  assert.ok(large.tools[0].parameters.length);
  assert.deepEqual(calls, []);
  await Promise.all([search({ query: "", server: "cold" }), search({ query: "", server: "cold" })]);
  assert.deepEqual(calls, ["cold"]);
  assert.deepEqual((await search({ query: "nonexistent", server: "cold" })).tools, []);
});

test("get_tools, Skills and searches leave deferred schemas outside the model prefix", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-deferred-mcp-"));
  const handlers = new Map<string, (event: unknown, context: unknown) => unknown>();
  const tools = new Map<string, { constrainedSampling?: unknown; execute: (...args: any[]) => Promise<unknown> }>();
  let active = ["read"];
  let session: AgentSessionWrapper | undefined;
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
    const plans: McpServerPlan[] = [{
        projectPath: cwd, manifestFingerprint: "fixture",
        pluginId: "sample",
        pluginName: "浏览器自动化",
        pluginPath: cwd,
        serverName: "main",
        toolPrefix: "mcp__sample__main__",
        config: {
          transport: "stdio",
          command: "node",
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
    }];

    mcpBridge(pi, plans);
    await handlers.get("session_start")?.({}, { cwd });
    assert.deepEqual(active.sort(), [
      "pinory_call_tool",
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
      getToolDefinition(name: string) { return tools.get(name); },
      getActiveToolNames() { return [...active]; },
      dispose() {}
    } as unknown as AgentSessionLike;
    session = new AgentSessionWrapper(inner);
    const listed = await session.send({ type: "get_tools" }) as { tools: Array<{ name: string; active: boolean }> };
    assert.equal(listed.tools.find((tool) => tool.name === "pinory_search_tools")?.active, true);
    assert.equal(listed.tools.some((tool) => tool.name === "pinory_describe_tools"), false);
    assert.equal(listed.tools.some((tool) => tool.name === "pinory_call_tool"), true);

    await handlers.get("before_agent_start")?.({
      messageType: "custom", message: { customType: "fixture", content: "background wakeup" },
      systemPromptOptions: { sections: {} }
    }, { cwd });
    assert.equal(active.includes("mcp__sample__main__browser_launch"), false, "custom turns must not read a missing user prompt");
    await handlers.get("before_agent_start")?.({
      messageType: "user",
      prompt: "<skill>Call browser_launch({ url: requestedUrl }).</skill>"
    }, { cwd });
    assert.equal(active.includes("mcp__sample__main__browser_launch"), false);
    assert.equal(active.includes("mcp__sample__main__workflow_replay"), false);

    const skill = await handlers.get("tool_result")?.({
      toolName: "read",
      input: { path: "C:/project/.pi/skills/example/SKILL.md" },
      content: [{ type: "text", text: "Continue with workflow_replay({}) after launch." }]
    }, { cwd });
    assert.match(JSON.stringify(skill), /mcp__sample__main__workflow_replay/);
    assert.equal(active.includes("mcp__sample__main__workflow_replay"), false);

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
    const found = await loader.execute("call-1", { query: "打开浏览器", limit: 1 }, undefined, undefined, {});
    assert.match(JSON.stringify(found), /浏览器自动化|browser_launch/);
    assert.equal(active.includes("mcp__sample__main__browser_launch"), false);
    assert.equal(active.includes("mcp__sample__main__workflow_replay"), false);
    const exact = await loader.execute("call-2", { query: "workflow_replay", limit: 1 }, undefined, undefined, {});
    assert.match(JSON.stringify(exact), /inputSchema/);
    assert.equal(active.includes("mcp__sample__main__workflow_replay"), false);
    pi.setActiveTools(["read", "pinory_search_tools"]);
    const nativeResult = await loader.execute("call-3", { query: "workflows", limit: 1 }, undefined, undefined, {}) as { details: { added: string[] } };
    assert.deepEqual(nativeResult.details.added, []);
    assert.equal(active.includes("mcp__sample__main__workflow_replay"), false);
    pi.registerTool({ name: "native_lookup", description: "Native lookup", parameters: {}, execute: async () => ({ content: [] }) } as never);
    pi.registerTool({ name: "hidden_lookup", description: "Hidden lookup", exposure: "hidden", parameters: {}, execute: async () => ({ content: [] }) } as never);
    const beforeSearch = [...active];
    const nativeLookup = await loader.execute("call-4", { query: "native_lookup" }, undefined, undefined, {}) as { details: { matches: string[]; added: string[] } };
    assert.deepEqual(nativeLookup.details, { matches: ["native_lookup"], added: [] });
    assert.deepEqual(active, beforeSearch);
    const hiddenLookup = await loader.execute("call-5", { query: "hidden_lookup" }, undefined, undefined, {}) as { details: { matches: string[] } };
    assert.deepEqual(hiddenLookup.details.matches, []);
  } finally {
    try { await session?.destroy(); }
    finally { rmSync(cwd, { recursive: true, force: true }); }
  }
});

test("project-enabled lazy native tools remain deferred and searchable when a saved session resumes", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-native-tool-discovery-"));
  const cwd = join(root, "project");
  const agentDir = join(root, "agent");
  let session: Awaited<ReturnType<typeof createAgentSessionFromServices>>["session"] | undefined;
  try {
    for (const dir of [join(cwd, ".pi"), agentDir]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ plugins: { entries: { "pi-secrets-local": { enabled: false } } } }));
    writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { "pi-secrets-local": { enabled: true } } } }));
    assert.equal(readPluginEnableState(cwd, agentDir, "pi-secrets-local").loadEnabled, true);
    const resource = discoverExtensionResources({ cwd, agentDir, kind: "plugin" }).find(item => item.manifest.id === "pi-secrets-local");
    assert.ok(resource);
    assert.equal(resource.manifest.lifecycle, "lazy");
    const plans: McpServerPlan[] = [{
        projectPath: cwd, manifestFingerprint: "fixture",
        pluginId: "sample", pluginName: "Sample", pluginPath: root, serverName: "main", toolPrefix: "mcp__sample__main__",
        config: { transport: "stdio", command: process.execPath, tools: [
          { name: "browse", description: "Navigate a browser", inputSchema: { type: "object" } }
        ] }
    }];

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
          extensionFactories: [pi => mcpBridge(pi, plans)]
        }
      });
      const created = await createAgentSessionFromServices({ services, sessionManager: SessionManager.open(sessionFile) });
      session = created.session;
      assert.deepEqual(created.extensionsResult.errors, []);
      await session.bindExtensions({});
      assert.equal(session.sessionId, originalId);
      assert.ok(!session.getActiveToolNames().includes("local_credentials_get"));
      assert.ok(!session.getActiveToolNames().includes("local_credentials_find"));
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
    rmSync(root, { recursive: true, force: true });
  }
});
