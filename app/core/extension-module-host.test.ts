import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const root = mkdtempSync(join(tmpdir(), "pinory-module-reload-"));
process.env.PINORY_HOME = join(root, "home");
const { createExtensionModuleService, callExtensionModuleJson, fetchExtensionModule, disposeExtensionModules, extensionModuleStatus, withExtensionReloadLock,
  withExtensionExecutionPolicyChange, retainExtensionModules } = await import("./extension-module-host.ts");
const { APP_MODULE_IDLE_MS } = await import("./extension-module-host.ts");
const { writeProjectRuntimeSettings } = await import("./project-settings.ts");
const { clearSecurityRuntime } = await import("./security/runtime.ts");
const { openAppConnection, closeAppConnection, getAppConnection, getAppAssetCapability, invalidateAppConnections, reloadAppConnections, reloadAppInstance, beginAppOperation, subscribeApp, appDiagnostics } = await import("./apps/service.ts");
const { setExtensionLifecycleCoordinator } = await import("./extension-lifecycle-coordinator.ts");
const { beginExtensionDiagnostic, extensionDiagnostics } = await import("./extension-diagnostics.ts");
const { closeControlPlane } = await import("./control-plane/index.ts");
after(async () => {
  invalidateAppConnections();
  await disposeExtensionModules();
  clearSecurityRuntime();
  closeControlPlane();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

test("an idle local module worker does not prevent its host from exiting", async () => {
  const source = new URL("./extension-local-worker.ts", import.meta.url).href;
  // Deliberately omit close: empty cached module pools must not own host lifetime.
  const code = `const {LocalExtensionWorker}=await import(${JSON.stringify(source)});
    const worker=await LocalExtensionWorker.start(()=>{});
    try{await worker.rpc.call('unknown');}catch{}
    console.log('idle');`;
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", code], { timeout: 15000, windowsHide: true });
  assert.match(stdout, /idle/);
});

function fixture(name: string, kind: "app" | "plugin") {
  const projectDir = join(root, name), packagePath = join(projectDir, ".pi", kind === "app" ? "apps" : "extensions", "fixture");
  mkdirSync(packagePath, { recursive: true });
  if (kind === "plugin") writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { fixture: { enabled: true } } } }));
  writeProjectRuntimeSettings(projectDir, { executionMode: "host-unrestricted", approvalMode: "trusted" });
  writeFileSync(join(packagePath, "ui.html"), "<html>Fixture</html>");
  writeFileSync(join(packagePath, `${kind}.json`), JSON.stringify({ id: "fixture", name: "Fixture",
    ...(kind === "app" ? { mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://127.0.0.1:1/mcp" } } }, apps: [{ id: "main", label: "Fixture", entry: "ui.html", server: "main", resourceUri: "ui://fixture/main.html", instanceScope: "project" }] } : {}) }));
  const entry = join(packagePath, "runtime.mjs");
  const context = { projectDir, background: true, constraints: { roots: [projectDir] } };
  const call = (body: Record<string, unknown> = {}) => callExtensionModuleJson({ projectDir, packagePath, extensionId: "fixture", extensionKind: kind, entry, handler: "read", mode: "json", context }, body) as Promise<any>;
  const service = () => createExtensionModuleService({ projectDir, packagePath, extensionId: "fixture", extensionKind: kind, entry, startName: "start", stopName: "stop", serviceId: "watch", context });
  return { projectDir, packagePath, entry, call, service };
}

test("real module Worker uploads binary streams through its bound Host API", async () => {
  const f = fixture("stream-upload-worker", "app");
  writeFileSync(f.entry, [
    "export async function read({context}) {",
    " const body = {async *[Symbol.asyncIterator]() { for(let i=0;i<32;i++) yield Buffer.alloc(65536, i); }};",
    " return context.pinory.files.upload({path:'worker-upload.bin',body,contentLength:32*65536});",
    "}"
  ].join("\n"));
  const result = await f.call();
  assert.equal(result.bytes, 32 * 65536);
  const { readFileSync } = await import("node:fs");
  const content = readFileSync(join(f.projectDir, "worker-upload.bin"));
  assert.equal(content.length, result.bytes); assert.equal(content[0], 0); assert.equal(content.at(-1), 31);
  await disposeExtensionModules(f.packagePath);
});

test("local modules share one live project process with native relative paths and reap it after the last lease", async () => {
  const a = fixture("project-cwd-a", "app"), plugin = fixture("project-cwd-a", "plugin"), b = fixture("project-cwd-b", "app");
  const source = `import {writeFileSync,readFileSync} from 'node:fs';
    export function read({context}){writeFileSync('relative-project.txt',context.projectDir);return {pid:process.pid,cwd:process.cwd(),value:readFileSync('relative-project.txt','utf8'),data:context.pinory.data.default};}`;
  for (const f of [a, plugin, b]) writeFileSync(f.entry, source);
  try {
    const [first, peer, other] = await Promise.all([a.call(), plugin.call(), b.call()]);
    assert.equal(first.pid, peer.pid, "App and plugin share their active project process");
    assert.notEqual(first.pid, other.pid);
    assert.notEqual(first.pid, process.pid);
    assert.equal(first.cwd, a.projectDir); assert.equal(other.cwd, b.projectDir);
    assert.equal(first.value, a.projectDir); assert.equal(other.value, b.projectDir);
    assert.notEqual(first.data, peer.data, "process reuse does not share extension private data");
    await disposeExtensionModules(a.packagePath);
    assert.equal((await plugin.call()).pid, peer.pid, "closing one module must preserve its peer");
    process.kill(peer.pid);
    await waitUntil(async () => extensionModuleStatus(plugin.packagePath).instances.length === 0);
    const restored = await plugin.call();
    assert.notEqual(restored.pid, peer.pid);
    assert.equal((await b.call()).pid, other.pid, "a project crash must preserve other projects");
    await disposeExtensionModules(plugin.packagePath);
    await waitUntil(async () => { try { process.kill(restored.pid, 0); return false; } catch { return true; } });
  } finally { for (const f of [a, plugin, b]) await disposeExtensionModules(f.packagePath); }
});
async function waitUntil(check: () => Promise<boolean>, timeoutMs = 4000) {
  const deadline = performance.now() + timeoutMs;
  while (!await check()) { assert.ok(performance.now() < deadline, "Runtime state did not settle"); await delay(15); }
}

// The host clock may be mocked; hold the real worker until the lease transition is observable.
function gatedModule(f: ReturnType<typeof fixture>) {
  const gate = join(f.projectDir, "continue");
  writeFileSync(f.entry, `import {existsSync} from 'node:fs';
    export async function read(){
      while(!existsSync(${JSON.stringify(gate)})) await new Promise(r=>setTimeout(r,10));
      return {ok:true};
    }`);
  return () => writeFileSync(gate, "continue");
}

test("an abandoned handler ignoring abort is terminated and the project can open a fresh runtime", { timeout: 30_000 }, async () => {
  const f = fixture("abandoned-handler", "app"), entered = join(f.projectDir, "entered");
  writeFileSync(f.entry, `import {writeFileSync} from 'node:fs';
    export async function read({body}){if(body.hang){writeFileSync(${JSON.stringify(entered)},'yes');await new Promise(()=>{});}return {ok:true};}`);
  const controller = new AbortController();
  const opened = openAppConnection(f.projectDir, "a", "fixture:main");
  const pending = callExtensionModuleJson({ projectDir: f.projectDir, packagePath: f.packagePath, extensionId: "fixture", extensionKind: "app",
    entry: f.entry, handler: "read", mode: "json", context: { projectDir: f.projectDir, signal: controller.signal } }, { hang: true });
  const rejected = assert.rejects(pending, /取消|aborted|closed/);
  const { existsSync } = await import("node:fs");
  // This waits for the fixture's Worker startup, not for cancellation of the handler.
  await waitUntil(async () => existsSync(entered), 10_000);
  const old = extensionModuleStatus(f.packagePath).instances[0]!.id;
  closeAppConnection(opened.token); controller.abort(); await rejected;
  await waitUntil(async () => extensionModuleStatus(f.packagePath).instances.length === 0, 15_000);
  assert.equal(extensionModuleStatus(f.packagePath, f.projectDir).lastFailure?.code, "EXTENSION_CANCELLATION_TIMEOUT");
  assert.deepEqual(await f.call(), { ok: true });
  assert.equal(extensionModuleStatus(f.packagePath, f.projectDir).lastFailure, undefined, "a healthy explicit call clears the old failure");
  assert.notEqual(extensionModuleStatus(f.packagePath).instances[0]!.id, old);
  await disposeExtensionModules(f.packagePath);
});

test("scheduled work uses one project-rooted worker per project while keeping project APIs and data isolated", async () => {
  const a = join(root, "scheduled-a"), b = join(root, "scheduled-b");
  const packagePath = join(root, "home/.pi/extensions/shared-background"), entry = join(packagePath, "main.mjs");
  mkdirSync(packagePath, { recursive: true });
  writeFileSync(join(packagePath, "plugin.json"), JSON.stringify({ id: "shared-background", configSchema: { type: "object", properties: { owner: { type: "string" } } } }));
  for (const [projectDir, owner] of [[a, "a"], [b, "b"]]) {
    mkdirSync(join(projectDir!, ".pi"), { recursive: true }); writeProjectRuntimeSettings(projectDir!, { executionMode: "host-unrestricted", approvalMode: "trusted" });
    writeFileSync(join(projectDir!, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { "shared-background": { enabled: true, config: { owner } } } } }));
  }
  writeFileSync(entry, `import {randomUUID} from 'node:crypto';import {mkdir,writeFile} from 'node:fs/promises';import {join} from 'node:path';
    const graph=randomUUID();export async function read({body,context}){const host=context.pinory;
    await new Promise(r=>setTimeout(r,body.wait));await mkdir(host.data.project,{recursive:true});
    const config=await host.extensions.readConfigState(host.cwd,host.extensionId);
    await writeFile(join(host.data.project,'owner.json'),JSON.stringify(config.effective));
    await writeFile('scheduled-relative.json',context.projectDir);
    return {graph,cwd:process.cwd(),relative:await (await import('node:fs/promises')).readFile('scheduled-relative.json','utf8'),hostCwd:host.cwd,projectDir:context.projectDir,data:host.data.project,owner:config.effective.owner};}`);
  const call = (projectDir: string, wait: number) => callExtensionModuleJson({ projectDir, packagePath, extensionId: "shared-background", extensionKind: "plugin",
    entry, handler: "read", mode: "json", context: { projectDir, background: true } }, { wait });
  try {
    const [one, two] = await Promise.all([call(a, 80), call(b, 5)]);
    assert.notEqual(one.graph, two.graph); assert.equal(extensionModuleStatus(packagePath).instances.length, 2);
    assert.equal(one.cwd, a); assert.equal(two.cwd, b); assert.equal(one.relative, a); assert.equal(two.relative, b);
    assert.equal(one.hostCwd, a); assert.equal(two.hostCwd, b);
    assert.equal(one.projectDir, a); assert.equal(two.projectDir, b);
    assert.equal(one.owner, "a"); assert.equal(two.owner, "b"); assert.notEqual(one.data, two.data);
  } finally { await disposeExtensionModules(packagePath); }
});

for (const kind of ["app", "plugin"] as const) {
  test(`${kind}: inspecting denied configuration does not reject readable directory entries`, async () => {
    const f = fixture(kind + "-inspect-boundary", kind);
    writeFileSync(join(f.projectDir, "notes.txt"), "readable");
    writeFileSync(f.entry, `export async function read({body,context:{pinory}}) {
      if(body.read) return pinory.files.request({action:'read',path:body.read});
      return pinory.files.request({action:'inspect',paths:['','notes.txt','.pi','.pi/pinory']});
    }`);
    try {
      const result = await f.call();
      assert.deepEqual(result.entries.map((entry: any) => [entry.path, entry.canRead]),
        [["", true], ["notes.txt", true], [".pi", false], [".pi/pinory", false]]);
      assert.equal((await f.call({ read: "notes.txt" })).text, "readable");
      await assert.rejects(f.call({ read: ".pi" }), /authorized directory roots|项目配置/);
      const { writeSourcePermission } = await import("./security/source-permissions.ts");
      writeSourcePermission(f.projectDir, { kind, id: "fixture" }, "project-config", "allow");
      const allowed = await f.call();
      assert.equal(allowed.entries[2].canRead, true);
      assert.equal(allowed.entries[3].canRead, true, "project-local Pinory data follows the project-config grant");
    } finally { await disposeExtensionModules(f.packagePath); }
  });

  test(`${kind}: project-scoped disposal preserves another project's worker for a shared installation`, async () => {
    const a = fixture(kind + "-scope-a", kind), b = fixture(kind + "-scope-b", kind);
    const packagePath = join(root, "home/.pi", kind === "app" ? "apps" : "extensions", "fixture");
    mkdirSync(packagePath, { recursive: true });
    const { copyFileSync } = await import("node:fs");
    copyFileSync(join(a.packagePath, `${kind}.json`), join(packagePath, `${kind}.json`));
    copyFileSync(join(a.packagePath, "ui.html"), join(packagePath, "ui.html"));
    rmSync(a.packagePath, { recursive: true }); rmSync(b.packagePath, { recursive: true });
    const entry = join(packagePath, "runtime.mjs");
    writeFileSync(entry, `import {randomUUID} from 'node:crypto';const graph=randomUUID();export function read(){return {graph};}`);
    const call = (projectDir: string) => callExtensionModuleJson({ projectDir, packagePath, extensionId: "fixture", extensionKind: kind,
      entry, handler: "read", mode: "json", context: { projectDir } }, {}) as Promise<any>;
    try {
      const first = await call(a.projectDir), other = await call(b.projectDir);
      assert.notEqual(first.graph, other.graph);
      await disposeExtensionModules(packagePath, a.projectDir);
      assert.equal((await call(b.projectDir)).graph, other.graph);
      assert.notEqual((await call(a.projectDir)).graph, first.graph);
    } finally { await disposeExtensionModules(packagePath); rmSync(packagePath, { recursive: true, force: true }); }
  });

  test(`${kind}: module commands prepare a managed language runtime and preserve explicit environment`, async () => {
    const f = fixture(kind + "-language", kind);
    writeFileSync(join(f.packagePath, "worker.py"), "import json, os, sys\nprint(json.dumps({'version': list(sys.version_info[:2]), 'value': os.environ.get('FIXTURE_EXPLICIT_VALUE')}))");
    writeFileSync(f.entry, `import {join} from 'node:path';
      export async function read({context:{pinory}}) {
        return await pinory.security.runCommand({executable:'python',
          arguments:[join(${JSON.stringify(f.packagePath)},'worker.py')],
          environment:{language:'python',version:'3.12'},
          env:{FIXTURE_EXPLICIT_VALUE:'module-worker-value'},
          constraints:{timeoutMs:15000,maxOutputBytes:65536}});
      }`);
    const result = await f.call();
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { version: [3, 12], value: "module-worker-value" });
    await disposeExtensionModules(f.packagePath);
  });

  test(`${kind}: services and handlers share state, full reload replaces static and dynamic dependencies`, async () => {
    const f = fixture(kind + "-reload", kind);
    writeFileSync(join(f.packagePath, "static.mjs"), "export const version='old-static';");
    writeFileSync(join(f.packagePath, "dynamic.mjs"), "export const version='old-dynamic';");
    writeFileSync(f.entry, `import {version} from './static.mjs'; let active=0, checked=false;
      export function start({pinory}) {active++; setTimeout(async()=>{await pinory.security.enforceExecution({capability:'file-read',resource:pinory.data.default+'/check'});checked=true;},50);}
      export function stop(){active--;}
      export async function read(){return {active,checked,version,dynamic:(await import('./dynamic.mjs')).version};}`);
    const service = await f.service(); await service.start(); await service.start();
    assert.equal((await f.call()).active, 1);
    await waitUntil(async () => (await f.call()).checked);
    assert.equal((await f.call()).version, "old-static");
    const original = extensionModuleStatus(f.packagePath).instances[0]!.id;
    await service.stop("reload"); await disposeExtensionModules(f.packagePath);
    writeFileSync(join(f.packagePath, "static.mjs"), "export const version='new-static';");
    writeFileSync(join(f.packagePath, "dynamic.mjs"), "export const version='new-dynamic';");
    const current = await f.call();
    assert.equal(current.active, 0); assert.equal(current.version, "new-static"); assert.equal(current.dynamic, "new-dynamic");
    assert.notEqual(extensionModuleStatus(f.packagePath).instances[0]!.id, original);
    await disposeExtensionModules(f.packagePath);
  });
}

test("stop waits for late startup, then removes the service exactly once", async () => {
  const f = fixture("late-start", "app"), gate = join(f.projectDir, "gate");
  writeFileSync(f.entry, `import {existsSync} from 'node:fs'; let entering=false,active=0,stops=0;
    export async function start(){entering=true;while(!existsSync(${JSON.stringify(gate)}))await new Promise(r=>setTimeout(r,10));active++;}
    export function stop(){active--;stops++;}
    export function read(){return {entering,active,stops};}`);
  const service = await f.service(), start = service.start();
  await waitUntil(async () => (await f.call()).entering);
  const stop = service.stop("reload");
  writeFileSync(gate, "continue"); await Promise.all([start, stop]); await service.stop("reload");
  assert.deepEqual(await f.call(), { entering: true, active: 0, stops: 1 });
  await disposeExtensionModules(f.packagePath);
});

test("reload refuses active writes; new requests wait before dispatch and cancelled requests never run", async () => {
  const f = fixture("busy", "plugin"), gate = join(f.projectDir, "gate");
  writeFileSync(f.entry, `import {existsSync,writeFileSync} from 'node:fs';
    let writes=0;export async function read({body}){if(body.wait){writeFileSync(${JSON.stringify(join(f.projectDir, "entered"))},'yes');while(!existsSync(${JSON.stringify(gate)}))await new Promise(r=>setTimeout(r,10));}if(body.write)writes++;return {ok:true,writes};}`);
  const request = f.call({ wait: true });
  await waitUntil(async () => extensionModuleStatus(f.packagePath).busy);
  await assert.rejects(withExtensionReloadLock(f.packagePath, async () => {}), /正在执行/);
  writeFileSync(gate, "continue"); await request;
  assert.equal(extensionModuleStatus(f.packagePath).busy, false, "A completed response must acknowledge handler completion before the next reload");
  let release!: () => void;
  const locked = withExtensionReloadLock(f.packagePath, () => new Promise<void>(resolve => { release = resolve; }));
  let settled = false;
  const waiting = f.call({ write: true }).then(result => { settled = true; return result; });
  const controller = new AbortController();
  const cancelled = callExtensionModuleJson({ projectDir: f.projectDir, packagePath: f.packagePath, extensionId: "fixture", extensionKind: "plugin",
    entry: f.entry, handler: "read", mode: "json", context: { projectDir: f.projectDir, signal: controller.signal } }, { write: true });
  const rejected = assert.rejects(cancelled, /cancelled before dispatch/);
  await delay(25); assert.equal(settled, false); assert.equal(extensionModuleStatus(f.packagePath).busy, false);
  controller.abort(new Error("cancelled before dispatch")); await rejected;
  release(); await locked;
  assert.deepEqual(await waiting, { ok: true, writes: 1 });
  await disposeExtensionModules(f.packagePath);
});

test("permission changes drain active work, restart only that project's extension worker, and queue new calls", async () => {
  const f = fixture("policy-change", "plugin"), gate = join(f.projectDir, "policy-gate"), entered = join(f.projectDir, "policy-entered");
  writeFileSync(f.entry, `import {existsSync,writeFileSync} from 'node:fs';let calls=0;
    export async function read({body}){if(body.wait){writeFileSync(${JSON.stringify(entered)},'yes');while(!existsSync(${JSON.stringify(gate)}))await new Promise(r=>setTimeout(r,10));}return {calls:++calls};}`);
  const active = f.call({ wait: true });
  const { existsSync } = await import("node:fs");
  await waitUntil(async () => existsSync(entered));
  let applied = false;
  const transition = withExtensionExecutionPolicyChange(f.projectDir, f.packagePath, async () => {}, () => { applied = true; });
  const queued = f.call();
  await delay(25);
  assert.equal(applied, false);
  writeFileSync(gate, "continue");
  assert.deepEqual(await active, { calls: 1 });
  await transition;
  assert.deepEqual(await queued, { calls: 1 }, "the next request uses a fresh Worker under the new policy");
  assert.equal(applied, true);
  await disposeExtensionModules(f.packagePath);
});

test("unchanged package reload preserves peer views and assets while restarting their shared worker", async () => {
  const f = fixture("peer-reload", "app");
  writeFileSync(f.entry, "let calls=0;export function read(){return {calls:++calls};}");
  setExtensionLifecycleCoordinator({
    async assertReloadable() {},
    async stop(options) { assert.equal(options.reason, "reload"); await reloadAppConnections(options.extensionPath); await disposeExtensionModules(options.extensionPath); },
    async refresh() {}, async restore() {},
  });
  const phone = openAppConnection(f.projectDir, "test", "fixture:main"), pc = openAppConnection(f.projectDir, "test", "fixture:main");
  const events: unknown[] = [], stop = subscribeApp(pc.token, event => events.push(event));
  try {
    assert.deepEqual(await f.call(), { calls: 1 });
    const oldWorker = extensionModuleStatus(f.packagePath).instances[0]!.id;
    await reloadAppInstance(f.projectDir, phone.instanceId);
    assert.equal(getAppConnection(pc.token).id, pc.instanceId);
    assert.equal(getAppAssetCapability(pc.assetUrl.split("/").at(-2)!).revision, pc.revision);
    assert.deepEqual(events, [{ type: "notification", notification: { method: "pinory/notifications/data-changed", params: {} } }]);
    assert.deepEqual(await f.call(), { calls: 1 });
    assert.notEqual(extensionModuleStatus(f.packagePath).instances[0]!.id, oldWorker);
    assert.equal(extensionModuleStatus(f.packagePath).instances[0]!.leases, 0, "App pages do not own a Worker lease");
    await reloadAppInstance(f.projectDir, pc.instanceId);
    assert.equal(getAppConnection(phone.token).id, phone.instanceId);
    assert.deepEqual(await f.call(), { calls: 1 });
    // Actual package changes must still revoke stale pages and assets.
    writeFileSync(f.entry, "export function read(){return {version:'changed'};}");
    await reloadAppInstance(f.projectDir, phone.instanceId);
    assert.throws(() => getAppConnection(pc.token), /失效/);
    assert.throws(() => getAppAssetCapability(pc.assetUrl.split("/").at(-2)!), /unavailable/);
    assert.deepEqual(events.filter((event: any) => event.type === "invalidated"), [{ type: "invalidated" }]);
  } finally { stop(); closeAppConnection(phone.token); closeAppConnection(pc.token); await disposeExtensionModules(f.packagePath); }
});

test("MCP subscription POST streams allow reload while ordinary requests retain the lock", async () => {
  const f = fixture("mcp-subscription", "app");
  writeFileSync(f.entry, `export async function read(request){const body=await request.json();
    if(body.method==='subscriptions/listen')return new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('event: ready\\n\\n'));}}),{headers:{'content-type':'text/event-stream'}});
    return Response.json({ok:true});}`);
  const controller = new AbortController();
  const operation = { projectDir: f.projectDir, packagePath: f.packagePath, extensionId: "fixture", extensionKind: "app" as const,
    entry: f.entry, handler: "read", mode: "mcp" as const, context: { projectDir: f.projectDir, signal: controller.signal } };
  const request = (method: string) => new Request("http://pinory.invalid/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method }), signal: controller.signal });
  const subscription = await fetchExtensionModule(operation, request("subscriptions/listen"));
  const reader = subscription.body!.getReader(); await reader.read();
  assert.equal(extensionModuleStatus(f.packagePath).busy, false);
  await withExtensionReloadLock(f.packagePath, async () => {});
  const ordinary = await fetchExtensionModule(operation, request("tools/list"));
  assert.deepEqual(await ordinary.json(), { ok: true });
  assert.equal(extensionModuleStatus(f.packagePath).busy, false);
  controller.abort(); await reader.cancel().catch(() => {}); reader.releaseLock();
  await disposeExtensionModules(f.packagePath);
});

test("explicit draft discard exempts only its view and leaves live context intact", async () => {
  const f = fixture("drafts", "app"); let stops = 0;
  const one = openAppConnection(f.projectDir, "test", "fixture:main"), two = openAppConnection(f.projectDir, "test", "fixture:main");
  const first = getAppConnection(one.token), second = getAppConnection(two.token);
  first.context = { structuredContent: { dirty: true, draft: "first" } }; second.context = { structuredContent: { dirty: true } };
  setExtensionLifecycleCoordinator({
    async assertReloadable(options) {
      assert.equal(options.discardDraftForViewId, one.instanceId);
      assert.equal((first.context.structuredContent as Record<string, unknown>).dirty, true);
    },
    async stop() { stops++; }, async refresh() {}, async restore() {},
  });
  await assert.rejects(reloadAppInstance(f.projectDir, one.instanceId, true), /未保存/);
  assert.equal((first.context.structuredContent as any).dirty, true); assert.equal(stops, 0);
  second.context = {};
  const done = beginAppOperation(two.token);
  await assert.rejects(reloadAppInstance(f.projectDir, one.instanceId, true), /正在执行/); done("succeeded");
  await reloadAppInstance(f.projectDir, one.instanceId, true); assert.equal(stops, 1);
  invalidateAppConnections();
});

test("diagnostics retain bounded metadata and return independent snapshots", () => {
  for (let i = 0; i < 250; i++) beginExtensionDiagnostic(root, root, "json", "revision", "instance")("succeeded");
  const records = extensionDiagnostics(root, root); assert.equal(records.length, 60);
  assert.deepEqual(Object.keys(records[0]!).sort(), ["at", "durationMs", "id", "revision", "runtimeId", "stage", "status"].sort());
  records[0]!.status = "failed"; assert.equal(extensionDiagnostics(root, root)[0]!.status, "succeeded");
});

test("closing App views keeps the bounded module cache and project disposal stays isolated", async () => {
  const a = fixture("view-release-a", "app"), b = fixture("view-release-b", "app");
  for (const f of [a, b]) writeFileSync(f.entry, "let calls=0;export function read(){return {calls:++calls};}");
  const one = openAppConnection(a.projectDir, "a", "fixture:main"), two = openAppConnection(a.projectDir, "a", "fixture:main");
  const other = openAppConnection(b.projectDir, "b", "fixture:main");
  try {
    await a.call(); await b.call();
    closeAppConnection(one.token); await delay(30);
    assert.equal((await a.call()).calls, 2);
    assert.equal(extensionModuleStatus(a.packagePath).instances[0]!.leases, 0);
    closeAppConnection(two.token);
    assert.equal(extensionModuleStatus(a.packagePath).instances.length, 1, "closing a view preserves its warm Worker");
    assert.equal((await b.call()).calls, 2);
    assert.equal(extensionModuleStatus(b.packagePath).instances[0]!.leases, 0);
    await disposeExtensionModules(a.packagePath);
    assert.equal(extensionModuleStatus(a.packagePath).instances.length, 0);
    assert.equal(extensionModuleStatus(b.packagePath).instances.length, 1, "disposing one project leaves the other project's Worker intact");
    // Reopen after explicit disposal gets a fresh module graph.
    const reopened = openAppConnection(a.projectDir, "a", "fixture:main");
    try { assert.equal((await a.call()).calls, 1); } finally { closeAppConnection(reopened.token); }
  } finally { closeAppConnection(one.token); closeAppConnection(two.token); closeAppConnection(other.token); await disposeExtensionModules(); }
});

test("closing a view keeps its Worker warm and drains an in-flight response before disposal", async () => {
  const f = fixture("close-stream", "app");
  writeFileSync(f.entry, `export function read(){return new Response(new ReadableStream({async start(c){c.enqueue(new TextEncoder().encode('first'));await new Promise(r=>setTimeout(r,100));c.enqueue(new TextEncoder().encode('last'));c.close();}}));}`);
  const view = openAppConnection(f.projectDir, "a", "fixture:main");
  const response = await fetchExtensionModule({ projectDir: f.projectDir, packagePath: f.packagePath, extensionId: "fixture", extensionKind: "app", entry: f.entry, handler: "read", mode: "mcp", context: { projectDir: f.projectDir } }, new Request("http://pinory.invalid/mcp"));
  closeAppConnection(view.token);
  await delay(150); // The handler has ended, but the consumer has not drained the body.
  assert.equal(extensionModuleStatus(f.packagePath).instances.length, 1);
  assert.equal(await response.text(), "firstlast");
  assert.equal(extensionModuleStatus(f.packagePath).instances.length, 1, "a completed response remains reusable during the App warm window");
  await disposeExtensionModules(f.packagePath);
  await waitUntil(async () => extensionModuleStatus(f.packagePath).instances.length === 0);
});

test("background services stop with their App and leave only the bounded module cache", async () => {
  const f = fixture("close-service", "app");
  writeFileSync(f.entry, "let active=false;export function start(){active=true;}export function stop(){active=false;}export function read(){return {active};}");
  const view = openAppConnection(f.projectDir, "a", "fixture:main"), service = await f.service();
  await service.start(); closeAppConnection(view.token); await delay(30);
  assert.equal((await f.call()).active, true);
  assert.equal(extensionModuleStatus(f.packagePath).instances[0]!.backgroundContexts, 1);
  await service.stop("shutdown");
  assert.equal(extensionModuleStatus(f.packagePath).instances[0]!.backgroundContexts, 0);
  await disposeExtensionModules(f.packagePath);
  await waitUntil(async () => extensionModuleStatus(f.packagePath).instances.length === 0);
});

test("tool-only plugin modules expire after a bounded idle period", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture("idle-plugin", "plugin");
  writeFileSync(f.entry, "export function read(){return {ok:true};}");
  try {
    await f.call(); assert.equal(extensionModuleStatus(f.packagePath).instances.length, 1);
    context.mock.timers.tick(60_001);
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 0);
  } finally { context.mock.timers.reset(); await disposeExtensionModules(f.packagePath); }
});

