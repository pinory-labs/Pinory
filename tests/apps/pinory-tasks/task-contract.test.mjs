import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const sandbox = mkdtempSync(join(tmpdir(), "pinory-task-contract-"));
process.env.PINORY_HOME = join(sandbox, "home");
process.env.PINORY_RUNTIME_HOME = join(sandbox, "runtime");
process.env.PINORY_CACHE_DIR = join(sandbox, "cache");
const { writeProjectRuntimeSettings } = await import("../../../app/core/project-settings.ts");
const { createExtensionHostApi } = await import("../../../app/core/extension-host-api.ts");
const { discoverApps } = await import("../../../app/core/apps/registry.ts");
const { extensionDataPath } = await import("../../../resources/extension-runtime/extension-data.ts");
const { withSecurityContext } = await import("../../../app/core/security/context.ts");
const ui = await import("../../../resources/apps/pinory-tasks/runtime/lib/task-config.ts");
const runtime = await import("../../../resources/apps/pinory-tasks/runtime/index.ts");
const { runLoop } = await import("../../../resources/apps/pinory-tasks/runtime/lib/loop.ts");
const manifest = JSON.parse(readFileSync(new URL("../../../resources/apps/pinory-tasks/app.json", import.meta.url), "utf8"));
const agentDir = join(process.env.PINORY_HOME, ".pi");
const writeJson = (file, value) => {
  if(file.endsWith("settings.json") && file.includes(".pi")){value.apps??={};value.apps.entries??={};value.apps.entries["pinory-tasks"]??={};value.apps.entries["pinory-tasks"].enabled??=true;value.apps.entries["pinory-tasks"].backgroundEnabled=false;}
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
};
const project = name => {
  const cwd = join(sandbox, name); mkdirSync(cwd); writeJson(join(cwd,".pi/settings.json"),{});
  // These tests exercise task scheduling, approvals and fixture model traffic.
  // Real project isolation is covered independently by runtime-reuse tests.
  writeProjectRuntimeSettings(cwd, { executionMode: "host-unrestricted" });
  return cwd;
};
const taskData = cwd => extensionDataPath(cwd, "pinory-tasks", "app");
const nativeRegistry=globalThis.__pinoryExtensionHostApi;
const wakes=new Map();
const failedSchedules=new Set();
globalThis.__pinoryExtensionHostApi={get(options){const api=nativeRegistry.get(options);return {...api,background:{...api.background,schedule:async plan=>{if(failedSchedules.has(options.cwd))throw Error('registry unavailable');wakes.set(options.cwd,plan)},cancel:async()=>{if(failedSchedules.has(options.cwd))throw Error('registry unavailable');wakes.delete(options.cwd)}}};}};
const work=new Map();
async function startWork(cwd,signal){if(work.has(cwd))return;const controller=new AbortController();const pinory=globalThis.__pinoryExtensionHostApi.get({cwd,extensionId:'pinory-tasks',extensionKind:'app'});const entry={controller};work.set(cwd,entry);entry.done=withSecurityContext({projectDir:cwd,background:true,taskId:'contract-scheduled'},()=>runtime.runScheduledPiTasks({body:{},context:{projectDir:cwd,pinory},signal:signal?AbortSignal.any([controller.signal,signal]):controller.signal}));entry.done.catch(()=>{});}
async function stopWork(cwd){const entry=work.get(cwd);if(!entry)return;entry.controller.abort();try{await entry.done;}finally{work.delete(cwd);}}
after(async () => {await (await import("../../../app/core/extension-background.ts")).stopExtensionBackground();await (await import("../../../app/core/extension-module-host.ts")).disposeExtensionModules();rmSync(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });});

function install(owner) {
  const dir = join(owner, ".pi", "apps", "pinory-tasks");
  mkdirSync(dir, { recursive: true });
  writeJson(join(dir, "app.json"), { ...manifest, runtimeEntries: [], projectServices: {}, serverApis: {},
    mcp: {servers:{main:{transport:"streamable-http",protocolVersion:"2026-07-28",url:"http://localhost/mcp"}}},
    apps: manifest.apps.map(view => ({ ...view, entry: "ui.html" })) });
  writeFileSync(join(dir, "ui.html"), "<!doctype html><html></html>");
}

async function waitFor(predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Task contract test timed out");
    await delay(10);
  }
}

async function waitForRun(cwd, predicate, timeoutMs = 15000) {
  // Observe the asynchronous output without repeatedly scanning the full extension catalog.
  // Each caller still checks the resulting UI configuration after the record is persisted.
  const file = join(taskData(cwd), "runs.jsonl");
  await waitFor(() => existsSync(file) && readFileSync(file, "utf8").trim().split("\n")
    .filter(Boolean).map(line => JSON.parse(line)).some(predicate), timeoutMs);
}

