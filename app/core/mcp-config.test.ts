import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { createAgentSessionFromServices, createAgentSessionServices, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  invalidateMcpToolCaches,
  mcpServerPlanFingerprint,
  mcpServerSchemaFingerprint,
  readCachedMcpTools,
  refreshMcpToolCaches
} from "./mcp-cache.ts";
import {
  collectMcpServerPlans,
  type McpServerPlan
} from "./mcp-plan.ts";
import { readPluginManifest } from "./plugin-manifest.ts";
import { createPinoryResourceOptions } from "./resource-policy.ts";
import { cacheDir } from "./paths.ts";

test("MCP caches require the current schema, protocol and authentication scope", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-cache-"));
  const plan: McpServerPlan = { projectPath: root, pluginId: "cache-fixture-" + process.pid, pluginName: "Fixture", pluginPath: root,
    pluginVersion: "1", manifestFingerprint: "fixture", serverName: "http", toolPrefix: "fixture__",
    config: { transport: "streamable-http", url: "http://127.0.0.1:9/mcp" } };
  const tools = [{ name: "fixture", inputSchema: { type: "object" } },
    { name: "bad_cached", inputSchema: { type: "object", required: ["title"], additionalProperties: false } }];
  const configFingerprint = mcpServerPlanFingerprint(plan);
  const stored = join(cacheDir, "mcp-tools", `${configFingerprint.slice(0, 16)}.json`);
  mkdirSync(join(cacheDir, "mcp-tools"), { recursive: true });
  writeFileSync(stored, JSON.stringify({ ...plan, generatedAt: new Date().toISOString(), status: "fresh",
    configFingerprint, schemaFingerprint: mcpServerSchemaFingerprint(plan),
    schemaHash: createHash("sha256").update(JSON.stringify(tools)).digest("hex"), tools }));
  try {
    assert.deepEqual(readCachedMcpTools(plan), [tools[0]]);
    assert.notEqual(mcpServerPlanFingerprint({ ...plan, extensionKind: "app" }), mcpServerPlanFingerprint({ ...plan, extensionKind: "plugin" }));
    assert.equal(readCachedMcpTools({ ...plan, extensionKind: "app" }), undefined);
    assert.equal(readCachedMcpTools({ ...plan, projectPath: join(root, "other") }), undefined);
    assert.equal(readCachedMcpTools({ ...plan, config: { ...plan.config, protocolVersion: "2026-07-28" } }), undefined);
  } finally { rmSync(stored, { force: true }); rmSync(root, { recursive: true, force: true }); }
});