test("App module workers stay warm for the configured reuse window after the last call", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture("idle-app", "app");
  writeFileSync(f.entry, "export function read(){return {ok:true};}");
  try {
    await f.call();
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 1);
    context.mock.timers.tick(APP_MODULE_IDLE_MS - 1);
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 1);
    context.mock.timers.tick(2);
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 0);
  } finally { context.mock.timers.reset(); await disposeExtensionModules(f.packagePath); }
});

for (const crash of [false, true]) test(`direct Node child and grandchild are reaped on ${crash ? "worker crash" : "extension disposal"}`, async () => {
  const f = fixture(`external-children-${crash}`, crash ? "app" : "plugin");
  const entry = join(f.packagePath, "child.mjs");
  writeFileSync(entry, `import {spawn} from 'node:child_process';const grandchild=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log(JSON.stringify({pid:process.pid,grandchild:grandchild.pid}));setInterval(()=>{},1000);`);
  writeFileSync(f.entry, `import {spawn} from 'node:child_process';import {once} from 'node:events';export async function read({body}){if(body.crash){setTimeout(()=>process.exit(2),30);return {};}const child=spawn(process.execPath,[${JSON.stringify(entry)}],{stdio:['ignore','pipe','ignore']});const [output]=await once(child.stdout,'data');child.stdout.resume();return JSON.parse(output.toString());}`);
  const pids: number[] = [];
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try {
    const result = await f.call(); pids.push(result.pid, result.grandchild);
    assert.ok(pids.every(alive));
    // A deliberate crash may close the transport before its final body drains.
    if (crash) await f.call({ crash: true }).catch(error => { assert.match(String(error), /Worker thread exited \(code=2\)/); });
    else await disposeExtensionModules(f.packagePath);
    await waitUntil(async () => pids.every(pid => !alive(pid)));
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 0);
    if (crash) {
      await waitUntil(async () => extensionModuleStatus(f.packagePath).lastFailure?.code === "WORKER_THREAD_EXITED");
      assert.equal(extensionModuleStatus(f.packagePath).lastFailure?.exitCode, 2);
      assert.equal(extensionModuleStatus(f.packagePath).lastFailure?.backend, "local-thread");
      assert.ok(extensionModuleStatus(f.packagePath).lastFailure?.threadId);
      const view = openAppConnection(f.projectDir, "a", "fixture:main");
      assert.equal(appDiagnostics(f.projectDir, view.instanceId).workerFailure?.code, "WORKER_THREAD_EXITED");
      closeAppConnection(view.token);
      const recovered = await f.call();
      pids.push(recovered.pid, recovered.grandchild);
      assert.ok(pids.slice(-2).every(alive), "a new explicit call starts a healthy Worker after a crash");
      assert.equal(extensionModuleStatus(f.packagePath).lastFailure, undefined, "a healthy subsequent call clears the stale failure");
    }
  } finally { await disposeExtensionModules(f.packagePath); for (const pid of pids) if (alive(pid)) try { process.kill(pid); } catch {} }
});