const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
const { handleMcp } = await import("../../../resources/apps/pinory-tasks/runtime/mcp.ts");
const clients = new Map();
after(async () => { for (const client of clients.values()) await client.close(); });
async function mcp(cwd, name, args) {
  let client=clients.get(cwd);
  if (!client) {
    const context={projectDir:cwd,extensionId:"pinory-tasks",extensionKind:"app",pinory:createExtensionHostApi({cwd,extensionId:"pinory-tasks",extensionKind:"app"})};
    client=new Client({name:"task-contract",version:"1"},{versionNegotiation:{mode:{pin:"2026-07-28"}}});
    await client.connect(new StreamableHTTPClientTransport(new URL("http://task.app/mcp"),{fetch:(input,init)=>handleMcp(new Request(input,init),context)})); clients.set(cwd,client);
  }
  const result=await client.callTool({name,arguments:args});
  if(result.isError)throw Error(result.content.filter(item=>item.type==="text").map(item=>item.text).join("\n"));
  return result.structuredContent;
}
const pi = (cwd, params) => {
  const {id,action,...patch}=params;
  if(action==="update" && id==="heartbeat")return mcp(cwd,"tasks.manage",{action:"write-settings",[id]:patch});
  if(action==="update")return mcp(cwd,"tasks.manage",{action:"update-task",taskId:id,...patch});
  if(action==="delete")return mcp(cwd,"tasks.manage",{action:"delete-task",taskId:id});
  return mcp(cwd,"tasks.read",{});
};

test("a committed task write reports a persistent scheduling warning and repairs without a second business write", async () => {
  const cwd = project("registration-warning");
  const {handleTaskServerApi} = await import("../../../resources/apps/pinory-tasks/runtime/lib/server-api.ts");
  const context = {projectDir:cwd,pinory:globalThis.__pinoryExtensionHostApi.get({cwd,extensionId:'pinory-tasks',extensionKind:'app'})};
  const call = body => handleTaskServerApi({body,context});
  failedSchedules.add(cwd);
  try {
    const result = await call({action:'create-todo',text:'Saved once'});
    assert.match(result.backgroundWarning,/数据已保存/);
    assert.equal(result.tasks.filter(row=>row.title==='Saved once').length,1);
    assert.match((await call({action:'read-config'})).backgroundWarning,/数据已保存/);
    failedSchedules.delete(cwd); await runtime.synchronizePiTasksSchedule(cwd);
    const repaired = await call({action:'read-config'});
    assert.equal(repaired.backgroundWarning,undefined);
    assert.equal(repaired.tasks.filter(row=>row.title==='Saved once').length,1);
    assert.equal(existsSync(join(taskData(cwd),'background-status.json')),false);
  } finally {failedSchedules.delete(cwd);}
});

test("task configuration and enablement match Core and SDK at every installation scope", t => {
  t.after(() => {
    writeJson(join(agentDir, "settings.json"), {});
    rmSync(join(agentDir, "apps", "pinory-tasks"), { recursive: true, force: true });
  });
  writeJson(join(agentDir, "settings.json"), { apps: { entries: { "pinory-tasks": { enabled: true,
    config: { maxDuePerTick: 9, dryRun: true } } } } });
  const system = project("system-config");
  const verify = (cwd, scope, expected) => {
    const app = discoverApps(cwd).find(item => item.packageId === "pinory-tasks");
    const sdk = createExtensionHostApi({ cwd, extensionId: "pinory-tasks", extensionKind: "app" })
      .extensions.readConfigState(cwd, "pinory-tasks", undefined, "app");
    const config = ui.readPiTasksConfig(cwd);
    assert.equal(app.installationScope, scope);
    assert.equal(config.enabled, app.enabled);
    assert.equal(config.enabled, expected.enabled);
    for (const key of ["maxDuePerTick", "dryRun"]) {
      assert.equal(config[key], expected[key]);
      assert.equal(config[key], app.config.effective[key]);
      assert.equal(config[key], sdk.effective[key]);
    }
  };
  verify(system, "system", { enabled: true, maxDuePerTick: 9, dryRun: true });
  install(process.env.PINORY_HOME);
  verify(project("global-config"), "global", { enabled: true, maxDuePerTick: 9, dryRun: true });
  writeJson(join(agentDir, "settings.json"), { apps: { entries: { "pinory-tasks": { enabled: false,
    config: { maxDuePerTick: 9, dryRun: true } } } } });
  const local = project("project-config"); install(local);
  writeJson(join(local,".pi/settings.json"),{apps:{entries:{"pinory-tasks":{enabled:true}}}});
  verify(local, "project", { enabled: true, maxDuePerTick: 9, dryRun: true });
  writeJson(join(local, ".pi/settings.json"), { apps: { entries: { "pinory-tasks": { enabled: true, config: { maxDuePerTick: 12 } } } } });
  ui.writePiTasksSettings(local, { heartbeat: { enabled: true } });
  verify(local, "project", { enabled: true, maxDuePerTick: 12, dryRun: true });
  writeJson(join(local, ".pi/settings.json"), { apps: { entries: { "pinory-tasks": { enabled: false } } } });
  assert.equal(discoverApps(local).find(app => app.packageId === "pinory-tasks").enabled, false);
  assert.throws(() => ui.readPiTasksConfig(local), /Extension unavailable/);
  writeJson(join(agentDir, "settings.json"), {});
});

