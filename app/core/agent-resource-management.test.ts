import { flushSecurityAuditLogs } from "./security/audit.ts";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AgentResourceOperation } from "./agent-resource-management.ts";

const testHome = mkdtempSync(join(tmpdir(), "pinory-resource-tool-home-"));
process.env.PINORY_HOME = join(testHome, "home");
const { manageAgentResource } = await import("./agent-resource-management.ts");
const { setExtensionLifecycleCoordinator } = await import("./extension-lifecycle-coordinator.ts");
const { writeProjectRuntimeSettings } = await import("./project-settings.ts");
const { clearSecurityRuntime, getSecurityRuntime } = await import("./security/runtime.ts");
const { writeSourcePermission } = await import("./security/source-permissions.ts");
const { withSecurityContext } = await import("./security/context.ts");
const { agentDir } = await import("./paths.ts");
const { enforceExecutionAsync } = await import("./execution-policy.ts");
const { callExtensionModuleJson, disposeExtensionModules, extensionModuleStatus } = await import("./extension-module-host.ts");
const { default: resourceManagement } = await import("./pi-extensions/resource-management/index.ts");
const { closeControlPlane } = await import("./control-plane/index.ts");
after(async () => { await flushSecurityAuditLogs(); closeControlPlane(); return rmSync(testHome, { recursive: true, force: true }); });

function fixture(t: test.TestContext, kind: "app" | "plugin" | "skill" = "plugin") {
  const root = mkdtempSync(join(tmpdir(), "pinory-agent-install-")), projectDir = join(root, "project"), sourcePath = join(projectDir, "source");
  mkdirSync(sourcePath, { recursive: true });
  mkdirSync(join(projectDir, ".pi"), { recursive: true });
  writeFileSync(join(projectDir, ".pi/settings.json"), "{}");
  writeProjectRuntimeSettings(projectDir, { executionMode: "project-isolated", approvalMode: "smart" });
  const events: string[] = [];
  setExtensionLifecycleCoordinator({
    async assertReloadable() { events.push("check"); },
    async stop() { events.push("stop"); },
    async refresh() { events.push("refresh"); },
    async restore() { events.push("restore"); },
    async refreshResourceCatalog() { events.push("catalog"); }
  });
  const write = (version = "1") => {
    if (kind === "skill") writeFileSync(join(sourcePath, "SKILL.md"), "---\nname: editable\ndescription: Example\n---\n" + version);
    else writeFileSync(join(sourcePath, `${kind}.json`), JSON.stringify({ id: "editable", name: "Editable fixture", version,
      ...(kind === "app" ? { mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost/mcp" } } },
        apps: [{ id: "main", label: "Example", entry: "ui.html", instanceScope: "project", server: "main", resourceUri: "ui://example/main.html" }] } : {}) }));
    writeFileSync(join(sourcePath, "ui.html"), "<html>" + version + "</html>");
    writeFileSync(join(sourcePath, "runtime.mjs"), `export function read(){return {version:${JSON.stringify(version)}}}`);
  };
  write();
  const run = (args: AgentResourceOperation) => manageAgentResource({ projectDir, sessionId: "updater" }, args) as Promise<any>;
  const target = join(projectDir, ".pi", kind === "app" ? "apps" : kind === "plugin" ? "extensions" : "skills", "editable");
  t.after(async () => { await disposeExtensionModules(); clearSecurityRuntime(projectDir); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); });
  return { root, projectDir, sourcePath, target, kind, events, write, run };
}

