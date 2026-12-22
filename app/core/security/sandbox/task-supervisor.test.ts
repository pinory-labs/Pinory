import { releaseTaskViews } from "./dependency-images.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { containerTaskCleanup, supervisorProcessStart } from "./task-supervisor.ts";

const stat = (pid: number, start: string, state = "S") => `${pid} (worker ) with spaces) ${[state, ...Array(18).fill("0"), start].join(" ")}`;

test("Supervisor process identity parses kernel start ticks and fails closed on unreadable identity", () => {
  assert.equal(supervisorProcessStart(42, { readFileSync: () => stat(42, "12345") }), "12345");
  assert.equal(supervisorProcessStart(42, { readFileSync: () => stat(42, "12345", "Z") }), undefined);
  for (const code of ["ENOENT", "ESRCH"]) assert.equal(supervisorProcessStart(42, { readFileSync() { throw Object.assign(new Error(code), { code }); } }), undefined);
  assert.throws(() => supervisorProcessStart(42, { readFileSync() { throw Object.assign(new Error("denied"), { code: "EACCES" }); } }), /denied/);
  assert.throws(() => supervisorProcessStart(42, { readFileSync: () => "invalid" }), /Invalid process identity/);
});

function cleanupFixture(options: { supervisor?: string; child?: string; recordChild?: boolean; ignoreKill?: boolean; afterTerm?: (processes: Map<number, string>) => void; denied?: boolean }) {
  const id = "12345678-1234-1234-1234-123456789012";
  const file = `/tmp/pinory-tasks/${id}.json`;
  const processes = new Map<number, string>();
  if (options.supervisor) processes.set(42, options.supervisor);
  if (options.child) processes.set(43, options.child);
  const signals: Array<[number, string]> = [];
  let clock = 0;
  const record = { supervisor: 42, supervisorStart: "100", ...(options.recordChild === false ? {} : { pid: 43, childStart: "200" }) };
  const fs = {
    mkdirSync() {}, writeFileSync() {}, unlinkSync() {}, rmSync() {}, existsSync: () => false,
    readFileSync(path: string) {
      if (path === file) return JSON.stringify(record);
      if (options.denied) throw Object.assign(new Error("denied"), { code: "EACCES" });
      const pid = Number(/^\/proc\/(\d+)\/stat$/.exec(path)?.[1]);
      if (!processes.has(pid)) throw Object.assign(new Error("gone"), { code: "ENOENT" });
      return stat(pid, processes.get(pid)!);
    }
  };
  const run = () => runInNewContext(containerTaskCleanup, {
    require(name: string) { assert.equal(name, "node:fs"); return fs; },
    process: { argv: ["node", id], kill(pid: number, signal: string) { signals.push([pid, signal]);
      if (signal === "SIGTERM") options.afterTerm?.(processes);
      if (signal === "SIGKILL" && !options.ignoreKill) processes.delete(Math.abs(pid)); } },
    Date: { now: () => clock += 1000 }, Atomics: { wait() {} }, Int32Array, SharedArrayBuffer
  });
  return { signals, run };
}

test("stale task cleanup never signals unrelated processes that reused its PIDs", () => {
  const f = cleanupFixture({ supervisor: "999", child: "888" });
  f.run(); assert.deepEqual(f.signals, []);
});

test("task cleanup terminates only the verified supervisor and child process group", () => {
  const f = cleanupFixture({ supervisor: "100", child: "200" });
  f.run(); assert.deepEqual(f.signals, [[42, "SIGTERM"], [-43, "SIGKILL"], [42, "SIGKILL"]]);
});

test("cleanup never releases a live supervisor's views", () => {
  const f = cleanupFixture({ supervisor: "100", ignoreKill: true });
  assert.throws(f.run, /supervisor still running/);
});

test("forced cleanup rechecks identities after graceful shutdown", () => {
  const f = cleanupFixture({ supervisor: "100", child: "200", afterTerm(processes) { processes.set(42, "999"); processes.set(43, "888"); } });
  f.run(); assert.deepEqual(f.signals, [[42, "SIGTERM"]]);
});

test("startup cancellation works before the child PID has been published", () => {
  const f = cleanupFixture({ supervisor: "100", recordChild: false });
  f.run(); assert.deepEqual(f.signals, [[42, "SIGTERM"], [42, "SIGKILL"]]);
});

test("unreadable task process identity cannot authorize a kill", () => {
  const f = cleanupFixture({ supervisor: "100", child: "200", denied: true });
  assert.throws(f.run, /denied/); assert.deepEqual(f.signals, []);
});

test("a failed image release does not strand other views and the journal survives for retry", () => {
  const id = "12345678-1234-1234-1234-123456789012";
  const keys = ["a".repeat(32), "b".repeat(32)];
  const closed: string[] = [];
  let journal = true;
  const fs = {
    existsSync: (path: string) => path === "journal" && journal,
    readFileSync: () => keys.map(key => "r" + key).join("\n") + "\n",
    unlinkSync: () => { journal = false; }
  } as unknown as typeof import("node:fs");
  const release = () => releaseTaskViews(fs, {} as typeof import("node:child_process"), id, "journal", (_fs, _task, op, key) => {
    assert.equal(op, "close");
    if (closed.push(key) === 1) throw Error("busy");
  });
  assert.throws(release, /busy/);
  assert.deepEqual(closed, keys);
  assert.ok(journal);
  release();
  assert.equal(journal, false);
  release();
  assert.deepEqual(closed, [...keys, ...keys]);
});