test("UI and MCP mutations preserve task kind, dates, scheduling and completion semantics", async () => {
  const cwd = project("mutations");
  const todo = ui.createPiTodo(cwd, "Original todo").tasks.find(task => task.kind === "todo");
  await pi(cwd, { action: "update", id: todo.id, title: "Renamed through MCP" });
  let current = ui.readPiTasksConfig(cwd).tasks.find(task => task.id === todo.id);
  assert.equal(current.title, "Renamed through MCP");
  assert.equal(current.kind, "todo");
  assert.equal(current.createdAt, todo.createdAt);
  assert.equal(current.scheduleKind, "none");
  await pi(cwd, { action: "update", id: todo.id, completed: true });
  current = ui.readPiTasksConfig(cwd).tasks.find(task => task.id === todo.id);
  assert.ok(current.completedAt);
  assert.equal(current.enabled, false);
  current = ui.updatePiTask(cwd, todo.id, { completed: false }).tasks.find(task => task.id === todo.id);
  assert.equal(current.completedAt, "");
  assert.equal(current.enabled, false);
  const reminder = ui.createPiTask(cwd, { mode: "reminder", title: "Reminder", scheduleKind: "once",
    onceAt: "2030-01-01T00:00:00Z" }).tasks.find(task => task.kind === "reminder");
  const stateFile = join(taskData(cwd), "state.json");
  writeJson(stateFile, { tasks: { [reminder.id]: { nextRunAt: "2030-01-01T00:00:00Z", failureCount: 2 } } });
  await pi(cwd, { action: "update", id: reminder.id, title: "Renamed reminder" });
  current = ui.readPiTasksConfig(cwd).tasks.find(task => task.id === reminder.id);
  assert.equal(current.kind, "reminder");
  assert.equal(current.onceAt, reminder.onceAt);
  assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).tasks[reminder.id].nextRunAt, "2030-01-01T00:00:00Z");
  await pi(cwd, { action: "update", id: reminder.id, completed: true });
  current = ui.updatePiTask(cwd, reminder.id, { completed: false }).tasks.find(task => task.id === reminder.id);
  assert.equal(current.enabled, true);
  assert.equal(current.kind, "reminder");
  const created = await mcp(cwd, "tasks.manage", {action:"create-task",draft:{title:"Agent",mode:"agent",prompt:"Do work",scheduleKind:"interval",everyMs:60000}});
  assert.ok(created.tasks.some(task => task.title === "Agent" && task.kind === "agent"));
});

test("builtin task settings belong to App data and UI/MCP never write host configuration", async () => {
  const cwd = project("builtin-config");
  const hostPath = join(cwd, ".pi/settings.json");
  writeJson(hostPath, { apps: { entries: { "pinory-tasks": { config: { tickIntervalMs: 15000, dryRun: true } } } }, unrelated: "preserved" });
  const original = readFileSync(hostPath, "utf8");
  await pi(cwd, { action: "update", id: "heartbeat", conditions: { onlyWhenIdle: true, daysOfWeek: [1, 2], requireFiles: ["README.md"] } });
  const config = createExtensionHostApi({ cwd, extensionId: "pinory-tasks", extensionKind: "app" })
    .extensions.readConfigState(cwd, "pinory-tasks", undefined, "app").effective;
  assert.equal(config.heartbeat, undefined);
  assert.equal(config.dream, undefined);
  const appSettings = join(taskData(cwd), "settings.json");
  assert.deepEqual(JSON.parse(readFileSync(appSettings, "utf8")).heartbeat.conditions,
    { onlyWhenIdle: true, daysOfWeek: [1, 2], requireFiles: ["README.md"] });
  const stateFile = join(taskData(cwd), "state.json");
  writeJson(stateFile, { tasks: { heartbeat: { nextRunAt: "2030-01-01T00:00:00Z" } } });
  ui.writePiTasksSettings(cwd, { heartbeat: { prompt: "Custom prompt" } });
  assert.equal(ui.readPiTasksConfig(cwd).tasks.find(task => task.id === "heartbeat").prompt, "Custom prompt");
  await pi(cwd, { action: "update", id: "heartbeat", resetPrompt: true });
  assert.notEqual(ui.readPiTasksConfig(cwd).tasks.find(task => task.id === "heartbeat").prompt, "Custom prompt");
  assert.equal(JSON.parse(readFileSync(appSettings, "utf8")).heartbeat.prompt,
    ui.readPiTasksConfig(cwd).tasks.find(task => task.id === "heartbeat").prompt);
  assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).tasks.heartbeat.nextRunAt, "2030-01-01T00:00:00Z");
  await pi(cwd, { action: "update", id: "heartbeat", intervalMs: 12000 });
  assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).tasks.heartbeat.nextRunAt, undefined);
  assert.equal(readFileSync(hostPath, "utf8"), original);
  const saved = readFileSync(appSettings, "utf8");
  await assert.rejects(mcp(cwd, "tasks.manage", { action: "write-settings", tickIntervalMs: 5000,
    heartbeat: { prompt: "Must not save" } }));
  assert.equal(readFileSync(appSettings, "utf8"), saved);
  assert.equal(readFileSync(hostPath, "utf8"), original);
});

