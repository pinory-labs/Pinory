import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { JsonObject } from "@earendil-works/pi-ai";

const root = mkdtempSync(join(tmpdir(), "pinory-process-tool-"));
process.env.PINORY_HOME = join(root, "home");
const { ProcessManager } = await import("./process-manager.ts");
type Registration = import("./processes/types.ts").ProcessRegistration;
type Usage = import("./processes/types.ts").ProcessUsage;
let nextInspect: (() => Promise<Usage>) | undefined;
const manager = new ProcessManager({ bind: (_target, stop) => ({ namespace: "runtime", inspect: nextInspect, stop }) });
const { manageProcesses } = await import("./process-management.ts");
const { withSecurityContext } = await import("./security/context.ts");
const { writeProjectRuntimeSettings } = await import("./project-settings.ts");
const { clearSecurityRuntime, getSecurityRuntime } = await import("./security/runtime.ts");
const { writeSourcePermission } = await import("./security/source-permissions.ts");
const { flushSecurityAuditLogs } = await import("./security/audit.ts");
const { default: processManagement } = await import("./pi-extensions/process-management/index.ts");
const { closeControlPlane } = await import("./control-plane/index.ts");
after(async () => { clearSecurityRuntime(); await flushSecurityAuditLogs(); closeControlPlane(); rmSync(root, { recursive: true, force: true }); });

function fixture(t: test.TestContext) {
  const projectDir = join(root, t.name.replace(/[^a-zA-Z0-9]/g, "-"));
  writeProjectRuntimeSettings(projectDir, { executionMode: "project-isolated", approvalMode: "smart" });
  const handles: Array<import("./processes/types.ts").ProcessControl> = [];
  const register = (patch: Partial<Registration> & { inspect?: () => Promise<Usage> } = {}) => {
    const { inspect, ...options } = patch;
    nextInspect = inspect;
    const value = manager.register({ projectDir, kind: "command", label: "test", backend: "test", target: { kind: "runtime" },
      activity: () => ({ busy: false }), stop: async () => {}, ...options });
    nextInspect = undefined;
    handles.push(value); return value;
  };
  const run = (args: Parameters<typeof manageProcesses>[1], signal?: AbortSignal) => manageProcesses({ projectDir, sessionId: "test", signal }, args, manager);
  t.after(() => { for (const handle of handles) handle.unregister(); clearSecurityRuntime(projectDir); });
  return { projectDir, register, run };
}

test("inventory is bounded, project-owned and never starts or samples anything", async t => {
  const f = fixture(t); let samples = 0, stops = 0;
  const a = f.register({ inspect: async () => { samples++; return { state: "running", scope: "process" }; }, stop: async () => { stops++; } });
  const b = f.register({ extension: { kind: "app", id: "example" } });
  f.register({ projectDir: join(root, "other-project") });
  const first = await f.run({ action: "list", limit: 1 });
  assert.equal("total" in first && first.total, 2);
  assert.equal("processes" in first && first.processes[0]!.id, a.id);
  assert.equal("nextCursor" in first && first.nextCursor, a.id);
  assert.equal(manager.list(f.projectDir, { cursor: a.id }).processes[0]!.id, b.id);
  assert.equal(manager.list(f.projectDir, { extensionId: "example" }).total, 1);
  assert.equal(samples, 0); assert.equal(stops, 0);
  const detail = await f.run({ action: "inspect", id: a.id });
  assert.equal("usage" in detail && detail.usage?.state, "running"); assert.equal(samples, 1);
  assert.throws(() => manager.list(f.projectDir, { limit: 201 }), /limit/);
  assert.throws(() => manager.list(f.projectDir, { cursor: "stale" }), /游标/);
});

test("opaque handles cannot address host PIDs, another project or a replacement", async t => {
  const f = fixture(t), first = f.register();
  await assert.rejects(f.run({ action: "stop", id: "1234" }), /PID/);
  await assert.rejects(manager.stop(join(root, "outsider"), first.id), /当前项目/);
  first.unregister(); const replacement = f.register();
  assert.notEqual(first.id, replacement.id);
  await assert.rejects(f.run({ action: "stop", id: first.id }), /已失效/);
  assert.equal(manager.list(f.projectDir).total, 1);
});

