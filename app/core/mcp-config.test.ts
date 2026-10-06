import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  invalidateMcpToolCaches,
  ensureMcpToolMetadata,
  mcpServerPlanFingerprint,
  mcpServerSchemaFingerprint,
  readCachedMcpTools,
  refreshMcpToolCaches
} from "./mcp-cache.ts";
import {
  collectMcpServerPlans,
  mcpPlanFileForCwd,
  readMcpRuntimePlan,
  type McpServerPlan
} from "./mcp-plan.ts";
import { readPluginManifest } from "./plugin-manifest.ts";
import { createPiAgentUiResourceOptions } from "./resource-policy.ts";
import { cacheDir } from "./paths.ts";
import { pathKey } from "./path-utils.ts";
import { migrateRuntimeLayout } from "./runtime-layout.ts";

test("legacy MCP cache survives directory migration without connecting, within its project and original protocol", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-legacy-cache-"));
  const pluginId = `legacy-${process.pid}-${Date.now()}`;
  const plan: McpServerPlan = { projectPath: root, pluginId, pluginName: "Legacy", pluginPath: root,
    pluginVersion: "1", manifestFingerprint: "fixture", serverName: "http", toolPrefix: "fixture__",
    config: { transport: "streamable-http", url: "http://127.0.0.1:9/mcp" } };
  const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const schemaFingerprint = hash({ pluginId, pluginPath: pathKey(root), pluginVersion: "1", manifestFingerprint: "fixture", serverName: "http", transport: "streamable-http", url: plan.config.url });
  const configFingerprint = hash({ projectPath: pathKey(root), schemaFingerprint });
  const tools = [{ name: "fixture", inputSchema: { type: "object" } }];
  const toolCacheDir = join(cacheDir, "mcp-tools");
  const legacyDir = join(root, ".pinory", "mcp-tools");
  mkdirSync(legacyDir, { recursive: true });
  const file = join(toolCacheDir, `${configFingerprint.slice(0, 16)}.json`);
  writeFileSync(join(legacyDir, `${configFingerprint.slice(0, 16)}.json`), JSON.stringify({ ...plan, generatedAt: new Date().toISOString(), status: "fresh", schemaFingerprint, configFingerprint, schemaHash: hash(tools), tools }));
  try {
    assert.equal(readCachedMcpTools(plan), undefined);
    migrateRuntimeLayout({ appHomeDir: root, runtimeHomeDir: join(root, "runtime-home"), hostStateDir: join(root, ".pi", "pinory"), cacheDir });
    assert.equal(existsSync(join(root, ".pinory")), false);
    assert.equal(existsSync(file), true);
    assert.equal(readCachedMcpTools({ ...plan, projectPath: join(root, "other") }), undefined);
    assert.equal(readCachedMcpTools({ ...plan, config: { ...plan.config, protocolVersion: "2026-07-28" } }), undefined);
    assert.deepEqual(readCachedMcpTools(plan), tools);
    assert.equal(existsSync(file), false);
    assert.ok(existsSync(join(toolCacheDir, `${mcpServerPlanFingerprint(plan).slice(0, 16)}.json`)));
    assert.deepEqual(await ensureMcpToolMetadata([plan]), []);
    assert.equal(readCachedMcpTools({ ...plan, projectPath: join(root, "other") }), undefined);
  } finally { invalidateMcpToolCaches({ pluginId, pluginPath: root }); rmSync(root, { recursive: true, force: true }); }
});

test("plugin manifests preserve bounded MCP request and restart settings", () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-mcp-config-"));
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
  assert.notEqual(first, mcpServerPlanFingerprint({ ...base, config: { ...base.config, requestTimeoutMs: 120000 } }));
  assert.notEqual(first, mcpServerPlanFingerprint({
    ...base,
    config: { ...base.config, tools: [{ name: "new", inputSchema: { type: "object" } }] }
  }));
});