test("MCP deletion cleans the same task-owned state and loop data as UI deletion", async () => {
  const cwd = project("delete");
  const todo = ui.createPiTodo(cwd, "Delete me").tasks.find(task => task.kind === "todo");
  const data = taskData(cwd);
  writeJson(join(data, "state.json"), { tasks: { [todo.id]: { failureCount: 1 }, other: { failureCount: 2 } } });
  writeFileSync(join(data, "runs.jsonl"), JSON.stringify({ taskId: todo.id, runId: "owned-run" }) + "\n" + JSON.stringify({ taskId: "other", runId: "other-run" }) + "\n");
  for (const runId of ["owned-run", "other-run"]) {
    writeJson(join(data, "loop-control", runId + ".json"), {});
    writeJson(join(data, "loop-events", runId + ".jsonl"), {});
  }
  await pi(cwd, { action: "delete", id: todo.id });
  assert.equal(ui.readPiTasksConfig(cwd).tasks.some(task => task.id === todo.id), false);
  assert.deepEqual(JSON.parse(readFileSync(join(data, "state.json"), "utf8")).tasks, { other: { failureCount: 2 } });
  assert.equal(existsSync(join(data, "loop-control/owned-run.json")), false);
  assert.equal(existsSync(join(data, "loop-events/owned-run.jsonl")), false);
  assert.ok(existsSync(join(data, "loop-control/other-run.json")));
  assert.equal(readFileSync(join(data, "runs.jsonl"), "utf8").includes(todo.id), false);
});

test("invalid task stores are reported and remain intact instead of being overwritten", () => {
  const cwd = project("invalid-data");
  const file = join(taskData(cwd), "custom-tasks.json");
  for (const content of ['{"tasks": [', '{"tasks":[{"id":"broken","kind":"agent","prompt":""}]}']) {
    mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content);
    assert.throws(() => ui.createPiTodo(cwd, "New task"));
    assert.equal(readFileSync(file, "utf8"), content);
  }
});

test("stop cancels and waits for the active tick despite timer reentry, without late writes or task deletion", async t => {
  const cwd = project("stop");
  writeJson(join(cwd, ".pi/settings.json"), { apps: { entries: { "pinory-tasks": { config: { tickIntervalMs: 5000 } } } } });
  const data = taskData(cwd);
  writeJson(join(data, "custom-tasks.json"), { tasks: [{ id: "active", kind: "agent", title: "Active", prompt: "Stub",
    enabled: true, schedule: { kind: "once", at: "2020-01-01T00:00:00Z" }, deleteAfterRun: true }] });
  writeJson(join(data, "state.json"), { tasks: { active: { nextRunAt: "2020-01-01T00:00:00Z", failureCount: 2 } } });
  const ticks = [];
  t.mock.method(globalThis, "setInterval", callback => { ticks.push(callback); return {}; });
  t.mock.method(globalThis, "clearInterval", () => {});
  const registry = globalThis.__pinoryExtensionHostApi;
  let agentRequest, cancelWork, stopping, stopped = false, calls = 0;
  globalThis.__pinoryExtensionHostApi = { get(options) {
    const api = registry.get(options);
    return { ...api, security: { ...api.security, enforceExecution: async () => {} }, agent: { ...api.agent,
      start: async request => { agentRequest = request; calls++; return { id: "work", sessionId: request.sessionId, status: "running" }; },
      cancel: async () => new Promise(resolve => { cancelWork = () => { const work = { id: "work", sessionId: agentRequest.sessionId, status: "cancelled" }; agentRequest.onUpdate?.(work); resolve(work); }; })
    } };
  } };
  try {
    await Promise.all([startWork(cwd), startWork(cwd)]);
    await waitFor(() => agentRequest);
    for (const tick of ticks) { tick(); tick(); }
    stopping = stopWork(cwd).then(() => { stopped = true; });
    await waitFor(() => cancelWork);
    assert.equal(stopped, false);
    assert.equal(calls, 1);
    cancelWork(); await stopping;
    const stateFile = join(data, "state.json"), runsFile = join(data, "runs.jsonl");
    const state = readFileSync(stateFile, "utf8"), runs = readFileSync(runsFile, "utf8");
    assert.equal(JSON.parse(state).tasks.active.lastStatus, "skipped");
    assert.equal(JSON.parse(state).tasks.active.failureCount, 2);
    assert.equal(runs.includes('"status":"success"'), false);
    assert.ok(ui.readPiTasksConfig(cwd).tasks.some(task => task.id === "active"));
    for (const tick of ticks) tick();
    await delay(30);
    assert.equal(readFileSync(stateFile, "utf8"), state);
    assert.equal(readFileSync(runsFile, "utf8"), runs);
    await stopWork(cwd);
  } finally {
    cancelWork?.(); await stopping;
    await stopWork(cwd);
    globalThis.__pinoryExtensionHostApi = registry;
  }
});

test("registration creates a wake without owning a timer or executing work",async t=>{
 const cwd=project('registration');let timers=0;t.mock.method(globalThis,'setInterval',()=>{timers++;throw Error('App must not poll');});
 const context={projectDir:cwd,pinory:globalThis.__pinoryExtensionHostApi.get({cwd,extensionId:'pinory-tasks',extensionKind:'app'})};
 await runtime.startPiTasksProject({body:{},context});assert.equal(timers,0);assert.equal(work.has(cwd),false);
});

