import test from "node:test";
import assert from "node:assert/strict";
import { parseExtensionManifest, readRuntimeEnvironment } from "../../app/core/plugin-manifest.ts";

const tool = { name: "read", description: "Read business data", inputSchema: { type: "object" }, path: "/read" };
const adapter = { transport: "streamable-http", protocolVersion: "2026-07-28", adapter: { api: "business", tools: [tool] } };

test("extension manifests cannot control whether MCP tools are sent to the model", () => {
  assert.throws(() => parseExtensionManifest({
    id: "fixture",
    mcp: { servers: { main: { transport: "stdio", command: "node", toolLoading: "eager" } } }
  }, "/fixture", "plugin"), /exposure is managed by Pinory/);
});

test("App and plugin share language-neutral backends and explicit MCP mappings; invalid mixed or expanding declarations fail", () => {
  for (const kind of ["app", "plugin"] as const) {
    const raw = { id: "fixture", serverApis: { business: { transport: "http", process: { entry: "./bin/backend-{platform}-{arch}{exe}" } } }, mcp: { servers: { main: adapter } } };
    const manifest = parseExtensionManifest(raw, "/fixture", kind);
    assert.equal(manifest.serverApis.business?.process?.entry, "./bin/backend-{platform}-{arch}{exe}");
    assert.equal(manifest.mcp?.servers.main?.adapter?.tools[0]?.path, "/read");
    assert.throws(() => parseExtensionManifest({ ...raw, serverApis: { business: { ...raw.serverApis.business, entry: "index.js" } } }, "/fixture", kind), /Invalid HTTP process/);
    assert.throws(() => parseExtensionManifest({ ...raw, serverApis: { business: { transport: "http", process: { command: "python", args: ["./backend.py"] } } } }, "/fixture", kind), /Invalid HTTP process/);
    for (const entry of ["../outside.py", "/absolute.py", "C:/outside.exe", "folder\\backend.py"]) {
      assert.throws(() => parseExtensionManifest({ ...raw, serverApis: { business: { transport: "http", process: { entry } } } }, "/fixture", kind), /Invalid HTTP process/);
    }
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
  assert.throws(() => readRuntimeEnvironment({ ...environment, dependencies: { lockFiles: { default: "lock" } } }), /Node\/Python/);
  assert.deepEqual(readRuntimeEnvironment({ language: "python", dependencies: { lockFiles: { default: "requirements.lock", "linux-x64": "linux.lock" } } })?.dependencies,
    { lockFiles: { default: "requirements.lock", "linux-x64": "linux.lock" } });
  assert.deepEqual(readRuntimeEnvironment({ language: "node", subprocesses: {
    python: { language: "python", version: "~3.12", dependencies: { lockFiles: { "linux-x64": "requirements-linux.lock" } } }
  } })?.subprocesses?.python, { language: "python", version: "~3.12", executable: undefined, dependencies: { lockFiles: { "linux-x64": "requirements-linux.lock" } },
    distribution: undefined, probeArgs: undefined, target: undefined, subprocesses: undefined });
  assert.throws(() => readRuntimeEnvironment({ language: "node", subprocesses: { python: { language: "node" } } }), /matching runtime/);
  assert.throws(() => readRuntimeEnvironment({ language: "node", subprocesses: { python: { language: "python", subprocesses: { node: { language: "node" } } } } }), /without nested subprocesses/);
  assert.throws(() => readRuntimeEnvironment({ ...environment, language: "python", dependencies: { lockFiles: { "win32-x64": "../outside" } } }), /stay inside/);
  assert.throws(() => readRuntimeEnvironment({ ...environment, distribution: { ...environment.distribution, platforms: {
    "linux-x64": { ...environment.distribution.platforms["linux-x64"], executable: "../outside" }
  } } }), /escaped/);
});

test("background HTTP callbacks reference declared APIs; invalid paths and mixed adapters fail", () => {
  for (const kind of ["app", "plugin"] as const) {
    const base = { id: "fixture", serverApis: { business: { transport: "http", process: { command: "python", entry: "./backend.py" } } } };
    const parse = (service: unknown) => parseExtensionManifest({ ...base, projectServices: { work: service } }, "/fixture", kind);
    const scheduled = { api: "business", mode: "scheduled", start: "/register", run: "/run" };
    assert.equal(parse(scheduled).projectServices.work?.api, "business");
    assert.equal(parse({ api: "business", start: "/start", stop: "/stop" }).projectServices.work?.stop, "/stop");
    for (const path of ["", "//outside", "/../run", "/%2e%2e/run", "/run?query=1", "https://outside/run"]) {
      assert.throws(() => parse({ ...scheduled, run: path }), /HTTP path/);
    }
    assert.throws(() => parse({ ...scheduled, api: "missing" }), /declared HTTP/);
    assert.throws(() => parse({ ...scheduled, entry: "node.mjs" }), /declared HTTP/);
    assert.throws(() => parse({ ...scheduled, api: "" }), /nonempty/);
    assert.throws(() => parse({ ...scheduled, start: undefined }), /start path/);
    assert.throws(() => parse({ ...scheduled, run: undefined }), /run handler/);
    assert.throws(() => parse({ api: "business", start: "/start" }), /stop path/);
    assert.throws(() => parseExtensionManifest({ ...base, serverApis: { business: { ...base.serverApis.business, websocket: "upgrade" } } }, "/fixture", kind), /Invalid HTTP process/);
    const module = { entry: "./backend.mjs", handler: "http", transport: "http", websocket: "upgrade" };
    assert.equal(parseExtensionManifest({ id: "fixture", serverApis: { business: module } }, "/fixture", kind).serverApis.business?.websocket, "upgrade");
    assert.throws(() => parseExtensionManifest({ id: "fixture", serverApis: { business: { ...module, transport: "json" } } }, "/fixture", kind), /WebSocket export/);
  }
});