test("MCP cache preserves an empty tool list and rejects a schema hash mismatch", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-mcp-empty-cache-"));
  const serverFile = join(root, "server.mjs");
  const pluginId = `empty-${process.pid}-${Date.now()}`;
  const plan: McpServerPlan = {
    projectPath: root,
    pluginId,
    pluginName: "Empty",
    pluginPath: root,
    pluginVersion: "1.0.0",
    manifestFingerprint: "empty-manifest",
    serverName: "worker",
    toolPrefix: `mcp__${pluginId}__worker__`,
    config: {
      transport: "stdio",
      command: process.execPath,
      args: [serverFile],
      cwd: root,
      connectionTimeoutMs: 2_000
    }
  };
  writeFileSync(serverFile, emptyMcpServerSource(), "utf8");
  try {
    const [refresh] = await refreshMcpToolCaches([plan], { force: true });
    assert.equal(refresh?.success, true);
    assert.equal(refresh?.toolCount, 0);
    assert.deepEqual(readCachedMcpTools(plan), []);
    assert.deepEqual(readCachedMcpTools({ ...plan, projectPath: join(root, "another-project") }), []);

    const cache = JSON.parse(readFileSync(refresh!.cacheFile, "utf8")) as Record<string, unknown>;
    cache.tools = [{ name: "tampered", inputSchema: { type: "object" } }];
    writeFileSync(refresh!.cacheFile, JSON.stringify(cache), "utf8");
    assert.equal(readCachedMcpTools(plan), undefined);
  } finally {
    invalidateMcpToolCaches({ projectPath: root, pluginId, pluginPath: root });
    rmSync(root, { recursive: true, force: true });
  }
});

test("new sessions refresh deferred MCP schemas after a globally enabled plugin upgrade", async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-mcp-upgrade-"));
  const agentDir = join(root, "agent");
  const project = join(root, "project");
  const pluginId = `upgrade-${process.pid}-${Date.now()}`;
  const plugin = join(agentDir, "extensions", pluginId);
  const serverFile = join(plugin, "server.mjs");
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
          toolLoading: "deferred"
        }
      }
    }
  }), "utf8");

  try {
    mkdirSync(plugin, { recursive: true });
    mkdirSync(project, { recursive: true });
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
    assert.equal(oldRefresh?.success, true);
    assert.equal(existsSync(oldRefresh!.cacheFile), true);

    writeManifest("0.22.0");
    writeFileSync(serverFile, mcpServerSource([
      { name: "browser_launch", description: "Launch a browser" },
      { name: "workflow_replay", description: "Replay a workflow" }
    ]), "utf8");

    const [upgradedPlan] = await collectMcpServerPlans({ cwd: project, agentDir, settingsManager });
    assert.ok(upgradedPlan);
    assert.equal(upgradedPlan.pluginVersion, "0.22.0");
    assert.equal(upgradedPlan.config.tools, undefined);
    assert.equal(existsSync(oldRefresh!.cacheFile), true);

    await createPiAgentUiResourceOptions({ cwd: project, agentDir, settingsManager });
    const runtimePlan = readMcpRuntimePlan(project);
    assert.deepEqual(runtimePlan?.servers[0]?.config.tools?.map((tool) => tool.name), [
      "browser_launch",
      "workflow_replay"
    ]);
    assert.equal(existsSync(oldRefresh!.cacheFile), false);
  } finally {
    if (oldPlan) invalidateMcpToolCaches({ pluginId, pluginPath: plugin });
    rmSync(mcpPlanFileForCwd(project), { force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

function emptyMcpServerSource(): string {
  return mcpServerSource([]);
}

function mcpServerSource(tools: Array<{ name: string; description: string }>): string {
  const serializedTools = JSON.stringify(tools.map((tool) => ({
    ...tool,
    inputSchema: { type: "object", properties: {} }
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
    }
  }
});
`;
}
