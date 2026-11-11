import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpus } from "node:os";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LocalExtensionWorker } from "../../app/core/extension-local-worker.ts";
import { WorkerRpc } from "../../app/core/security/worker-rpc.ts";
import { verificationReport } from "./context.mjs";

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const projectHostEntry = resolve(workspace, "tests/fixtures/project-extension-worker-host.mjs");
const reportPath = verificationReport("worker-topology-comparison.json");
const root = mkdtempSync(join(tmpdir(), "pinory-worker-topology-"));
const hostRoot = join(root, "project-process-host");
mkdirSync(hostRoot);
const originalCwd = process.cwd();
const cpuStart = process.cpuUsage();
const startedAt = performance.now();
const hostCalls = [];
let sampleSequence = 0;
const topologyArg = process.argv.indexOf("--topology");
const countArg = process.argv.indexOf("--count");
const selectedTopology = topologyArg >= 0 ? process.argv[topologyArg + 1] : undefined;
const selectedCount = countArg >= 0 ? Number(process.argv[countArg + 1]) : undefined;
if (selectedTopology && !["thread", "project-process"].includes(selectedTopology)) throw new Error("Use --topology thread|project-process");
if (selectedCount !== undefined && ![1, 2].includes(selectedCount)) throw new Error("Use --count 1|2");

function createProject(id) {
  const projectDir = join(root, "projects", id);
  const packageDir = join(projectDir, "packages", "probe");
  const dataDir = join(projectDir, ".pi", "data", "app.probe");
  mkdirSync(packageDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(packageDir, "service.mjs"), `import {writeFileSync} from "node:fs";
    export async function start({projectDir,pinory}) {
      writeFileSync("relative-project-probe.txt", process.cwd());
      await pinory.extensions.notifyDataChanged();
      return {idle:true, projectDir, cwd:process.cwd()};
    }
    export async function stop() {}`);
  return { id, projectDir, packageDir, dataDir };
}

function initValue(project) {
  return {
    projectDir: project.projectDir,
    pluginPath: project.packageDir,
    pluginId: "probe",
    extensionKind: "app",
    localModule: true,
    moduleRuntime: true,
    data: { project: project.dataDir, default: project.dataDir },
    resource: { kind: "app", manifest: { id: "probe", name: "Worker topology probe" } },
    config: { effective: {} },
  };
}

function serviceValue(project, suffix) {
  return {
    id: `service-${suffix}`,
    entry: "service.mjs",
    startName: "start",
    stopName: "stop",
    serviceId: `probe-${project.id}-${suffix}`,
    context: { projectDir: project.projectDir, sessionId: `probe-${project.id}` },
  };
}

function cpuDelta(before, after) {
  return { user: after.user - before.user, system: after.system - before.system };
}

async function runThread(project) {
  const calls = [];
  const memoryBefore = process.memoryUsage();
  const start = performance.now();
  const worker = await LocalExtensionWorker.start(async (method, { value }) => {
    calls.push(method);
    hostCalls.push({ topology: "thread", project: project.id, method, value });
  });
  const workerStartMs = performance.now() - start;
  try {
    const initStart = performance.now();
    const initialized = await worker.rpc.call("extension.init", initValue(project));
    const initializeMs = performance.now() - initStart;
    const coldStartAt = performance.now();
    await worker.rpc.call("extension.service.start", serviceValue(project, "cold"));
    const coldServiceStartMs = performance.now() - coldStartAt;
    const warmStartAt = performance.now();
    await worker.rpc.call("extension.service.start", serviceValue(project, "warm"));
    const warmServiceStartMs = performance.now() - warmStartAt;
    await worker.rpc.call("extension.service.stop", { id: "service-warm", reason: "shutdown" });
    await worker.rpc.call("extension.service.stop", { id: "service-cold", reason: "shutdown" });
    return {
      topology: "core-worker-thread", project: project.id, workerStartMs, initializeMs, coldServiceStartMs, warmServiceStartMs,
      initialized, calls, memoryBefore, memoryAfter: process.memoryUsage(), pid: process.pid,
      cwd: process.cwd(),
    };
  } finally { await worker.close(); }
}

