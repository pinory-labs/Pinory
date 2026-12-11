import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CapabilityBroker, createSystemPrincipal } from "../broker.ts";
import { createDefaultSecurityPolicy, mergeConstraints } from "../policy.ts";
import { ExecutionRunner, RunnerUnavailableError, stopManagedExecutions } from "../runner.ts";
import { planExtensionCodeMounts, RunnerWorker } from "../worker-client.ts";
import { planExtensionDataAccess } from "../directory-access.ts";
import { sandboxRuntimeMounts } from "./runtime-mounts.ts";
import { dataMountTarget } from "./mount-identity.ts";
import { getRunnerCapabilities, getSandboxAdapter, registerSandboxAdapter, resolveBackend } from "./registry.ts";
import { checkSandboxRunner, isSandboxRunnerPrepared, runnerConfigurationStatus } from "../runner-probe.ts";
import { RunnerConfigStore, runnerConfigStore } from "../runner-config.ts";
import type { SandboxAdapter, SandboxProcess, SandboxStartContext } from "./types.ts";

class SdkProcess extends EventEmitter implements SandboxProcess {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  finish(code: number | null, signal: NodeJS.Signals | null = null) {
    this.exitCode = code; this.signalCode = signal;
    this.stdout.end(); this.stderr.end(); this.stdin.destroy();
    this.emit("exit", code, signal);
    setImmediate(() => this.emit("close", code, signal));
  }
}

function fixture(id: string, hold = false) {
  const calls = { started: 0, terminated: 0, cleaned: 0, context: undefined as SandboxStartContext | undefined };
  const adapter: SandboxAdapter = {
    id, label: "Test SDK", platforms: [process.platform], isolation: "sandbox", priority: 100,
    setup: "Configure the SDK.", layout: { filesystem: "mapped", dependencies: "environment", nodeExecutable: "node", compiledWorker: true, mountHostRuntime: false },
    features: () => ({ filesystem: true, network: true, memory: false, processes: false }),
    detect: () => ({ available: true }),
    start: async context => {
      calls.started++; calls.context = context;
      const process = new SdkProcess(); process.stdout.pause();
      if (!hold) setImmediate(() => { process.stdout.write("sdk-output"); process.stderr.write("sdk-error"); process.finish(7); });
      return { process, terminate: async () => { calls.terminated++; process.finish(null, "SIGTERM"); }, cleanup: async () => { calls.cleaned++; } };
    }
  };
  return { adapter, calls };
}

function runnerFixture(strict = false) {
  const root = mkdtempSync(join(tmpdir(), "pinory-adapter-test-"));
  const policy = createDefaultSecurityPolicy([root]);
  if (strict) policy.runner = { defaultBackend: "isolated-strict" };
  const broker = new CapabilityBroker({ policy });
  const principal = createSystemPrincipal({ projectId: root, projectPath: root, sessionId: "adapter", chain: [{ kind: "user", id: "adapter-user" }] });
  broker.addGrant({ scope: "session", sessionId: "adapter", principalId: "adapter-user", capability: "process.exec", effect: "allow" });
  return { root, policy, broker, principal, runner: new ExecutionRunner(broker), dispose: () => rmSync(root, { recursive: true, force: true }) };
}

test("an idle extension Worker is a persistent service, leaving actual requests to own task activity", async () => {
  const { adapter, calls } = fixture("test-persistent-worker", true), unregister = registerSandboxAdapter(adapter), f = runnerFixture();
  let worker: RunnerWorker | undefined;
  try {
    const request = { capability: "process.exec" as const, operation: "execute", principal: f.principal, resource: { kind: "command" as const, executable: "node", cwd: f.root } };
    const decision = f.broker.assert(request);
    const constraints = { ...decision.snapshot.effectiveConstraints, runner: adapter.id };
    worker = await RunnerWorker.start(f.broker, { request, result: { ...decision, snapshot: { ...decision.snapshot, effectiveConstraints: constraints } } },
      { executable: "node", args: [], cwd: f.root, mounts: [], projectDir: f.root, backend: adapter.id }, async () => {});
    assert.equal(calls.context?.persistentService, true);
    await worker.close();
    assert.equal(calls.cleaned, 1);
  } finally { await worker?.close(); unregister(); f.dispose(); }
});