test("plugin manifests preserve bounded MCP request and restart settings", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-mcp-config-"));
  try {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "plugin.json"), JSON.stringify({
      id: "demo",
      mcp: {
        servers: {
          worker: {
            transport: "stdio",
            command: "node",
            requestTimeoutMs: 120000,
            toolTimeouts: { slow: 600000 },
            restartMaxAttempts: 3,
            restartBackoffMs: 750
          },
          invalid: {
            transport: "stdio",
            command: "node",
            requestTimeoutMs: Number.MAX_SAFE_INTEGER,
            toolTimeouts: { slow: Number.MAX_SAFE_INTEGER },
            restartMaxAttempts: 100
          }
        }
      }
    }), "utf8");
    const config = readPluginManifest(root).mcp?.servers.worker;
    assert.equal(config?.requestTimeoutMs, 120000);
    assert.deepEqual(config?.toolTimeouts, { slow: 600000 });
    assert.equal(config?.restartMaxAttempts, 3);
    assert.equal(config?.restartBackoffMs, 750);
    const invalid = readPluginManifest(root).mcp?.servers.invalid;
    assert.equal(invalid?.requestTimeoutMs, undefined);
    assert.equal(invalid?.toolTimeouts, undefined);
    assert.equal(invalid?.restartMaxAttempts, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("MCP cache fingerprint changes with plugin, config, and schema changes", () => {
  const base: McpServerPlan = {
    projectPath: "C:/projects/demo",
    pluginId: "demo",
    pluginName: "Demo",
    pluginPath: "C:/plugins/demo",
    pluginVersion: "1.0.0",
    manifestFingerprint: "manifest-a",
    serverName: "worker",
    toolPrefix: "mcp__demo__worker__",
    config: { transport: "stdio", command: "node", requestTimeoutMs: 60000 }
  };
  const first = mcpServerPlanFingerprint(base);
  assert.notEqual(first, mcpServerPlanFingerprint({ ...base, projectPath: "C:/projects/other" }));
  assert.equal(mcpServerSchemaFingerprint(base), mcpServerSchemaFingerprint({ ...base, projectPath: "C:/projects/other" }));
  assert.notEqual(first, mcpServerPlanFingerprint({ ...base, pluginVersion: "1.0.1" }));
  for (const patch of [{ entry: "./changed.ts" }, { handler: "otherHandler" }]) {
    assert.notEqual(first, mcpServerPlanFingerprint({ ...base, config: { ...base.config, ...patch } }));
  }
  assert.notEqual(first, mcpServerPlanFingerprint({ ...base, config: { ...base.config, requestTimeoutMs: 120000 } }));
  assert.notEqual(first, mcpServerPlanFingerprint({
    ...base,
    config: { ...base.config, tools: [{ name: "new", inputSchema: { type: "object" } }] }
  }));
});

test("MCP cache preserves an empty tool list and rejects a schema hash mismatch", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-mcp-empty-cache-"));
  const serverFile = join(root, "server.mjs");
  const pluginId = `empty-${process.pid}-${Date.now()}`;
  const pluginPath = join(root, ".pi", "extensions", pluginId);
  mkdirSync(pluginPath, { recursive: true });
  writeFileSync(join(pluginPath, "plugin.json"), JSON.stringify({ id: pluginId, name: "Empty", version: "1.0.0" }));
  writeFileSync(join(root, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { [pluginId]: { enabled: true } } } }));
  writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "off" });
  const plan: McpServerPlan = {
    projectPath: root,
    pluginId,
    pluginName: "Empty",
    pluginPath,
    extensionKind: "plugin",
    pluginVersion: "1.0.0",
    manifestFingerprint: "empty-manifest",
    serverName: "worker",
    toolPrefix: `mcp__${pluginId}__worker__`,
    config: {
      transport: "stdio",
      command: process.execPath,
      args: [serverFile],
      cwd: root,
      connectionTimeoutMs: 10_000
    }
  };
  const starts = join(root, "starts.log");
  writeFileSync(serverFile, `import {appendFileSync} from 'node:fs';appendFileSync(${JSON.stringify(starts)},'started;');\n` + emptyMcpServerSource(), "utf8");
  try {
    const [[refresh], [concurrent]] = await Promise.all([
      refreshMcpToolCaches([plan], { force: true }),
      refreshMcpToolCaches([plan], { force: true })
    ]);
    assert.deepEqual(concurrent, refresh);
    assert.equal(readFileSync(starts, "utf8"), "started;", "Concurrent metadata requests must share one refresh");
    assert.equal(refresh?.success, true, JSON.stringify(refresh));
    assert.equal(refresh?.toolCount, 0);
    assert.deepEqual(readCachedMcpTools(plan), []);
    assert.deepEqual(readCachedMcpTools({ ...plan, projectPath: join(root, "another-project") }), []);

    const cache = JSON.parse(readFileSync(refresh!.cacheFile, "utf8")) as Record<string, unknown>;
    cache.tools = [{ name: "tampered", inputSchema: { type: "object" } }];
    writeFileSync(refresh!.cacheFile, JSON.stringify(cache), "utf8");
    assert.equal(readCachedMcpTools(plan), undefined);
  } finally {
    invalidateMcpToolCaches({ projectPath: root, pluginId, pluginPath });
    rmSync(root, { recursive: true, force: true });
  }
});

