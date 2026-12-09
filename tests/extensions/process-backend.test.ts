import assert from "node:assert/strict";
import { after, test } from "node:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:http";
import { once } from "node:events";

const root = mkdtempSync(join(tmpdir(), "pinory-http-process-"));
process.env.PINORY_HOME = join(root, "home");
const { fetchExtensionModule, disposeExtensionModules, extensionModuleStatus } = await import("../../app/core/extension-module-host.ts");
const { readAppManifest } = await import("../../app/core/apps/manifest.ts");
const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
const { clearSecurityRuntime } = await import("../../app/core/security/runtime.ts");
const { createMcpConnection } = await import("../../app/core/mcp-client.ts");
const { callExtensionHttpApi } = await import("../../app/server/extension-server-api.ts");
after(async () => {
  await disposeExtensionModules(); clearSecurityRuntime();
  await (await import("../../app/core/security/audit.ts")).flushSecurityAuditLogs();
  (await import("../../app/core/control-plane/index.ts")).closeControlPlane();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function fixture(name: string) {
  const projectDir = join(root, name), packagePath = join(projectDir, ".pi", "apps", "http-process-example");
  mkdirSync(packagePath, { recursive: true });
  cpSync(resolve("docs/public/examples/http-process-app"), packagePath, { recursive: true });
  writeProjectRuntimeSettings(projectDir, { approvalMode: "trusted", executionMode: "host-unrestricted" });
  const manifest = readAppManifest(packagePath);
  const context = { projectDir };
  const fetch = (path: string, body?: unknown, signal?: AbortSignal) => fetchExtensionModule({
    projectDir, packagePath, extensionId: manifest.id, extensionKind: "app", mode: "http", backend: true,
    entry: join(packagePath, "app.json"), handler: "", apiId: "business", context: { ...context, signal }
  }, new Request("http://business.invalid" + path, body === undefined ? { signal } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal }));
  return { projectDir, packagePath, manifest, fetch };
}

async function verifyBackground(f: ReturnType<typeof fixture>) {
  const bg = await import("../../app/core/extension-background.ts");
  const supervisor = await import("../../app/core/extension-service-supervisor.ts");
  const file = join(f.projectDir, ".pi/settings.json"), settings = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  settings.apps = { entries: { "http-process-example": { enabled: true, backgroundEnabled: true } } };
  writeFileSync(file, JSON.stringify(settings));
  const projects = [{ id: "fixture", path: f.projectDir }] as any;
  try {
    await bg.startExtensionBackground(); await supervisor.reconcileProjectPluginServices(projects, "reload");
    const result = join(f.projectDir, ".pi/data/app.http-process-example/latest-run.json");
    const until = Date.now() + 20000;
    while (!existsSync(result)) { assert.ok(Date.now() < until, "HTTP scheduled callback did not run"); await delay(25); }
    const record = JSON.parse(readFileSync(result, "utf8"));
    assert.equal(typeof record.executionId, "string"); assert.ok(record.updatedAt > 0);
  } finally {
    await supervisor.stopAllProjectPluginServices(projects, "shutdown");
    await bg.removeExtensionBackground({ projectDir: f.projectDir }); await bg.stopExtensionBackground();
  }
}

test("Python: the published example registers and runs background work without a Node callback", { timeout: 40000 }, async () => {
  const f = fixture("python-background");
  try { await verifyBackground(f); } finally { await disposeExtensionModules(f.packagePath); }
});

test("Python: official MCP metadata does not start business; HTTP, Host API and MCP share one process", async () => {
  const f = fixture("python"), starts = join(f.projectDir, ".pi/data/app.http-process-example/starts.txt");
  const client = await createMcpConnection(f.manifest.mcp!.servers.main!, undefined, { projectDir: f.projectDir, extensionId: f.manifest.id, extensionKind: "app" });
  try {
    await client.connect(); assert.equal((await client.listTools())[0]?.name, "calculate");
    assert.equal(existsSync(starts), false, "MCP discovery must not launch a business process");
    const results = await Promise.all(Array.from({ length: 4 }, () => f.fetch("/state").then(response => response.json())));
    assert.equal(new Set(results.map(result => result.pid)).size, 1);
    assert.equal(results[0].cwd, f.projectDir, "Business processes resolve relative paths from the project root");
    assert.equal(results[0].starts, 1); assert.equal(readFileSync(starts, "utf8"), "1");
    const context = await (await f.fetch("/host")).json();
    assert.equal(context.version, 1); assert.equal(context.extensionId, f.manifest.id); assert.equal(context.extensionKind, "app");
    assert.equal(context.data.project, join(f.projectDir, ".pi/data/app.http-process-example"));
    const http = await f.fetch("/calculate", { quantity: 3, unitPriceCents: 25 });
    assert.deepEqual(await http.json(), { totalCents: 75 });
    const server = createServer((request, response) => {
      void callExtensionHttpApi({ projectDir: f.projectDir, extensionId: f.manifest.id, extensionKind: "app", apiId: "business",
        request, response, url: new URL(request.url!, "http://public.invalid"), businessPath: "/calculate" })
        .catch(error => response.writeHead(500).end(String(error)));
    });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    try {
      const routed = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/apps/view/opaque/_api/business/calculate`, {
        method: "POST", headers: { "content-type": "application/json", Authorization: "Bearer private-host-login" }, body: JSON.stringify({ quantity: 6, unitPriceCents: 10 }) });
      assert.equal(routed.status, 200); assert.deepEqual(await routed.json(), { totalCents: 60 });
    } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
    const tool = await client.callTool({ name: "calculate", arguments: { quantity: 4, unitPriceCents: 25 } });
    assert.equal(tool.isError, undefined); assert.deepEqual(tool.structuredContent, { totalCents: 100 });
    const invalid = await client.callTool({ name: "calculate", arguments: { quantity: "bad" } });
    assert.equal(invalid.isError, true);
    assert.equal(readFileSync(starts, "utf8"), "1");
  } finally { await client.close(); await disposeExtensionModules(f.packagePath); }
});

test("closing an App view keeps the idle backend warm; explicit disposal starts a new instance", async () => {
  const f = fixture("close-view");
  const { openAppConnection, closeAppConnection } = await import("../../app/core/apps/service.ts");
  let view = openAppConnection(f.projectDir, "fixture", "http-process-example:main");
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try {
    const first = await (await f.fetch("/state")).json();
    const runtimeId = extensionModuleStatus(f.packagePath).instances[0]!.id;
    assert.ok(alive(first.pid));
    closeAppConnection(view.token);
    assert.equal(extensionModuleStatus(f.packagePath).instances[0]?.id, runtimeId);
    view = openAppConnection(f.projectDir, "fixture", "http-process-example:main");
    const warm = await (await f.fetch("/state")).json();
    assert.equal(warm.pid, first.pid);
    assert.equal(warm.starts, 1);
    closeAppConnection(view.token);
    await disposeExtensionModules(f.packagePath);
    const deadline = Date.now() + 10000;
    while (alive(first.pid) || extensionModuleStatus(f.packagePath).instances.length || extensionModuleStatus(f.packagePath).retiring) {
      assert.ok(Date.now() < deadline, "Disposed App still owns a live backend: " + JSON.stringify({ alive: alive(first.pid), runtime: extensionModuleStatus(f.packagePath) })); await delay(25);
    }
    // A later explicit open starts a fresh process after disposal.
    view = openAppConnection(f.projectDir, "fixture", "http-process-example:main");
    const next = await (await f.fetch("/state")).json();
    assert.notEqual(next.pid, first.pid);
    assert.notEqual(extensionModuleStatus(f.packagePath).instances[0]!.id, runtimeId);
    assert.equal(next.starts, 2);
  } finally { closeAppConnection(view.token); await disposeExtensionModules(f.packagePath); }
});

test("invalid readiness stops its process, clears active state, and allows a later explicit retry", async () => {
  const f = fixture("bad-readiness");
  const raw = JSON.parse(readFileSync(join(f.packagePath, "app.json"), "utf8"));
  raw.serverApis.business.process = { command: process.execPath, entry: "./bad.mjs", readyTimeoutMs: 5000 };
  writeFileSync(join(f.packagePath, "app.json"), JSON.stringify(raw));
  writeFileSync(join(f.packagePath, "bad.mjs"), "import {writeFileSync} from 'node:fs';import {join} from 'node:path';const data=JSON.parse(process.env.PINORY_DATA_DIRS).default;writeFileSync(join(data,'pid.txt'),String(process.pid));console.log('PINORY_READY {\"port\":0}');setInterval(()=>{},1000);");
  try {
    await assert.rejects(f.fetch("/state"), /Invalid backend readiness record/);
    const pid = Number(readFileSync(join(f.projectDir, ".pi/data/app.http-process-example/pid.txt"), "utf8"));
    assert.throws(() => process.kill(pid, 0));
    assert.equal(extensionModuleStatus(f.packagePath).busy, false);
    writeFileSync(join(f.packagePath, "bad.mjs"), "import {createServer} from 'node:http';const s=createServer((q,r)=>r.end('{\"ok\":true}'));s.listen(0,'127.0.0.1',()=>console.log('PINORY_READY '+JSON.stringify({port:s.address().port})));");
    assert.deepEqual(await (await f.fetch("/state")).json(), { ok: true });
  } finally { await disposeExtensionModules(f.packagePath); }
});

test("streaming reaches UI before business finishes, cancellation leaves the shared backend usable, crash restarts once", async () => {
  const f = fixture("stream-recovery");
  try {
    const state = await (await f.fetch("/state")).json();
    const response = await f.fetch("/stream"), reader = response.body!.getReader();
    const first = await reader.read();
    assert.match(Buffer.from(first.value!).toString(), /"part":1/);
    assert.doesNotMatch(Buffer.from(first.value!).toString(), /"part":2/);
    await reader.cancel(); reader.releaseLock();
    assert.equal((await (await f.fetch("/state")).json()).pid, state.pid);
    await (await f.fetch("/crash")).json();
    const deadline = Date.now() + 10_000;
    while (extensionModuleStatus(f.packagePath).instances.length) {
      assert.ok(Date.now() < deadline, 'the crashed Runner was not retired');
      await delay(20);
    }
    const recovered = await Promise.all([f.fetch("/state").then(r => r.json()), f.fetch("/state").then(r => r.json())]);
    assert.notEqual(recovered[0].pid, state.pid); assert.equal(recovered[0].pid, recovered[1].pid); assert.equal(recovered[0].starts, 2);
    assert.equal(extensionModuleStatus(f.packagePath).busy, false);
  } finally { await disposeExtensionModules(f.packagePath); }
});

test("crash recovery waits for the old Runner to retire before dispatching concurrent new requests", { timeout: 30_000 }, async t => {
  const f = fixture("crash-retirement");
  const { RunnerWorker } = await import("../../app/core/security/worker-client.ts");
  const first = await (await f.fetch("/state")).json();
  const close = RunnerWorker.prototype.close;
  let release!: () => void, closing!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<void>(resolve => { closing = resolve; });
  t.mock.method(RunnerWorker.prototype, "close", function (this: import("../../app/core/security/worker-client.ts").RunnerWorker) {
    closing(); return gate.then(() => close.call(this));
  });
  const pending: Array<Promise<any>> = [];
  try {
    await (await f.fetch("/crash")).json();
    await entered;
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 0, "A dying Runner must not remain callable");
    assert.equal(extensionModuleStatus(f.packagePath).retiring, 1);
    let completed = 0;
    for (let i = 0; i < 2; i++) pending.push(f.fetch("/state").then(r => r.json()).then(value => { completed++; return value; }));
    await delay(25);
    assert.equal(completed, 0, "Reopening must wait for old process-boundary cleanup");
    release();
    const recovered = await Promise.all(pending);
    assert.notEqual(recovered[0].pid, first.pid);
    assert.equal(recovered[0].pid, recovered[1].pid);
    assert.equal(recovered[0].starts, 2);
  } finally { release(); await Promise.allSettled(pending); t.mock.restoreAll(); await disposeExtensionModules(f.packagePath); }
});

test("Go: compiled native backend uses the same HTTP and Host API without Node source or runtime declaration", async () => {
  const f = fixture("native");
  const exe = join(f.packagePath, "backend" + (process.platform === "win32" ? ".exe" : ""));
  const go = resolve("runtime/go/1.27.2/" + process.platform + "-" + process.arch + "/bin/go" + (process.platform === "win32" ? ".exe" : ""));
  const { prepareExtensionEnvironment } = await import("../../resources/extension-runtime/runtime-manager.mjs");
  const { resolveRuntimeLayout } = await import("../../resources/extension-runtime/runtime-environment.mjs");
  const selected = await prepareExtensionEnvironment({ command: "go", environment: { language: "go", executable: go },
    packageRoot: f.packagePath, dataRoot: join(root, "go-build"), layout: resolveRuntimeLayout(resolve(".")), env: process.env as Record<string, string> });
  await promisify(execFile)(selected.executable, ["build", "-o", exe, join(f.packagePath, "backend.go")], { env: { ...selected.env, CGO_ENABLED: "0" }, windowsHide: true, timeout: 120000 });
  const raw = JSON.parse(readFileSync(join(f.packagePath, "app.json"), "utf8"));
  raw.serverApis.business.process = { entry: "backend{exe}" };
  writeFileSync(join(f.packagePath, "app.json"), JSON.stringify(raw));
  rmSync(join(f.packagePath, "backend.py"));
  try {
    assert.deepEqual(await (await f.fetch("/calculate", { quantity: 5, unitPriceCents: 20 })).json(), { totalCents: 100 });
    assert.equal((await (await f.fetch("/host")).json()).extensionId, "http-process-example");
    await verifyBackground(f);
  } finally { await disposeExtensionModules(f.packagePath); }
});

test("business redirects stay on the public API route and never expose the loopback port", async () => {
  const f = fixture("redirects");
  const raw = JSON.parse(readFileSync(join(f.packagePath, "app.json"), "utf8"));
  raw.serverApis.business.process = { command: process.execPath, entry: "./redirect.mjs" };
  writeFileSync(join(f.packagePath, "app.json"), JSON.stringify(raw));
  writeFileSync(join(f.packagePath, "redirect.mjs"), `import {createServer} from 'node:http';
    const s=createServer((q,r)=>{
      if(q.url==='/deep/start') r.writeHead(302,{location:'http://127.0.0.1:'+s.address().port+'/done?q=1#ok'}).end();
      else if(q.url==='/directory/') r.writeHead(307,{location:'/directory'}).end();
      else r.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({path:q.url}));
    });s.listen(0,'127.0.0.1',()=>console.log('PINORY_READY '+JSON.stringify({port:s.address().port})));`);
  const prefix = "/api/apps/view/opaque/_api/business";
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://public.invalid");
    void callExtensionHttpApi({ projectDir: f.projectDir, extensionId: f.manifest.id, extensionKind: "app", apiId: "business",
      request, response, url, businessPath: url.pathname.slice(prefix.length) })
      .catch(error => response.writeHead(500).end(String(error)));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  try {
    assert.equal((await f.fetch("/deep/start")).headers.get("location"), "./../done?q=1#ok");
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}` + prefix;
    assert.deepEqual(await (await fetch(base + "/deep/start")).json(), { path: "/done?q=1" });
    assert.deepEqual(await (await fetch(base + "/directory/")).json(), { path: "/directory" });
  } finally {
    server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
    await disposeExtensionModules(f.packagePath);
  }
});
