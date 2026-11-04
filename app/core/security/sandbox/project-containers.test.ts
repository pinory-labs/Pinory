import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { projectContainerName, projectContainerNetworkName, projectExtensionDataLabels, projectExtensionDataVolumeName, ProjectContainerPool } from "./project-containers.ts";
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
  assert.ok(containerTaskSupervisor.includes("sourceFds.push(fs.openSync(source, 'r'))"));
  assert.ok(containerTaskSupervisor.includes("stdio: ['pipe', 'inherit', 'inherit', seccompFd, ...sourceFds]"));
  assert.match(containerTaskSupervisor, /closeSourceDescriptors\(\);/);
  assert.doesNotMatch(containerTaskSupervisor, /pinory-supervisor-sources|stagedSupervisorSource/);
  const descriptorIndex = containerTaskSupervisor.indexOf("for (const source of plan.sourcePaths) sourceFds.push(fs.openSync(source");
  assert.ok(descriptorIndex >= 0 && descriptorIndex < containerTaskSupervisor.indexOf("args.push(...plan.arguments)"),
    "authorized sources must be opened before entering the namespace");
});

test("Supervisor configuration stays standalone after release bundling for root and ordinary users", async () => {
  const bundled = await build({ entryPoints: [fileURLToPath(new URL("./task-supervisor.ts", import.meta.url))],
    bundle: true, write: false, platform: "node", format: "cjs", target: "node22", packages: "external" });
  const module = { exports: {} as { containerTaskSupervisor: string } };
  runInNewContext(bundled.outputFiles[0]!.text, { module, exports: module.exports });
  for (const program of [containerTaskSupervisor, module.exports.containerTaskSupervisor]) {
    for (const uid of [0, 65532]) for (const network of ["allow", "deny"]) {
      const writes = new Map<string, string>();
      let descriptor = 10;
      const filesystem = { existsSync: () => true, statSync: () => ({ isDirectory: () => true }),
        mkdirSync() {}, chmodSync() {}, openSync: () => descriptor++,
        writeFileSync: (path: string, value: string) => { writes.set(path, String(value)); } };
      const configure = runInNewContext(program + "\n(value => { policy = value; configure(); return { args, safe }; })", {
        Buffer, require: (name: string) => {
          if (name === "node:fs") return filesystem;
          if (name === "node:net") return { isIP: () => 4 };
          if (name === "node:child_process") return {};
          throw new Error("Unexpected Supervisor dependency: " + name);
        }, process: { argv: ["node", "11111111-1111-1111-1111-111111111111"], getuid: () => uid,
          on() {}, stdin: { on() {}, resume() {} } }
      });
      const plan = configure({ network, dnsServers: ["1.1.1.1"], cwd: "/workspace",
        executable: "/runtime/node", arguments: ["a b", "中文"], seccompProgram: "AAAA", maxProcesses: 8,
        hiddenPaths: ["/workspace/.pi"], mounts: [{ source: "/workspace/.pi/data/app.fixture",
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

test("shared private masks resolve the actual source without creating metadata in readonly shares", t => {
  const source = mkdtempSync(join(tmpdir(), "pinory-share-mask-"));
  t.after(() => rmSync(source, { recursive: true, force: true }));
  mkdirSync(join(source, ".pi"));
  const target = "/pinory/shared/fixture";
  const mounts = [{ source: source.replaceAll("\\", "/"), target, access: "read" as const }];
  const hidden = [target + "/.pi", target + "/.git"];
  const filesystem = { existsSync, statSync, lstatSync };
  const first = supervisorMountPlan(mounts, hidden, filesystem).arguments;
  assert.ok(first.includes(target + "/.pi"));
  assert.ok(first.indexOf(source.replaceAll("\\", "/")) < first.lastIndexOf(target + "/.pi"),
    "the shared root must be bound before its private state is masked");
  assert.equal(first.includes(target + "/.git"), false);
  assert.equal(existsSync(join(source, ".git")), false);
  writeFileSync(join(source, ".git"), "gitdir: /private/repository");
  const second = supervisorMountPlan(mounts, hidden, filesystem).arguments;
  const index = second.indexOf(target + "/.git");
  assert.deepEqual(second.slice(index - 2, index + 1), ["--ro-bind", "/dev/null", target + "/.git"]);
});

function fixture(options?: { idleStopMs?: number; runningCheckIntervalMs?: number; requiresPrivateDependencyStorage?: (project: string) => boolean }) {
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
    assert.ok(calls.some(args => args[0] === "exec" && args.includes("chown 65532:65532 /pinory/extension-data")));
    assert.equal(calls.filter(args => args[0] === "volume" && args[1] === "rm").length, 0);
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

test("replacing an environment keeps its project data volume, then project deletion removes it", async () => {
  const { calls, pool } = fixture();
  const project = "project-cache-lifecycle";
  const lease = await pool.acquire(project, runtime, ["image"]);
  lease.release();
  await pool.replaceProjectEnvironment(project, runtime);
  assert.equal(calls.some(args => args[0] === "volume" && args[1] === "rm"), false);
  await pool.removeProject(project, runtime);
  assert.ok(calls.some(args => args[0] === "volume" && args[1] === "rm" && args[2] === projectExtensionDataVolumeName(project)));
});
test("default bridge shares one installation network with inter-container traffic disabled", async () => {
  const { pool, calls } = fixture();
  const a = await pool.acquire("project-network-a", runtime, ["--network", "bridge", "image"]);
  const b = await pool.acquire("project-network-b", runtime, ["--network", "bridge", "image"]);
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

test("first shared-network startup reclaims only detached Pinory legacy project networks", async () => {
  const { calls, networks, pool } = fixture();
  const oldProject = "project-old-network";
  const labels = projectExtensionDataLabels(oldProject);
  const oldNetwork = projectContainerName(oldProject) + "-net";
  networks.set(oldNetwork, { labels: { "com.pinory.installation": labels.installation, "com.pinory.project": labels.project }, options: {}, attached: 0 });
  networks.set("unrelated-network", { labels: { "com.pinory.installation": "another-installation" }, options: {}, attached: 0 });
  try {
    const lease = await pool.acquire("project-new-network", runtime, ["--network", "bridge", "image"]);
    lease.release();
    const removedIndex = calls.findIndex(args => args[0] === "network" && args[1] === "rm" && args[2] === oldNetwork);
    const createdIndex = calls.findIndex(args => args[0] === "network" && args[1] === "create");
    assert.ok(removedIndex >= 0 && removedIndex < createdIndex, "empty legacy networks are removed before the replacement is allocated");
    assert.equal(networks.has("unrelated-network"), true);
  } finally { await pool.close(); }
});

test("legacy project networks still attached to containers are not removed during migration", async () => {
  const { calls, networks, pool } = fixture();
  const oldProject = "project-busy-old-network";
  const labels = projectExtensionDataLabels(oldProject);
  const oldNetwork = projectContainerName(oldProject) + "-net";
  networks.set(oldNetwork, { labels: { "com.pinory.installation": labels.installation, "com.pinory.project": labels.project }, options: {}, attached: 1 });
  try {
    const lease = await pool.acquire("project-new-network", runtime, ["--network", "bridge", "image"]);
    lease.release();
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
