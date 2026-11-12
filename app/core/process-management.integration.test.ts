import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const home = mkdtempSync(join(tmpdir(), "pinory-process-integration-home-"));
process.env.PINORY_HOME = home;
const { manageProcesses } = await import("./process-management.ts");
const { processManager: manager } = await import("./process-manager.ts");
const { ExecutionRunner } = await import("./security/runner.ts");
const { CapabilityBroker, createSystemPrincipal } = await import("./security/broker.ts");
const { createDefaultSecurityPolicy } = await import("./security/policy.ts");
const { writeProjectRuntimeSettings } = await import("./project-settings.ts");
const { clearSecurityRuntime } = await import("./security/runtime.ts");
const { projectContainers, projectContainerName } = await import("./security/sandbox/project-containers.ts");
const { resolveContainerRuntime, containerNodeRuntime } = await import("./security/sandbox/docker.ts");
const { runContainerCommand } = await import("./security/sandbox/container-command.ts");
const { callExtensionModuleJson, disposeExtensionModules } = await import("./extension-module-host.ts");
const { flushSecurityAuditLogs } = await import("./security/audit.ts");
after(async () => { clearSecurityRuntime(); await flushSecurityAuditLogs(); rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

test("native Linux ProcessManager samples and stops an owned process group without Docker", {
  timeout: 30000, skip: process.platform !== "linux" && !process.env.PINORY_TEST_WSL_DISTRIBUTION
    ? "Run on Linux or set PINORY_TEST_WSL_DISTRIBUTION" : false
}, async () => {
  const fixture = fileURLToPath(new URL("../../tests/fixtures/native-process-usage.mjs", import.meta.url));
  let command = process.execPath, args = ["--experimental-strip-types", fixture];
  if (process.platform === "win32") {
    const distribution = process.env.PINORY_TEST_WSL_DISTRIBUTION!;
    const { pathInWslMany } = await import("./security/sandbox/container-engine.ts");
    const [node, file] = await pathInWslMany([containerNodeRuntime().executable, fixture], distribution);
    command = "wsl.exe"; args = ["-d", distribution, "--", node!, "--experimental-strip-types", file!];
  }
  const result = await promisify(execFile)(command, args, { timeout: 25000, windowsHide: true });
  const value = JSON.parse(result.stdout.trim());
  assert.equal(value.platform, "linux"); assert.equal(value.childVisible, true); assert.equal(value.stopped, true);
  console.log(JSON.stringify({ nativeLinuxMetrics: value }));
});

for (const mode of ["host-unrestricted", "project-isolated"] as const) {
  test(`real process tool samples and reaps an owned command tree (${mode})`, {
    timeout: 90000, skip: mode === "project-isolated" && !process.env.PINORY_TEST_SUPERVISOR_IMAGE
      ? "Set PINORY_TEST_SUPERVISOR_IMAGE for Docker execution" : false
  }, async () => {
    const projectDir = mkdtempSync(join(tmpdir(), "pinory-process-command-"));
    writeProjectRuntimeSettings(projectDir, { executionMode: mode, approvalMode: "smart" });
    const principal = createSystemPrincipal({ projectPath: projectDir, projectId: projectDir, sessionId: "fixture", chain: [{ kind: "user", id: "fixture" }] });
    const policy = createDefaultSecurityPolicy([projectDir]); policy.defaults["process.exec"] = "allow";
    const runner = new ExecutionRunner(new CapabilityBroker({ policy }));
    const script = "const cp=require('node:child_process');const child=cp.spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',detached:process.platform==='win32'});console.log(JSON.stringify([process.pid,child.pid]));setInterval(()=>{},1000)";
    let managed: import("./security/runner.ts").ManagedExecutionProcess | undefined;
    try {
      managed = await runner.start({ executable: mode === "project-isolated" ? "node" : process.execPath, cwd: projectDir,
        arguments: ["-e", script], principal,
        constraints: { runner: mode === "project-isolated" ? "container" : "restricted-local", cwd: projectDir, roots: [projectDir],
          ...(mode === "project-isolated" ? { containerImage: process.env.PINORY_TEST_SUPERVISOR_IMAGE!, network: "deny" } : {}) } });
      const pids = await new Promise<number[]>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Command fixture did not become ready")), 10_000);
        managed!.child.stdout.once("data", chunk => { clearTimeout(timer); try { resolve(JSON.parse(String(chunk))); } catch (error) { reject(error); } });
      });
      const list = manager.list(projectDir);
      assert.equal(list.total, 1); const resource = list.processes[0]!;
      assert.equal(resource.id, managed.control!.id);
      assert.equal(resource.namespace, mode === "project-isolated" ? "container" : "host");
      const detail = await manageProcesses({ projectDir }, { action: "inspect", id: resource.id });
      assert.ok("usage" in detail && detail.usage && detail.usage.rssBytes! > 0, JSON.stringify(detail));
      const observedPids = "usage" in detail ? detail.usage?.processes?.map(process => process.pid) ?? [] : [];
      if (mode === "project-isolated") {
        assert.ok(observedPids.length >= 3, JSON.stringify(detail));
        assert.equal(resource.pid, undefined, "the Docker client PID must never masquerade as the workload PID");
      }
      const busy = await manageProcesses({ projectDir }, { action: "stop", id: resource.id });
      assert.equal("status" in busy && busy.status, "busy");
      const result = await manageProcesses({ projectDir }, { action: "stop", id: resource.id, cancelActive: true });
      assert.equal("status" in result && result.status, "stopped");
      assert.equal(manager.list(projectDir).total, 0);
      if (mode === "host-unrestricted") {
        for (const pid of pids) assert.equal(alive(pid), false, `PID ${pid} survived stop`);
      } else {
        const engine = resolveContainerRuntime(); assert.ok(engine);
        const query = "const fs=require('node:fs');console.log(JSON.stringify(JSON.parse(process.argv[1]).filter(pid=>{try{const s=fs.readFileSync('/proc/'+pid+'/stat','utf8');return s.slice(s.lastIndexOf(') ')+2).split(' ')[0]!=='Z'}catch{return false}})))";
        const after = await runContainerCommand(engine, ["exec", projectContainerName(projectDir), containerNodeRuntime().target, "-e", query, JSON.stringify(observedPids)], 5000);
        assert.equal(after.code, 0, after.stderr); assert.deepEqual(JSON.parse(after.stdout!), []);
      }
      await assert.rejects(manager.inspect(projectDir, resource.id), /已失效/);
    } finally {
      await managed?.terminate();
      if (mode === "project-isolated") await projectContainers.removeProject(projectDir);
      clearSecurityRuntime(projectDir); await flushSecurityAuditLogs();
      rmSync(projectDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
}

test("stopping one real module Worker preserves its shared project process and peer", { timeout: 60000 }, async t => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-process-module-"));
  const call = async (id: string) => {
    const packagePath = join(projectDir, ".pi/apps", id);
    return await callExtensionModuleJson({ projectDir, packagePath, extensionId: id, extensionKind: "app",
      entry: join(packagePath, "runtime.mjs"), handler: "read", mode: "json", context: { projectDir } }, {}) as { pid: number; child: number };
  };
  try {
    writeProjectRuntimeSettings(projectDir, { executionMode: "host-unrestricted", approvalMode: "smart" });
    for (const id of ["one", "two"]) {
      const packagePath = join(projectDir, ".pi/apps", id); mkdirSync(packagePath, { recursive: true });
      writeFileSync(join(packagePath, "app.json"), JSON.stringify({ id, name: id, mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost/mcp" } } },
        apps: [{ id: "main", label: id, entry: "ui.html", instanceScope: "project", server: "main", resourceUri: `ui://${id}/main.html` }] }));
      writeFileSync(join(packagePath, "ui.html"), "<html>fixture</html>");
      writeFileSync(join(packagePath, "runtime.mjs"), `import {spawn} from 'node:child_process';let child;
        export function read(){child??=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});return {pid:process.pid,child:child.pid}}`);
    }
    const first = await call("one"), peer = await call("two");
    assert.equal(first.pid, peer.pid);
    const list = manager.list(projectDir); assert.equal(list.total, 2);
    const one = list.processes.find(p => p.extension?.id === "one")!, two = list.processes.find(p => p.extension?.id === "two")!;
    assert.ok(one.threadId); assert.ok(two.threadId); assert.notEqual(one.threadId, two.threadId);
    const detail = await manager.inspect(projectDir, one.id);
    assert.equal(detail.usage?.sharedWithOtherWorkers, true);
    const { WorkerRpc } = await import("./security/worker-rpc.ts");
    const original = WorkerRpc.prototype.call;
    let failClose = true;
    t.mock.method(WorkerRpc.prototype, "call", function (this: InstanceType<typeof WorkerRpc>, ...args: Parameters<typeof original>) {
      if (args[0] === "project.worker.close" && failClose) { failClose = false; return Promise.reject(new Error("close acknowledgement unavailable")); }
      return original.apply(this, args);
    });
    await assert.rejects(manageProcesses({ projectDir }, { action: "stop", id: one.id }), /close acknowledgement/);
    assert.equal(manager.list(projectDir).processes.find(p => p.id === one.id)!.state, "stop_failed");
    assert.ok(alive(peer.pid)); assert.ok(alive(peer.child));
    await manageProcesses({ projectDir }, { action: "stop", id: one.id });
    await until(() => !alive(first.child));
    assert.ok(alive(peer.pid)); assert.ok(alive(peer.child));
    assert.equal((await call("two")).pid, peer.pid);
    assert.equal(manager.list(projectDir).total, 1);
    await manager.stop(projectDir, two.id);
    await until(() => !alive(peer.pid) && !alive(peer.child));
    assert.equal(manager.list(projectDir).total, 0);
  } finally {
    await disposeExtensionModules(undefined, projectDir); clearSecurityRuntime(projectDir); await flushSecurityAuditLogs();
    rmSync(projectDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

for (const mode of ["host-unrestricted", "project-isolated"] as const) test(`Core stop releases actual browser processes and preserves the Profile (${mode})`, {
  timeout: 120000, skip: process.env.PINORY_BROWSER_E2E !== "1" || mode === "project-isolated" && !process.env.PINORY_TEST_SUPERVISOR_IMAGE
}, async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-process-browser-"));
  const previousImage = process.env.PINORY_CONTAINER_IMAGE;
  if (process.env.PINORY_TEST_SUPERVISOR_IMAGE) process.env.PINORY_CONTAINER_IMAGE = process.env.PINORY_TEST_SUPERVISOR_IMAGE;
  const { browserCall, stopBrowserServices } = await import("../builtin-apps/browser/service.ts");
  const call = async (name: string, args = {}) => {
    const result = await browserCall(projectDir, name, args); assert.equal(result.isError, false, JSON.stringify(result));
    return result.structuredContent as any;
  };
  try {
    writeProjectRuntimeSettings(projectDir, { executionMode: mode, approvalMode: "smart" });
    await call("account_save", { accountId: "default", mode: "fingerprint", fingerprintSeed: 127041, gpuMode: "real", disableSpoofing: ["canvas"], confirm: true });
    await call("browser_launch", { session: "first", accountId: "default", url: "about:blank", headed: false, confirm: true });
    const accountFile = join(projectDir, ".pi/data/app.pinory-browser/accounts.json");
    const accountBefore = readFileSync(accountFile, "utf8");
    const process = manager.list(projectDir).processes.find(p => p.extension?.id === "pinory-browser" && p.kind === "service");
    assert.ok(process);
    const usage = await manager.inspect(projectDir, process.id); assert.equal(usage.usage?.state, "running");
    await manageProcesses({ projectDir }, { action: "stop", id: process.id });
    assert.equal(manager.list(projectDir).processes.some(p => p.id === process.id), false);
    assert.equal(readFileSync(accountFile, "utf8"), accountBefore);
    const restarted = await call("browser_launch", { session: "second", accountId: "default", url: "about:blank", headed: false, viewport: { width: 1000, height: 700 }, confirm: true });
    assert.ok(restarted.pid);
    assert.notEqual(manager.list(projectDir).processes.find(p => p.extension?.id === "pinory-browser" && p.kind === "service")!.id, process.id);
  } finally {
    await stopBrowserServices(projectDir);
    if (mode === "project-isolated") await projectContainers.removeProject(projectDir);
    clearSecurityRuntime(projectDir); await flushSecurityAuditLogs();
    rmSync(projectDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    if (previousImage === undefined) delete process.env.PINORY_CONTAINER_IMAGE; else process.env.PINORY_CONTAINER_IMAGE = previousImage;
  }
});

function alive(pid: number) { try { process.kill(pid, 0); return true; } catch { return false; } }
async function until(check: () => boolean) {
  const deadline = Date.now() + 6000;
  while (!check()) { assert.ok(Date.now() < deadline, "Owned processes did not exit"); await delay(20); }
}