for (const kind of ["app", "plugin", "skill"] as const) {
  test(`${kind}: Agent prepares, installs, exports and updates without login or raw installed-package writes`, async t => {
    const f = fixture(t, kind), options = { kind, sourcePath: f.sourcePath };
    const preview = await f.run({ action: "preview", ...options });
    assert.equal(preview.targetPath, f.target);
    assert.deepEqual(f.events, []);
    await f.run({ action: "install", ...options });
    assert.deepEqual(f.events, kind === "skill" ? ["catalog"] : ["stop", "refresh"]);
    const list = await f.run({ action: "list", kind });
    assert.ok(list.installations.some((item: any) => item.path === f.target));
    writeFileSync(join(f.target, ".env"), "NEVER_EXPORT");
    mkdirSync(join(f.target, "data")); writeFileSync(join(f.target, "data/private.txt"), "NEVER_EXPORT");
    writeFileSync(join(f.target, "credentials.txt"), "NEVER_EXPORT");
    writeFileSync(join(f.target, "package-lock.json"), '{"lockfileVersion":3}');
    const destination = join(f.projectDir, "editable-source");
    const exported = await f.run({ action: "export", kind, installedPath: f.target, destination });
    assert.ok(exported.omittedCount >= 3);
    assert.equal(existsSync(join(destination, ".env")), false);
    assert.equal(existsSync(join(destination, "data")), false);
    assert.equal(existsSync(join(destination, "credentials.txt")), false);
    assert.ok(existsSync(join(destination, "runtime.mjs")));
    assert.ok(existsSync(join(destination, "package-lock.json")));
    await assert.rejects(f.run({ action: "export", kind, installedPath: f.target, destination }), /已存在/);
    await enforceExecutionAsync({ projectDir: f.projectDir, source: "pi", capability: "file-write",
      resource: join(f.target, kind === "skill" ? "SKILL.md" : "runtime.mjs") });
    f.write("2");
    await assert.rejects(f.run({ action: "install", ...options }), /已存在/);
    const privateData = join(f.projectDir, ".pi/data", `${kind}.editable`);
    mkdirSync(privateData, { recursive: true }); writeFileSync(join(privateData, "state.db"), "keep");
    f.events.length = 0;
    await f.run({ action: "install", ...options, overwrite: true });
    assert.equal(readFileSync(join(privateData, "state.db"), "utf8"), "keep");
    assert.match(readFileSync(join(f.target, "runtime.mjs"), "utf8"), /2/);
    assert.deepEqual(f.events, kind === "skill" ? ["catalog"] : ["check", "stop", "refresh"]);
    assert.equal(getSecurityRuntime(f.projectDir).approvals.list().length, 0, "ordinary maintenance adds no approval in smart mode");
  });
}

test("updates replace the real loaded worker and rollback stops the failed new worker before restoring", async t => {
  const f = fixture(t), options = { action: "install" as const, kind: f.kind, sourcePath: f.sourcePath, overwrite: true };
  writeProjectRuntimeSettings(f.projectDir, { executionMode: "host-unrestricted" });
  const settingsPath = join(f.projectDir, ".pi/settings.json");
  writeFileSync(settingsPath, JSON.stringify({ ...JSON.parse(readFileSync(settingsPath, "utf8")), plugins: { entries: { editable: { enabled: true } } } }));
  const call = () => callExtensionModuleJson({ projectDir: f.projectDir, packagePath: f.target, extensionId: "editable", extensionKind: "plugin",
    entry: join(f.target, "runtime.mjs"), handler: "read", mode: "json", context: { projectDir: f.projectDir } }, {}) as Promise<{ version: string }>;
  let fail = false;
  setExtensionLifecycleCoordinator({
    async stop() { f.events.push("stop"); await disposeExtensionModules(f.target); },
    async refresh() { f.events.push("refresh:" + (await call()).version); if (fail) throw new Error("new backend failed"); },
    async restore() { f.events.push("restore:" + (await call()).version); }
  });
  await f.run(options); const first = extensionModuleStatus(f.target).instances[0]!.id;
  assert.equal((await call()).version, "1");
  f.write("2"); await f.run(options);
  assert.equal((await call()).version, "2");
  assert.notEqual(extensionModuleStatus(f.target).instances[0]!.id, first);
  f.write("3"); fail = true; f.events.length = 0;
  await assert.rejects(f.run(options), /new backend failed/);
  assert.deepEqual(f.events, ["stop", "refresh:3", "stop", "restore:2"]);
  assert.equal((await call()).version, "2");
  assert.equal(extensionModuleStatus(f.target).instances.length, 1);
});

test("unsaved or busy resources reject updates before stopping anything", async t => {
  const f = fixture(t), options = { action: "install" as const, kind: f.kind, sourcePath: f.sourcePath, overwrite: true };
  await f.run(options); f.write("2"); f.events.length = 0;
  setExtensionLifecycleCoordinator({
    async assertReloadable() { throw new Error("unsaved app draft"); },
    async stop() { f.events.push("stop"); }, async refresh() { f.events.push("refresh"); }, async restore() { f.events.push("restore"); }
  });
  await assert.rejects(f.run(options), /unsaved app draft/);
  assert.deepEqual(f.events, []);
  assert.match(readFileSync(join(f.target, "runtime.mjs"), "utf8"), /1/);
});

