import { performance } from "node:perf_hooks";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Run with node --expose-gc --experimental-strip-types. No provider requests.
const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const temporary = mkdtempSync(join(workspace, ".tmp-security-benchmark-"));
process.env.PINORY_HOME = join(temporary, "host");
const projectDir = join(temporary, "project");
mkdirSync(projectDir);
const report = { measuredAt: new Date().toISOString(), platform: process.platform, node: process.version,
  samples: 1000, timings: {}, memory: {}, runner: {}, limitations: [
    "Microbenchmark, not end-to-end chat throughput; no model requests or tokens.",
    "Heap deltas after GC exclude child processes, frontend and container runtime.",
    "Container and other OS backends are not benchmarked on this host."
  ] };

const { CapabilityBroker, createSystemPrincipal } = await import("../../app/core/security/broker.ts");
const { createDefaultSecurityPolicy } = await import("../../app/core/security/policy.ts");
const { ApprovalQueue } = await import("../../app/core/security/approval.ts");
const { createJsonlAuditSink } = await import("../../app/core/security/audit.ts");
const { createJsonGrantStore } = await import("../../app/core/security/store.ts");
const { authorizeExecutionAsync } = await import("../../app/core/execution-policy.ts");
const { clearSecurityRuntime } = await import("../../app/core/security/runtime.ts");
const { ExecutionRunner } = await import("../../app/core/security/runner.ts");
const policy = createDefaultSecurityPolicy();
policy.defaults["process.exec"] = "allow";
const request = { capability: "process.exec", operation: "execute",
  principal: createSystemPrincipal({ projectId: projectDir, projectPath: projectDir, sessionId: "benchmark",
    chain: [{ kind: "user", id: "benchmark" }] }),
  resource: { kind: "command", executable: process.execPath, arguments: ["--version"], cwd: projectDir } };

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return { samples: values.length, meanMs: values.reduce((a, b) => a + b, 0) / values.length,
    p50Ms: sorted[Math.floor(sorted.length * .5)], p95Ms: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * .95))] };
}
async function measure(action, count = 1000, warmup = 50) {
  for (let i = 0; i < warmup; i++) await action();
  const values = [];
  for (let i = 0; i < count; i++) { const start = performance.now(); await action(); values.push(performance.now() - start); }
  return stats(values);
}
function heap() { global.gc?.(); return process.memoryUsage().heapUsed; }
function directCommand() {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, ["-e", "process.exit(0)"], { cwd: projectDir, windowsHide: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolveRun() : reject(new Error(`Fixture exited ${code}`)));
  });
}