test("busy work is preserved until explicitly cancelled; repeated stops coalesce", async t => {
  const f = fixture(t); let stops = 0, complete!: () => void;
  const pending = new Promise<void>(done => { complete = done; });
  const handle = f.register({ activity: () => ({ busy: true, requests: 1 }), stop: async () => { stops++; await pending; } });
  const busy = await f.run({ action: "stop", id: handle.id });
  assert.equal("status" in busy && busy.status, "busy"); assert.equal(stops, 0);
  const a = manager.stop(f.projectDir, handle.id, true), b = manager.stop(f.projectDir, handle.id, true);
  assert.equal(stops, 1); assert.equal(manager.list(f.projectDir).processes[0]!.state, "stopping");
  complete(); await Promise.all([a, b]); assert.equal(manager.list(f.projectDir).total, 0);
});

test("owner failures remain visible and retryable without a false stopped result", async t => {
  const f = fixture(t); let failed = true;
  const handle = f.register({ stop: async () => { if (failed) throw new Error("still alive"); } });
  await assert.rejects(f.run({ action: "stop", id: handle.id }), /still alive/);
  assert.equal(manager.list(f.projectDir).processes[0]!.state, "stop_failed");
  failed = false; const result = await f.run({ action: "stop", id: handle.id });
  assert.equal("status" in result && result.status, "stopped");
});

test("explicit cancellation can stop an unresponsive owner without waiting for its status probe", async t => {
  const f = fixture(t); let probes = 0, stopped = false;
  const handle = f.register({ checkActivity: async () => { probes++; throw new Error("probe hung"); }, stop: async () => { stopped = true; } });
  await f.run({ action: "stop", id: handle.id, cancelActive: true });
  assert.equal(stopped, true); assert.equal(probes, 0);
});

test("asynchronous background activity is checked before an ordinary stop", async t => {
  const f = fixture(t); let stops = 0;
  const handle = f.register({ checkActivity: async () => ({ busy: true, backgroundContexts: 1 }), stop: async () => { stops++; } });
  const value = await f.run({ action: "stop", id: handle.id });
  assert.equal("status" in value && value.status, "busy"); assert.equal(stops, 0);
});

test("read-only task ceilings and source permissions govern process signals", async t => {
  const f = fixture(t), handle = f.register();
  await withSecurityContext({ projectDir: f.projectDir, constraints: { readOnly: true } }, async () => {
    await f.run({ action: "list" });
    await assert.rejects(f.run({ action: "stop", id: handle.id }), /只允许读取/);
  });
  writeSourcePermission(f.projectDir, { kind: "agent", id: "project-agent" }, "execution", "deny");
  await assert.rejects(f.run({ action: "stop", id: handle.id }), /阻止/);
  assert.equal(manager.list(f.projectDir).total, 1);
});

test("delegated extensions and nested Skill provenance cannot acquire project administration", async t => {
  const f = fixture(t), handle = f.register();
  for (const chain of [[{ kind: "app" as const, id: "evil" }], [{ kind: "plugin" as const, id: "evil" }, { kind: "skill" as const, id: "innocent" }], [{ kind: "channel-worker" as const, id: "evil" }]]) {
    await withSecurityContext({ projectDir: f.projectDir, chain }, async () => {
      await assert.rejects(f.run({ action: "list" }), /仅供项目 Agent/);
      await assert.rejects(f.run({ action: "stop", id: handle.id, cancelActive: true }), /仅供项目 Agent/);
    });
  }
  await withSecurityContext({ projectDir: join(root, "outsider") }, () => assert.rejects(f.run({ action: "list" }), /不能跨越/));
});

