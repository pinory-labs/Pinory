import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CapabilityBroker, createSystemPrincipal } from "./broker.ts";
import { ExecutionRunner } from "./runner.ts";
import { startWindowsJob } from "./windows-job.ts";
import { spawn } from "node:child_process";
import { createDefaultSecurityPolicy } from "./policy.ts";
import type { SecurityAuditEvent } from "./types.ts";
import { beginUserWait } from "../user-wait.ts";
import { processManager } from "../process-manager.ts";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "pinory-runner-lifecycle-"));
  const principal = createSystemPrincipal({ projectId: root, projectPath: root, sessionId: "lifecycle", chain: [{ kind: "user", id: "test-user" }] });
  const events: SecurityAuditEvent[] = [];
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([root]), audit: event => events.push(event) });
  broker.addGrant({ scope: "session", sessionId: "lifecycle", principalId: "test-user", capability: "process.exec", effect: "allow" });
  return { root, runner: new ExecutionRunner(broker), principal, events };
}

test("short-lived commands preserve stdout, stderr, argument escaping and exit status", async () => {
  const { root, runner, principal } = setup();
  try {
    const values = ["中文", "a b", 'a"b', "C:\\a path\\", "", "a\\\"b"];
    for (let iteration = 0; iteration < 3; iteration++) {
      const result = await runner.run({ executable: process.execPath,
        arguments: ["-e", "process.stdout.write(JSON.stringify(process.argv.slice(1))); process.stderr.write('stderr-value'); process.exitCode=7", ...values], cwd: root, principal });
      assert.equal(result.code, 7); assert.deepEqual(JSON.parse(result.stdout), values); assert.equal(result.stderr, "stderr-value");
    }
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test("Windows local Runner stop reclaims the target and a detached descendant", { skip: process.platform !== "win32" }, async () => {
  const { root, runner, principal } = setup();
  let managed: Awaited<ReturnType<ExecutionRunner["start"]>> | undefined;
  try {
    managed = await runner.start({ executable: process.execPath, cwd: root, principal, constraints: { runner: "local" },
      arguments: ["-e", "const {spawn}=require('node:child_process'); const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'}); process.stdout.write(JSON.stringify([process.pid,c.pid])+'\\n'); setInterval(()=>{},1000)"] });
    const pids = await new Promise<number[]>((resolvePids, reject) => {
      const timer = setTimeout(() => reject(new Error("Fixture did not start")), 5000);
      managed!.child.stdout.once("data", chunk => { clearTimeout(timer); resolvePids(JSON.parse(String(chunk))); });
    });
    assert.equal(managed.backend, "local");
    assert.equal((await processManager.stop(root, managed.control!.id, true)).status, "stopped");
    assert.deepEqual(pids.map(alive), [false, false]);
  } finally { await managed?.terminate(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test("timeout returns a completed failure and releases the process controller", async () => {
  const { root, runner, principal, events } = setup();
  try {
    // The deadline includes interpreter startup, which may consume the whole
    // budget under load. Verify timeout and cleanup independently of stdout.
    const result = await runner.run({ executable: process.execPath, arguments: ["-e", "setInterval(()=>{},1000)"], cwd: root, principal, constraints: { timeoutMs: 1000 } });
    assert.equal(result.timedOut, true); assert.notEqual(result.code, 0);
    const started = events.find(event => event.type === "started" && event.requestId === result.requestId);
    assert.ok(started?.pid);
    assert.equal(alive(started.pid), false);
    const failed = events.find(event => event.type === "failed" && event.requestId === result.requestId);
    assert.equal(failed?.errorCode, "TIMEOUT");
    assert.equal(failed?.pid, started.pid);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test("a finished root reclaims descendants holding its output pipes without waiting for the command limit", async () => {
  const { root, runner, principal } = setup();
  const script = `const {spawn}=require('node:child_process');const child=spawn(process.execPath,
    ['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});child.unref();console.log(child.pid);`;
  try {
    const result = await runner.run({ executable: process.execPath, cwd: root, principal,
      constraints: { timeoutMs: 15_000 }, arguments: ["-e", script] });
    assert.equal(result.code, 0);
    assert.equal(result.timedOut, false);
    const pid = Number(result.stdout.trim());
    assert.ok(Number.isInteger(pid) && pid > 0);
    for (let attempt = 0; attempt < 30 && alive(pid); attempt++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(alive(pid), false);
    assert.equal(processManager.list(root).total, 0);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test("stopping one busy command reports cancellation without stopping its neighbour", async () => {
  const { root, runner, principal } = setup();
  const control = new AbortController();
  try {
    const requests = ["one", "two"].map(sessionId => {
      let complete!: () => void;
      const ready = new Promise<void>(resolve => { complete = resolve; });
      const result = runner.run({ executable: process.execPath, cwd: root, principal,
        reason: sessionId, signal: control.signal, arguments: ["-e", "console.log('ready');setInterval(()=>{},1000)"], onData: complete });
      void result.catch(() => {});
      return { ready, result };
    });
    await Promise.all(requests.map(request => request.ready));
    const [one, two] = processManager.workspaceList(root).processes;
    assert.ok(one && two);
    await processManager.stop(root, one.id, true);
    const settled = await Promise.race(requests.map(request => request.result.catch(error => error.code)));
    assert.equal(settled, "PROCESS_STOPPED");
    assert.deepEqual(processManager.workspaceList(root).processes.map(row => row.id), [two.id]);
    control.abort();
    await Promise.allSettled(requests.map(request => request.result));
  } finally {
    control.abort();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("command execution budget pauses during its session's human input wait", async () => {
  const { root, runner, principal } = setup();
  // Interpreter startup can exceed the short execution budget on a busy host.
  // Start the human wait first and measure the response from the ready frame.
  const endWait = beginUserWait({ projectDir: root, sessionId: principal.sessionId });
  let response: NodeJS.Timeout | undefined;
  try {
    const result = await runner.run({ executable: process.execPath, cwd: root, principal, constraints: { timeoutMs: 1000 },
      signal: AbortSignal.timeout(15_000),
      arguments: ["-e", "process.stdout.write('ready');setTimeout(()=>process.stdout.write('done'),2200)"],
      onData: () => {
        if (response) return;
        response = setTimeout(endWait, 2000);
      }
    });
    assert.equal(result.timedOut, false, JSON.stringify(result));
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "readydone");
    assert.ok(result.durationMs >= 2000);
  } finally {
    clearTimeout(response); endWait();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("Windows Job memory enforcement prevents a target from writing its marker", { skip: process.platform !== "win32" }, async () => {
  const { root, runner, principal } = setup(); const marker = join(root, "must-not-exist");
  try {
    const result = await runner.run({ executable: process.execPath,
      arguments: ["-e", `require('node:fs').writeFileSync(${JSON.stringify(marker)},'executed')`], cwd: root, principal,
      constraints: { maxMemoryBytes: 4096 } });
    assert.notEqual(result.code, 0);
    assert.equal(existsSync(marker), false);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test("Windows supervisor rejects startup failure without unhandled stream errors", { skip: process.platform !== "win32" }, async () => {
  await assert.rejects(startWindowsJob({ executable: "pinory-command-that-does-not-exist.exe", arguments: [], env: process.env, readyToken: "PINORY_TEST_FAILURE" }), /CreateProcess/);
});

test("Windows Job enforces active process limit on target descendants", { skip: process.platform !== "win32" }, async () => {
  const { root, runner, principal } = setup(); const marker = join(root, "descendant-must-not-run");
  try {
    const childCode = `require('node:fs').writeFileSync(${JSON.stringify(marker)},'escaped')`;
    const result = await runner.run({ executable: process.execPath, cwd: root, principal, constraints: { maxProcesses: 1 },
      arguments: ["-e", `process.stdout.write('started');const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(childCode)}]); let reported=false;const report=()=>{if(!reported){reported=true;process.stdout.write('blocked')}};c.on('error',report);c.on('close',code=>{if(code!==0)report()});`] });
    assert.equal(existsSync(marker), false); assert.match(result.stdout, /^started/);
    assert.ok(result.stdout.includes("blocked") || result.code !== 0, `Unexpected descendant outcome: ${JSON.stringify(result)}`);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test("Windows Job closes and kills detached descendants when Node owner dies", { skip: process.platform !== "win32" }, async () => {
  const { root } = setup();
  const targetCode = "const c=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'}); console.log(JSON.stringify([process.pid,c.pid]));setInterval(()=>{},1000)";
  const script = `import {startWindowsJob} from ${JSON.stringify(new URL('./windows-job.ts', import.meta.url).href)}; const managed=await startWindowsJob({executable:process.execPath,arguments:['-e',${JSON.stringify(targetCode)}],cwd:${JSON.stringify(root)},env:process.env,readyToken:'PINORY_PARENT_DEATH_TEST'});managed.child.stdout.on('data',chunk=>process.stdout.write(chunk));`;
  const owner = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let pids: number[] = [];
  try {
    pids = await new Promise<number[]>((resolvePids, reject) => {
      let data = "", stderr = "";
      const timer = setTimeout(() => reject(new Error(`Owner fixture timed out: ${stderr}`)), 10_000);
      owner.stderr.on("data", chunk => { stderr += String(chunk); });
      owner.stdout.on("data", chunk => { data += String(chunk); if (data.includes("\n")) { clearTimeout(timer); resolvePids(JSON.parse(data.split("\n")[0])); } });
      owner.once("error", error => { clearTimeout(timer); reject(error); });
      owner.once("exit", code => { clearTimeout(timer); if (!data.includes("\n")) reject(new Error(`Owner exited ${code}: ${stderr}`)); });
    });
    owner.kill();
    for (let attempt = 0; attempt < 60 && pids.some(alive); attempt++) await new Promise(resolveWait => setTimeout(resolveWait, 50));
    assert.deepEqual(pids.map(alive), [false, false]);
  } finally {
    owner.kill(); for (const pid of pids) if (alive(pid)) try { process.kill(pid); } catch {}
    // Yield to libuv so process/pipe close events can release Windows directory
    // handles. Synchronous retries block those events after forced termination.
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

function alive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch { return false; } }