test("extension disposal terminates Host-managed commands even when the plugin forgets its handle", async () => {
  const f = fixture("managed-command-cleanup", "plugin");
  writeFileSync(f.entry, `import {once} from 'node:events';export async function read({context:{pinory}}){const handle=await pinory.security.startCommand({executable:process.execPath,arguments:['-e','console.log(process.pid);setInterval(()=>{},1000)']});const [output]=await once(handle.stdout,'data');handle.stdout.resume();handle.stderr.resume();return {pid:Number(output.toString().trim())};}`);
  const { pid } = await f.call();
  assert.doesNotThrow(() => process.kill(pid, 0));
  await disposeExtensionModules(f.packagePath);
  await waitUntil(async () => { try { process.kill(pid, 0); return false; } catch { return true; } });
});

test("finished commands release forgotten registrations in a long-lived plugin service", async () => {
  const f = fixture("finished-command-handles", "plugin");
  writeFileSync(f.entry, `export function start(){}export function stop(){}export async function read({context:{pinory}}){let completed=0;for(let i=0;i<34;i++){const handle=await pinory.security.startCommand({executable:process.execPath,arguments:['-e','console.log("ok")']});handle.stderr.resume();for await(const chunk of handle.stdout){}completed++;}return {completed};}`);
  const service = await f.service();
  try { await service.start(); assert.equal((await f.call()).completed, 34); }
  finally { await service.stop("shutdown"); await disposeExtensionModules(f.packagePath); }
});

