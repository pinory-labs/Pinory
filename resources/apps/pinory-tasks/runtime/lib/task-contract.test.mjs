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
const { createExtensionHostApi } = await import("../../../../../app/core/extension-host-api.ts");
const { discoverApps } = await import("../../../../../app/core/apps/registry.ts");
const { extensionDataPath } = await import("../../../../plugin-runtime/extension-data.ts");
const ui = await import("./task-config.ts");
const runtime = await import("../index.ts");
const { runLoop } = await import("./loop.ts");
const manifest = JSON.parse(readFileSync(new URL("../../app.json", import.meta.url), "utf8"));
const agentDir = join(process.env.PINORY_HOME, ".pi");
const writeJson = (file, value) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
};
const project = name => { const cwd = join(sandbox, name); mkdirSync(cwd); return cwd; };
const taskData = cwd => extensionDataPath(cwd, "pinory-tasks", "app");
after(() => rmSync(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

function install(owner) {
  const dir = join(owner, ".pi", "apps", "pinory-tasks");
  mkdirSync(dir, { recursive: true });
  writeJson(join(dir, "app.json"), { ...manifest, runtimeEntries: [], projectServices: {}, serverApis: {},
    mcp: {servers:{main:{transport:"streamable-http",protocolVersion:"2026-07-28",url:"http://localhost/mcp"}}},
    apps: manifest.apps.map(view => ({ ...view, entry: "ui.html" })) });
  writeFileSync(join(dir, "ui.html"), "<!doctype html><html></html>");
}

async function waitFor(predicate) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Task contract test timed out");
    await delay(10);
  }
}

const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
const { handleMcp } = await import("../mcp.ts");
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
  if(action==="update" && ["heartbeat","dream"].includes(id))return mcp(cwd,"tasks.manage",{action:"write-settings",[id]:patch});
  if(action==="update")return mcp(cwd,"tasks.manage",{action:"update-task",taskId:id,...patch});
  if(action==="delete")return mcp(cwd,"tasks.manage",{action:"delete-task",taskId:id});
  return mcp(cwd,"tasks.read",{});
};

test("task configuration and enablement match Core and SDK at every installation scope", t => {
  t.after(() => writeJson(join(agentDir, "settings.json"), {}));
  writeJson(join(agentDir, "settings.json"), { apps: { entries: { "pinory-tasks": { enabled: true,
    config: { tickIntervalMs: 9000, dryRun: true } } } } });
  const system = project("system-config");
  const verify = (cwd, scope, expected) => {
    const app = discoverApps(cwd).find(item => item.packageId === "pinory-tasks");
    const sdk = createExtensionHostApi({ cwd, extensionId: "pinory-tasks", extensionKind: "app" })
      .extensions.readConfigState(cwd, "pinory-tasks", undefined, "app");
    const config = ui.readPiTasksConfig(cwd);
    assert.equal(app.installationScope, scope);
    assert.equal(config.enabled, app.enabled);
    assert.equal(config.enabled, expected.enabled);
    for (const key of ["tickIntervalMs", "dryRun"]) {
      assert.equal(config[key], expected[key]);
      assert.equal(config[key], app.config.effective[key]);
      assert.equal(config[key], sdk.effective[key]);
    }
  };
  verify(system, "system", { enabled: true, tickIntervalMs: 9000, dryRun: true });
  install(process.env.PINORY_HOME);
  verify(project("global-config"), "global", { enabled: true, tickIntervalMs: 9000, dryRun: true });
  writeJson(join(agentDir, "settings.json"), { apps: { entries: { "pinory-tasks": { enabled: false,
    config: { tickIntervalMs: 9000, dryRun: true } } } } });
  const local = project("project-config"); install(local);
  verify(local, "project", { enabled: true, tickIntervalMs: 60000, dryRun: false });
  writeJson(join(local, ".pi/settings.json"), { apps: { entries: { "pinory-tasks": { config: { tickIntervalMs: 12000 } } } } });
  ui.writePiTasksSettings(local, { dream: { enabled: true } });
  verify(local, "project", { enabled: true, tickIntervalMs: 12000, dryRun: false });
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
  let command, complete, stopping, stopped = false, calls = 0;
  globalThis.__pinoryExtensionHostApi = { get(options) {
    const api = registry.get(options);
    return { ...api, security: { ...api.security, enforceExecution: async () => {}, runCommand: request => {
      command = request; calls++;
      return new Promise(resolve => { complete = () => resolve({ code: 0, signal: null, stdout: "Finished", stderr: "", timedOut: false }); });
    } } };
  } };
  try {
    await Promise.all([runtime.startPiTasksProject({ cwd }), runtime.startPiTasksProject({ cwd })]);
    await waitFor(() => command);
    for (const tick of ticks) { tick(); tick(); }
    stopping = runtime.stopPiTasksProject({ cwd }).then(() => { stopped = true; });
    await waitFor(() => command.signal.aborted);
    assert.equal(stopped, false);
    assert.equal(calls, 1);
    complete(); await stopping;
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
    await runtime.stopPiTasksProject({ cwd });
  } finally {
    complete?.(); await stopping;
    await runtime.stopPiTasksProject({ cwd });
    globalThis.__pinoryExtensionHostApi = registry;
  }
});

test("concurrent start/stop transitions serialize and reclaim every scheduler timer", async t => {
  const cwd = project("lifecycle");
  const active = new Set(); let created = 0;
  t.mock.method(globalThis, "setInterval", () => { const timer = { id: ++created }; active.add(timer); return timer; });
  t.mock.method(globalThis, "clearInterval", timer => { active.delete(timer); });
  await Promise.all([runtime.startPiTasksProject({ cwd }), runtime.stopPiTasksProject({ cwd }),
    runtime.startPiTasksProject({ cwd }), runtime.stopPiTasksProject({ cwd })]);
  assert.equal(created, 2);
  assert.equal(active.size, 0);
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