try {
  const inMemory = new CapabilityBroker({ policy });
  report.timings.brokerWithoutAudit = await measure(() => inMemory.authorize(request));
  const audited = new CapabilityBroker({ policy, audit: createJsonlAuditSink(join(temporary, "audit.jsonl")) });
  report.timings.brokerWithTwoAuditEvents = await measure(() => audited.authorize(request));
  report.timings.compatibilityAuthorization = await measure(() => authorizeExecutionAsync({
    projectDir, capability: "command-execute", source: "rpc", operation: "bash", command: "node --version", sessionId: "benchmark"
  }));
  const approvalBroker = new CapabilityBroker({ grantStore: createJsonGrantStore(join(temporary, "approvals.grants.json")) });
  const approvalQueue = new ApprovalQueue(approvalBroker);
  report.timings.approveOnce = await measure(async () => {
    const pending = approvalQueue.request(request);
    approvalQueue.approve(approvalQueue.list()[0].id, "once");
    await pending;
  }, 300, 20);

  if (global.gc) {
    const before = heap();
    const projects = Array.from({ length: 1000 }, () => ({ broker: new CapabilityBroker({ policy: createDefaultSecurityPolicy() }), queue: null }));
    for (const item of projects) item.queue = new ApprovalQueue(item.broker);
    const retained = heap() - before;
    report.memory.projectKernels = { count: projects.length, retainedHeapBytes: retained, bytesPerKernel: retained / projects.length };
    // Keep objects reachable through the measurement.
    report.memory.projectKernels.liveKernels = projects.length;
    const queue = new ApprovalQueue(new CapabilityBroker());
    const beforePending = heap();
    const waiting = Array.from({ length: 1000 }, (_, i) => queue.request({ ...request,
      resource: { kind: "command", executable: "node", arguments: [String(i)], cwd: projectDir } }));
    const pendingBytes = heap() - beforePending;
    report.memory.thousandPendingApprovals = { count: queue.list().length, retainedHeapBytes: pendingBytes, bytesPerApproval: pendingBytes / waiting.length };
    for (const item of queue.list()) queue.deny(item.id);
    await Promise.all(waiting);
  }

  const runner = new ExecutionRunner(inMemory);
  const start = performance.now();
  await runner.run({ executable: process.execPath, arguments: ["-e", "process.exit(0)"], cwd: projectDir, principal: request.principal });
  report.runner.firstManagedCommandMs = performance.now() - start;
  report.runner.directCommand = await measure(directCommand, 20, 2);
  report.runner.warmManagedCommand = await measure(() => runner.run({ executable: process.execPath,
    arguments: ["-e", "process.exit(0)"], cwd: projectDir, principal: request.principal }), 20, 2);
  if (process.platform === "win32") {
    const managed = await runner.start({ executable: process.execPath, arguments: ["-e", "setInterval(()=>{},1000)"], cwd: projectDir, principal: request.principal });
    try {
      const ids = [managed.child.pid, managed.processPid].filter(id => Number.isSafeInteger(id) && id > 0);
      const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const sampled = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command",
        `Get-Process -Id ${ids.join(",")} | Select-Object Id,ProcessName,WorkingSet64,PrivateMemorySize64 | ConvertTo-Json -Compress`],
        { encoding: "utf8", windowsHide: true, timeout: 10_000 });
      report.runner.windowsProcessMemory = sampled.status === 0 ? JSON.parse(sampled.stdout) : { unavailable: true };
    } finally { await managed.terminate(); }
    const parallel = [];
    try {
      // Separate memory sample; it does not overlap command timing measurements.
      for (let index = 0; index < 10; index++) parallel.push(await runner.start({ executable: process.execPath,
        arguments: ["-e", "setInterval(()=>{},1000)"], cwd: projectDir, principal: request.principal }));
      const supervisorIds = parallel.map(item => item.child.pid);
      const targetIds = parallel.map(item => item.processPid);
      const ids = [...supervisorIds, ...targetIds];
      const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const sampled = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command",
        `Get-Process -Id ${ids.join(",")} | Select-Object Id,WorkingSet64,PrivateMemorySize64 | ConvertTo-Json -Compress`], { encoding: "utf8", windowsHide: true, timeout: 10_000 });
      if (sampled.status === 0) {
        const processes = JSON.parse(sampled.stdout);
        const sum = values => ({ count: values.length, workingSetBytes: values.reduce((n, item) => n + item.WorkingSet64, 0), privateBytes: values.reduce((n, item) => n + item.PrivateMemorySize64, 0) });
        report.runner.tenConcurrentProcesses = { supervisors: sum(processes.filter(item => supervisorIds.includes(item.Id))), targets: sum(processes.filter(item => targetIds.includes(item.Id))) };
      } else report.runner.tenConcurrentProcesses = { unavailable: true };
    } finally { await Promise.all(parallel.map(item => item.terminate())); }
  }
  const output = resolve(workspace, process.argv[2] ?? "reports/security-performance.json");
  if (dirname(output) !== join(workspace, "reports")) throw new Error("Write benchmark output directly under reports/");
  writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
} finally {
  clearSecurityRuntime();
  // Delete only the exact directory created by this script within this workspace.
  if (dirname(resolve(temporary)) !== workspace || !temporary.startsWith(join(workspace, ".tmp-security-benchmark-"))) throw new Error("Invalid benchmark cleanup path");
  rmSync(temporary, { recursive: true, force: true });
}