test("paused loops respond to service cancellation without executing another step", async () => {
  const controller = new AbortController(); let paused, steps = 0;
  const pending = runLoop({ runId: "paused", initialPrompt: "Stub", maxSteps: 3, maxMinutes: 1, signal: controller.signal,
    runStep: async () => { steps++; throw new Error("Paused loop executed a step"); },
    readControl: async () => "pause", writeEvent: async event => { if (event.status === "paused") paused = true; } });
  await waitFor(() => paused);
  controller.abort();
  const result = await pending;
  assert.equal(result.outcome, "cancelled");
  assert.equal(steps, 0);
});

test("current-session tasks bind through MCP, survive session switches and execute on the real Agent without UI", { timeout: 120000 }, async t => {
  const cwd = project("session-task");
  const { randomUUID } = await import("node:crypto");
  const { withSecurityContext } = await import("../../../app/core/security/context.ts");
  const { getSecurityRuntime, clearSecurityRuntime } = await import("../../../app/core/security/runtime.ts");
  const { startRpcSession, getRpcSession, destroyAllRpcSessions } = await import("../../../app/core/rpc-manager.ts");
  const { resolveSessionPath } = await import("../../../app/core/session-reader.ts");
  const { createAgentProvider } = await import("../../fixtures/agent-provider.ts");
  const provider = await createAgentProvider(process.env.PINORY_HOME);
  getSecurityRuntime(cwd).broker.addGrant({ effect: "allow", scope: "project", projectId: cwd, principalId: "*", capability: "net.connect", resourceKind: "network", resourcePattern: "*" });
  getSecurityRuntime(cwd).broker.addGrant({ effect: "allow", scope: "project", projectId: cwd, principalId: "*", capability: "task.run", resourceKind: "task", resourcePattern: "*" });
  t.after(async () => { await stopWork(cwd); await destroyAllRpcSessions(); clearSecurityRuntime(); await provider.close(); writeJson(join(agentDir, "settings.json"), {}); });
  const original = randomUUID(), other = randomUUID();
  const { session } = await startRpcSession(original, "", cwd, [], { newSessionId: original });
  await session.inner.prompt("Persist the original conversation", { expandPromptTemplates: false });
  assert.ok(await resolveSessionPath(original, cwd));
  const draft = { title: "Scheduled reply", mode: "agent", prompt: "Reply 123 in the original conversation", scheduleKind: "once", onceAt: "2020-01-01T00:00:00Z", delivery: "current-session" };
  await assert.rejects(mcp(cwd, "tasks.manage", { action: "create-task", draft }), /没有可用的目标会话/);
  const created = await withSecurityContext({ projectDir: cwd, sessionId: original }, () => mcp(cwd, "tasks.manage", { action: "create-task", draft }));
  const task = created.tasks.find(item => item.title === draft.title);
  assert.deepEqual(task.sessionTarget, { sessionId: original, createSession: false });
  await withSecurityContext({ projectDir: cwd, sessionId: other }, () => mcp(cwd, "tasks.manage", { action: "update-task", taskId: task.id, draft: { ...draft, title: "Edited after switching" }, sessionTarget: { sessionId: other, createSession: false } }));
  await destroyAllRpcSessions();
  assert.equal(getRpcSession(original), undefined);
  await startWork(cwd, t.signal);
  await work.get(cwd).done;
  await stopWork(cwd);
  let run = ui.readPiTasksConfig(cwd).runs[0];
  assert.equal(run.status, "success", JSON.stringify(run));
  assert.equal(run.trigger, "auto"); assert.equal(run.delivery, "current-session"); assert.equal(run.sessionId, original);
  assert.match(run.message, /fixture-reply/);
  assert.ok(getRpcSession(original)); assert.equal(getRpcSession(other), undefined);
  assert.match(JSON.stringify(provider.requests.at(-1)), /Reply 123 in the original conversation/);
  run = await runtime.runPiTask({ cwd, taskId: task.id, signal: t.signal });
  assert.equal(run.status, "success"); assert.equal(run.trigger, "manual"); assert.equal(run.sessionId, original);
  const blank = randomUUID();
  const blankConfig = await mcp(cwd, "tasks.manage", { action: "create-task", draft: { ...draft, title: "Blank target" }, sessionTarget: { sessionId: blank, createSession: true } });
  const blankTask = blankConfig.tasks.find(item => item.title === "Blank target");
  const blankRun = await runtime.runPiTask({ cwd, taskId: blankTask.id, signal: t.signal });
  assert.equal(blankRun.status, "success"); assert.ok(await resolveSessionPath(blank, cwd));
  assert.deepEqual(ui.readPiTasksConfig(cwd).tasks.find(item => item.id === blankTask.id).sessionTarget, { sessionId: blank, createSession: false });
  const missing = await mcp(cwd, "tasks.manage", { action: "create-task", draft: { ...draft, title: "Missing target" }, sessionTarget: { sessionId: randomUUID(), createSession: false } });
  const missingRun = await runtime.runPiTask({ cwd, taskId: missing.tasks.find(item => item.title === "Missing target").id, signal: t.signal });
  assert.equal(missingRun.status, "error"); assert.match(missingRun.message, /目标会话不存在/);
});