test("RunnerWorker preserves stderr and exit status when container stdout closes first", async () => {
  const { adapter } = fixture("test-worker-exit-order", true);
  adapter.start = async () => {
    const process = new SdkProcess(); process.stdout.pause();
    setImmediate(() => {
      process.stderr.write("bwrap failed to mount worker\n");
      process.stdout.end();
      setTimeout(() => process.finish(127), 25);
    });
    return { process, terminate: async () => { process.finish(null, "SIGTERM"); }, cleanup: async () => {} };
  };
  const unregister = registerSandboxAdapter(adapter), f = runnerFixture();
  let worker: RunnerWorker | undefined;
  try {
    const request = { capability: "process.exec" as const, operation: "execute", principal: f.principal,
      resource: { kind: "command" as const, executable: "node", cwd: f.root } };
    const decision = f.broker.assert(request);
    const constraints = { ...decision.snapshot.effectiveConstraints, runner: adapter.id };
    const authorization = { request, result: { ...decision, snapshot: { ...decision.snapshot, effectiveConstraints: constraints } } };
    worker = await RunnerWorker.start(f.broker, authorization,
      { executable: "node", args: [], cwd: f.root, mounts: [], projectDir: f.root, backend: adapter.id }, async () => {});
    await assert.rejects(worker.rpc.call("probe"), error => {
      if (!(error instanceof Error) || error.name !== "WorkerProcessExitedError") return false;
      const details = error as Error & { exitCode?: number; stderr?: string; backend?: string };
      return details.exitCode === 127 && /code=127/.test(error.message)
        && !/bwrap failed/.test(error.message) && details.backend === adapter.id;
    });
  } finally { await worker?.close(); unregister(); f.dispose(); }
});

test("a newly registered SDK sandbox adapter runs through the common Runner", async () => {
  const { adapter, calls } = fixture("test-sdk"); const unregister = registerSandboxAdapter(adapter), f = runnerFixture();
  const secretName = "PINORY_TEST_HOST_SECRET_TOKEN", previous = process.env[secretName]; process.env[secretName] = "must-not-inherit";
  try {
    const result = await f.runner.run({ executable: "node", arguments: ["worker.js"], cwd: f.root, principal: f.principal,
      constraints: { runner: adapter.id, network: "deny", allowedEnvironment: [secretName, "APPROVED"] }, env: { APPROVED: "ok" },
      readOnlyMounts: [{ source: f.root, target: "/pinory/code" }] });
    assert.equal(result.backend, adapter.id); assert.equal(result.code, 7);
    assert.equal(result.stdout, "sdk-output"); assert.equal(result.stderr, "sdk-error"); assert.equal(calls.cleaned, 1);
    assert.equal(calls.context?.env[secretName], undefined); assert.equal(calls.context?.env.APPROVED, "ok");
    assert.equal(calls.context?.constraints.runner, adapter.id); assert.equal(calls.context?.constraints.network, "deny");
    assert.equal(calls.context?.readOnlyMounts?.[0].target, "/pinory/code");
    assert.ok(getRunnerCapabilities().some(item => item.backend === adapter.id && item.selectable));
    assert.ok(planExtensionCodeMounts(f.root, adapter.id).every(mount => !mount.target.endsWith("node_modules")));
    assert.equal(planExtensionDataAccess({ project: f.root }, adapter.id).data.project, dataMountTarget(f.root, "project"));
  } finally { if (previous === undefined) delete process.env[secretName]; else process.env[secretName] = previous; unregister(); f.dispose(); }
});

test("the common Runner supplies runtime mounts and preserves approved writable component mounts", async () => {
  const { adapter, calls } = fixture("test-sdk-runtime"), unregister = registerSandboxAdapter(adapter), f = runnerFixture();
  adapter.layout = { ...adapter.layout, runtimeComponents: ["commands"] };
  try {
    const runtimeMounts = sandboxRuntimeMounts(adapter.id);
    assert.ok(runtimeMounts.length > 0);
    await f.runner.run({ executable: "node", cwd: f.root, principal: f.principal, constraints: { runner: adapter.id } });
    for (const mount of runtimeMounts) assert.ok(calls.context?.readOnlyMounts?.some(item => item.source === mount.source && item.target === mount.target));
    await f.runner.run({ executable: "node", cwd: f.root, principal: f.principal, constraints: { runner: adapter.id }, writableMounts: runtimeMounts });
    assert.ok(runtimeMounts.every(mount => !calls.context?.readOnlyMounts?.some(item => item.target === mount.target)));
    assert.deepEqual(calls.context?.writableMounts, runtimeMounts);
  } finally { unregister(); f.dispose(); }
});

