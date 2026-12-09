import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { assertProjectPluginServiceExecutionAllowed, projectServiceStatus, reconcileProjectPluginServices, scheduleProjectEntryServices, scheduleExtensionServices, stopProjectPluginServicesForProject, stopProjectPluginServicesForPlugin, stopProjectExtensionServices } from "../core/extension-service-supervisor.ts";
import { extensionDiagnostics } from "../core/extension-diagnostics.ts";
import { createExtensionHostApi } from "../core/extension-host-api.ts";
import { disposeExtensionModules, extensionModuleStatus } from "../core/extension-module-host.ts";
import { discoverExtensionResources } from "../core/extension-discovery.ts";
import { agentDir } from "../core/paths.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "../core/security/runtime.ts";
import { writeProjectRuntimeSettings } from "../core/project-settings.ts";
import { getRunnerCapabilities } from "../core/security/runner.ts";

type TestProjectService = {
  extensionKind: "app" | "plugin";
  pluginId: string;
  serviceId: string;
  cwd: string;
  entryPath: string;
  startPromise: Promise<void>;
  stopName?: string;
  stopping?: boolean;
  worker?: { rpc: never; pid: number; start: () => Promise<void>; stop: (reason: string) => Promise<void> };
};

test("reloading one package resumes its background service without touching its sibling", { timeout: 20_000 }, async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-targeted-reload-"));
  const fixtures = ["reload-target", "reload-sibling"];
  const entries: Record<string, {enabled: boolean; backgroundEnabled?: boolean}> = {};
  for (const resource of discoverExtensionResources({cwd,agentDir,includeDisabled:true,tolerateInvalid:true})) entries[resource.manifest.id] = {enabled:false};
  for (const id of fixtures) {
    const directory = join(cwd, ".pi/extensions", id); mkdirSync(directory,{recursive:true});
    entries[id] = {enabled:true,backgroundEnabled:true};
    writeFileSync(join(directory,"plugin.json"),JSON.stringify({id,lifecycle:"project",projectServices:{receiver:{mode:"continuous",entry:"worker.mjs",start:"start",stop:"stop"}}}));
    writeFileSync(join(directory,"worker.mjs"),`import {appendFileSync} from 'node:fs';import {join} from 'node:path';
      export function start({cwd}){appendFileSync(join(cwd,'${id}.log'),'start\\n');}
      export function stop({cwd}){appendFileSync(join(cwd,'${id}.log'),'stop\\n');}`);
  }
  writeProjectRuntimeSettings(cwd,{executionMode:"host-unrestricted",approvalMode:"trusted"});
  writeFileSync(join(cwd,".pi/settings.json"),JSON.stringify({plugins:{entries},apps:{entries:Object.fromEntries(discoverExtensionResources({cwd,agentDir,includeDisabled:true}).filter(r=>r.kind==='app').map(r=>[r.manifest.id,{enabled:false}]))}}));
  const project = {id:"targeted",name:"Fixture",path:cwd,summary:""};
  try {
    await reconcileProjectPluginServices([project],"reload");
    const services=()=>[...(globalThis.__pinoryProjectPluginServices?.values()??[])].filter(s=>s.cwd===resolve(cwd));
    await Promise.all(services().map(s=>s.startPromise));
    assert.equal(services().length,2);
    await stopProjectExtensionServices(cwd,fixtures[0]!,"plugin","reload");
    await disposeExtensionModules(join(cwd,".pi/extensions",fixtures[0]!));
    scheduleExtensionServices(project,fixtures[0]!,"plugin");
    const until=Date.now()+10000;
    while(!existsSync(join(cwd,fixtures[0]+".log"))||readFileSync(join(cwd,fixtures[0]+".log"),"utf8")!=="start\nstop\nstart\n"){
      assert.ok(Date.now()<until,"Targeted service was not restored");await new Promise(done=>setTimeout(done,25));
    }
    assert.equal(readFileSync(join(cwd,fixtures[1]+".log"),"utf8"),"start\n");
    assert.equal(services().length,2);
  } finally {
    await stopProjectPluginServicesForProject(cwd,"shutdown");
    for(const id of fixtures)await disposeExtensionModules(join(cwd,".pi/extensions",id));
    clearSecurityRuntime(cwd);rmSync(cwd,{recursive:true,force:true,maxRetries:5});
  }
});