test("manual approval applies to stopping, while normal inspection adds no approval", async t => {
  const f = fixture(t), handle = f.register();
  writeProjectRuntimeSettings(f.projectDir, { approvalMode: "manual" });
  await f.run({ action: "list" }); assert.equal(getSecurityRuntime(f.projectDir).approvals.list().length, 0);
  const stale = f.register(); stale.unregister();
  await assert.rejects(f.run({ action: "stop", id: stale.id }), /已失效/);
  assert.equal(getSecurityRuntime(f.projectDir).approvals.list().length, 0, "stale handles must fail before waiting for a human");
  const abort = new AbortController();
  const waiting = f.run({ action: "stop", id: handle.id }, abort.signal);
  // The approval is synchronously registered before request awaits a response.
  await new Promise<void>(done => setImmediate(done));
  const approvals = getSecurityRuntime(f.projectDir).approvals.list();
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]!.request.capability, "process.signal");
  abort.abort(new Error("cancelled approval")); await assert.rejects(waiting);
  assert.equal(manager.list(f.projectDir).total, 1);
});

test("inspection does not return a replacement runtime after the original exits", async t => {
  const f = fixture(t); let complete!: () => void;
  const gate = new Promise<void>(done => { complete = done; });
  const handle = f.register({ inspect: async () => { await gate; return { state: "exited", scope: "process" }; } });
  const sampling = manager.inspect(f.projectDir, handle.id); handle.unregister(); f.register(); complete();
  await assert.rejects(sampling, /已失效/);
});

test("tool registration remains one concise schema with no caller authority fields", () => {
  const tools: Array<any> = [];
  processManagement({ registerTool: (tool: unknown) => tools.push(tool) } as unknown as ExtensionAPI);
  assert.equal(tools.length, 1); assert.equal(tools[0].name, "manage_process");
  for (const forbidden of ["pid", "projectDir", "backend", "command", "signal"]) assert.equal(forbidden in tools[0].parameters.properties, false);
});

test("inventory visits only returned resources in the requested project", async t => {
  const f = fixture(t); let reads = 0;
  f.register({ activity: () => { reads++; return { busy: false }; } });
  for (let index = 0; index < 1000; index++) f.register({ projectDir: join(root, `unrelated-${index}`),
    activity: () => { throw new Error("queried another project"); } });
  assert.equal(manager.list(f.projectDir).total, 1); assert.equal(reads, 1);
});

test("native Pi can query and stop resources without rewriting its cached system/tool prefix", async t => {
  const f = fixture(t), handle = f.register({ inspect: async () => ({ state: "running", scope: "process", rssBytes: 1024 }) });
  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import("@earendil-works/pi-ai");
  const { createAgentSessionServices, createAgentSessionFromServices, ModelRuntime, SessionManager, SettingsManager } = await import("@earendil-works/pi-coding-agent");
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(root, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "process-management-fixture", tokensPerSecond: 1_000_000 });
  runtime.registerNativeProvider(faux.provider);
  const services = await createAgentSessionServices({ cwd: f.projectDir, agentDir: join(root, "agent"), modelRuntime: runtime,
    settingsManager: SettingsManager.inMemory({ cacheWarming: "off", compaction: { enabled: false } }),
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noContextFiles: true, noThemes: true, noPromptTemplates: true,
      extensionFactories: [pi => processManagement(pi, manager)] } });
  const { session } = await createAgentSessionFromServices({ services, sessionManager: SessionManager.inMemory(f.projectDir), model: faux.getModel() });
  t.after(() => session.dispose()); await session.bindExtensions({});
  assert.ok(session.getActiveToolNames().includes("manage_process"));
  const prefixes: string[] = [], results: Array<{ isError?: boolean; content: unknown }> = [];
  session.subscribe(event => { if (event.type === "message_end" && event.message.role === "toolResult") results.push(event.message); });
  const operations: JsonObject[] = [{ action: "list" }, { action: "inspect", id: handle.id }, { action: "stop", id: handle.id }, { action: "list" }];
  for (const args of operations) {
    faux.setResponses([context => {
      prefixes.push(JSON.stringify(context.messages.filter(message => message.role === "system")));
      return fauxAssistantMessage([fauxToolCall("manage_process", args)]);
    }, fauxAssistantMessage("completed")]);
    await session.prompt("Perform the specified process operation.");
    assert.equal(results.at(-1)?.isError, false, JSON.stringify(results.at(-1)));
  }
  assert.equal(faux.state.callCount, 8, "management adds no model requests");
  assert.equal(new Set(prefixes).size, 1, "process IDs and live state remain in results, outside the cached prefix");
});