test("new sessions refresh deferred MCP schemas after a globally enabled plugin upgrade", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-mcp-upgrade-"));
  const agentDir = join(root, "agent");
  const project = join(root, "project");
  const pluginId = `upgrade-${process.pid}-${Date.now()}`;
  const plugin = join(agentDir, "extensions", pluginId);
  const serverFile = join(plugin, "server.mjs");
  const starts = join(root, "upgraded-service-starts.log");
  let oldPlan: McpServerPlan | undefined;

  const writeManifest = (version: string) => writeFileSync(join(plugin, "plugin.json"), JSON.stringify({
    id: pluginId,
    name: "Upgrade Test",
    version,
    mcp: {
      servers: {
        browser: {
          transport: "stdio",
          command: process.execPath,
          args: [serverFile],
          cwd: ".",
          connectionTimeoutMs: 5_000,
        }
      }
    }
  }), "utf8");

  try {
    mkdirSync(plugin, { recursive: true });
    mkdirSync(project, { recursive: true });
    // This fixture explicitly starts its server in the global installation,
    // outside the project's business scope. Cache invalidation is tested here;
    // narrow-directory rejection has separate coverage.
    writeProjectRuntimeSettings(project, { executionMode: "host-unrestricted" });
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
      plugins: { entries: { [pluginId]: { enabled: true } } }
    }), "utf8");
    writeManifest("0.20.0");
    writeFileSync(serverFile, mcpServerSource([
      { name: "legacy_tool", description: "Legacy tool" }
    ]), "utf8");

    const settingsManager = SettingsManager.create(project, agentDir, { projectTrusted: true });
    [oldPlan] = await collectMcpServerPlans({ cwd: project, agentDir, settingsManager });
    assert.ok(oldPlan);
    assert.equal(oldPlan.config.tools, undefined);
    const [oldRefresh] = await refreshMcpToolCaches([oldPlan], { force: true });
    assert.equal(oldRefresh?.success, true, JSON.stringify(oldRefresh));
    assert.equal(existsSync(oldRefresh!.cacheFile), true);

    writeManifest("0.22.0");
    writeFileSync(serverFile, `import {appendFileSync} from 'node:fs';appendFileSync(${JSON.stringify(starts)}, 'started;');\n` + mcpServerSource([
      { name: "browser_launch", description: "Launch a browser" },
      { name: "bad_remote", description: "Invalid declaration", inputSchema: { type: "object", required: ["title"], additionalProperties: false } },
      { name: "workflow_replay", description: "Replay a workflow" }
    ]), "utf8");

    const [upgradedPlan] = await collectMcpServerPlans({ cwd: project, agentDir, settingsManager });
    assert.ok(upgradedPlan);
    assert.equal(upgradedPlan.pluginVersion, "0.22.0");
    assert.equal(upgradedPlan.config.tools, undefined);
    assert.equal(existsSync(oldRefresh!.cacheFile), true);

    await withAgentTools(project, agentDir, settingsManager, async session => {
      assert.equal(readCachedMcpTools(upgradedPlan), undefined, "opening chat must not start an uncached service");
      assert.equal(existsSync(starts), false, "opening chat did not execute the server entry");
      const search = session.getToolDefinition("pinory_search_tools");
      assert.ok(search);
      await search.execute("search-keyword", { query: "browser_launch" }, undefined, undefined, {} as never);
      assert.equal(existsSync(starts), false, "an ordinary keyword does not start unknown services");
      const result = await search.execute("search-service",
        { query: upgradedPlan.toolPrefix.slice(0, -2), server: "Upgrade Test", limit: 6 }, undefined, undefined, {} as never);
      assert.match(JSON.stringify(result), /browser_launch/);
      assert.match(JSON.stringify(result), /workflow_replay/);
      assert.doesNotMatch(JSON.stringify(result), /bad_remote/);
      assert.equal(session.getToolDefinition(`${upgradedPlan.toolPrefix}bad_remote`), undefined);
      assert.deepEqual(readCachedMcpTools(upgradedPlan)?.map(tool => tool.name), ["browser_launch", "workflow_replay"]);
      const tool = session.getToolDefinition(`${upgradedPlan.toolPrefix}browser_launch`);
      assert.ok(tool);
      const called = await tool.execute("run", {}, undefined, undefined, {} as never);
      assert.deepEqual(called.content, [{ type: "text", text: "browser_launch" }]);
      assert.equal(readFileSync(starts, "utf8"), "started;", "tool discovery and invocation reuse the connection");
    });
    assert.equal(existsSync(oldRefresh!.cacheFile), false);
  } finally {
    // Release temporary module ownership before removing its cwd.
    const { disposeExtensionModules } = await import("./extension-module-host.ts");
    await disposeExtensionModules(undefined, project);
    if (oldPlan) invalidateMcpToolCaches({ pluginId, pluginPath: plugin });
    rmSync(root, { recursive: true, force: true });
  }
});