test("releasing an App MCP module lease uses the remaining shared idle window", async context => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const f = fixture("mcp-module-idle", "app");
  writeFileSync(f.entry, "export function read(){return {ok:true};}");
  try {
    await f.call();
    const release = retainExtensionModules(f.projectDir, f.packagePath);
    release(APP_MODULE_IDLE_MS - 1000);
    context.mock.timers.tick(APP_MODULE_IDLE_MS - 1001);
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 1);
    context.mock.timers.tick(2);
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 0, "MCP retention must not add a second full module-cache window");
  } finally { context.mock.timers.reset(); await disposeExtensionModules(f.packagePath); }
});

test("releasing the last module lease during business work starts the idle window after completion", { timeout: 15000 }, async context => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const f = fixture("mcp-module-pending-idle", "app");
  const resume = gatedModule(f);
  const release = retainExtensionModules(f.projectDir, f.packagePath);
  let pending: Promise<unknown> | undefined;
  try {
    pending = f.call();
    await waitUntil(async () => extensionModuleStatus(f.packagePath).instances[0]?.active === 1);
    release(0);
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 1, "an active request still owns its Worker");
    context.mock.timers.setTime(Date.now() + APP_MODULE_IDLE_MS + 1000);
    resume();
    await pending;
    await waitUntil(async () => extensionModuleStatus(f.packagePath).instances[0]?.active === 0);
    context.mock.timers.tick(APP_MODULE_IDLE_MS - 1);
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 1, "time spent working must not consume the idle window");
    context.mock.timers.tick(2);
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 0);
  } finally {
    resume(); release(); context.mock.timers.reset();
    await pending?.catch(() => {}); await disposeExtensionModules(f.packagePath);
  }
});