test("Agent permissions, read-only cooperation, extension identity and global boundaries still apply", async t => {
  const f = fixture(t), args = { action: "install" as const, kind: f.kind, sourcePath: f.sourcePath };
  await assert.rejects(f.run({ ...args, scope: "global" }), /项目外访问/);
  const outside = join(f.root, "outside"); mkdirSync(outside); writeFileSync(join(outside, "plugin.json"), '{"id":"outside"}');
  await assert.rejects(f.run({ ...args, sourcePath: outside }), /范围|目录/);
  await assert.rejects(withSecurityContext({ projectDir: f.projectDir, constraints: { readOnly: true } }, () => f.run(args)), /只允许读取/);
  for (const kind of ["app", "plugin", "skill"] as const) await assert.rejects(withSecurityContext({ projectDir: f.projectDir, chain: [{ kind, id: "caller" }] }, () => f.run(args)), /仅供项目 Agent/);
  writeSourcePermission(f.projectDir, { kind: "agent", id: "project-agent" }, "files-write", "deny");
  await assert.rejects(f.run(args), /禁止/);
  writeSourcePermission(f.projectDir, { kind: "agent", id: "project-agent" }, "files-write", "default");
  writeSourcePermission(f.projectDir, { kind: "agent", id: "project-agent" }, "files-read", "deny");
  await assert.rejects(f.run(args), /禁止/);
  assert.equal(existsSync(f.target), false); assert.deepEqual(f.events, []);
});

