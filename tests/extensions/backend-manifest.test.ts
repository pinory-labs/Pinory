import test from "node:test";
import assert from "node:assert/strict";
import { parseExtensionManifest, readRuntimeEnvironment } from "../../app/core/plugin-manifest.ts";

const tool = { name: "read", description: "Read business data", inputSchema: { type: "object" }, path: "/read" };
const adapter = { transport: "streamable-http", protocolVersion: "2026-07-28", adapter: { api: "business", tools: [tool] } };
test("App and plugin share language-neutral backends and explicit MCP mappings; invalid mixed or expanding declarations fail", () => {
  for (const kind of ["app", "plugin"] as const) {
    const raw = { id: "fixture", serverApis: { business: { transport: "http", process: { command: "./bin/backend-{platform}-{arch}{exe}" } } }, mcp: { servers: { main: adapter } } };
    const manifest = parseExtensionManifest(raw, "/fixture", kind);
    assert.equal(manifest.serverApis.business?.process?.command, "./bin/backend-{platform}-{arch}{exe}");
    assert.equal(manifest.mcp?.servers.main?.adapter?.tools[0]?.path, "/read");
    assert.throws(() => parseExtensionManifest({ ...raw, serverApis: { business: { ...raw.serverApis.business, entry: "index.js" } } }, "/fixture", kind), /Invalid HTTP process/);
    assert.throws(() => parseExtensionManifest({ ...raw, serverApis: {} }, "/fixture", kind), /declared HTTP/);
    assert.throws(() => parseExtensionManifest({ ...raw, mcp: { servers: { main: { ...adapter, url: "https://outside.invalid" } } } }, "/fixture", kind), /Invalid MCP/);
    assert.throws(() => parseExtensionManifest({ ...raw, mcp: { servers: { main: { ...adapter, adapter: { api: "business", tools: [{ ...tool, path: "//outside.invalid" }] } } } } }, "/fixture", kind), /Invalid MCP adapter tool/);
  }
});

test("environment languages are open; custom archives require pinned safe assets and do not accept unrelated configuration", () => {
  const environment = { language: "a-new-language", version: "^7.2", distribution: { version: "7.2.1", platforms: {
    "linux-x64": { url: "https://vendor.invalid/release.tar.gz", sha256: "a".repeat(64), root: "sdk", executable: "bin/tool" }
  } } };
  assert.equal(readRuntimeEnvironment(environment)?.language, "a-new-language");
  assert.throws(() => readRuntimeEnvironment({ ...environment, unexpected: true }), /Unknown environment/);
  assert.throws(() => readRuntimeEnvironment({ ...environment, dependencies: { lockFile: "lock" } }), /Node\/Python/);
  assert.throws(() => readRuntimeEnvironment({ ...environment, distribution: { ...environment.distribution, platforms: {
    "linux-x64": { ...environment.distribution.platforms["linux-x64"], executable: "../outside" }
  } } }), /escaped/);
});