test("real Pi MCP entry binds each invocation even when two chats share the App connection", { timeout: 30000 }, async t => {
  const cwd = project("bridge-session");
  writeProjectRuntimeSettings(cwd, { executionMode: "host-unrestricted" });
  const { SettingsManager } = await import("@earendil-works/pi-coding-agent");
  const { collectMcpServerPlans, writeMcpRuntimePlan } = await import("../../../app/core/mcp-plan.ts");
  const { projectMcpPlanDir } = await import("../../../app/core/paths.ts");
  const { createMcpConnection } = await import("../../../app/core/mcp-client.ts");
  const { getSecurityRuntime, clearSecurityRuntime } = await import("../../../app/core/security/runtime.ts");
  const { withSecurityContext } = await import("../../../app/core/security/context.ts");
  const { default: bridge } = await import("../../../app/core/pi-extensions/mcp-bridge/index.ts");
  const { listMcpRuntimes, stopMcpRuntimes } = await import("../../../app/core/mcp-runtime-registry.ts");
  for (const capability of ["mcp.connect", "mcp.invoke"]) getSecurityRuntime(cwd).broker.addGrant({
    effect: "allow", scope: "project", projectId: cwd, principalId: "*", capability });
  const plan = (await collectMcpServerPlans({ cwd, agentDir, settingsManager: SettingsManager.create(cwd, agentDir) }))
    .find(item => item.extensionKind === "app" && item.pluginId === "pinory-tasks");
  const direct = await createMcpConnection(plan.config, undefined, { projectDir: cwd, extensionKind: "app", extensionId: "pinory-tasks", sessionId: "direct-session" });
  t.after(async () => { await direct.close(); await stopMcpRuntimes({ cwd }); clearSecurityRuntime(cwd); });
  await direct.connect();
  const draft = title => ({ title, mode: "agent", prompt: "Reply", scheduleKind: "once", onceAt: "2030-01-01T00:00:00Z", delivery: "current-session" });
  const result = await direct.callTool({ name: "tasks.manage", arguments: { action: "create-task", draft: draft("Direct") } });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  assert.equal(ui.readPiTasksConfig(cwd).tasks.find(item => item.title === "Direct").sessionTarget.sessionId, "direct-session");
  const absent = await withSecurityContext({ projectDir: cwd }, () => direct.callTool({ name: "tasks.manage", arguments: { action: "create-task", draft: draft("No source") } }));
  assert.equal(absent.isError, true); // An ambient request cannot inherit a stale connection's address.
  plan.config = { ...plan.config, tools: await direct.listTools(), toolLoading: "eager" };
  const previousPlanDir = process.env.PINORY_MCP_PLAN_DIR;
  process.env.PINORY_MCP_PLAN_DIR = projectMcpPlanDir(cwd);
  writeMcpRuntimePlan(cwd, [plan]);
  const chat = sessionId => {
    const handlers = new Map(), tools = [];
    bridge({ on: (name, handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler]), registerTool: tool => tools.push(tool) });
    return { tools, emit: async name => { for (const handler of handlers.get(name) ?? []) await handler({}, { cwd, sessionManager: { getSessionId: () => sessionId } }); } };
  };
  const first = chat("first-chat"), second = chat("second-chat");
  t.after(async () => {
    await first.emit("session_shutdown"); await second.emit("session_shutdown");
    if (previousPlanDir === undefined) delete process.env.PINORY_MCP_PLAN_DIR;
    else process.env.PINORY_MCP_PLAN_DIR = previousPlanDir;
  });
  await first.emit("session_start"); await second.emit("session_start");
  const invoke = (chat, title) => chat.tools.find(tool => tool.name === `${plan.toolPrefix}tasks_manage`).execute(title, { action: "create-task", draft: draft(title) });
  await Promise.all([invoke(first, "First"), invoke(second, "Second")]);
  await invoke(second, "Second again");
  const tasks = ui.readPiTasksConfig(cwd).tasks;
  for (const [title, id] of [["First", "first-chat"], ["Second", "second-chat"], ["Second again", "second-chat"]]) {
    assert.equal(tasks.find(item => item.title === title)?.sessionTarget?.sessionId, id, title);
  }
  assert.equal(listMcpRuntimes({ cwd }).length, 1, "the test must exercise a shared connection");
});

