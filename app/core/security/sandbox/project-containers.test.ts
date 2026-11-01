import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { containerTaskSupervisor, ProjectContainerPool } from "./project-containers.ts";
import type { RunContainerCommand } from "./container-command.ts";
import { runProjectTask } from "../../project-execution-gate.ts";

const runtime = { name: "docker" as const, executable: "docker" };
test("generated Supervisor entrypoint is a single syntactically valid streaming program", () => {
  assert.doesNotThrow(() => new Function(containerTaskSupervisor));
  assert.equal((containerTaskSupervisor.match(/function acceptPolicy\(/g) ?? []).length, 1);
  assert.equal((containerTaskSupervisor.match(/seccompFile=/g) ?? []).length, 1);
  assert.match(containerTaskSupervisor, /process\.getuid\?\.\(\)===0/);
  assert.match(containerTaskSupervisor, /'--unshare-pid','--unshare-ipc','--unshare-uts'/);
});

function fixture() {
  const calls: string[][] = [];
  const run: RunContainerCommand = async (_engine, args) => { calls.push(args); return { code: 0, stderr: "", stdout: args[0] === "inspect" ? "true" : "container" }; };
  return { calls, pool: new ProjectContainerPool(run) };
}
test("same project and boundary share one environment across concurrent and sequential tasks", async () => {
  const { calls, pool } = fixture();
  try {
    const [a, b] = await Promise.all([pool.acquire("project-a", runtime, ["same-image"]), pool.acquire("project-a", runtime, ["same-image"])]);
    assert.equal(a.name, b.name);
    assert.equal(pool.status()[0]!.active, 2);
    a.release(); a.release(); b.release();
    const c = await pool.acquire("project-a", runtime, ["same-image"]);
    assert.equal(c.name, a.name); c.release();
    assert.equal(calls.filter(args => args[0] === "create").length, 1);
    assert.equal(calls.filter(args => args[0] === "rm").length, 0);
  } finally { await pool.close(); }
});
test("default bridge uses one managed network with embedded DNS and removes it with the environment", async () => {
  const { pool, calls } = fixture();
  const a = await pool.acquire("project-network", runtime, ["--network", "bridge", "image"]);
  const b = await pool.acquire("project-network", runtime, ["--network", "bridge", "image"]);
  assert.equal(a.name, b.name);
  const created = calls.find(args => args[0] === "create")!;
  assert.equal(created[created.indexOf("--network") + 1], a.name + "-net");
  assert.equal(calls.filter(args => args[0] === "network" && args[1] === "create").length, 1);
  a.release(); b.release(); await pool.close();
  assert.ok(calls.some(args => args[0] === "network" && args[1] === "rm" && args[2] === a.name + "-net"));
});

test("one project queues a different boundary until the current tasks finish", async () => {
  const { pool } = fixture();
  try {
    const a = await pool.acquire("project-a", runtime, ["--network=none", "image"]);
    const b = await pool.acquire("project-b", runtime, ["--network=none", "image"]);
    assert.notEqual(a.name, b.name);
    const same = await pool.acquire("project-a", runtime, ["--network=none", "image"]);
    assert.equal(same.name, a.name);
    let changedReady = false;
    const changed = pool.acquire("project-a", runtime, ["--network=bridge", "image"]).then(lease => { changedReady = true; return lease; });
    await delay(10);
    assert.equal(changedReady, false);
    same.release(); b.release(); a.release();
    const c = await changed;
    assert.notEqual(c.name, a.name);
    c.release();
  } finally { await pool.close(); }
});
test("mount grants, image and resource changes wait for an active project's boundary", async () => {
  const base = ["--network", "none", "--mount", "type=bind,source=/host/project,target=/workspace", "--memory", "1048576", "image-a"];
  for (const [specification, label] of [
      [base.map(arg => arg === "none" ? "bridge" : arg), "网络"],
      [base.map(arg => arg.startsWith("type=bind") ? arg + ",readonly" : arg), "文件挂载"],
      [base.map(arg => arg === "1048576" ? "2097152" : arg), "内存上限"],
      [base.map(arg => arg === "image-a" ? "image-b" : arg), "镜像及启动方式"]
  ] as const) {
    const { pool, calls } = fixture();
    let active = await pool.acquire("project", runtime, base);
    try {
      const changed = pool.acquire("project", runtime, [...specification]);
      await delay(5);
      assert.equal(pool.status()[0]!.active, 1, label);
      active.release();
      const replacement = await changed;
      assert.notEqual(replacement.name, active.name, label);
      replacement.release();
      assert.equal(calls.filter(args => args[0] === "create").length, 2, label);
    } finally { active.release(); await pool.close(); }
  }
});
test("a changed project boundary replaces the idle container instead of creating a second one", async () => {
  const { calls, pool } = fixture();
  try {
    const first = await pool.acquire("project-a", runtime, ["--network=none", "image"]);
    const firstName = first.name;
    first.release();
    const second = await pool.acquire("project-a", runtime, ["--network=bridge", "image"]);
    assert.notEqual(second.name, firstName);
    assert.equal(pool.status().length, 1);
    assert.equal(calls.filter(args => args[0] === "create").length, 2);
    second.release();
  } finally { await pool.close(); }
});
test("idle environments stay alive until an explicit boundary change or shutdown", async () => {
  const { calls, pool } = fixture();
  try {
    const a = await pool.acquire("project", runtime, ["image"]);
    a.release(); await delay(30);
    assert.equal(calls.some(args => args[0] === "rm"), false);
    const b = await pool.acquire("project", runtime, ["image"]);
    assert.equal(b.name, a.name);
    b.release();
    assert.equal(pool.status().length, 1);
  } finally { await pool.close(); }
});
test("startup failure is retriable and never retains a usable lease", async () => {
  let fail = true;
  const pool = new ProjectContainerPool(async () => ({ code: fail ? 1 : 0, stderr: fail ? "engine offline" : "" }));
  await assert.rejects(pool.acquire("project", runtime, ["image"]), /engine offline/);
  assert.deepEqual(pool.status(), []);
  fail = false;
  const lease = await pool.acquire("project", runtime, ["image"]); lease.release();
  await pool.close();
  await assert.rejects(pool.acquire("project", runtime, ["image"]), /关闭/);
});

test("a stopped environment is replaced before a new task starts", async () => {
  const calls: string[][] = []; let running = true;
  const pool = new ProjectContainerPool(async (_runtime, args) => {
    calls.push(args);
    return { code: 0, stderr: "", stdout: args[0] === "inspect" ? String(running) : "" };
  });
  try {
    const a = await pool.acquire("project", runtime, ["image"]); a.release(); running = false;
    const b = await pool.acquire("project", runtime, ["image"]); b.release();
    assert.notEqual(a.name, b.name);
    assert.equal(calls.filter(args => args[0] === "create").length, 2);
  } finally { await pool.close(); }
});

test("a changed boundary waits for active work, then retires before creating its replacement", async () => {
  let removalStarted!: () => void, allowRemoval!: () => void;
  const started = new Promise<void>(resolve => { removalStarted = resolve; });
  const allowed = new Promise<void>(resolve => { allowRemoval = resolve; });
  const calls: string[][] = [];
  const pool = new ProjectContainerPool(async (_runtime, args) => {
    calls.push(args);
    if (args[0] === "rm") { removalStarted(); await allowed; }
    return { code: 0, stderr: "", stdout: "true" };
  });
  try {
    const a = await pool.acquire("project", runtime, ["image"]); a.release();
    const active = await pool.acquire("project", runtime, ["image"]);
    let acquired = false;
    const next = pool.acquire("project", runtime, ["--network=bridge", "image"]).then(lease => { acquired = true; return lease; });
    await delay(10); assert.equal(acquired, false);
    active.release();
    await Promise.race([started, delay(1000).then(() => { throw Error("boundary retirement did not begin"); })]);
    assert.equal(acquired, false);
    allowRemoval(); const b = await next;
    assert.notEqual(a.name, b.name);
    const creates = calls.filter(args => args[0] === "create");
    assert.equal(creates.length, 2);
    assert.ok(calls.findIndex(args => args[0] === "rm") < calls.indexOf(creates[1]!));
    b.release();
  } finally { allowRemoval(); await pool.close(); }
});

test("new work cannot enter the old generation after replacement has been queued", async () => {
  let removalStarted!: () => void, allowRemoval!: () => void;
  const started = new Promise<void>(resolve => { removalStarted = resolve; });
  const allowed = new Promise<void>(resolve => { allowRemoval = resolve; });
  const calls: string[][] = [];
  const pool = new ProjectContainerPool(async (_runtime, args) => {
    calls.push(args);
    if (args[0] === "rm") { removalStarted(); await allowed; }
    return { code: 0, stderr: "", stdout: "true" };
  });
  try {
    const original = await pool.acquire("project-queued-generation", runtime, ["old-image"]);
    const replacementRequest = pool.acquire("project-queued-generation", runtime, ["new-image"]);
    const laterOldRequest = pool.acquire("project-queued-generation", runtime, ["old-image"]);
    const staleRequestRejection = assert.rejects(laterOldRequest, /隔离配置已更新/);
    await delay(10);
    await staleRequestRejection;
    assert.equal(calls.some(args => args[0] === "rm"), false, "retirement waits for the active lease");
    original.release();
    await Promise.race([started, delay(1000).then(() => { throw Error("replacement did not start retiring"); })]);
    allowRemoval();
    const replacement = await replacementRequest;
    assert.notEqual(replacement.name, original.name);
    replacement.release();
  } finally { allowRemoval(); await pool.close(); }
});

test("browser and ordinary project work share one persistent environment", async () => {
  const { calls, pool } = fixture();
  try {
    const execution = await pool.acquire("project", runtime, ["--network=none", "project-image"]);
    const browser = await pool.acquire("project", runtime, ["--network=none", "project-image"]);
    assert.equal(execution.name, browser.name);
    assert.equal(pool.status().length, 1);
    assert.equal(pool.status()[0]!.active, 2);
    execution.release(); browser.release();
    const reused = await pool.acquire("project", runtime, ["--network=none", "project-image"]);
    assert.equal(reused.name, execution.name);
    reused.release();
    assert.equal(calls.filter(args => args[0] === "create").length, 1);
  } finally { await pool.close(); }
});

test("a persistent project service does not block a boundary transition", async () => {
  const { calls, pool } = fixture();
  const service = await pool.acquire("project-service-boundary", runtime, ["--network=none", "image"], undefined, "service");
  const replacement = await pool.acquire("project-service-boundary", runtime, ["--network=bridge", "image"]);
  try {
    assert.notEqual(replacement.name, service.name);
    assert.equal(pool.status().length, 1);
    assert.equal(pool.status()[0]!.activeTasks, 1);
    assert.ok(calls.some(args => args[0] === "rm"));
  } finally { service.release(); replacement.release(); await pool.close(); }
});

test("overlapping tasks requesting different boundaries do not wait on each other forever", async () => {
  const { pool } = fixture();
  const project = "project-overlapping-boundaries";
  const initial = await pool.acquire(project, runtime, ["base"]);
  initial.release();
  try {
    const earlier = runProjectTask(project, async () => {
      await delay(10);
      const lease = await pool.acquire(project, runtime, ["boundary-a"]);
      lease.release();
    });
    const later = runProjectTask(project, async () => {
      const lease = await pool.acquire(project, runtime, ["boundary-b"]);
      lease.release();
    });
    const results = await Promise.race([Promise.allSettled([earlier, later]), delay(1000).then(() => { throw new Error("boundary requests deadlocked"); })]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(results.filter(result => result.status === "rejected" && /隔离配置已更新/.test(String(result.reason))).length, 1);
  } finally { await pool.close(); }
});