test("package links and protected nested source files cannot become an installation read bypass", async t => {
  const f = fixture(t), args = { action: "install" as const, kind: f.kind, sourcePath: f.sourcePath };
  const outside = join(f.root, "outside"); mkdirSync(outside); writeFileSync(join(outside, "private.txt"), "secret");
  symlinkSync(outside, join(f.sourcePath, "linked"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(f.run(args), /链接/);
  rmSync(join(f.sourcePath, "linked"));
  mkdirSync(join(f.sourcePath, ".pi")); writeFileSync(join(f.sourcePath, ".pi/auth.json"), "secret");
  await assert.rejects(f.run(args), /不可读取/);
  assert.equal(existsSync(f.target), false);
});

test("global install uses the same transaction only when the Agent can access outside the project", async t => {
  const f = fixture(t), id = "global-test-" + basenameSafe(f.root);
  writeFileSync(join(f.sourcePath, "plugin.json"), JSON.stringify({ id, name: "Global installation fixture" }));
  writeProjectRuntimeSettings(f.projectDir, { executionMode: "host-unrestricted" });
  const target = join(agentDir, "extensions", id);
  t.after(async () => { await flushSecurityAuditLogs(); return rmSync(target, { recursive: true, force: true }); });
  await f.run({ action: "install", kind: "plugin", sourcePath: f.sourcePath, scope: "global" });
  assert.ok(existsSync(join(target, "plugin.json")));
  await assert.doesNotReject(enforceExecutionAsync({ projectDir: f.projectDir, source: "pi", capability: "file-write", resource: join(target, "runtime.mjs") }));
});


function basenameSafe(path: string) { return path.split(/[\\/]/).at(-1)!.toLowerCase(); }

test("delivery exports keep built assets, select only the requested target and validate offline without the author environment", async t => {
  const f = fixture(t, "skill");
  writeProjectRuntimeSettings(f.projectDir, { executionMode: "host-unrestricted" });
  const { createHash } = await import("node:crypto");
  const packageFile = join(f.sourcePath, "vendor/linux-x64/demo-1.0-py3-none-any.whl");
  mkdirSync(dirname(packageFile), { recursive: true });
  writeFileSync(packageFile, "fixture");
  writeFileSync(join(f.sourcePath, "asset.wasm"), "compiled");
  writeFileSync(join(f.sourcePath, "main.py"), "print(1)");
  writeFileSync(join(f.sourcePath, "pinory.runtime.json"), JSON.stringify({ version: 1, scripts: {
    "main.py": { language: "python", version: "3.12.15", dependencies: { lockFiles: { default: "production.lock" } } }
  } }));
  writeFileSync(join(f.sourcePath, "production.lock"), `demo==1.0 --hash=sha256:${createHash("sha256").update("fixture").digest("hex")}`);
  const args = { action: "export", kind: "skill", sourcePath: f.sourcePath, target: "linux-x64" } as const;
  const light = await f.run({ ...args, destination: "light" });
  assert.deepEqual(light.missing, ["demo==1.0"]);
  assert.equal(light.dependencyBytes, 0);
  assert.equal(readFileSync(join(light.sourcePath, "asset.wasm"), "utf8"), "compiled");
  const bundled = await f.run({ ...args, destination: "offline", contents: "bundled" });
  assert.deepEqual(bundled.missing, []);
  assert.equal(bundled.dependencyBytes, 7);
  assert.equal(readFileSync(packageFile, "utf8"), "fixture");
  writeFileSync(packageFile, "damaged");
  await assert.rejects(f.run({ ...args, destination: "failed", contents: "bundled" }), /SHA-256/);
  assert.equal(existsSync(join(f.projectDir, "failed")), false);
  await assert.rejects(f.run({ ...args, destination: "light" }), /已存在/);
});

test("maintenance tool has one stable schema and performs no discovery during registration", () => {
  const tools: unknown[] = [];
  const pi = { registerTool(tool: unknown) { tools.push(tool); }, on() { throw new Error("No prompt injection needed"); } } as unknown as ExtensionAPI;
  resourceManagement(pi); resourceManagement(pi);
  assert.equal(tools.length, 2);
  assert.equal(JSON.stringify(tools[0]), JSON.stringify(tools[1]));
  assert.equal((tools[0] as { name: string }).name, "manage_resource");
});

test("single-file Pi plugins keep their filename identity through staging and export", async t => {
  const f = fixture(t), sourcePath = join(f.projectDir, "plain-plugin.js");
  writeFileSync(sourcePath, "export default function extension() {};");
  const installed = await f.run({ action: "install", kind: "plugin", sourcePath });
  assert.equal(installed.preview.id, "plain-plugin");
  const exported = await f.run({ action: "export", kind: "plugin", installedPath: installed.preview.targetPath, destination: "plain-draft" });
  assert.match(readFileSync(exported.sourcePath, "utf8"), /extension/);
  await f.run({ action: "install", kind: "plugin", sourcePath: exported.sourcePath, overwrite: true });
});

test("manual approval uses Agent file-write permission and cancellation leaves the package untouched", async t => {
  const f = fixture(t), runtime = getSecurityRuntime(f.projectDir);
  writeProjectRuntimeSettings(f.projectDir, { approvalMode: "manual" });
  const controller = new AbortController();
  const pending = manageAgentResource({ projectDir: f.projectDir, sessionId: "manual", signal: controller.signal },
    { action: "install", kind: "plugin", sourcePath: f.sourcePath });
  const cancelled = assert.rejects(pending, /取消/);
  const deadline = Date.now() + 3000;
  while (!runtime.approvals.list().length) {
    assert.ok(Date.now() < deadline, "No file-write approval appeared");
    await new Promise<void>(done => setImmediate(done));
  }
  assert.equal(runtime.approvals.list().length, 1);
  assert.equal(runtime.approvals.list()[0]!.request.capability, "fs.write");
  controller.abort(); await cancelled;
  assert.equal(existsSync(f.target), false); assert.deepEqual(f.events, []);
});

test("installation parents cannot redirect a project update into an external directory", async t => {
  const f = fixture(t), outside = join(f.root, "external-installations"), folder = join(f.projectDir, ".pi/extensions");
  mkdirSync(outside);
  symlinkSync(outside, folder, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(f.run({ action: "install", kind: "plugin", sourcePath: f.sourcePath }), /链接/);
  assert.equal(existsSync(join(outside, "editable")), false);
  assert.deepEqual(f.events, []);
});

test("native Pi completes four maintenance tool rounds with an unchanged system/tool prefix", async t => {
  const f = fixture(t);
  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import("@earendil-works/pi-ai");
  const { createAgentSessionServices, createAgentSessionFromServices, ModelRuntime, SessionManager, SettingsManager } = await import("@earendil-works/pi-coding-agent");
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(f.root, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "resource-management-fixture", tokensPerSecond: 1_000_000 });
  runtime.registerNativeProvider(faux.provider);
  const services = await createAgentSessionServices({ cwd: f.projectDir, agentDir,
    modelRuntime: runtime, settingsManager: SettingsManager.inMemory({ cacheWarming: "off", compaction: { enabled: false } }),
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noContextFiles: true, noThemes: true, noPromptTemplates: true,
      extensionFactories: [resourceManagement] } });
  const { session } = await createAgentSessionFromServices({ services, sessionManager: SessionManager.inMemory(f.projectDir), model: faux.getModel() });
  t.after(() => session.dispose());
  await session.bindExtensions({});
  assert.ok(session.getActiveToolNames().includes("manage_resource"));
  const prefixes: string[] = [], results: { isError?: boolean; content: unknown }[] = [];
  session.subscribe(event => { if (event.type === "message_end" && event.message.role === "toolResult") results.push(event.message); });
  async function round(args: AgentResourceOperation) {
    faux.setResponses([context => {
      prefixes.push(JSON.stringify(context.messages.filter(message => message.role === "system")));
      return fauxAssistantMessage([fauxToolCall("manage_resource", args)]);
    }, fauxAssistantMessage("completed")]);
    await session.prompt("Perform the specified extension maintenance operation.");
    assert.equal(results.at(-1)?.isError, false, JSON.stringify(results.at(-1)));
  }
  await round({ action: "preview", kind: "plugin", sourcePath: f.sourcePath });
  await round({ action: "install", kind: "plugin", sourcePath: f.sourcePath });
  const destination = join(f.projectDir, "maintenance-draft");
  await round({ action: "export", kind: "plugin", installedPath: f.target, destination });
  writeFileSync(join(destination, "runtime.mjs"), "export function read(){return {version:'updated-by-native-tool'}}");
  await round({ action: "install", kind: "plugin", sourcePath: destination, overwrite: true });
  assert.match(readFileSync(join(f.target, "runtime.mjs"), "utf8"), /updated-by-native-tool/);
  assert.equal(results.length, 4);
  assert.equal(faux.state.callCount, 8, "maintenance itself adds no model calls");
  assert.equal(new Set(prefixes).size, 1, "installed paths and operation state must not rewrite the cached prefix");
});

async function waitForUninstall(projectDir: string, operation: Promise<unknown>) {
  const queue = getSecurityRuntime(projectDir).approvals;
  const deadline = Date.now() + 3000;
  return Promise.race([operation.then(() => { throw new Error("Uninstall completed without approval"); }), (async () => {
    for (let pending; ; ) {
      pending = queue.list().find(item => item.request.capability === "resource.uninstall");
      if (pending) return pending;
      assert.ok(Date.now() < deadline, "No uninstall approval appeared");
      await new Promise<void>(resolve => setTimeout(resolve, 10));
    }
  })()]);
}

function installUninstallFixture(f: ReturnType<typeof fixture>, id = "editable") {
  const target = join(dirname(f.target), id);
  const data = join(f.projectDir, ".pi", "data", `${f.kind}.${id}`);
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, f.kind === "skill" ? "SKILL.md" : `${f.kind}.json`), f.kind === "skill"
    ? `---\nname: ${id}\ndescription: Example\n---\n` : JSON.stringify({ id, name: id }));
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "state.db"), "keep until user authorizes deletion");
  return { target, data, args: { action: "uninstall", kind: f.kind, installedPath: target } as const };
}