test("bootstrap and session reads share one startup timer until the project stops", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-entry-epoch-"));
  const project = { id: "entry", name: "Fixture", path: cwd, summary: "" };
  try {
    const schedule = t.mock.method(globalThis, "setTimeout");
    scheduleProjectEntryServices(project, "startup");
    scheduleProjectEntryServices({ ...project }, "startup");
    assert.equal(schedule.mock.callCount(), 1);
    scheduleProjectEntryServices(project, "reload");
    assert.equal(schedule.mock.callCount(), 2);
    await stopProjectPluginServicesForProject(cwd, "shutdown");
    const count = schedule.mock.callCount();
    scheduleProjectEntryServices(project, "startup");
    assert.equal(schedule.mock.callCount(), count + 1);
  } finally {
    await stopProjectPluginServicesForProject(cwd, "shutdown");
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("one project reconciliation computes a package revision once across its services", { timeout: 20_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-service-revision-"));
  const packageDir = join(cwd, ".pi/extensions/revision-fixture");
  mkdirSync(packageDir, { recursive: true });
  writeProjectRuntimeSettings(cwd, { executionMode: "host-unrestricted", approvalMode: "trusted" });
  writeFileSync(join(packageDir, "plugin.json"), JSON.stringify({
    id: "revision-fixture", lifecycle: "project",
    projectServices: {
      first: { entry: "worker.mjs", start: "start", stop: "stop" },
      second: { entry: "worker.mjs", start: "start", stop: "stop" }
    }
  }));
  writeFileSync(join(packageDir, "worker.mjs"), `import {appendFileSync} from 'node:fs';import{join}from'node:path';
    export function start({cwd,serviceId}){appendFileSync(join(cwd,'services.log'),serviceId+'\\n');}
    export function stop(){}`);
  writeFileSync(join(cwd, ".pi/settings.json"), JSON.stringify({
    plugins: { entries: { "revision-fixture": { enabled: true, backgroundEnabled: true } } }
  }));
  const originalReadDirectory = fs.readdirSync;
  let packageRootReads = 0;
  try {
    t.mock.method(fs, "readdirSync", ((path: Parameters<typeof fs.readdirSync>[0], ...args: unknown[]) => {
      if (String(path) === packageDir) packageRootReads++;
      return (originalReadDirectory as Function)(path, ...args);
    }) as typeof fs.readdirSync);
    syncBuiltinESMExports();
    await reconcileProjectPluginServices([{ id: "revision-fixture", name: "Fixture", path: cwd, summary: "" }], "reload");
    const services = [...(globalThis.__pinoryProjectPluginServices?.values() ?? [])]
      .filter(service => service.cwd === resolve(cwd));
    await Promise.all(services.map(service => service.startPromise));
    assert.equal(services.length, 2);
    assert.deepEqual(readFileSync(join(cwd, "services.log"), "utf8").trim().split("\n").sort(), ["first", "second"]);
    assert.equal(packageRootReads, 2, "one fresh coordinator revision and one independent Worker identity check");
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    await stopProjectPluginServicesForProject(cwd, "shutdown");
    await disposeExtensionModules(packageDir, cwd);
    clearSecurityRuntime(cwd);
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("a delayed project entry cannot start a receiver after that project was removed", { timeout: 15_000 }, async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-service-stale-entry-"));
  const directory = join(cwd, ".pi/extensions/stale-entry"); mkdirSync(directory, { recursive: true });
  writeProjectRuntimeSettings(cwd, { approvalMode: "trusted", executionMode: "host-unrestricted" });
  writeFileSync(join(cwd, ".pi/settings.json"), JSON.stringify({
    plugins: { entries: { "stale-entry": { enabled: true, backgroundEnabled: true } } } }));
  writeFileSync(join(directory, "plugin.json"), JSON.stringify({ id: "stale-entry", lifecycle: "project",
    projectServices: { receiver: { mode: "continuous", entry: "worker.mjs", start: "start", stop: "stop" } } }));
  writeFileSync(join(directory, "worker.mjs"), `import {writeFileSync} from 'node:fs';import{join}from'node:path';
    export function start({cwd}){writeFileSync(join(cwd,'started.txt'),'started');} export function stop(){}`);
  try {
    scheduleProjectEntryServices({ id: "stale-entry", name: "Fixture", path: cwd, summary: "Fixture" }, "startup");
    await stopProjectPluginServicesForProject(cwd, "project-delete");
    await new Promise(resolve => setTimeout(resolve, 3000));
    assert.equal(existsSync(join(cwd, "started.txt")), false);
    assert.equal(extensionModuleStatus(directory).instances.length, 0);
    assert.equal([...(globalThis.__pinoryProjectPluginServices?.values() ?? [])].some(service => service.cwd === resolve(cwd)), false);
  } finally { await stopProjectPluginServicesForProject(cwd, "shutdown"); await disposeExtensionModules(directory); clearSecurityRuntime(cwd); rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }); }
});

test("an idle receiver releases its service ownership, stays stopped, and can be rechecked and disabled", { timeout: 30_000 }, async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-idle-receiver-"));
  writeProjectRuntimeSettings(cwd, { executionMode: "host-unrestricted" });
  const directory = join(cwd, ".pi/extensions/fixture-idle"); mkdirSync(directory, { recursive: true });
  const plugins: Record<string, { enabled: boolean; backgroundEnabled?: boolean }> = {}, apps: Record<string, { enabled: boolean }> = {};
  for (const resource of discoverExtensionResources({ cwd, agentDir, includeDisabled: true, tolerateInvalid: true })) {
    (resource.kind === "app" ? apps : plugins)[resource.manifest.id] = { enabled: false };
  }
  plugins["fixture-idle"] = { enabled: true, backgroundEnabled: true };
  writeProjectRuntimeSettings(cwd, { approvalMode: "trusted", executionMode: "host-unrestricted" });
  writeFileSync(join(cwd, ".pi/settings.json"), JSON.stringify({ plugins: { entries: plugins }, apps: { entries: apps } }));
  writeFileSync(join(directory, "plugin.json"), JSON.stringify({ id: "fixture-idle", lifecycle: "project",
    projectServices: { receiver: { mode: "continuous", entry: "worker.mjs", start: "start", stop: "stop" } } }));
  writeFileSync(join(directory, "worker.mjs"), `import {appendFileSync} from 'node:fs';import {join} from 'node:path';
    export function start({cwd}) { appendFileSync(join(cwd,'receiver.log'),'start\\n');return {idle:true}; }
    export function stop({cwd}) { appendFileSync(join(cwd,'receiver.log'),'stop\\n'); }`);
  const projects = [{ id: "idle", name: "Idle", path: cwd, summary: "Fixture" }];
  const settle = async () => {
    const services = [...(globalThis.__pinoryProjectPluginServices?.values() ?? [])].filter(service => service.cwd === resolve(cwd));
    await Promise.all(services.map(service => service.startPromise));
    return services;
  };
  try {
    await reconcileProjectPluginServices(projects, "startup");
    const [service] = await settle();
    assert.equal(service?.idle, true); assert.equal(service?.worker, undefined);
    assert.equal(extensionModuleStatus(directory).instances[0]?.backgroundContexts, 0);
    assert.equal(readFileSync(join(cwd, "receiver.log"), "utf8"), "start\nstop\n");
    await reconcileProjectPluginServices(projects, "startup"); await settle();
    assert.equal(readFileSync(join(cwd, "receiver.log"), "utf8"), "start\nstop\n", "idle is not an exit to restart");
    await reconcileProjectPluginServices(projects, "reload"); await settle();
    assert.equal(readFileSync(join(cwd, "receiver.log"), "utf8"), "start\nstop\nstart\nstop\n");
    await stopProjectPluginServicesForPlugin(cwd, "fixture-idle", "reload");
    assert.equal([...(globalThis.__pinoryProjectPluginServices?.values() ?? [])].some(service => service.cwd === resolve(cwd)), false);
  } finally {
    await stopProjectPluginServicesForProject(cwd, "shutdown"); await disposeExtensionModules(directory);
    clearSecurityRuntime(cwd); rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("strict plugin shutdown keeps an uninterruptible project service tracked", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-plugin-supervisor-"));
  const service: TestProjectService = {
    extensionKind: "plugin",
    pluginId: "demo",
    serviceId: "worker",
    cwd: resolve(projectDir),
    entryPath: join(projectDir, "worker.mjs"),
    worker: { rpc: undefined as never, pid: 0, start: async () => {}, stop: async () => { throw new Error("No stop handler"); } },
    startPromise: Promise.resolve()
  };
  const key = `${resolve(projectDir).toLowerCase()}|plugin|demo|worker`;
  const registry = new Map<string, TestProjectService>([[key, service]]);
  const globals = globalThis as typeof globalThis & {
    __pinoryProjectPluginServices?: Map<string, TestProjectService>;
  };
  globals.__pinoryProjectPluginServices = registry;

  try {
    await assert.rejects(
      stopProjectPluginServicesForPlugin(projectDir, "demo", "reload"),
      /Failed to stop project services.*stop handler/is
    );
    assert.equal(registry.get(key), service);
    assert.equal(service.stopping, false);
  } finally {
    registry.clear();
    delete globals.__pinoryProjectPluginServices;
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("a crashing receiver backs off, stops retrying, and can recover after package reload", { timeout: 45_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-receiver-retry-"));
  const id = "crashing-receiver", directory = join(cwd, ".pi/extensions", id);
  const project = { id: "retry", name: "Retry fixture", path: cwd, summary: "" };
  const log = join(cwd, "starts.txt");
  mkdirSync(directory, { recursive: true });
  t.after(async () => {
    await stopProjectPluginServicesForProject(cwd, "shutdown");
    await disposeExtensionModules(directory, cwd);
    clearSecurityRuntime(cwd);
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  });
  writeProjectRuntimeSettings(cwd, { approvalMode: "trusted", executionMode: "host-unrestricted" });
  writeFileSync(join(cwd, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { [id]: { enabled: true, backgroundEnabled: true } } } }));
  writeFileSync(join(directory, "plugin.json"), JSON.stringify({ id, name: "Retry fixture", lifecycle: "project",
    projectServices: { receiver: { mode: "continuous", entry: "worker.mjs", start: "start", stop: "stop" } } }));
  writeFileSync(join(directory, "worker.mjs"), `import {appendFileSync, existsSync} from 'node:fs';
    import {join} from 'node:path';
    export function start({cwd}) {
      appendFileSync(join(cwd, 'starts.txt'), Date.now() + '\\n');
      if (!existsSync(join(cwd, 'recovered'))) setTimeout(() => process.exit(7), 50);
    }
    export function stop() {}`);

  const deadline = Date.now() + 40_000;
  const waitFor = async (condition: () => boolean) => {
    while (!condition()) {
      assert.ok(Date.now() < deadline, "Timed out waiting for receiver status");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  const starts = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map(Number) : [];
  await reconcileProjectPluginServices([project], "startup");
  await waitFor(() => projectServiceStatus(cwd).failures.length > 0);
  assert.deepEqual(projectServiceStatus(cwd).failures, [{ kind: "plugin", extensionId: id, serviceId: "receiver" }]);
  const attempts = starts();
  assert.equal(attempts.length, 4);
  [1000, 2000, 4000].forEach((delay, i) => assert.ok(attempts[i + 1]! - attempts[i]! >= delay - 25));
  assert.ok(extensionDiagnostics(cwd, directory).some(row => row.stage === "service" && row.status === "failed"));
  await reconcileProjectPluginServices([project], "reload");
  assert.deepEqual(starts(), attempts);

  writeFileSync(join(cwd, "recovered"), "");
  await stopProjectExtensionServices(cwd, id, "plugin", "reload");
  scheduleExtensionServices(project, id, "plugin");
  await waitFor(() => starts().length === 5);
  assert.deepEqual(projectServiceStatus(cwd).failures, []);
});

test("stopping a disabled App uses its retained worker and does not stop a same-ID plugin", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-app-lifecycle-"));
  const calls: string[] = [];
  const registry = new Map<string, TestProjectService>();
  const globals = globalThis as typeof globalThis & { __pinoryProjectPluginServices?: Map<string, TestProjectService> };
  try {
    for (const kind of ["app", "plugin"] as const) {
      const directory = join(cwd, ".pi", kind === "app" ? "apps" : "extensions", "demo"); mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, `${kind}.json`), JSON.stringify({ id: "demo", name: kind, ...(kind === "app" ? { mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost:1234/mcp" } } }, apps: [{ id: "main", label: "Demo", entry: "index.html", server: "main", resourceUri: "ui://fixture/main.html",  instanceScope: "project" }] } : {}) }));
      writeFileSync(join(directory, "index.html"), "<html></html>");
    }
    const settings = join(cwd, ".pi", "settings.json");
    writeFileSync(settings, JSON.stringify({ plugins: { entries: { demo: { enabled: true } } }, apps: { entries: { demo: { enabled: true } } } }));
    for (const kind of ["app", "plugin"] as const) {
      registry.set(`${resolve(cwd).toLowerCase()}|${kind}|demo|worker`, { extensionKind: kind, pluginId: "demo", serviceId: "worker", cwd: resolve(cwd), entryPath: join(cwd, "entry.mjs"),
        startPromise: Promise.resolve(), stopName: "stop", worker: { rpc: undefined as never, pid: 0, start: async () => {}, stop: async () => { calls.push(kind); } } });
    }
    globals.__pinoryProjectPluginServices = registry;
    writeFileSync(settings, JSON.stringify({ plugins: { entries: { demo: { enabled: true } } }, apps: { entries: { demo: { enabled: false } } } }));
    await stopProjectExtensionServices(cwd, "demo", "app", "reload");
    assert.deepEqual(calls, ["app"]);
    assert.equal(registry.size, 1); assert.equal([...registry.values()][0]?.extensionKind, "plugin");
  } finally { registry.clear(); delete globals.__pinoryProjectPluginServices; rmSync(cwd, { recursive: true, force: true }); }
});

test("strict mode refuses to load project plugin services in the host process", () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-plugin-strict-"));
  try {
    mkdirSync(join(projectDir, ".pi"), { recursive: true });
    writeProjectRuntimeSettings(projectDir, { executionMode: "project-isolated" });
    const runnerAvailable = getRunnerCapabilities().some(item => item.backend === "isolated-strict" && item.available);
    if (runnerAvailable) {
      assert.doesNotThrow(() => assertProjectPluginServiceExecutionAllowed(projectDir, "demo", "worker"));
    } else assert.throws(
      () => assertProjectPluginServiceExecutionAllowed(projectDir, "demo", "worker"),
      /尚未接入 Runner worker|isolated-strict/
    );
  } finally {
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("one host extension permission starts different plugins and Apps without authorizing their business", { timeout: 30_000 }, async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-extension-category-"));
  writeProjectRuntimeSettings(cwd, { executionMode: "host-unrestricted" });
  const fixtures = [{ kind: "plugin", id: "fixture-first" }, { kind: "plugin", id: "fixture-second" }, { kind: "app", id: "fixture-app" }] as const;
  const controller = new AbortController();
  const waitUntil = async (ready: () => boolean) => {
    // Worker startup competes with package builds in the full Windows suite.
    const deadline = Date.now() + 15_000;
    while (!ready()) {
      assert.ok(Date.now() < deadline, "Supervisor did not reach the expected permission state");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  try {
    // Disable unrelated resources in this temporary project, including built-in services.
    const plugins: Record<string, { enabled: boolean; backgroundEnabled?: boolean }> = {};
    const apps: Record<string, { enabled: boolean; backgroundEnabled?: boolean }> = {};
    for (const resource of discoverExtensionResources({ cwd, agentDir, includeDisabled: true, tolerateInvalid: true })) {
      (resource.kind === "app" ? apps : plugins)[resource.manifest.id] = { enabled: false };
    }
    for (const fixture of fixtures) {
      const directory = join(cwd, ".pi", fixture.kind === "app" ? "apps" : "extensions", fixture.id);
      mkdirSync(directory, { recursive: true });
      (fixture.kind === "app" ? apps : plugins)[fixture.id] = { enabled: true, backgroundEnabled: true };
      writeFileSync(join(directory, `${fixture.kind}.json`), JSON.stringify({
        id: fixture.id, name: fixture.id, lifecycle: "project",
        projectServices: { worker: { entry: "worker.mjs", start: "start", stop: "stop" } },
        ...(fixture.kind === "app" ? {
          mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost:1234/mcp" } } },
          apps: [{ id: "main", label: "Demo", entry: "index.html", server: "main", resourceUri: "ui://fixture/main.html", instanceScope: "project" }]
        } : {})
      }));
      writeFileSync(join(directory, "index.html"), "<html></html>");
      writeFileSync(join(directory, "worker.mjs"), 'import { writeFileSync } from "node:fs"; import { join } from "node:path"; export async function start({ cwd, extensionId }) { writeFileSync(join(cwd, extensionId + ".started"), "started"); } export async function stop() {}');
    }
    writeProjectRuntimeSettings(cwd, { approvalMode: "manual" });
    writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: plugins }, apps: { entries: apps } }));
    const runtime = getSecurityRuntime(cwd);
    await reconcileProjectPluginServices([{ id: "fixture", name: "Fixture", path: cwd, summary: "Test project" }], "reload");
    await waitUntil(() => runtime.approvals.deferred().length > 0);
    assert.equal(runtime.approvals.list().length, 0);
    const first = runtime.approvals.deferred()[0];
    assert.equal(first.request.principal.chain.at(-1)?.kind, "runtime");
    runtime.approvals.approve(first.id, "project");
    await reconcileProjectPluginServices([{ id: "fixture", name: "Fixture", path: cwd, summary: "Test project" }], "reload");
    const services = [...(globalThis.__pinoryProjectPluginServices?.values() ?? [])].filter(service => service.cwd === resolve(cwd));
    await waitUntil(() => fixtures.every(fixture => existsSync(join(cwd, `${fixture.id}.started`))));
    await Promise.all(services.map(service => service.startPromise));
    assert.equal(runtime.approvals.list().length, 0);
    assert.ok(fixtures.every(fixture => existsSync(join(cwd, `${fixture.id}.started`))));
    const grant = runtime.broker.listGrants()[0];
    assert.equal(grant.category, "extensions");
    assert.equal(grant.owner?.kind, "runtime");
    assert.equal(runtime.broker.listGrants().length, 1);

    const host = createExtensionHostApi({ extensionId: "fixture-app", extensionKind: "app", cwd });
    const business = host.security.enforceExecution({ capability: "app-run", source: "system", enabledPluginServiceStart: true,
      operation: "service.start", resourceKind: "app", resource: "another-target", background: true, signal: controller.signal });
    await assert.rejects(business, /PERMISSION_REQUIRED/);
    assert.equal(runtime.approvals.list().length, 0);
    const ownRequest = runtime.approvals.deferred().find(item=>item.request.principal.chain.at(-1)?.kind === "app")!.request;
    assert.equal(ownRequest.principal.chain.at(-1)?.kind, "app");
    assert.equal(ownRequest.principal.chain.at(-1)?.id, "fixture-app");
  } finally {
    controller.abort();
    getSecurityRuntime(cwd).approvals.cancelWhere(() => true);
    await stopProjectPluginServicesForProject(cwd, "shutdown");
    for (const fixture of fixtures) await disposeExtensionModules(join(cwd, ".pi", fixture.kind === "app" ? "apps" : "extensions", fixture.id));
    clearSecurityRuntime(cwd);
    rmSync(cwd, { recursive: true, force: true });
  }
});
