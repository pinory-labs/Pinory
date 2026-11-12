import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { CapabilityBroker, createSystemPrincipal } from "./broker.ts";
import { createDefaultSecurityPolicy } from "./policy.ts";
import { ExecutionRunner, type ManagedExecutionProcess } from "./runner.ts";
import { RunnerPiStdioTransport } from "./stdio-transport.ts";
import { processManager as manager } from "../process-manager.ts";

function fixture(terminate: () => Promise<void>) {
  const projectDir = process.cwd();
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([projectDir]) });
  const principal = createSystemPrincipal({ projectId: projectDir, projectPath: projectDir, sessionId: "stdio-race",
    chain: [{ kind: "user", id: "stdio-test" }] });
  broker.addGrant({ scope: "session", effect: "allow", capability: "mcp.connect", principalId: "stdio-test", sessionId: "stdio-race" });
  const request = { capability: "mcp.connect" as const, operation: "stdio.start", principal,
    resource: { kind: "command" as const, executable: process.execPath, cwd: projectDir } };
  const child = Object.assign(new EventEmitter(), { pid: 101, exitCode: null, signalCode: null, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() }) as ManagedExecutionProcess["child"];
  const managed: ManagedExecutionProcess = { child, requestId: "stdio-race", backend: "host", startedAt: Date.now(), terminate, cleanup: async () => {} };
  const transport = new RunnerPiStdioTransport({ broker, projectDir, command: process.execPath,
    authorization: { request, result: broker.assert(request) } });
  return { transport, managed, child };
}

test("closing during stdio startup retains a late process when its first termination fails", async t => {
  let terminateCalls = 0;
  const { transport, managed } = fixture(async () => { if (++terminateCalls === 1) throw new Error("fixture stop failure"); });
  let completeStart!: (managed: ManagedExecutionProcess) => void;
  const ready = new Promise<ManagedExecutionProcess>(resolve => { completeStart = resolve; });
  t.mock.method(ExecutionRunner.prototype, "start", () => ready);
  let closes = 0;
  transport.onClose(() => { closes++; });
  const startupRejected = assert.rejects(transport.start(), /fixture stop failure/);
  const closing = transport.close();
  completeStart(managed);
  await Promise.all([startupRejected, closing]);
  assert.equal(terminateCalls, 2, "close must retry cleanup of the same late process");
  assert.equal(transport.pid, undefined);
  await transport.close();
  assert.equal(terminateCalls, 2, "successful cleanup is idempotent");
  assert.equal(closes, 1);
  await assert.rejects(transport.start(), /transport is closed/);
});

test("an unexpected stdio exit preserves its diagnostic and close waits for cleanup", async t => {
  let completeCleanup!: () => void;
  const cleanup = new Promise<void>(resolve => { completeCleanup = resolve; });
  let terminateCalls = 0;
  const { transport, managed, child } = fixture(async () => { terminateCalls++; await cleanup; });
  t.mock.method(ExecutionRunner.prototype, "start", async () => managed);
  const closes: Array<Error | undefined> = [];
  transport.onClose(error => { closes.push(error); });
  await transport.start();
  assert.equal(transport.pid, 101);
  child.emit("close", 7, null);
  let cleaned = false;
  const closing = transport.close().then(() => { cleaned = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(cleaned, false, "protocol closure must not bypass process cleanup");
  assert.equal(terminateCalls, 1);
  completeCleanup();
  await closing;
  assert.equal(closes.length, 1);
  assert.equal(closes[0]?.name, "WorkerProcessExitedError");
  assert.equal((closes[0] as Error & { exitCode: number }).exitCode, 7);
  assert.equal(transport.pid, undefined);
  await transport.close();
  assert.equal(terminateCalls, 1);
});

test("invalid stdio output follows the same managed cleanup path without replay", async t => {
  let terminateCalls = 0;
  const { transport, managed, child } = fixture(async () => { terminateCalls++; });
  t.mock.method(ExecutionRunner.prototype, "start", async () => managed);
  const errors: Error[] = [], closes: Array<Error | undefined> = [];
  transport.onError(error => { errors.push(error); });
  transport.onClose(error => { closes.push(error); });
  await transport.start();
  child.stdout.emit("data", "not-json\n");
  assert.equal(closes.length, 1, "a protocol failure must initiate managed closure");
  assert.equal(closes[0], errors[0]);
  assert.equal(transport.pid, undefined);
  await transport.close();
  assert.equal(terminateCalls, 1);
  await assert.rejects(transport.send({ jsonrpc: "2.0", id: 1, method: "must-not-replay" } as never), /not running/);
});

test("process inventory distinguishes pending MCP work from an idle open transport", async t => {
  const { transport, managed, child } = fixture(async () => {});
  const control = manager.register({ projectDir: process.cwd(), kind: "command", label: "fixture", backend: "host", target: { kind: "native", pid: 101 },
    activity: () => ({ busy: true }), stop: async () => {} });
  managed.control = control;
  t.after(() => control.unregister());
  t.mock.method(ExecutionRunner.prototype, "start", async () => managed);
  const status = () => manager.list(process.cwd()).processes.find(p => p.id === control.id)!.activity;
  await transport.start();
  assert.deepEqual(status(), { busy: false, requests: 0 });
  await transport.send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {} } as never);
  assert.deepEqual(status(), { busy: true, requests: 1 });
  child.stdout.emit("data", '{"jsonrpc":"2.0","id":1,"result":{}}\n');
  assert.deepEqual(status(), { busy: false, requests: 0 });
  child.stdout.emit("data", '{"jsonrpc":"2.0","id":1,"method":"sampling/createMessage","params":{}}\n');
  assert.deepEqual(status(), { busy: true, requests: 1 });
  await transport.send({ jsonrpc: "2.0", id: 1, result: {} } as never);
  assert.deepEqual(status(), { busy: false, requests: 0 });
  await transport.close();
});

test("pending MCP accounting is bounded even when a server floods unanswered requests", async t => {
  let stops = 0;
  const { transport, managed, child } = fixture(async () => { stops++; });
  t.mock.method(ExecutionRunner.prototype, "start", async () => managed);
  const errors: Error[] = []; transport.onError(error => errors.push(error));
  await transport.start();
  for (let id = 0; id <= 1024; id++) child.stdout.emit("data", JSON.stringify({ jsonrpc: "2.0", id, method: "sampling/createMessage", params: {} }) + "\n");
  await transport.close();
  assert.equal(stops, 1); assert.match(errors[0]!.message, /pending requests/);
});