function emptyMcpServerSource(): string {
  return mcpServerSource([]);
}

for (const brokenKind of ["app", "plugin"] as const) {
  test(`a broken ${brokenKind} cannot block chat or the same-ID extension of the other kind`, async () => {
    const root = mkdtempSync(join(tmpdir(), "pinory-mcp-failure-"));
    const agentDir = join(root, "agent"), project = join(root, "project");
    const id = `failure-${process.pid}-${Date.now()}`;
    const packagePaths = [join(project, ".pi/apps", id), join(project, ".pi/extensions", id)];
    try {
      mkdirSync(project, { recursive: true });
      for (const kind of ["app", "plugin"] as const) {
        const directory = join(project, ".pi", kind === "app" ? "apps" : "extensions", id);
        mkdirSync(directory, { recursive: true });
        writeFileSync(join(directory, "view.html"), "<!doctype html><title>Fixture</title>");
        const broken = kind === brokenKind;
        writeFileSync(join(directory, "server.mjs"), modernMcpServerSource());
        writeFileSync(join(directory, "broken.mjs"), "import './missing-module.mjs'; export function handleMcp() {}");
        writeFileSync(join(directory, kind === "app" ? "app.json" : "plugin.json"), JSON.stringify({
          id, version: "1.0.0", runtimeEntries: [],
          ...(kind === "app" ? { apps: [{ id: "main", label: "Fixture", instanceScope: "project", entry: "view.html", server: "main", resourceUri: `ui://${id}/main.html` }] } : {}),
          mcp: { servers: { main: broken
            // Exercise import diagnostics, not a race against concurrent worker startup.
            ? { transport: "streamable-http", protocolVersion: "2026-07-28", entry: "./broken.mjs", handler: "handleMcp", connectionTimeoutMs: 15000 }
            : { transport: "streamable-http", protocolVersion: "2026-07-28", entry: "./server.mjs", handler: "handleMcp", connectionTimeoutMs: 15000 }
          } }
        }));
      }
      mkdirSync(agentDir, { recursive: true });
      writeFileSync(join(project, ".pi/settings.json"), JSON.stringify({
        apps: { entries: { [id]: { enabled: true } } }, plugins: { entries: { [id]: { enabled: true } } }
      }));
      writeProjectRuntimeSettings(project, { executionMode: "host-unrestricted", approvalMode: "off" });
      const settingsManager = SettingsManager.create(project, agentDir, { projectTrusted: true });
      const plans = (await collectMcpServerPlans({ cwd: project, agentDir, settingsManager })).filter(plan => plan.pluginId === id);
      assert.equal(plans.length, 2);
      const broken = plans.find(plan => plan.extensionKind === brokenKind)!;
      const healthy = plans.find(plan => plan.extensionKind !== brokenKind)!;
      await withAgentTools(project, agentDir, settingsManager, async session => {
        assert.equal(readCachedMcpTools(broken), undefined);
        assert.equal(readCachedMcpTools(healthy), undefined);
        await assert.rejects(searchTools(session, broken, "healthy"));
        const result = await searchTools(session, healthy, "healthy");
        assert.match(JSON.stringify(result), new RegExp(`${healthy.toolPrefix}healthy`));
        assert.equal(readCachedMcpTools(broken), undefined);
      });

      // A repaired installation is retried on the next resource load, without a permanent failure cache.
      const brokenPath = join(project, ".pi", brokenKind === "app" ? "apps" : "extensions", id);
      const manifestFile = join(brokenPath, brokenKind === "app" ? "app.json" : "plugin.json");
      const repaired = JSON.parse(readFileSync(manifestFile, "utf8"));
      repaired.version = "1.0.1";
      repaired.mcp.servers.main = { transport: "streamable-http", protocolVersion: "2026-07-28", entry: "./server.mjs",
        handler: "handleMcp", connectionTimeoutMs: 15000 };
      writeFileSync(manifestFile, JSON.stringify(repaired));
      await withAgentTools(project, agentDir, settingsManager, async session => {
        const result = await searchTools(session, broken, "healthy");
        assert.match(JSON.stringify(result), new RegExp(`${broken.toolPrefix}healthy`));
      });
    } finally {
      const { disposeExtensionModules } = await import("./extension-module-host.ts");
      await disposeExtensionModules(undefined, project);
      for (const pluginPath of packagePaths) invalidateMcpToolCaches({ pluginId: id, pluginPath });
        rmSync(root, { recursive: true, force: true });
    }
  });
}