test("routine mode requires uninstall approval even after file-write permission; once does not survive a second uninstall", async t => {
  const f = fixture(t, "skill"), a = installUninstallFixture(f), b = installUninstallFixture(f, "other");
  writeSourcePermission(f.projectDir, { kind: "agent", id: "project-agent" }, "files-write", "allow");
  const { approvals, broker } = getSecurityRuntime(f.projectDir);
  broker.addGrant({ effect: "allow", capability: "*", scope: "project", projectId: f.projectDir, principalId: "*" });
  const first = f.run(a.args);
  const pending = await waitForUninstall(f.projectDir, first);
  assert.equal(pending.onceOnly, undefined, "the UI offers remembered scopes");
  assert.equal(pending.request.principal.sessionId, "updater");
  assert.match(pending.request.operation, /project\.keep-data$/);
  assert.ok(existsSync(a.target));
  assert.deepEqual(f.events, []);
  assert.equal(approvals.approve(pending.id, "once").effect, "allow");
  assert.equal((await first).status, "uninstalled");
  assert.equal(existsSync(a.target), false);
  assert.ok(existsSync(a.data));
  const second = f.run(b.args);
  const next = await waitForUninstall(f.projectDir, second);
  const denied = assert.rejects(second, /用户拒绝/);
  approvals.deny(next.id);
  await denied;
  assert.ok(existsSync(b.target)); assert.ok(existsSync(b.data));
});