test("project package aliases are writable while outside package aliases stay read-only", async () => {
  const { adapter, calls } = fixture("test-sdk-project-code"), unregister = registerSandboxAdapter(adapter), f = runnerFixture();
  try {
    for (const inside of [true, false]) {
      const packagePath = inside ? join(f.root, ".pi", "apps", "fixture") : join(tmpdir(), "pinory-outside-package");
      const capability = { capability: "process.exec" as const, operation: "execute", principal: f.principal, resource: { kind: "command" as const, executable: "node", cwd: f.root } };
      const result = f.broker.assert(capability);
      const constraints = { ...result.snapshot.effectiveConstraints, runner: adapter.id, extensionStorage: { id: "fixture", kind: "app" as const, packagePath, data: {} } };
      const alias = { source: packagePath, target: "/pinory/resources/extensions/plugin" };
      await f.runner.run({ executable: "node", cwd: f.root, readOnlyMounts: [alias], authorization: { request: capability,
        result: { ...result, snapshot: { ...result.snapshot, effectiveConstraints: constraints } } } });
      assert.equal(calls.context?.writableMounts?.some(item => item.target === alias.target) ?? false, inside);
      assert.equal(calls.context?.readOnlyMounts?.some(item => item.target === alias.target) ?? false, !inside);
    }
  } finally { unregister(); f.dispose(); }
});

test("timeouts and aborts terminate the SDK workload; cleanup and repeated stop run once", async () => {
  for (const mode of ["timeout", "abort", "stop"] as const) {
    const { adapter, calls } = fixture(`test-sdk-${mode}`, true), unregister = registerSandboxAdapter(adapter), f = runnerFixture();
    try {
      const request = { executable: "node", cwd: f.root, principal: f.principal, constraints: { runner: adapter.id, timeoutMs: 25 } };
      if (mode === "stop") {
        const managed = await f.runner.start(request);
        assert.equal(managed.child.pid, undefined);
        await Promise.all([managed.terminate(), managed.terminate(), managed.cleanup()]);
      } else {
        const controller = new AbortController();
        const result = f.runner.run({ ...request, signal: controller.signal });
        if (mode === "abort") setImmediate(() => controller.abort());
        assert.equal((await result).timedOut, mode === "timeout");
      }
      assert.equal(calls.terminated, 1, mode); assert.equal(calls.cleaned, 1, mode);
    } finally { unregister(); f.dispose(); }
  }
});

test("a boundary transition preserves the execution start that initiated it", async () => {
  const { adapter } = fixture("test-boundary-owner", true), unregister = registerSandboxAdapter(adapter), f = runnerFixture();
  adapter.start = async () => {
    await stopManagedExecutions(f.root, { preservePendingStarts: true });
    const process = new SdkProcess(); process.stdout.pause();
    return { process, terminate: async () => process.finish(null, "SIGTERM"), cleanup: async () => {} };
  };
  let managed: Awaited<ReturnType<ExecutionRunner["start"]>> | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    managed = await Promise.race([
      f.runner.start({ executable: "node", cwd: f.root, principal: f.principal, constraints: { runner: adapter.id } }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("boundary owner deadlocked while stopping executions")), 1000); })
    ]);
    assert.ok(managed);
  } finally { clearTimeout(timer); await managed?.terminate(); unregister(); f.dispose(); }
});

test("boundary revocation waits for a pending adapter start and stops only the affected project", async () => {
  const { adapter, calls } = fixture("test-sdk-revoke", true), unregister = registerSandboxAdapter(adapter), f = runnerFixture();
  const other = runnerFixture();
  let release!: () => void;
  let markEntered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<void>(resolve => { markEntered = resolve; });
  const start = adapter.start;
  adapter.start = async context => { if (context.projectDir === f.root) { markEntered(); await gate; } return start(context); };
  let independent: Awaited<ReturnType<ExecutionRunner["start"]>> | undefined;
  try {
    independent = await other.runner.start({ executable: "node", cwd: other.root, principal: other.principal, constraints: { runner: adapter.id } });
    const pending = f.runner.start({ executable: "node", cwd: f.root, principal: f.principal, constraints: { runner: adapter.id } });
    const rejected = assert.rejects(pending, /边界正在更新/);
    await entered;
    const stopping = stopManagedExecutions(f.root);
    await assert.rejects(f.runner.start({ executable: "node", cwd: f.root, principal: f.principal }), /边界正在更新/);
    release();
    await Promise.all([stopping, rejected]);
    assert.equal(calls.terminated, 1); assert.equal(calls.cleaned, 1);
    assert.equal(independent.child.exitCode, null);
  } finally { release(); await independent?.terminate(); unregister(); f.dispose(); other.dispose(); }
});

test("unsupported constraints, unavailable environments, unknown IDs and denied authorization never start a workload", async () => {
  const { adapter, calls } = fixture("test-sdk-reject"), unregister = registerSandboxAdapter(adapter), f = runnerFixture();
  try {
    for (const extra of [{ maxMemoryBytes: 1024 }, { maxProcesses: 2 }, { network: "proxy" as const }])
      await assert.rejects(f.runner.run({ executable: "node", cwd: f.root, principal: f.principal, constraints: { runner: adapter.id, ...extra } }), RunnerUnavailableError);
    adapter.detect = () => ({ available: false, reason: "SDK is offline" });
    await assert.rejects(f.runner.run({ executable: "node", cwd: f.root, principal: f.principal, constraints: { runner: adapter.id } }), /SDK is offline/);
    await assert.rejects(f.runner.run({ executable: "node", cwd: f.root, principal: f.principal, constraints: { runner: "not-registered" } }), /not-registered/);
    adapter.detect = () => ({ available: true });
    f.broker.addGrant({ scope: "session", sessionId: "adapter", principalId: "adapter-user", capability: "process.exec", effect: "deny" });
    await assert.rejects(f.runner.run({ executable: "node", cwd: f.root, principal: f.principal, constraints: { runner: adapter.id } }));
    assert.equal(calls.started, 0);
  } finally { unregister(); f.dispose(); }
});