type TestSession = Awaited<ReturnType<typeof createAgentSessionFromServices>>["session"];
async function withAgentTools(cwd: string, agentDir: string, settingsManager: SettingsManager,
  check: (session: TestSession) => Promise<void>) {
  const options = await createPinoryResourceOptions({ cwd, agentDir, settingsManager });
  const services = await createAgentSessionServices({ cwd, agentDir, settingsManager, resourceLoaderOptions: options });
  const { session } = await createAgentSessionFromServices({ services, sessionManager: SessionManager.inMemory(cwd) });
  try { await session.bindExtensions({}); await check(session); }
  finally { await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); session.dispose(); }
}

function searchTools(session: TestSession, plan: McpServerPlan, query: string) {
  const search = session.getToolDefinition("pinory_search_tools");
  assert.ok(search);
  return search.execute("search-only", { query, server: plan.toolPrefix.slice(0, -2), limit: 6 }, undefined, undefined, {} as never);
}

function modernMcpServerSource(): string {
  return `
import { McpServer, createMcpHandler } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/server"))};
const handler = createMcpHandler(() => {
  const server = new McpServer({ name: "healthy-fixture", version: "1.0.0" }, { supportedProtocolVersions: ["2026-07-28"] });
  server.registerTool("healthy", { description: "Healthy tool", inputSchema: {} }, async () => ({ content: [] }));
  return server;
}, { legacy: "reject", keepAliveMs: 0 });
export const handleMcp = request => handler.fetch(request);
`;
}

function mcpServerSource(tools: Array<{ name: string; description: string; inputSchema?: object }>): string {
  const serializedTools = JSON.stringify(tools.map((tool) => ({
    ...tool,
    inputSchema: tool.inputSchema ?? { type: "object", properties: {} }
  })));
  return `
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
        serverInfo: { name: "empty-test", version: "1.0.0" }
      }});
    } else if (message.method === "tools/list") {
      send({ jsonrpc: "2.0", id: message.id, result: { tools: ${serializedTools} } });
    } else if (message.method === "tools/call") {
      send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: message.params.name }] } });
    }
  }
});
`;
}
