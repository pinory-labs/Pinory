import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync, lstatSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { builtinModules, createRequire } from "node:module";
import { build } from "esbuild";
import { projectContainerName, projectContainerNetworkName, projectExtensionDataLabels, projectExtensionDataVolumeName, ProjectContainerPool } from "./project-containers.ts";
import type { ProjectResourceBudget, ProjectResourceBudgetProvider } from "./project-resource-budget.ts";
import { containerTaskSupervisor, supervisorMountPlan, supervisorMountTargetParents } from "./task-supervisor.ts";
import type { RunContainerCommand } from "./container-command.ts";
import { runProjectTask } from "../../project-execution-gate.ts";
import { extensionDataVolumeRoot } from "./extension-data-storage.ts";

const runtime = { name: "docker" as const, executable: "docker" };
function parseLabels(args: string[]): Record<string, string> {
  const labels: Record<string, string> = {};
  for (let index = 0; index < args.length - 1; index++) {
    if (args[index] !== "--label") continue;
    const [key, ...value] = args[index + 1]!.split("=");
    labels[key!] = value.join("=");
  }
  return labels;
}
function parseOptions(args: string[]): Record<string, string> {
  const options: Record<string, string> = {};
  for (let index = 0; index < args.length - 1; index++) {
    if (args[index] !== "--opt") continue;
    const [key, ...value] = args[index + 1]!.split("=");
    options[key!] = value.join("=");
  }
  return options;
}
test("generated Supervisor entrypoint is a single syntactically valid streaming program", () => {
  assert.doesNotThrow(() => new Function(containerTaskSupervisor));
  assert.equal((containerTaskSupervisor.match(/function acceptPolicy\(/g) ?? []).length, 1);
  assert.equal((containerTaskSupervisor.match(/function configure\(/g) ?? []).length, 1);
  assert.doesNotMatch(containerTaskSupervisor, /configureBase|configureHostRoot/);
  assert.match(containerTaskSupervisor, /\/pinory\/extension-data\//);
  assert.doesNotMatch(containerTaskSupervisor, /extension-working/);
});

test("Supervisor restores exact hidden sources through consumed bind-fd descriptors", () => {
  const mounts = [
    { source: "/workspace", target: "/workspace" },
    { source: "/workspace/.pi/data/app.cashier", target: "/workspace/.pi/data/app.cashier" },
    { source: `${extensionDataVolumeRoot}/cashier/dependencies`, target: "/workspace/.pi/data/app.cashier/dependencies" },
    { source: "/pinory/resources/apps/cashier", target: "/pinory/packages/cashier/package" },
    { source: `${extensionDataVolumeRoot}/cashier/dependencies/node/hash/package/node_modules`, target: "/pinory/packages/cashier/package/node_modules" },
    { source: "/host/sdk", target: "/pinory/sdk" }
  ];
  const deferred = ["/workspace/.pi", extensionDataVolumeRoot, "/pinory/packages", "/pinory/resources"];
  const plan = supervisorMountPlan(mounts.map(mount => ({ ...mount, access: "read" as const })), deferred,
    { existsSync: () => true, statSync: () => ({ isDirectory: () => true }), lstatSync });
  assert.deepEqual(plan.sourcePaths, [
    "/workspace/.pi/data/app.cashier", `${extensionDataVolumeRoot}/cashier/dependencies`,
    "/pinory/resources/apps/cashier", `${extensionDataVolumeRoot}/cashier/dependencies/node/hash/package/node_modules`
  ]);
  for (const [index, source] of plan.sourcePaths.entries()) {
    const target = mounts.find(mount => mount.source === source)!.target;
    assert.ok(plan.arguments.some((argument, offset) => argument === "--ro-bind-fd"
      && plan.arguments[offset + 1] === String(4 + index) && plan.arguments[offset + 2] === target));
  }
  assert.equal(plan.arguments.some(arg => arg.startsWith("/proc/self/fd/")), false);
  assert.deepEqual(supervisorMountTargetParents("/workspace/.pi/data/app.cashier/dependencies", ["/workspace/.pi"], () => true), [
    "/workspace/.pi/data", "/workspace/.pi/data/app.cashier"
  ], "masked targets must be rebuilt even when they exist in the outer container view");
  assert.ok(containerTaskSupervisor.includes(`const supervisorMountTargetParents=${supervisorMountTargetParents.toString()};`));
  assert.ok(containerTaskSupervisor.includes(`const supervisorMountPlan=${supervisorMountPlan.toString()};`));
  assert.match(containerTaskSupervisor, /const fd = fs\.openSync\(source, detached\s*\?/);
  assert.match(containerTaskSupervisor, /sourceFds\.push\(fd\);/);
  assert.ok(containerTaskSupervisor.includes("stdio: ['pipe', 'inherit', 'inherit', seccompFd, ...sourceFds]"));
  assert.match(containerTaskSupervisor, /closeSourceDescriptors\(\);/);
  assert.doesNotMatch(containerTaskSupervisor, /pinory-supervisor-sources|stagedSupervisorSource/);
  const descriptorIndex = containerTaskSupervisor.indexOf("for (const source of plan.sourcePaths) {");
  assert.ok(descriptorIndex >= 0 && descriptorIndex < containerTaskSupervisor.indexOf("args.push(...plan.arguments)"),
    "authorized sources must be opened before entering the namespace");
});

test("Supervisor masks visible resources without creating absent private roots", () => {
  const filesystem = { existsSync: (path: string) => ["/host/project", "/host/project/.pi", "/workspace"].includes(path),
    statSync: () => ({ isDirectory: () => true }), lstatSync };
  const plan = supervisorMountPlan([{ source: "/host/project", target: "/workspace", access: "read" }],
    ["/workspace/.pi", extensionDataVolumeRoot], filesystem);
  assert.ok(plan.arguments.some((arg, index) => arg === "--tmpfs" && plan.arguments[index + 1] === "/workspace/.pi"),
    "a private path visible through a projected mount is still hidden");
  assert.ok(!plan.arguments.includes(extensionDataVolumeRoot),
    "a missing optional volume does not require writes into the read-only root");
});

test("Supervisor pins writable mount ancestors even when project configuration is visible", () => {
  const checked: string[] = [];
  const filesystem = { existsSync: () => true, statSync: () => ({ isDirectory: () => true }),
    lstatSync: (path: string) => { checked.push(path); return { isDirectory: () => true, isSymbolicLink: () => false }; } };
  const mounts = [
    { source: "/workspace", target: "/workspace", access: "write" as const },
    { source: "/workspace/.pi/data/app.fixture", target: "/workspace/.pi/data/app.fixture", access: "write" as const },
  ];
  const plan = supervisorMountPlan(mounts, [], filesystem);
  for (const target of ["/workspace/.pi", "/workspace/.pi/data"]) {
    const offset = plan.arguments.indexOf(target);
    assert.ok(offset >= 0, `${target} must remain a mountpoint`);
    assert.ok(plan.arguments.some((arg, index) => arg === "--bind"
      && plan.arguments[index + 1] === target && plan.arguments[index + 2] === target));
  }
  assert.equal(plan.arguments.some((arg, index) => arg === "--tmpfs" && plan.arguments[index + 1] === "/workspace/.pi"), false,
    "the grant keeps project configuration visible and writable");
  assert.deepEqual(checked.sort(), ["/workspace/.pi", "/workspace/.pi/data"]);
  const hidden = supervisorMountPlan(mounts, ["/workspace/.pi"], filesystem);
  assert.deepEqual(hidden.sourcePaths, ["/workspace/.pi/data/app.fixture"],
    "mask restoration never opens the whole data directory or reveals sibling extensions");
  assert.equal(hidden.arguments.some((arg, index) => ["--bind", "--bind-fd"].includes(arg)
    && hidden.arguments[index + 2] === "/workspace/.pi/data"), false);
  assert.throws(() => supervisorMountPlan(mounts, [], { ...filesystem,
    lstatSync: () => ({ isDirectory: () => true, isSymbolicLink: () => true }) }), /Invalid protected directory ancestor/);
});

test("Supervisor gives repeated source aliases independent consumed descriptors", () => {
  const source = "/pinory/global-agent/AGENTS.md";
  const plan = supervisorMountPlan([
    { source, target: source, access: "read" },
    { source, target: "/workspace/home/.pi/AGENTS.md", access: "read" }
  ], ["/pinory/global-agent", "/workspace/home/.pi"], {
    existsSync: () => true, statSync: () => ({ isDirectory: () => false }), lstatSync
  });
  assert.deepEqual(plan.sourcePaths, [source, source]);
  const descriptors = plan.arguments.flatMap((value, index) => value === "--ro-bind-fd" ? [plan.arguments[index + 1]] : []);
  assert.deepEqual(descriptors.sort(), ["4", "5"]);
});

test("Supervisor prepares a shared target directory once without merging any file grants", () => {
  const masked = "/workspace/package", target = `${masked}/modules`;
  const sources = ["/pinory/resources/modules/a.mjs", "/pinory/resources/modules/b.mjs"];
  const plan = supervisorMountPlan(sources.map((source, index) => ({
    source, target: `${target}/${index}.mjs`, access: "read",
  })), ["/pinory/resources", masked], {
    existsSync: path => path === "/pinory/resources",
    statSync: () => ({ isDirectory: () => false }),
    lstatSync,
  });

  assert.deepEqual(plan.sourcePaths, sources);
  const ops = plan.arguments;
  assert.equal(ops.filter((arg, index) => arg === "--dir" && ops[index + 1] === target).length, 1);
  const mask = ops.findIndex((arg, index) => arg === "--tmpfs" && ops[index + 1] === masked);
  const parent = ops.findIndex((arg, index) => arg === "--dir" && ops[index + 1] === target);
  assert.ok(mask >= 0 && parent > mask);
  for (const index of sources.keys()) {
    const file = ops.findIndex((arg, offset) => arg === "--ro-bind-fd"
      && ops[offset + 1] === String(4 + index) && ops[offset + 2] === `${target}/${index}.mjs`);
    assert.ok(file > parent);
  }
});

test("Supervisor configuration stays standalone after release bundling for root and ordinary users", async () => {
  const bundled = await build({ entryPoints: [fileURLToPath(new URL("./task-supervisor.ts", import.meta.url))],
    bundle: true, write: false, platform: "node", format: "cjs", target: "node22", packages: "external" });
  const module = { exports: {} as { containerTaskSupervisor: string } };
  const requireBuiltin = createRequire(import.meta.url);
  runInNewContext(bundled.outputFiles[0]!.text, { module, exports: module.exports,
    require: (name: string) => {
      if (!name.startsWith("node:") || !builtinModules.includes(name.slice(5))) throw new Error(`Unexpected bundled dependency: ${name}`);
      return requireBuiltin(name);
    } });
  for (const program of [containerTaskSupervisor, module.exports.containerTaskSupervisor]) {
    for (const uid of [0, 65532]) for (const network of ["allow", "deny"]) {
      const writes = new Map<string, string>();
      let descriptor = 10;
      const filesystem = { existsSync: () => true, statSync: () => ({ isDirectory: () => true }),
        mkdirSync() {}, chmodSync() {}, openSync: () => descriptor++,
        writeFileSync: (path: string, value: string) => { writes.set(path, String(value)); } };
      const configure = runInNewContext(program + "\n(async value => { policy = value; await configure(); return { args, safe }; })", {
        Buffer, require: (name: string) => {
          if (name === "node:fs") return filesystem;
          if (name === "node:net") return { isIP: () => 4 };
          if (name === "node:child_process") return {};
          throw new Error("Unexpected Supervisor dependency: " + name);
        }, process: { argv: ["node", "11111111-1111-1111-1111-111111111111"], getuid: () => uid,
          on() {}, stdin: { on() {}, resume() {} } }
      });
      const plan = await configure({ network, dnsServers: ["1.1.1.1"], cwd: "/workspace",
        executable: "/runtime/node", arguments: ["a b", "中文"], seccompProgram: "AAAA", maxProcesses: 8,
        hiddenPaths: ["/workspace/.pi"], mounts: [{ source: "/pinory/data/app.fixture",
          target: "/workspace/.pi/data/app.fixture", access: "write" }] });
      const args = Array.from(plan.args) as string[];
      assert.equal(args.includes("--bind-fd"), true);
      assert.equal(args.includes("--unshare-all"), uid !== 0);
      assert.equal(args.includes("--unshare-net"), uid === 0 && network === "deny");
      assert.equal(args.includes("--share-net"), uid !== 0 && network === "allow");
      assert.equal(args.includes("/usr/bin/setpriv"), uid === 0);
      assert.deepEqual(args.slice(-7), ["/bin/bash", "-c", 'ulimit -u 8; exec "$@"',
        "pinory-task", "/runtime/node", "a b", "中文"]);
      assert.equal(plan.safe("/workspace/a"), true);
      assert.equal(plan.safe("/workspace/a\0b"), false);
      if (network === "allow") assert.equal([...writes.values()].includes("nameserver 1.1.1.1\n"), true);
    }
  }
});

test("the in-container Supervisor rejects shared and host-root mounts", t => {
  const source = mkdtempSync(join(tmpdir(), "pinory-share-mask-"));
  t.after(() => rmSync(source, { recursive: true, force: true }));
  const filesystem = { existsSync, statSync, lstatSync };
  assert.throws(() => supervisorMountPlan([{ source: source.replaceAll("\\", "/"), target: "/pinory/shared/fixture", access: "read" }], [], filesystem), /Core file service/);
  assert.throws(() => supervisorMountPlan([{ source: "/pinory/host-roots/c", target: "/pinory/shared/c", access: "read" }], [], filesystem), /Core file service/);
});

function fixture(options?: { idleStopMs?: number; runningCheckIntervalMs?: number; requiresPrivateDependencyStorage?: (project: string) => boolean;
  resourceBudgetProvider?: ProjectResourceBudgetProvider }) {
  const calls: string[][] = [];
  const containers = new Map<string, { labels: Record<string, string>; running: boolean }>();
  const networks = new Map<string, { labels: Record<string, string>; options: Record<string, string>; attached: number }>();
  const volumes = new Map<string, Record<string, string>>();
  const run: RunContainerCommand = async (_engine, args) => {
    calls.push(args);
    const missing = (kind: string, name: string) => ({ code: 1, stderr: `no such ${kind}: ${name}`, stdout: "" });
    if (args[0] === "volume" && args[1] === "create") {
      const name = args.at(-1)!;
      if (!volumes.has(name)) volumes.set(name, parseLabels(args));
      return { code: 0, stderr: "", stdout: name };
    }
    if (args[0] === "volume" && args[1] === "inspect") {
      const name = args.at(-1)!, labels = volumes.get(name);
      return labels ? { code: 0, stderr: "", stdout: `${labels["com.pinory.installation"]} ${labels["com.pinory.project"]}` } : missing("volume", name);
    }
    if (args[0] === "volume" && args[1] === "rm") {
      if (!volumes.delete(args.at(-1)!)) return missing("volume", args.at(-1)!);
      return { code: 0, stderr: "", stdout: args.at(-1)! };
    }
    if (args[0] === "network" && args[1] === "create") {
      const name = args.at(-1)!; networks.set(name, { labels: parseLabels(args), options: parseOptions(args), attached: 0 });
      return { code: 0, stderr: "", stdout: name };
    }
    if (args[0] === "network" && args[1] === "ls")
      return { code: 0, stderr: "", stdout: [...networks.keys()].join("\n") };
    if (args[0] === "network" && args[1] === "inspect") {
      const name = args.at(-1)!, network = networks.get(name), format = args[args.indexOf("--format") + 1];
      if (!network) return missing("network", name);
      if (format?.includes(".Options")) return { code: 0, stderr: "", stdout: `${network.labels["com.pinory.installation"]} ${network.options["com.docker.network.bridge.enable_icc"] ?? ""}` };
      if (format?.includes(".Containers")) return { code: 0, stderr: "", stdout: `${network.labels["com.pinory.installation"]} ${network.attached}` };
      return { code: 0, stderr: "", stdout: `${network.labels["com.pinory.installation"]} ${network.labels["com.pinory.project"]}` };
    }
    if (args[0] === "network" && args[1] === "rm") {
      if (!networks.delete(args.at(-1)!)) return missing("network", args.at(-1)!);
      return { code: 0, stderr: "", stdout: args.at(-1)! };
    }
    if (args[0] === "inspect") {
      const name = args.at(-1)!, container = containers.get(name);
      if (!container) return missing("object", name);
      const format = args[2];
      if (format === "{{.State.Running}}") return { code: 0, stderr: "", stdout: String(container.running) };
      if (format?.includes("com.pinory.owner"))
        return { code: 0, stderr: "", stdout: `${container.labels["com.pinory.installation"]} ${container.labels["com.pinory.project"]} ${container.labels["com.pinory.boundary"]} ${container.labels["com.pinory.runtime"]} ${container.labels["com.pinory.owner"]} ${container.running}` };
      if (format && format.includes("com.pinory.installation") && format.includes(".State.Running"))
        return { code: 0, stderr: "", stdout: `${container.labels["com.pinory.installation"]} ${container.labels["com.pinory.project"]} ${container.running}` };
      if (format && format.includes("com.pinory.installation"))
        return { code: 0, stderr: "", stdout: `${container.labels["com.pinory.installation"]} ${container.labels["com.pinory.project"]}` };
      return { code: 0, stderr: "", stdout: `${container.labels["com.pinory.installation"]} ${container.labels["com.pinory.project"]} ${container.labels["com.pinory.boundary"]} ${container.labels["com.pinory.runtime"]} ${container.labels["com.pinory.owner"]} ${container.running}` };
    }
    if (args[0] === "create") {
      const name = args[args.indexOf("--name") + 1]!;
      containers.set(name, { labels: parseLabels(args), running: false });
      return { code: 0, stderr: "", stdout: name };
    }
    if (args[0] === "update") return { code: 0, stderr: "", stdout: args.at(-1)! };
    if (args[0] === "info") return { code: 0, stderr: "", stdout: "4\n" };
    if (args[0] === "start" || args[0] === "stop") {
      const name = args.at(-1)!, container = containers.get(name);
      if (!container) return missing("container", name);
      container.running = args[0] === "start";
      return { code: 0, stderr: "", stdout: name };
    }
    if (args[0] === "rm") {
      const name = args.at(-1)!;
      if (!containers.delete(name)) return missing("container", name);
      return { code: 0, stderr: "", stdout: name };
    }
    return { code: 0, stderr: "", stdout: "container" };
  };
  return { calls, containers, networks, run, pool: new ProjectContainerPool(run, options) };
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
    assert.equal(calls.filter(args => args[0] === "volume" && args[1] === "create").length, 1);
    assert.ok(calls.some(args => args[0] === "create" && args.includes("type=volume,source=" + projectExtensionDataVolumeName("project-a") + ",target=/pinory/extension-data")));
    assert.equal(calls.filter(args => args[0] === "exec").length, 1, "concurrent startup shares one readiness handshake; warm leases do not repeat it");
    assert.equal(calls.filter(args => args[0] === "volume" && args[1] === "rm").length, 0);
  } finally { await pool.close(); }
});

test("fixed runtime limits survive adoption by a new pool after host restart", async () => {
  const { calls, run, pool } = fixture();
  const restarted = new ProjectContainerPool(run, { resourceBudgetProvider: () => ({ cpuCores: 4, memoryBytes: 1024 ** 3 }) });
  const specification = ["--memory", "768m", "--memory-swap", "768m", "--cpus", "2", "--pids-limit", "1024", "image"];
  const policy = { dependencyVolume: null, fixedResourceLimits: true };
  try {
    const original = await pool.acquire("fixed-pool", runtime, specification, undefined, "task", policy);
    original.release();
    const adopted = await restarted.acquire("fixed-pool", runtime, specification, undefined, "task", policy);
    adopted.release();
    assert.equal(adopted.name, original.name);
    const creates = calls.filter(args => args[0] === "create");
    assert.equal(creates.length, 1);
    assert.deepEqual(creates[0]!.slice(-specification.length), specification);
    assert.ok(calls.some(args => args[0] === "stop"), "the previous host's processes are drained");
    assert.ok(!calls.some(args => args[0] === "update"), "dynamic project quotas must never overwrite fixed limits");
  } finally { await restarted.close(); await pool.close(); }
});

test("project CPU and memory budget changes update the same container without a boundary transition", async () => {
  let budget: ProjectResourceBudget = {};
  const { calls, pool } = fixture({ resourceBudgetProvider: () => budget });
  const leases: Array<{ release(): void }> = [];
  try {
    const initial = await pool.acquire("project-budget", runtime, ["--network", "none", "image"]);
    leases.push(initial);
    const containerName = initial.name;
    const create = calls.find(args => args[0] === "create")!;
    assert.equal(create.includes("--cpus"), false, "the default project budget is unlimited");
    assert.equal(create.includes("--memory"), false, "the default project budget is unlimited");

    budget = { cpuCores: 1.5, memoryBytes: 512 * 1024 * 1024 };
    const limited = await pool.acquire("project-budget", runtime, ["--network", "none", "image"]);
    leases.push(limited);
    assert.equal(limited.name, containerName);
    assert.equal(pool.status()[0]!.active, 2, "a quota change does not drain an active project container");
    const limitedUpdate = calls.find(args => args[0] === "update")!;
    assert.deepEqual(limitedUpdate.slice(1, -1), ["--cpus", "1.5", "--memory", String(512 * 1024 * 1024),
      "--memory-swap", String(1024 * 1024 * 1024)]);

    budget = { cpuCores: 2, memoryBytes: 1024 * 1024 * 1024 };
    const increased = await pool.acquire("project-budget", runtime, ["--network", "none", "image"]);
    leases.push(increased);
    assert.equal(increased.name, containerName);
    const increasedUpdate = calls.filter(args => args[0] === "update")[1]!;
    assert.deepEqual(increasedUpdate.slice(1, -1), ["--cpus", "2", "--memory", String(1024 * 1024 * 1024),
      "--memory-swap", String(2 * 1024 * 1024 * 1024)]);

    budget = {};
    const unlimited = await pool.acquire("project-budget", runtime, ["--network", "none", "image"]);
    leases.push(unlimited);
    assert.equal(unlimited.name, containerName);
    const updates = calls.filter(args => args[0] === "update");
    assert.equal(updates.length, 3, "each changed budget is applied once");
    assert.deepEqual(updates[2]!.slice(1, -1), ["--cpus", "4", "--memory", "4611686018427355136",
      "--memory-swap", "9223372036854710272"]);
    assert.equal(calls.filter(args => args[0] === "info").length, 1, "engine CPU capacity is fetched once when clearing CPU limits");
    assert.equal(calls.filter(args => args[0] === "create").length, 1);
    assert.equal(calls.filter(args => args[0] === "rm").length, 0);
    assert.equal(pool.status()[0]!.budget.cpuCores, undefined);
    assert.equal(pool.status()[0]!.budget.memoryBytes, undefined);
  } finally { for (const lease of leases) lease.release(); await pool.close(); }
});

test("a rejected resource change leaves the committed policy in force for new tasks", async () => {
  let saved: ProjectResourceBudget = { cpuCores: 1.25 };
  const { calls, run, pool: unused } = fixture();
  await unused.close();
  let started!: () => void, rejectUpdate!: () => void;
  const applying = new Promise<void>(resolve => { started = resolve; });
  const rejected = new Promise<void>(resolve => { rejectUpdate = resolve; });
  const specification = ["--network", "none", "image"];
  const pool = new ProjectContainerPool(async (engine, args, timeout) => {
    if (args[0] === "update" && args.includes("2")) {
      started();
      await rejected;
      return { code: 1, stderr: "engine rejected the policy" };
    }
    return run(engine, args, timeout);
  }, { resourceBudgetProvider: () => saved });
  try {
    const running = await pool.acquire("quota-failure", runtime, specification);
    const proposed = { cpuCores: 2 };
    const result = assert.rejects(pool.applyResourceBudget("quota-failure", proposed, () => { saved = proposed; }), /engine rejected/);
    await applying;
    let admitted = false;
    const next = pool.acquire("quota-failure", runtime, specification).then(lease => (admitted = true, lease));
    const independent = await pool.acquire("quota-independent", runtime, specification);
    assert.equal(admitted, false, "only the project under adjustment waits for a new lease");
    assert.equal(pool.status().find(row => row.name === running.name)?.active, 1, "running work is not drained");
    independent.release();
    rejectUpdate();
    await result;
    const resumed = await next;
    assert.equal(resumed.name, running.name);
    assert.deepEqual(saved, { cpuCores: 1.25 });
    assert.equal(pool.status().find(row => row.name === running.name)?.budget.cpuCores, 1.25);
    const updates = calls.filter(args => args[0] === "update");
    assert.equal(updates.length, 1, "only the last committed limit is restored, without retrying the rejected policy");
    assert.equal(updates[0]![2], "1.25");
    resumed.release();
    running.release();
  } finally { rejectUpdate(); await pool.close(); }
});

test("a budget present on first use is applied to the created project container before granting a lease", async () => {
  const budget: ProjectResourceBudget = { cpuCores: 1.25, memoryBytes: 256 * 1024 * 1024 };
  const { calls, pool } = fixture({ resourceBudgetProvider: () => budget });
  try {
    const lease = await pool.acquire("project-initial-budget", runtime, ["--network", "none", "image"]);
    lease.release();
    const create = calls.find(args => args[0] === "create")!;
    const firstFlag = create.indexOf("--cpus");
    assert.deepEqual(create.slice(firstFlag, firstFlag + 6), ["--cpus", "1.25", "--memory", String(256 * 1024 * 1024),
      "--memory-swap", String(512 * 1024 * 1024)]);
    assert.ok(calls.some(args => args[0] === "start"));
    assert.ok(!calls.some(args => args[0] === "update" || args[0] === "info"), "cold creation requires no extra engine round trip");
    assert.equal(calls.filter(args => args[0] === "create").length, 1);
    assert.equal(calls.filter(args => args[0] === "rm").length, 0);
  } finally { await pool.close(); }
});

test("reliable Linux project filesystems do not allocate a private dependency volume", async () => {
  const { calls, run } = fixture();
  const pool = new ProjectContainerPool(run, { requiresPrivateDependencyStorage: () => false });
  const lease = await pool.acquire("project-native-linux", runtime, ["image"]);
  lease.release();
  await pool.close();
  assert.equal(calls.some(args => args[0] === "volume" && args[1] === "create"), false);
  assert.equal(calls.some(args => args[0] === "exec" && args.includes("chown 65532:65532 /pinory/extension-data")), false);
});

test("the pool waits for init without a second volume ownership mutation", async () => {
  const { calls, pool } = fixture();
  const lease = await pool.acquire("project-data-owner", runtime, ["--user", "0:0", "image"]);
  lease.release();
  await pool.close();
  assert.equal(calls.filter(args => args[0] === "exec").length, 1);
  assert.equal(calls.some(args => args.some(arg => arg.includes("chown "))), false);
});

test("startup never mounts a dependency volume acquired by a different owner", async () => {
  const state = fixture();
  let volumeInspections = 0;
  const pool = new ProjectContainerPool(async (engine, args, timeout) => {
    if (args[0] === "volume" && args[1] === "inspect" && ++volumeInspections === 2)
      return { code: 0, stderr: "", stdout: "other-installation other-project" };
    return state.run(engine, args, timeout);
  }, { requiresPrivateDependencyStorage: () => true });
  try {
    await assert.rejects(pool.acquire("project-volume-collision", runtime, ["image"]), /项目扩展数据卷身份不匹配/);
    assert.equal(volumeInspections, 2, "creation must be followed by an owner check");
    assert.equal(state.calls.some(args => ["create", "start", "rm"].includes(args[0]!)), false);
  } finally { await pool.close(); await state.pool.close(); }
});

test("replacing an environment keeps its project data volume, then project deletion removes it", async () => {
  const { calls, pool } = fixture();
  const project = "project-cache-lifecycle";
  const lease = await pool.acquire(project, runtime, ["image"]);
  lease.release();
  await pool.replaceProjectEnvironment(project, runtime);
  assert.equal(calls.some(args => args[0] === "volume" && args[1] === "rm"), false);
  assert.equal(calls.filter(args => args[0] === "volume" && args[1] === "create").length, 1,
    "preparing the replacement validates the existing volume without recreating it");
  await pool.removeProject(project, runtime);
  assert.ok(calls.some(args => args[0] === "volume" && args[1] === "rm" && args[2] === projectExtensionDataVolumeName(project)));
});
test("default bridge shares one installation network with inter-container traffic disabled", async () => {
  const { pool, calls } = fixture();
  const [a, b] = await Promise.all([
    pool.acquire("project-network-a", runtime, ["--network", "bridge", "image"]),
    pool.acquire("project-network-b", runtime, ["--network", "bridge", "image"])
  ]);
  assert.notEqual(a.name, b.name);
  const createdContainers = calls.filter(args => args[0] === "create");
  assert.equal(createdContainers.length, 2);
  for (const created of createdContainers)
    assert.equal(created[created.indexOf("--network") + 1], projectContainerNetworkName);
  const createdNetworks = calls.filter(args => args[0] === "network" && args[1] === "create");
  assert.equal(createdNetworks.length, 1);
  assert.ok(createdNetworks[0]!.includes("com.docker.network.bridge.enable_icc=false"));
  a.release(); b.release();
  await pool.removeProject("project-network-a", runtime);
  await pool.close();
  assert.equal(calls.some(args => args[0] === "network" && args[1] === "rm" && args[2] === projectContainerNetworkName), false,
    "the installation network remains available after an individual project is removed");
});

test("shared-network startup does not enumerate or migrate existing networks", async () => {
  const { calls, networks, pool } = fixture();
  const oldProject = "project-old-network";
  const labels = projectExtensionDataLabels(oldProject);
  const oldNetwork = projectContainerName(oldProject) + "-net";
  networks.set(oldNetwork, { labels: { "com.pinory.installation": labels.installation, "com.pinory.project": labels.project }, options: {}, attached: 0 });
  networks.set("unrelated-network", { labels: { "com.pinory.installation": "another-installation" }, options: {}, attached: 0 });
  try {
    const lease = await pool.acquire("project-new-network", runtime, ["--network", "bridge", "image"]);
    lease.release();
    assert.equal(calls.some(args => args[0] === "network" && ["ls", "rm"].includes(args[1]!)), false);
    assert.equal(networks.has(oldNetwork), true, "startup is not a migration/cleanup command");
    assert.equal(networks.has("unrelated-network"), true);
  } finally { await pool.close(); }
});

test("Docker project removal never probes an obsolete per-project network", async () => {
  const { calls, networks, pool } = fixture();
  const oldProject = "project-busy-old-network";
  const labels = projectExtensionDataLabels(oldProject);
  const oldNetwork = projectContainerName(oldProject) + "-net";
  networks.set(oldNetwork, { labels: { "com.pinory.installation": labels.installation, "com.pinory.project": labels.project }, options: {}, attached: 1 });
  try {
    const lease = await pool.acquire("project-new-network", runtime, ["--network", "bridge", "image"]);
    lease.release();
    await pool.removeProject("project-new-network", runtime);
    assert.equal(calls.some(args => args[0] === "network" && args[1] === "ls"), false);
    assert.equal(calls.some(args => args[0] === "network" && args[1] === "inspect" && args.at(-1) !== projectContainerNetworkName), false);
    assert.equal(calls.some(args => args[0] === "network" && args[1] === "rm" && args[2] === oldNetwork), false);
  } finally { await pool.close(); }
});

test("shared network identity and inter-container isolation settings are verified", async () => {
  const { networks, pool } = fixture();
  networks.set(projectContainerNetworkName, { labels: { "com.pinory.installation": "other-installation" }, options: { "com.docker.network.bridge.enable_icc": "false" }, attached: 0 });
  try {
    await assert.rejects(pool.acquire("project-network-collision", runtime, ["--network", "bridge", "image"]), /身份或容器间隔离设置不匹配/);
  } finally { await pool.close(); }
});

test("Podman keeps project-specific bridge networks instead of using an unverified Docker option", async () => {
  const { calls, pool } = fixture();
  const podman = { name: "podman" as const, executable: "podman" };
  try {
    const a = await pool.acquire("podman-project-a", podman, ["--network", "bridge", "image"]);
    const b = await pool.acquire("podman-project-b", podman, ["--network", "bridge", "image"]);
    const createdNetworks = calls.filter(args => args[0] === "network" && args[1] === "create");
    assert.equal(createdNetworks.length, 2);
    assert.ok(createdNetworks.every(args => !args.includes("com.docker.network.bridge.enable_icc=false")));
    const createdContainers = calls.filter(args => args[0] === "create");
    assert.notEqual(createdContainers[0]![createdContainers[0]!.indexOf("--network") + 1], createdContainers[1]![createdContainers[1]!.indexOf("--network") + 1]);
    a.release(); b.release();
  } finally { await pool.close(); }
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
  assert.equal(c.name, a.name, "a project keeps one stable container identity across boundary generations");
    c.release();
  } finally { await pool.close(); }
});
test("mount grants, image and resource changes wait for an active project's boundary", async () => {
  const base = ["--network", "none", "--mount", "type=bind,source=/host/project,target=/workspace", "image-a"];
  for (const [specification, label] of [
      [base.map(arg => arg === "none" ? "bridge" : arg), "网络"],
      [base.map(arg => arg.startsWith("type=bind") ? arg + ",readonly" : arg), "文件挂载"],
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
      assert.equal(replacement.name, active.name, label);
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
    assert.equal(second.name, firstName);
    assert.equal(pool.status().length, 1);
    assert.equal(calls.filter(args => args[0] === "create").length, 2);
    second.release();
  } finally { await pool.close(); }
});
test("idle project containers stop after the grace period and restart in place", async () => {
  const { calls, containers, pool } = fixture({ idleStopMs: 25 });
  try {
    const a = await pool.acquire("project", runtime, ["image"], undefined, "service");
    await delay(40);
    assert.equal(containers.get(a.name)?.running, true, "a live Worker lease prevents idle stopping");
    a.release();
    await delay(50);
    assert.equal(containers.get(a.name)?.running, false);
    assert.equal(calls.some(args => args[0] === "rm"), false, "idle stopping preserves the project container");

    const b = await pool.acquire("project", runtime, ["image"]);
    assert.equal(b.name, a.name);
    assert.equal(calls.filter(args => args[0] === "create").length, 1);
    assert.equal(calls.filter(args => args[0] === "start").length, 2, "reuse starts the saved container in place");
    b.release();
    assert.equal(pool.status().length, 1);
  } finally { await pool.close(); }
});
test("project activity before container acquisition postpones idle stopping", async () => {
  const { containers, pool } = fixture({ idleStopMs: 25 });
  const project = "project-active-gate-idle-stop";
  try {
    let containerName = "";
    await runProjectTask(project, async () => {
      await delay(35);
      const lease = await pool.acquire(project, runtime, ["image"]);
      containerName = lease.name;
      assert.equal(containers.get(lease.name)?.running, true, "an active project task must not race an idle stop");
      lease.release();
    });
    await delay(45);
    assert.equal(containers.get(containerName)?.running, false, "the idle timer starts after project work drains");
  } finally { await pool.close(); }
});
test("reused project containers are not inspected on every acquire", async () => {
  const { calls, pool } = fixture({ runningCheckIntervalMs: 25 });
  try {
    const first = await pool.acquire("project-running-check", runtime, ["image"]);
    first.release();
    const inspectCount = () => calls.filter(args => args[0] === "inspect" && args[1] === "--format" && args[2] === "{{.State.Running}}").length;
    const initial = inspectCount();
    const warm = await pool.acquire("project-running-check", runtime, ["image"]);
    assert.equal(inspectCount(), initial, "the in-memory lease already confirms the container is running");
    warm.release();
    await delay(35);
    const checked = await pool.acquire("project-running-check", runtime, ["image"]);
    assert.equal(inspectCount(), initial + 1, "the health check still detects external stops periodically");
    checked.release();
  } finally { await pool.close(); }
});
test("concurrent reuse shares one container health check and restart", async () => {
  const state = fixture({ runningCheckIntervalMs: 0 });
  let started!: () => void, allow!: () => void;
  const inspectionStarted = new Promise<void>(resolve => { started = resolve; });
  const inspectionAllowed = new Promise<void>(resolve => { allow = resolve; });
  let inspections = 0;
  const run: RunContainerCommand = async (engine, args, timeout) => {
    if (args[0] === "inspect" && args[1] === "--format" && args[2] === "{{.State.Running}}") {
      inspections++;
      started();
      await inspectionAllowed;
    }
    return await state.run(engine, args, timeout);
  };
  const pool = new ProjectContainerPool(run, { runningCheckIntervalMs: 0 });
  try {
    const initial = await pool.acquire("project-shared-check", runtime, ["image"]);
    initial.release();
    const first = pool.acquire("project-shared-check", runtime, ["image"]);
    const second = pool.acquire("project-shared-check", runtime, ["image"]);
    await inspectionStarted;
    await delay(10);
    assert.equal(inspections, 1);
    allow();
    const leases = await Promise.all([first, second]);
    assert.equal(inspections, 1);
    for (const lease of leases) lease.release();
  } finally { allow(); await pool.close(); }
});
test("startup failure is retriable and never retains a usable lease", async () => {
  let fail = true;
  const state = fixture();
  const pool = new ProjectContainerPool(async (engine, args, timeout) => fail
    ? { code: 1, stderr: "engine offline", stdout: "" }
    : state.run(engine, args, timeout));
  await assert.rejects(pool.acquire("project", runtime, ["image"]), /engine offline/);
  assert.deepEqual(pool.status(), []);
  fail = false;
  const lease = await pool.acquire("project", runtime, ["image"]); lease.release();
  await pool.close();
  await assert.rejects(pool.acquire("project", runtime, ["image"]), /关闭/);
});

test("early init exit preserves diagnostics and never grants a lease on create or restart", async () => {
  for (const generation of ["new", "saved", "retained"] as const) {
    const state = fixture();
    let fail = generation === "new";
    const run: RunContainerCommand = async (engine, args, timeout) => {
      if (args[0] === "exec" && fail) return { code: 1, stderr: "container is not running" };
      if (args[0] === "inspect" && args[2]?.startsWith("exitCode="))
        return { code: 0, stderr: "", stdout: "exitCode=1 OOMKilled=false" };
      if (args[0] === "logs") return { code: 0, stderr: "chmod: Operation not permitted" };
      return state.run(engine, args, timeout);
    };
    let pool = new ProjectContainerPool(run, { runningCheckIntervalMs: 0 });
    const project = "project-init-exit-" + generation;
    try {
      if (generation !== "new") {
        const initial = await pool.acquire(project, runtime, ["image"]); initial.release();
        if (generation === "saved") {
          await pool.stopAll();
          pool = new ProjectContainerPool(run, { runningCheckIntervalMs: 0 });
        } else state.containers.get(initial.name)!.running = false;
        fail = true;
      }
      await assert.rejects(pool.acquire(project, runtime, ["image"]), /初始化失败.*exitCode=1.*chmod: Operation not permitted/);
      assert.equal(state.containers.size, 0, "cleanup follows diagnosis without deleting project data");
      assert.equal(pool.status().some(entry => entry.active > 0), false);
      assert.equal(state.calls.some(args => args[0] === "volume" && args[1] === "rm"), false);
      fail = false;
      const lease = await pool.acquire(project, runtime, ["image"]); lease.release();
    } finally { await pool.close(); await state.pool.close(); }
  }
});

test("a stalled init is bounded, diagnosed and cleaned without handing out a lease", async () => {
  const state = fixture();
  let initTimeout = 0;
  const pool = new ProjectContainerPool(async (engine, args, timeout) => {
    if (args[0] === "exec") { initTimeout = timeout; return { code: null, timedOut: true, stderr: "" }; }
    if (args[0] === "logs") throw new Error("diagnostic transport unavailable");
    return state.run(engine, args, timeout);
  });
  try {
    await assert.rejects(pool.acquire("project-stalled-init", runtime, ["image"]), /初始化失败：就绪确认超时/);
    assert.equal(initTimeout, 10000);
    assert.equal(state.containers.size, 0);
    assert.deepEqual(pool.status(), []);
    assert.equal(state.calls.some(args => args[0] === "volume" && args[1] === "rm"), false);
  } finally { await pool.close(); await state.pool.close(); }
});

test("a stopped environment starts in place instead of being removed and recreated", async () => {
  const { calls, run, pool } = fixture();
  let restarted: ProjectContainerPool | undefined;
  try {
    const a = await pool.acquire("project", runtime, ["image"]); a.release();
    await pool.stopAll();
    restarted = new ProjectContainerPool(run);
    const b = await restarted.acquire("project", runtime, ["image"]); b.release();
    assert.equal(a.name, b.name);
    assert.equal(calls.filter(args => args[0] === "create").length, 1);
    assert.equal(calls.filter(args => args[0] === "start").length, 2, "restart should only start the saved container");
    assert.equal(calls.some(args => args[0] === "rm"), false);
  } finally { await pool.close(); await restarted?.close(); }
});

test("only a new unused isolation period can skip retained environment checks", async () => {
  const project = "unused-isolation";
  const { pool, calls, run } = fixture();
  const restarted = new ProjectContainerPool(run);
  try {
    pool.beginIsolation(project);
    await pool.stopProject(join(process.cwd(), project), runtime);
    assert.equal(calls.length, 0, "switching straight back must not wait for Docker");
    pool.beginIsolation(project);
    await restarted.stopProject(project, runtime);
    assert.equal(calls.at(-1)?.[0], "inspect", "a restart loses proof that the project is unused");
    const lease = await pool.acquire(project, runtime, ["image"]);
    lease.release();
    await pool.stopProject(project, runtime);
    assert.equal(calls.at(-1)?.[0], "stop");
    await pool.stopProject(project, runtime);
    assert.equal(calls.at(-1)?.[0], "inspect", "first acquire permanently invalidates the unused state");
  } finally { await pool.close(); await restarted.close(); }
});

test("retained container checks distinguish absence from timeout and incomplete status", async () => {
  const project = "retained-stop-check";
  const labels = projectExtensionDataLabels(project);
  const missing = { code: 1, stderr: "error: no such object: " + projectContainerName(project) };
  const results = [missing, { ...missing, timedOut: true }, { code: 0, stderr: "", stdout: labels.installation + " " + labels.project }];
  const pool = new ProjectContainerPool(async (_, args) => {
    assert.equal(args[0], "inspect");
    return results.shift()!;
  });
  try {
    await pool.stopProject(project, runtime);
    await assert.rejects(pool.stopProject(project, runtime), /引擎超时/);
    await assert.rejects(pool.stopProject(project, runtime), /运行状态/);
  } finally { await pool.close(); }
});

test("a retained project's container and cache can be stopped and removed after a server restart", async () => {
  const { calls, run, pool } = fixture();
  const project = "project-delete-after-restart";
  const first = await pool.acquire(project, runtime, ["--network", "bridge", "image"]);
  first.release();
  await pool.stopAll();

  const restarted = new ProjectContainerPool(run);
  try {
    await restarted.stopProject(project, runtime);
    assert.equal(calls.some(args => args[0] === "rm"), false, "stopping a retained environment does not delete it");
    const reused = await restarted.acquire(project, runtime, ["--network", "bridge", "image"]);
    reused.release();
    assert.equal(calls.filter(args => args[0] === "create").length, 1, "the retained container is reused");

    await restarted.removeProject(project, runtime);
    assert.equal(calls.some(args => args[0] === "rm" && args.at(-1) === first.name), true);
    assert.equal(calls.some(args => args[0] === "network" && args[1] === "rm" && args[2] === projectContainerNetworkName), false);
    assert.equal(calls.some(args => args[0] === "volume" && args[1] === "rm" && args[2] === projectExtensionDataVolumeName(project)), true);
  } finally { await restarted.close(); }
});

test("project cleanup refuses to remove an unrelated container with a colliding name", async () => {
  const { calls, containers, pool } = fixture();
  const project = "project-resource-collision";
  const name = projectContainerName(project);
  containers.set(name, { labels: { "com.pinory.installation": "other-installation", "com.pinory.project": "other-project" }, running: false });
  try {
    await assert.rejects(pool.removeProject(project, runtime), /项目容器身份不匹配/);
    assert.equal(calls.some(args => args[0] === "rm"), false);
    assert.equal(calls.some(args => args[0] === "volume" && args[1] === "rm"), false);
  } finally { await pool.close(); }
});

test("extension data cleanup distinguishes an engine timeout from a foreign volume and deletes neither", async () => {
  const state = fixture();
  const project = "project-extension-data-inspection";
  const pool = new ProjectContainerPool(async (engine, args, timeout) => {
    if (args[0] === "volume" && args[1] === "inspect") {
      return result;
    }
    return state.run(engine, args, timeout);
  });
  let result: Awaited<ReturnType<RunContainerCommand>> = { code: null, timedOut: true, stderr: "" };
  try {
    await assert.rejects(pool.removeProject(project, runtime), /无法检查项目扩展数据卷：容器引擎超时/);
    result = { code: 0, stderr: "", stdout: "other-installation other-project" };
    await assert.rejects(pool.removeProject(project, runtime), /项目扩展数据卷身份不匹配/);
    assert.equal(state.calls.some(args => args[0] === "volume" && args[1] === "rm"), false);
  } finally { await pool.close(); await state.pool.close(); }
});

test("deleting a project without a container or cache is a no-op", async () => {
  const { calls, pool } = fixture();
  await pool.removeProject("project-never-isolated", runtime);
  assert.equal(calls.some(args => args[0] === "rm"), false);
  assert.equal(calls.some(args => args[0] === "network" && args[1] === "rm"), false);
  assert.equal(calls.some(args => args[0] === "volume" && args[1] === "rm"), false);
});

test("a changed boundary waits for active work, then retires before creating its replacement", async () => {
  let removalStarted!: () => void, allowRemoval!: () => void;
  const started = new Promise<void>(resolve => { removalStarted = resolve; });
  const allowed = new Promise<void>(resolve => { allowRemoval = resolve; });
  const state = fixture();
  const { calls } = state;
  const pool = new ProjectContainerPool(async (engine, args, timeout) => {
    if (args[0] === "rm") { removalStarted(); await allowed; }
    return state.run(engine, args, timeout);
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
    assert.equal(a.name, b.name);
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
  const state = fixture();
  const { calls } = state;
  const pool = new ProjectContainerPool(async (engine, args, timeout) => {
    if (args[0] === "rm") { removalStarted(); await allowed; }
    return state.run(engine, args, timeout);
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
    assert.equal(replacement.name, original.name);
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
    assert.equal(replacement.name, service.name);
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
