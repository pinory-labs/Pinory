import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  invalidateMcpToolCaches,
  mcpServerPlanFingerprint,
  mcpServerSchemaFingerprint,
  readCachedMcpTools,
  refreshMcpToolCaches
} from "./mcp-cache.ts";
import type { McpServerPlan } from "./mcp-plan.ts";
import { readPluginManifest } from "./plugin-manifest.ts";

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

function emptyMcpServerSource(): string {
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
      send({ jsonrpc: "2.0", id: message.id, result: { tools: [] } });
    }
  }
});
`;
}