async function runProjectProcess(project) {
  const calls = [];
  const child = spawn(process.execPath, ["--experimental-strip-types", projectHostEntry], {
    cwd: project.projectDir,
    env: { ...process.env, PINORY_RUNNER_MANAGED: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-4000); });
  const rpc = new WorkerRpc(child.stdout, child.stdin, async (method, { value }) => {
    if (method === "extension.host") calls.push(value.method);
    hostCalls.push({ topology: "project-process", project: project.id, method, value });
  });
  const childStarted = new Promise((resolveSpawn, reject) => {
    child.once("spawn", resolveSpawn);
    child.once("error", reject);
  });
  try {
    const start = performance.now();
    await childStarted;
    const spawnMs = performance.now() - start;
    const readyStart = performance.now();
    const ready = await rpc.call("project.ready");
    const projectProcessReadyMs = performance.now() - readyStart;
    const memoryBefore = await rpc.call("project.metrics");
    const initStart = performance.now();
    const initialized = await rpc.call("extension.init", initValue(project));
    const initializeMs = performance.now() - initStart;
    const coldStartAt = performance.now();
    await rpc.call("extension.service.start", serviceValue(project, "cold"));
    const coldServiceStartMs = performance.now() - coldStartAt;
    const warmStartAt = performance.now();
    await rpc.call("extension.service.start", serviceValue(project, "warm"));
    const warmServiceStartMs = performance.now() - warmStartAt;
    await rpc.call("extension.service.stop", { id: "service-warm", reason: "shutdown" });
    await rpc.call("extension.service.stop", { id: "service-cold", reason: "shutdown" });
    const memoryAfter = await rpc.call("project.metrics");
    return {
      topology: "per-project-process-with-worker-thread", project: project.id, spawnMs, projectProcessReadyMs, initializeMs,
      coldServiceStartMs, warmServiceStartMs, initialized, calls, memoryBefore, memoryAfter,
      cpu: cpuDelta(memoryBefore.cpu, memoryAfter.cpu), ready,
    };
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${stderr}`);
  } finally {
    await rpc.call("project.dispose").catch(() => {});
    rpc.close();
    child.kill();
    if (child.exitCode === null) await new Promise(resolveClose => {
      child.once("close", resolveClose);
      setTimeout(resolveClose, 3000).unref();
    });
  }
}

async function sample(topology, count) {
  const sampleId = ++sampleSequence;
  const projects = Array.from({ length: count }, (_, index) => createProject(`${topology}-${count}-${sampleId}-${index}`));
  const run = topology === "thread" ? runThread : runProjectProcess;
  const before = process.memoryUsage();
  const cpuBefore = process.cpuUsage();
  const at = performance.now();
  const hostProbe = join(hostRoot, "relative-project-probe.txt");
  rmSync(hostProbe, { force: true });
  const rows = await Promise.all(projects.map(run));
  const cpuAfter = process.cpuUsage(cpuBefore);
  const projectFiles = projects.map(project => ({
    topology: rows.find(row => row.project === project.id)?.topology,
    project: project.id,
    projectDir: project.projectDir,
    hostRootFile: existsSync(hostProbe),
    hostRootValue: existsSync(hostProbe) ? readFileSync(hostProbe, "utf8") : undefined,
    projectFile: existsSync(join(project.projectDir, "relative-project-probe.txt")),
    projectValue: existsSync(join(project.projectDir, "relative-project-probe.txt"))
      ? readFileSync(join(project.projectDir, "relative-project-probe.txt"), "utf8") : undefined,
  }));
  return { projects, rows, projectFiles, wallMs: performance.now() - at, coreMemoryBefore: before,
    coreMemoryAfter: process.memoryUsage(), coreCpu: cpuAfter };
}

try {
  process.chdir(hostRoot);
  const samples = [];
  for (const topology of selectedTopology ? [selectedTopology] : ["thread", "project-process"]) {
    for (const count of selectedCount === undefined ? [1, 2] : [selectedCount]) {
      for (let repeat = 0; repeat < (count === 1 ? 5 : 3); repeat++) {
        const result = await sample(topology, count);
        samples.push({ topology, count, repeat, ...result });
      }
    }
  }

  const projectFiles = samples.flatMap(sample => sample.projectFiles);
  for (const evidence of projectFiles) {
    if (evidence.topology === "core-worker-thread") {
      assert.equal(evidence.hostRootFile, true);
      assert.equal(evidence.projectFile, false);
    } else {
      assert.equal(evidence.hostRootFile, false);
      assert.equal(evidence.projectFile, true);
    }
  }
  const report = {
    passed: true,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpuCount: cpus().length,
    wallMs: performance.now() - startedAt,
    cpu: process.cpuUsage(cpuStart),
    hostMemory: process.memoryUsage(),
    hostCalls,
    samples,
    projectFiles,
  };
  assert.ok(hostCalls.some(call => call.method === "extensions.notifyDataChanged" || call.value?.method === "extensions.notifyDataChanged"));
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ reportPath, node: report.node, platform: report.platform, arch: report.arch, cpuCount: report.cpuCount,
    samples: samples.map(item => ({ topology: item.topology, count: item.rows.length, wallMs: Math.round(item.wallMs),
      coldStartMs: item.rows.map(row => Math.round((row.spawnMs ?? 0) + (row.projectProcessReadyMs ?? row.workerStartMs ?? 0) + row.initializeMs + row.coldServiceStartMs)),
      warmStartMs: item.rows.map(row => Math.round(row.warmServiceStartMs)),
      coreRssBytes: Math.round(item.coreMemoryAfter.rss),
      childRssBytes: item.topology === "project-process" ? item.rows.map(row => Math.round(row.memoryAfter.memory.rss)) : [],
      totalRssBytes: Math.round(item.coreMemoryAfter.rss + (item.topology === "project-process"
        ? item.rows.reduce((sum, row) => sum + row.memoryAfter.memory.rss, 0) : 0)),
      coreCpu: item.coreCpu,
      childCpu: item.rows.map(row => row.cpu ?? null),
      pids: item.rows.map(row => row.pid ?? row.ready?.pid) })), projectFiles }));
} finally {
  process.chdir(originalCwd);
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
