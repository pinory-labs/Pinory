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
const { createExtensionModuleService, callExtensionModuleJson, fetchExtensionModule, disposeExtensionModules, extensionModuleStatus, withExtensionReloadLock } = await import("./extension-module-host.ts");
const { writeProjectRuntimeSettings } = await import("./project-settings.ts");
const { clearSecurityRuntime } = await import("./security/runtime.ts");
const { openAppConnection, getAppConnection, invalidateAppConnections, reloadAppInstance, beginAppOperation } = await import("./apps/service.ts");
const { setExtensionLifecycleCoordinator } = await import("./extension-lifecycle-coordinator.ts");
const { beginExtensionDiagnostic, extensionDiagnostics } = await import("./extension-diagnostics.ts");
after(async () => { invalidateAppConnections(); await disposeExtensionModules(); clearSecurityRuntime(); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });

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
  writeProjectRuntimeSettings(projectDir, { approvalMode: "trusted" });
  writeFileSync(join(packagePath, "ui.html"), "<html>Fixture</html>");
  writeFileSync(join(packagePath, `${kind}.json`), JSON.stringify({ id: "fixture", name: "Fixture",
    ...(kind === "app" ? { mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://127.0.0.1:1/mcp" } } }, apps: [{ id: "main", label: "Fixture", entry: "ui.html", server: "main", resourceUri: "ui://fixture/main.html", instanceScope: "project" }] } : {}) }));
  const entry = join(packagePath, "runtime.mjs");
  const context = { projectDir, background: true, constraints: { roots: [projectDir] } };
  const call = (body: Record<string, unknown> = {}) => callExtensionModuleJson({ projectDir, packagePath, extensionId: "fixture", extensionKind: kind, entry, handler: "read", mode: "json", context }, body) as Promise<any>;
  const service = () => createExtensionModuleService({ projectDir, packagePath, extensionId: "fixture", extensionKind: kind, entry, startName: "start", stopName: "stop", serviceId: "watch", context });
  return { projectDir, packagePath, entry, call, service };
}
async function waitUntil(check: () => Promise<boolean>) {
  const deadline = Date.now() + 4000;
  while (!await check()) { assert.ok(Date.now() < deadline, "Runtime state did not settle"); await delay(15); }
}

for (const kind of ["app", "plugin"] as const) {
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

test("reload lock refuses active writes and excludes new requests while reloading", async () => {
  const f = fixture("busy", "plugin"), gate = join(f.projectDir, "gate");
  writeFileSync(f.entry, `import {existsSync,writeFileSync} from 'node:fs';
    export async function read({body}){if(body.wait){writeFileSync(${JSON.stringify(join(f.projectDir, "entered"))},'yes');while(!existsSync(${JSON.stringify(gate)}))await new Promise(r=>setTimeout(r,10));}return {ok:true};}`);
  const request = f.call({ wait: true });
  await waitUntil(async () => extensionModuleStatus(f.packagePath).busy);
  await assert.rejects(withExtensionReloadLock(f.packagePath, async () => {}), /正在执行/);
  writeFileSync(gate, "continue"); await request;
  assert.equal(extensionModuleStatus(f.packagePath).busy, false, "A completed response must acknowledge handler completion before the next reload");
  let release!: () => void;
  const locked = withExtensionReloadLock(f.packagePath, () => new Promise<void>(resolve => { release = resolve; }));
  await assert.rejects(f.call(), /正在重载/); release(); await locked;
  await disposeExtensionModules(f.packagePath);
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

test("explicit draft discard affects only the initiating view and failures restore its context", async () => {
  const f = fixture("drafts", "app"); let stops = 0;
  setExtensionLifecycleCoordinator({ async assertReloadable() {}, async stop() { stops++; }, async refresh() {}, async restore() {} });
  const one = openAppConnection(f.projectDir, "test", "fixture:main"), two = openAppConnection(f.projectDir, "test", "fixture:main");
  const first = getAppConnection(one.token), second = getAppConnection(two.token);
  first.context = { structuredContent: { dirty: true, draft: "first" } }; second.context = { structuredContent: { dirty: true } };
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