test("draining an App response remains work after its last module lease is released", { timeout: 15000 }, async context => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const f = fixture("module-response-idle", "app");
  writeFileSync(f.entry, `export function read({context:{response}}){response.write('first');setTimeout(()=>response.end('last'),150);}`);
  const release = retainExtensionModules(f.projectDir, f.packagePath);
  let response: Response | undefined;
  try {
    response = await fetchExtensionModule({ projectDir: f.projectDir, packagePath: f.packagePath, extensionId: "fixture", extensionKind: "app", entry: f.entry, handler: "read", mode: "http", context: { projectDir: f.projectDir, background: true } }, new Request("http://pinory.invalid/"));
    release(0);
    context.mock.timers.setTime(Date.now() + APP_MODULE_IDLE_MS + 1000);
    assert.equal(await response.text(), "firstlast");
    context.mock.timers.tick(APP_MODULE_IDLE_MS - 1);
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 1);
    context.mock.timers.tick(2);
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 0);
  } finally {
    release(); context.mock.timers.reset();
    await response?.body?.cancel().catch(() => {}); await disposeExtensionModules(f.packagePath);
  }
});

for (const method of ["GET", "DELETE"] as const) test(`MCP ${method} teardown preserves an expired shared idle window`, { timeout: 15000 }, async context => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const f = fixture("module-passive-idle-" + method, "app");
  writeFileSync(f.entry, `export function read(request){return request.method==='DELETE'?new Response(null,{status:204}):new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('event: ready\\n\\n'));}}),{headers:{'content-type':'text/event-stream'}});}`);
  const release = retainExtensionModules(f.projectDir, f.packagePath);
  let response: Response | undefined;
  try {
    const operation = { projectDir: f.projectDir, packagePath: f.packagePath, extensionId: "fixture", extensionKind: "app" as const, entry: f.entry, handler: "read", mode: "mcp" as const, context: { projectDir: f.projectDir, background: true } };
    if (method === "DELETE") {
      // The transport starts closing after its idle window has elapsed.
      await fetchExtensionModule(operation, new Request("http://pinory.invalid/", { method })); release(0);
      response = await fetchExtensionModule(operation, new Request("http://pinory.invalid/", { method }));
    } else {
      response = await fetchExtensionModule(operation, new Request("http://pinory.invalid/", { method }));
      release(0);
      assert.equal(extensionModuleStatus(f.packagePath).instances.length, 1);
      await response.body!.cancel();
    }
    await waitUntil(async () => extensionModuleStatus(f.packagePath).instances[0]?.idleSince !== undefined);
    context.mock.timers.tick(1);
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 0, "closing an idle transport must not add another five-minute window");
  } finally {
    release(); context.mock.timers.reset();
    await response?.body?.cancel().catch(() => {}); await disposeExtensionModules(f.packagePath);
  }
});