test("project grants reuse the same uninstall mode, require a separate data grant, and can be revoked", async t => {
  const f = fixture(t, "app"), a = installUninstallFixture(f), b = installUninstallFixture(f, "other");
  const other = fixture(t, "app"), sibling = installUninstallFixture(other, "other");
  const { approvals, broker } = getSecurityRuntime(f.projectDir);
  const first = f.run(a.args);
  approvals.approve((await waitForUninstall(f.projectDir, first)).id, "project");
  await first;
  assert.ok(existsSync(a.data));
  const inOtherProject = other.run(sibling.args);
  const foreign = await waitForUninstall(other.projectDir, inOtherProject);
  const foreignDenied = assert.rejects(inOtherProject, /用户拒绝/);
  getSecurityRuntime(other.projectDir).approvals.deny(foreign.id);
  await foreignDenied;
  assert.equal((await manageAgentResource({ projectDir: f.projectDir, sessionId: "another" }, b.args) as { status: string }).status, "uninstalled");
  assert.ok(existsSync(b.data));
  installUninstallFixture(f);
  const removeData = f.run({ ...a.args, deleteData: true });
  const deletion = await waitForUninstall(f.projectDir, removeData);
  assert.match(deletion.request.operation, /project\.delete-data$/);
  assert.ok(deletion.request.summary?.includes(a.data));
  assert.ok(existsSync(a.data));
  approvals.approve(deletion.id, "project");
  assert.deepEqual((await removeData).deletedDataPaths, [a.data]);
  assert.equal(existsSync(a.data), false);
  const deleteGrant = broker.listGrants().find(grant => grant.operation === deletion.request.operation)!;
  assert.ok(broker.revokeGrant(deleteGrant.id));
  installUninstallFixture(f, "other");
  const revoked = f.run({ ...b.args, deleteData: true });
  const needsApproval = await waitForUninstall(f.projectDir, revoked);
  const rejected = assert.rejects(revoked, /用户拒绝/);
  approvals.deny(needsApproval.id);
  await rejected;
  assert.ok(existsSync(b.target)); assert.ok(existsSync(b.data));
});

test("uninstall remembers a task only in its context and rejects out-of-scope or delegated callers", async t => {
  const f = fixture(t), a = installUninstallFixture(f), b = installUninstallFixture(f, "other");
  const { approvals } = getSecurityRuntime(f.projectDir);
  await assert.rejects(withSecurityContext({ projectDir: f.projectDir, chain: [{ kind: "plugin", id: "caller" }] }, () => f.run(a.args)), /仅供项目 Agent/);
  await assert.rejects(withSecurityContext({ projectDir: f.projectDir, constraints: { readOnly: true } }, () => f.run(a.args)), /不允许修改/);
  await assert.rejects(f.run({ ...a.args, scope: "global" }), /项目外访问/);
  await assert.rejects(f.run({ ...a.args, installedPath: f.sourcePath }), /Only installed/);
  assert.equal(approvals.list().length, 0);
  const inTask = (args: AgentResourceOperation) => withSecurityContext({ projectDir: f.projectDir, taskId: "task-uninstall" }, () => f.run(args));
  const first = inTask(a.args);
  const pending = await waitForUninstall(f.projectDir, first);
  assert.equal(pending.request.principal.taskId, "task-uninstall");
  approvals.approve(pending.id, "task");
  await first;
  const outsideTask = f.run(b.args);
  const needsApproval = await waitForUninstall(f.projectDir, outsideTask);
  const denied = assert.rejects(outsideTask, /用户拒绝/);
  approvals.deny(needsApproval.id);
  await denied;
  assert.equal((await inTask(b.args)).status, "uninstalled");
});