test("bundled scheduled new-session work skips approval and waits for Agent completion across different tasks", { timeout: 60000 }, async t => {
  const cwd = project("new-session-approval");
  const { getSecurityRuntime, clearSecurityRuntime } = await import("../../../app/core/security/runtime.ts");
  const { getRpcSession, destroyAllRpcSessions } = await import("../../../app/core/rpc-manager.ts");
  const { resolveSessionPath } = await import("../../../app/core/session-reader.ts");
  const { createAgentProvider } = await import("../../fixtures/agent-provider.ts");
  let releaseReply;
  const replyGate = new Promise(resolve => { releaseReply = resolve; });
  const provider = await createAgentProvider(process.env.PINORY_HOME, () => replyGate);
  const security = getSecurityRuntime(cwd);
  security.broker.addGrant({ effect: "allow", scope: "project", projectId: cwd, principalId: "*", capability: "net.connect", resourceKind: "network", resourcePattern: "*" });
  t.after(async () => { releaseReply(); await stopWork(cwd); await destroyAllRpcSessions(); clearSecurityRuntime(cwd); await provider.close(); writeJson(join(agentDir, "settings.json"), {}); });
  const task = ui.createPiTask(cwd, { title: "Approved reply", mode: "agent", prompt: "Hello in a new chat", scheduleKind: "once", onceAt: "2020-01-01T00:00:00Z", delivery: "new-session" }).tasks.find(item => item.title === "Approved reply");
  await startWork(cwd);
  await waitFor(() => provider.requests.length === 1, 30000);
  let run = ui.readPiTasksConfig(cwd).runs[0];
  assert.equal(security.approvals.list().length, 0, "genuine bundled work must not ask for task.run approval");
  assert.equal(ui.readPiTasksConfig(cwd).runs[0].status, "queued", "a partial Agent response is not task success");
  releaseReply();
  await waitForRun(cwd, run => run.status !== "queued", 30000);
  await stopWork(cwd);
  run = ui.readPiTasksConfig(cwd).runs[0];
  assert.equal(run.status, "success", JSON.stringify(run)); assert.equal(run.delivery, "new-session"); assert.equal(run.trigger, "auto");
  assert.match(run.message, /fixture-reply/); assert.ok(await resolveSessionPath(run.sessionId, cwd));
  assert.ok(getRpcSession(run.sessionId));
  assert.equal(ui.readPiTasksConfig(cwd).tasks.find(item => item.id === task.id).sessionTarget, undefined);
  const second = await runtime.runPiTask({ cwd, taskId: task.id });
  assert.equal(second.status, "success", JSON.stringify(second)); assert.notEqual(second.sessionId, run.sessionId);
  assert.ok(await resolveSessionPath(second.sessionId, cwd)); assert.equal(security.approvals.list().length, 0);
  assert.equal(provider.requests.length, 2);
  const different = ui.createPiTask(cwd, { title: "Another task", mode: "agent", prompt: "A different prompt in another new chat", scheduleKind: "once", onceAt: "2030-01-01T00:00:00Z", delivery: "new-session" }).tasks.find(item => item.title === "Another task");
  assert.notEqual(different.id, task.id);
  const third = await runtime.runPiTask({ cwd, taskId: different.id });
  assert.equal(third.status, "success", JSON.stringify(third));
  assert.notEqual(third.sessionId, second.sessionId); assert.ok(await resolveSessionPath(third.sessionId, cwd));
  assert.match(third.message, /fixture-reply/); assert.equal(security.approvals.list().length, 0);
  assert.equal(provider.requests.length, 3);
  assert.match(JSON.stringify(provider.requests.at(-1)), /A different prompt in another new chat/);
});