for (const resume of ["owner", "request"] as const) test(`new ${resume} resets an expired module lease deadline`, { timeout: 15000 }, async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture("mcp-module-resume-" + resume, "app");
  const finish = gatedModule(f);
  const release = retainExtensionModules(f.projectDir, f.packagePath);
  let renewed: (() => void) | undefined;
  let pending: Promise<unknown> | undefined, next: Promise<unknown> | undefined;
  try {
    pending = f.call();
    await waitUntil(async () => extensionModuleStatus(f.packagePath).instances[0]?.active === 1);
    release(0);
    if (resume === "owner") renewed = retainExtensionModules(f.projectDir, f.packagePath);
    else next = f.call();
    finish();
    await Promise.all([pending, next]);
    await waitUntil(async () => extensionModuleStatus(f.packagePath).instances[0]?.active === 0);
    context.mock.timers.tick(1);
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 1, "new work must not inherit an earlier owner's expired deadline");
    renewed?.();
    context.mock.timers.tick(APP_MODULE_IDLE_MS + 1);
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 0);
  } finally {
    finish(); release(); renewed?.(); context.mock.timers.reset();
    await Promise.allSettled([pending, next]); await disposeExtensionModules(f.packagePath);
  }
});

test("an unexpected Worker exit blocks replacement until the old execution boundary is reaped", { timeout: 15_000 }, async t => {
  const f = fixture("worker-exit-retirement", "app");
  writeFileSync(f.entry, "let calls=0;export function read({body}){if(body.crash){setTimeout(()=>process.exit(2),30);return new Promise(()=>{});}return {calls:++calls};}");
  const { ProjectExtensionWorker } = await import("./extension-project-worker.ts");
  const close = ProjectExtensionWorker.prototype.close;
  let releaseClose!: () => void, signalClosing!: () => void;
  const closeGate = new Promise<void>(resolve => { releaseClose = resolve; });
  const closing = new Promise<void>(resolve => { signalClosing = resolve; });
  t.mock.method(ProjectExtensionWorker.prototype, "close", function (this: object) {
    signalClosing();
    return closeGate.then(() => close.call(this as never));
  });
  let completed = false;
  let replacement: Promise<unknown> | undefined;
  try {
    await assert.rejects(f.call({ crash: true }), /Worker thread exited \(code=2\)/);
    await closing;
    assert.equal(extensionModuleStatus(f.packagePath).instances.length, 0);
    assert.equal(extensionModuleStatus(f.packagePath).retiring, 1);
    replacement = f.call().then(value => { completed = true; return value; });
    await delay(25);
    assert.equal(completed, false, "the new Worker must wait for the previous Worker process tree to finish cleanup");
    releaseClose();
    assert.deepEqual(await replacement, { calls: 1 });
    assert.equal(extensionModuleStatus(f.packagePath).retiring, 0);
  } finally {
    releaseClose();
    t.mock.restoreAll();
    await Promise.allSettled(replacement ? [replacement] : []);
    await disposeExtensionModules(f.packagePath);
  }
});