test("uninstall keeps shared data and rejects changes to selected data during approval", async t => {
  const f = fixture(t), a = installUninstallFixture(f), b = installUninstallFixture(f, "other");
  const global = join(agentDir, "extensions", "editable");
  mkdirSync(global, { recursive: true });
  writeFileSync(join(global, "plugin.json"), '{"id":"editable"}');
  t.after(() => rmSync(global, { recursive: true, force: true }));
  const { approvals } = getSecurityRuntime(f.projectDir);
  const shared = f.run({ ...a.args, deleteData: true });
  approvals.approve((await waitForUninstall(f.projectDir, shared)).id, "once");
  assert.deepEqual((await shared).deletedDataPaths, []);
  assert.ok(existsSync(global)); assert.ok(existsSync(a.data)); assert.equal(existsSync(a.target), false);
  const pending = f.run({ ...b.args, deleteData: true });
  const approval = await waitForUninstall(f.projectDir, pending);
  const changed = assert.rejects(pending, /已变更/);
  renameSync(b.data, `${b.data}.original`);
  mkdirSync(b.data);
  writeFileSync(join(b.data, "new.db"), "new data");
  approvals.approve(approval.id, "once");
  await changed;
  assert.ok(existsSync(b.target)); assert.ok(existsSync(join(b.data, "new.db")));
});

test("session grants do not cross into another session or into global uninstall", async t => {
  const f = fixture(t), a = installUninstallFixture(f), b = installUninstallFixture(f, "other");
  const global = join(agentDir, "extensions", "global-uninstall-fixture");
  mkdirSync(global, { recursive: true });
  writeFileSync(join(global, "plugin.json"), '{"id":"global-uninstall-fixture"}');
  t.after(() => rmSync(global, { recursive: true, force: true }));
  writeProjectRuntimeSettings(f.projectDir, { executionMode: "host-unrestricted" });
  const { approvals } = getSecurityRuntime(f.projectDir);
  const first = f.run(a.args);
  approvals.approve((await waitForUninstall(f.projectDir, first)).id, "session");
  await first;
  const other = manageAgentResource({ projectDir: f.projectDir, sessionId: "another" }, b.args);
  const otherPending = await waitForUninstall(f.projectDir, other);
  const otherDenied = assert.rejects(other, /用户拒绝/);
  approvals.deny(otherPending.id);
  await otherDenied;
  assert.equal((await f.run(b.args)).status, "uninstalled");
  const globalRemoval = f.run({ ...a.args, installedPath: global, scope: "global" });
  const globalPending = await waitForUninstall(f.projectDir, globalRemoval);
  assert.match(globalPending.request.operation, /global\.keep-data$/);
  assert.ok(existsSync(global));
  approvals.approve(globalPending.id, "once");
  assert.equal((await globalRemoval).status, "uninstalled");
  assert.equal(existsSync(global), false);
});

test("authorization revoked during uninstall restores the package and data", async t => {
  const f = fixture(t), a = installUninstallFixture(f);
  const { broker, approvals } = getSecurityRuntime(f.projectDir);
  setExtensionLifecycleCoordinator({ async stop() {}, async refresh() {
    const grant = broker.listGrants().find(item => item.capability === "resource.uninstall")!;
    assert.ok(broker.revokeGrant(grant.id));
  }, async restore() {} });
  const removal = f.run({ ...a.args, deleteData: true });
  const ref = await waitForUninstall(f.projectDir, removal);
  const rejected = assert.rejects(removal, /授权已失效/);
  approvals.approve(ref.id, "project");
  await rejected;
  assert.ok(existsSync(a.target)); assert.ok(existsSync(join(a.data, "state.db")));
});

test("off mode leaves an unapproved uninstall untouched", async t => {
  const f = fixture(t), a = installUninstallFixture(f);
  writeProjectRuntimeSettings(f.projectDir, { approvalMode: "off" });
  await assert.rejects(f.run(a.args), /没有匹配的已保存授权/);
  assert.ok(existsSync(a.target)); assert.ok(existsSync(a.data));
  assert.equal(getSecurityRuntime(f.projectDir).approvals.list().length, 0);
});