test("session and background tasks reject malformed provider tool streams before another request and can recover", { timeout: 120000 }, async parent => {
  for (const delivery of ["new-session", "headless"]) await parent.test(delivery, { timeout: 60000 }, async t => {
  const cwd = project(`${delivery}-invalid-tools`);
  const { getSecurityRuntime, clearSecurityRuntime } = await import("../../../app/core/security/runtime.ts");
  const { destroyAllRpcSessions } = await import("../../../app/core/rpc-manager.ts");
  const { createAgentProvider } = await import("../../fixtures/agent-provider.ts");
  const provider = await createAgentProvider(process.env.PINORY_HOME);
  const security = getSecurityRuntime(cwd);
  for (const [capability, resourceKind] of [["task.run", "task"], ["net.connect", "network"]]) {
    security.broker.addGrant({ effect: "allow", scope: "project", projectId: cwd, principalId: "*", capability, resourceKind, resourcePattern: "*" });
  }
  t.after(async () => {
    await stopWork(cwd); await destroyAllRpcSessions();
    clearSecurityRuntime(cwd); await provider.close(); writeJson(join(agentDir, "settings.json"), {});
  });
  const originalFetch = globalThis.fetch;
  const requests = [];
  let malformed = true;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.endsWith("/v1/chat/completions")) return originalFetch(input, init);
    requests.push(JSON.parse(init.body));
    if (!malformed) return originalFetch(input, init);
    const chunk = (delta, finish_reason) => `data: ${JSON.stringify({ id: "malformed-provider-fixture", object: "chat.completion.chunk", model: "fixture",
      choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    // This is the provider shape captured in the real intermittent failure.
    return new Response(chunk({ role: "assistant", tool_calls: [{ index: -1, type: "function", function: { arguments: "{}" } }] }, null)
      + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  });
  const task = ui.createPiTask(cwd, { title: "Background image request", mode: "agent", prompt: "Generate an image",
    scheduleKind: "once", onceAt: "2030-01-01T00:00:00Z", delivery }).tasks.find(item => item.title === "Background image request");
  const failed = await runtime.runPiTask({ cwd, taskId: task.id, signal: t.signal });
  assert.equal(failed.status, "error", JSON.stringify(failed));
  assert.match(failed.message, /模型返回了无效工具调用：缺少工具调用 ID/);
  assert.equal(requests.length, 1, "a malformed tool call must not reach execution or trigger another model request");
  assert.equal(security.approvals.list().length, 0);
  malformed = false;
  const recovered = await runtime.runPiTask({ cwd, taskId: task.id, signal: t.signal });
  assert.equal(recovered.status, "success", JSON.stringify(recovered));
  assert.match(recovered.message, /fixture-reply/);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].messages.some(message => message.role === "tool"), false, "failed call history must not produce an orphan tool result");
  });
});

test("missing background permission is durable without prompts or expiry and never creates a chat", { timeout: 90000 }, async t => {
  const { getSecurityRuntime, clearSecurityRuntime } = await import("../../../app/core/security/runtime.ts");
  const { writeProjectRuntimeSettings } = await import("../../../app/core/project-settings.ts");
  const { getRpcSession } = await import("../../../app/core/rpc-manager.ts");
  const { resolveSessionPath } = await import("../../../app/core/session-reader.ts");
  // Each case owns a separate project and one deliberately waits ten seconds
  // for approval expiry. Bound each case rather than giving all three one limit.
  for (const mode of ["deny", "timeout", "stop"]) await t.test(mode, { timeout: 30000 }, async () => {
    const cwd = project(`approval-${mode}`);
    install(cwd); // Project installations retain approval even when their id matches a bundled App.
    if (mode === "timeout") writeProjectRuntimeSettings(cwd, { approvalTimeoutMs: 10_000 });
    const security = getSecurityRuntime(cwd);
    const task = ui.createPiTask(cwd, { title: mode, mode: "agent", prompt: "Should not run", scheduleKind: "once", onceAt: "2020-01-01T00:00:00Z", delivery: "new-session" }).tasks.find(item => item.title === mode);
    try {
      await startWork(cwd);
      await waitFor(() => security.approvals.deferred().length === 1);
      assert.equal(security.approvals.list().length,0);
      const pending=security.approvals.deferred()[0];
      assert.equal(pending.expiresAt,null);
      if (mode === "deny") security.approvals.deny(pending.id, "Test denial");
      if (mode === "stop") await stopWork(cwd);
      await waitForRun(cwd, run => run.status !== "queued", 15000);
      const current = ui.readPiTasksConfig(cwd), run = current.runs[0];
      assert.equal(run.status, "error", JSON.stringify(run));
      assert.match(run.message, /PERMISSION_REQUIRED/);
      assert.equal(getRpcSession(run.sessionId), undefined); assert.equal(await resolveSessionPath(run.sessionId, cwd), null);
      assert.ok(current.tasks.some(item => item.id === task.id)); assert.equal(security.approvals.list().length, 0);
    } finally { await stopWork(cwd); clearSecurityRuntime(cwd); }
  });
});

test("busy session tasks postpone without failure or deletion; stopping cancels and waits for accepted Agent work", async t => {
  const cwd = project("session-stop"), data = taskData(cwd);
  const task = ui.createPiTask(cwd, { title: "Busy", mode: "agent", prompt: "Run", scheduleKind: "once", onceAt: "2020-01-01T00:00:00Z", delivery: "current-session" }, { sessionId: "original", createSession: false }).tasks.find(item => item.title === "Busy");
  const { updateStoredTask } = await import("../../../resources/apps/pinory-tasks/runtime/lib/task-domain.ts");
  updateStoredTask(cwd, task.id, { deleteAfterRun: true });
  const registry = globalThis.__pinoryExtensionHostApi;
  let onUpdate, cancellation, mode = "busy", calls = 0;
  globalThis.__pinoryExtensionHostApi = { get(options) {
    const api = registry.get(options);
    return { ...api, security: { ...api.security, enforceExecution: async () => {} }, agent: { ...api.agent, start: async request => {
      calls++; onUpdate = request.onUpdate;
      assert.equal(request.sessionId, "original"); assert.equal(request.createSession, false);
      return { id: "work", sessionId: "original", status: mode === "busy" ? "failed" : "running", error: mode === "busy" ? "会话正在执行，请等待完成后再发起 App 工作" : undefined };
    }, cancel: async () => new Promise(resolve => { cancellation = () => { const work = { id: "work", sessionId: "original", status: "cancelled" }; onUpdate(work); resolve(work); }; }) } };
  } };
  t.after(async () => { cancellation?.(); await stopWork(cwd); globalThis.__pinoryExtensionHostApi = registry; });
  await startWork(cwd);
  await waitForRun(cwd, run => run.status === "skipped");
  await stopWork(cwd);
  let current = ui.readPiTasksConfig(cwd);
  assert.equal(current.tasks.find(item => item.id === task.id).failureCount, 0);
  assert.ok(Date.parse(current.tasks.find(item => item.id === task.id).nextRunAt) > Date.now());
  mode = "running";
  writeJson(join(data, "state.json"), { tasks: { [task.id]: { nextRunAt: "2020-01-01T00:00:00Z", failureCount: 2 } } });
  await startWork(cwd); await waitFor(() => calls === 2);
  let stopped = false;
  const stopping = stopWork(cwd).then(() => { stopped = true; });
  await waitFor(() => cancellation); assert.equal(stopped, false);
  cancellation(); await stopping;
  current = ui.readPiTasksConfig(cwd);
  assert.ok(current.tasks.some(item => item.id === task.id));
  assert.equal(current.tasks.find(item => item.id === task.id).failureCount, 2);
  assert.equal(current.runs[0].status, "skipped");
  const saved = readFileSync(join(data, "runs.jsonl"), "utf8");
  onUpdate({ id: "work", status: "completed", result: { content: [{ type: "text", text: "Late" }] } });
  await delay(30); assert.equal(readFileSync(join(data, "runs.jsonl"), "utf8"), saved);
});