test("a host adapter cannot satisfy strict policy or claim isolation without enforcing both boundaries", { timeout: 5_000 }, async () => {
  const { adapter, calls } = fixture("test-sdk-host"), f = runnerFixture(true);
  const originalRead = runnerConfigStore.read;
  adapter.features = () => ({ filesystem: false, network: false, memory: false, processes: false });
  assert.throws(() => registerSandboxAdapter(adapter), /file and network/);
  adapter.isolation = "host"; const unregister = registerSandboxAdapter(adapter);
  try {
    runnerConfigStore.read = () => ({ runtime: "auto", image: "", backend: adapter.id, network: "bridge", dnsServers: [], probeTarget: "" });
    assert.equal(mergeConstraints(f.policy, { capability: "process.exec", operation: "execute", principal: f.principal, constraints: { runner: adapter.id } }).runner, "isolated-strict");
    assert.equal(mergeConstraints(f.policy, { capability: "process.exec", operation: "execute", principal: f.principal, constraints: { runner: "macos-sandbox" } }).runner, "isolated-strict");
    await assert.rejects(f.runner.run({ executable: "node", principal: f.principal, cwd: f.root, constraints: { runner: adapter.id, network: "deny" } }));
    assert.equal(calls.started, 0);
    assert.throws(() => registerSandboxAdapter(adapter), /duplicate/);
  } finally { runnerConfigStore.read = originalRead; unregister(); f.dispose(); }
});

test("strict project isolation always uses the container and never falls back", () => {
  const f = runnerFixture(), container = getSandboxAdapter("container"), linux = getSandboxAdapter("linux-sandbox");
  const store = new RunnerConfigStore(join(f.root, "runner.json"));
  const originalRead = runnerConfigStore.read;
  const originalContainerDetect = container.detect, originalLinuxDetect = linux.detect;
  try {
    store.save({ runtime: "auto", image: "", backend: "auto" });
    runnerConfigStore.read = () => store.read();
    container.detect = () => ({ available: true });
    linux.detect = () => ({ available: true });
    assert.equal(resolveBackend("isolated-strict", {}, f.root), "container");
    store.save({ runtime: "auto", image: "", backend: "linux-sandbox" });
    assert.throws(() => resolveBackend("isolated-strict", {}, f.root), /三端项目隔离统一使用 Docker 容器/);
    store.save({ runtime: "auto", image: "", backend: "container" });
    container.detect = () => ({ available: false, reason: "offline" });
    assert.throws(() => resolveBackend("isolated-strict", {}, f.root), /offline/);
    assert.equal(getRunnerCapabilities().find(item => item.backend === "isolated-strict")?.available, false);
  } finally {
    container.detect = originalContainerDetect; linux.detect = originalLinuxDetect;
    runnerConfigStore.read = originalRead; f.dispose();
  }
});

test("missing Docker reports the container setup cause without trying another isolation backend", async () => {
  const originalRead = runnerConfigStore.read, container = getSandboxAdapter("container"), originalDetect = container.detect;
  try {
    runnerConfigStore.read = () => ({ runtime: "auto", image: "", backend: "auto", network: "bridge", dnsServers: [], probeTarget: "" });
    container.detect = () => ({ available: false, reason: "Docker is offline" });
    assert.throws(() => resolveBackend("isolated-strict", {}, process.cwd()), error => {
      assert.ok(error instanceof RunnerUnavailableError);
      assert.match(error.reason!, /Docker is offline/);
      return true;
    });
    const status = runnerConfigurationStatus();
    assert.equal(status.strictConfigured, false);
    assert.match(status.reason!, /Docker is offline/);
    assert.doesNotMatch(status.reason!, /isolated-strict/);
    const result = await checkSandboxRunner();
    assert.equal(result.ready, false);
    assert.equal(isSandboxRunnerPrepared(), false);
    assert.equal(result.stage, "configuration");
    assert.match(result.message, /Docker is offline/);
    assert.doesNotMatch(result.message, /isolated-strict/);
  } finally {
    container.detect = originalDetect;
    runnerConfigStore.read = originalRead;
  }
});
