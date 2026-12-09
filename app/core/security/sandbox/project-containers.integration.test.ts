import assert from "node:assert/strict";
import { chmodSync, chownSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { CapabilityBroker, createSystemPrincipal } from "../broker.ts";
import { createDefaultSecurityPolicy } from "../policy.ts";
import { ExecutionRunner, getRunnerCapabilities, resolveBackend } from "../runner.ts";
import { projectContainers, ProjectContainerPool, projectExtensionDataLabels, projectExtensionDataVolumeName } from "./project-containers.ts";
import { containerSourcePath, DEFAULT_CONTAINER_SHARED_MEMORY_BYTES, prepareContainerCommand } from "./docker.ts";
import type { ProjectResourceBudget } from "./project-resource-budget.ts";
import { prepareExtensionCommand, extensionExecutionRequest } from "../../extension-environment.ts";
import { createExtensionDataDirectories } from "../../extension-data-context.ts";
import { agentResourceMount } from "../../agent-resources.ts";
import { docsReadmeFile, globalSettingsFile, resourcesDir } from "../../paths.ts";
import { resolveContainerEngineAsync } from "./container-engine.ts";
import { runContainerCommand } from "./container-command.ts";
import { extensionDataStorageIdentity } from "./extension-data-storage.ts";

const available = getRunnerCapabilities().some(item => item.backend === "container" && item.available);
const testImage = process.env.PINORY_TEST_SUPERVISOR_IMAGE?.trim();

test("quota changes update an existing container even before the new server acquires a lease", {
  skip: !available || !testImage ? "Requires a test runner image and container runtime" : false,
  timeout: 60_000,
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-saved-budget-"));
  const runtime = await resolveContainerEngineAsync();
  assert.ok(runtime);
  const first = new ProjectContainerPool();
  const budget = { cpuCores: 1.25, memoryBytes: 512 * 1024 ** 2 };
  let savedBudget: ProjectResourceBudget = {};
  const next = new ProjectContainerPool(runContainerCommand, { resourceBudgetProvider: () => savedBudget });
  const specification = ["--network", "none", "--entrypoint", "/bin/sh", testImage!, "-ec",
    "touch /tmp/pinory-project-ready; exec sleep 120"];
  try {
    const lease = await first.acquire(root, runtime, specification, undefined, "task", { dependencyVolume: null });
    lease.release();
    const inspect = async () => {
      const result = await runContainerCommand(runtime, ["inspect", "--format",
        "{{.Id}} {{.HostConfig.NanoCpus}} {{.HostConfig.Memory}}", lease.name], 15_000);
      assert.equal(result.code, 0, result.stderr);
      return result.stdout?.trim().split(/\s+/);
    };
    const before = await inspect();
    assert.deepEqual(before?.slice(1), ["0", "0"]);
    await next.applyResourceBudget(root, budget, () => { savedBudget = budget; }, runtime);
    assert.deepEqual(await inspect(), [before?.[0], "1250000000", String(budget.memoryBytes)]);
    assert.deepEqual(savedBudget, budget);
    assert.equal(next.status().length, 0, "a settings change does not start or adopt a new container");
  } finally {
    await Promise.all([first.close(), next.close()]);
    await first.removeProject(root, runtime);
    rmSync(root, { recursive: true, force: true });
  }
});

test("a fixed pool keeps its actual engine limits when a new host adopts it", {
  skip: !available || !testImage ? "Requires a test runner image and container runtime" : false,
  timeout: 60_000,
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-fixed-limits-"));
  const runtime = await resolveContainerEngineAsync();
  assert.ok(runtime);
  const original = new ProjectContainerPool();
  const restarted = new ProjectContainerPool();
  const specification = ["--network", "none", "--memory", "768m", "--memory-swap", "768m", "--cpus", "2",
    "--pids-limit", "1024", "--entrypoint", "/bin/sh", testImage!, "-ec",
    "touch /tmp/pinory-project-ready; exec sleep 120"];
  const policy = { dependencyVolume: null, fixedResourceLimits: true };
  const check = async (name: string) => {
    const result = await runContainerCommand(runtime, ["inspect", "--format",
      "{{.Id}} {{.HostConfig.NanoCpus}} {{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{.HostConfig.PidsLimit}}", name], 15_000);
    assert.equal(result.code, 0, result.stderr);
    const [id, ...limits] = result.stdout!.trim().split(/\s+/);
    assert.deepEqual(limits, ["2000000000", "805306368", "805306368", "1024"]);
    return id;
  };
  try {
    const first = await original.acquire(root, runtime, specification, undefined, "task", policy);
    first.release();
    const id = await check(first.name);
    const next = await restarted.acquire(root, runtime, specification, undefined, "task", policy);
    next.release();
    assert.equal(await check(next.name), id, "adoption keeps the original container and its limits");
  } finally {
    await restarted.removeProject(root, runtime);
    await Promise.all([original.close(), restarted.close()]);
    rmSync(root, { recursive: true, force: true });
  }
});

test("reopening a stopped Docker project keeps matching limits and applies changed limits before start", {
  skip: !available || !testImage ? "Requires a test runner image and container runtime" : false,
  timeout: 60_000,
}, async t => {
  const engine = await resolveContainerEngineAsync();
  if (engine?.name !== "docker") return t.skip("Requires Docker's inspected resource fields");
  const root = mkdtempSync(join(tmpdir(), "pinory-restart-budget-"));
  const calls: string[] = [];
  let budget: ProjectResourceBudget = {};
  const pool = new ProjectContainerPool((runtime, args, timeout) => {
    calls.push(args[0]!);
    return runContainerCommand(runtime, args, timeout);
  }, { resourceBudgetProvider: () => budget });
  const specification = ["--network", "none", "--entrypoint", "/bin/sh", testImage!, "-ec",
    "touch /tmp/pinory-project-ready; exec sleep 120"];
  const acquire = () => pool.acquire(root, engine, specification, undefined, "task", { dependencyVolume: null });
  try {
    (await acquire()).release();
    await pool.stopProject(root, engine);
    calls.length = 0;
    const resumed = await acquire();
    resumed.release();
    assert.deepEqual(calls, ["inspect", "start", "exec"]);
    await pool.stopProject(root, engine);
    budget = { cpuCores: 1, memoryBytes: 256 * 1024 ** 2 };
    calls.length = 0;
    const resized = await acquire();
    resized.release();
    assert.equal(resized.name, resumed.name);
    assert.deepEqual(calls, ["inspect", "update", "start", "exec"]);
  } finally {
    await pool.removeProject(root, engine);
    await pool.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("real project init reuses a retained non-root-owned data volume without changing extension files", {
  skip: !available ? "No container runtime configured" : !testImage ? "Set PINORY_TEST_SUPERVISOR_IMAGE to an isolated test image" : false,
  timeout: 90000
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-retained-volume-"));
  const runtime = await resolveContainerEngineAsync(); assert.ok(runtime);
  const volume = projectExtensionDataVolumeName(root), labels = projectExtensionDataLabels(root);
  const command = async (args: string[]) => {
    const result = await runContainerCommand(runtime, args, 15000);
    assert.equal(result.code, 0, result.stderr); return result;
  };
  const pool = new ProjectContainerPool(runContainerCommand, { requiresPrivateDependencyStorage: () => true });
  const constraints = { containerImage: testImage!, network: "deny" as const };
  const plan = prepareContainerCommand({ executable: "node", cwd: root, projectDir: root, env: {}, requestId: "retained-volume", constraints }, root, constraints, runtime);
  try {
    await command(["volume", "create", "--label", "com.pinory.installation=" + labels.installation,
      "--label", "com.pinory.project=" + labels.project, volume]);
    await command(["run", "--rm", "--user", "0:0", "--mount", `type=volume,source=${volume},target=/data`,
      "--entrypoint", "/bin/sh", testImage!, "-ec", "mkdir /data/retained; echo preserved > /data/retained/proof.txt; chown 65532:65532 /data/retained; chown 65532:65532 /data; chmod 755 /data"]);
    const verify = async (name: string) => {
      const proof = await command(["exec", name, "/bin/sh", "-ec", 'stat -c "%u:%g %a" /pinory/extension-data /pinory/extension-data/retained; cat /pinory/extension-data/retained/proof.txt']);
      assert.match(proof.stdout!, /0:0 1777\n65532:65532 755\npreserved/);
    };
    const first = await pool.acquire(root, runtime, plan.specification);
    const name = first.name;
    await verify(name); first.release();
    await pool.stopProject(root, runtime);
    const resumed = await pool.acquire(root, runtime, plan.specification);
    assert.equal(resumed.name, name);
    await verify(name); resumed.release();
  } finally {
    await pool.removeProject(root, runtime); await pool.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("volume cleanup removes only the selected extension and refuses foreign project labels", {
  skip: !available || !testImage ? "Requires a test runner image and container runtime" : false,
  timeout: 90000,
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-extension-volume-cleanup-"));
  const runtime = await resolveContainerEngineAsync(); assert.ok(runtime);
  const pool = new ProjectContainerPool();
  const volume = projectExtensionDataVolumeName(root), labels = projectExtensionDataLabels(root);
  const target = extensionDataStorageIdentity("remove-app", "app");
  const retained = extensionDataStorageIdentity("keep-app", "app");
  const command = async (args: string[]) => {
    const result = await runContainerCommand(runtime, args, 15000);
    assert.equal(result.code, 0, result.stderr); return result;
  };
  const create = (projectLabel: string) => command(["volume", "create", "--label", "com.pinory.installation=" + labels.installation,
    "--label", "com.pinory.project=" + projectLabel, volume]);
  const probe = (script: string) => command(["run", "--rm", "--network=none", "--user", "0:0", "--mount", `type=volume,source=${volume},target=/data`,
    "--entrypoint", "/bin/sh", testImage!, "-ec", script, "volume-fixture", target, retained]);
  try {
    await create("foreign-fixture");
    await probe('mkdir -p "/data/$1/dependencies"');
    await assert.rejects(pool.measureExtensionDependencies(root, testImage, runtime), /身份不匹配/);
    await assert.rejects(pool.removeExtensionDependencies(root, "remove-app", "app", testImage!, runtime), /身份不匹配/);
    await probe('test -d "/data/$1/dependencies"');
    await command(["volume", "rm", volume]);
    await create(labels.project);
    await probe('mkdir -p "/data/$1/dependencies" "/data/$2/dependencies"; echo kept > "/data/$2/dependencies/proof"; printf test > "/data/$1/dependencies/a"; ln "/data/$1/dependencies/a" "/data/$1/dependencies/b"');
    const usage = await pool.measureExtensionDependencies(root, testImage, runtime);
    assert.equal(usage.get(target), 4); assert.equal(usage.get(retained), 5);
    await pool.removeExtensionDependencies(root, "remove-app", "app", testImage!, runtime);
    assert.equal((await probe('test ! -e "/data/$1"; cat "/data/$2/dependencies/proof"')).stdout?.trim(), "kept");
    assert.deepEqual([...await pool.measureExtensionDependencies(root,testImage,runtime)],[[retained,5]]);
  } finally {
    await runContainerCommand(runtime, ["volume", "rm", volume], 15000);
    await pool.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("real project environment supports concurrent sessions, reuse and independent cancellation", {
  skip: !available ? "No container runtime configured" : !testImage ? "Set PINORY_TEST_SUPERVISOR_IMAGE to an isolated test image" : false,
  timeout: 120000
}, async t => {
  mkdirSync(dirname(globalSettingsFile), { recursive: true });
  if (!existsSync(globalSettingsFile)) writeFileSync(globalSettingsFile, "{}");
  const root = mkdtempSync(join(tmpdir(), "pinory-shared-environment-"));
  mkdirSync(join(root, ".pi")); writeFileSync(join(root, ".pi", "settings.json"), "{}");
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([root]) });
  const runner = new ExecutionRunner(broker);
  const constraints = { runner: "isolated-strict", roots: [root], globalAccess: "read" as const, network: "deny" as const,
    containerImage: testImage!, timeoutMs: 30000 };
  assert.equal(resolveBackend("isolated-strict", constraints, root), "container");
  const principal = (sessionId: string) => {
    broker.addGrant({ scope: "session", sessionId, principalId: "fixture", capability: "process.exec", effect: "allow" });
    return createSystemPrincipal({ projectId: root, projectPath: root, sessionId, chain: [{ kind: "user", id: "fixture" }] });
  };
  const a = principal("a"), b = principal("b");
  const command = (script: string, actor = a) => ({ executable: "node", arguments: ["-e", script], cwd: root, principal: actor, constraints });
  let long: Awaited<ReturnType<ExecutionRunner["start"]>> | undefined;
  let shmOwner: Awaited<ReturnType<ExecutionRunner["start"]>> | undefined;
  try {
    const [first, second] = await Promise.all([runner.run(command("console.log(require('node:os').hostname())")),
      runner.run(command("console.log(require('node:os').hostname())", b))]);
    t.diagnostic("concurrent agent commands completed");
    assert.equal(first.code, 0, first.stderr); assert.equal(second.code, 0, second.stderr);
    assert.equal(first.stdout.trim(), second.stdout.trim());
    const sharedMemory = await runner.run(command("const s=require('node:fs').statfsSync('/dev/shm'); console.log(s.bsize*s.blocks)"));
    t.diagnostic("shared memory command completed");
    assert.equal(sharedMemory.code, 0, sharedMemory.stderr);
    assert.equal(Number(sharedMemory.stdout.trim()), DEFAULT_CONTAINER_SHARED_MEMORY_BYTES);
    const shmReady = join(root, ".pi", "shm-owner-ready");
    shmOwner = await runner.start(command("const fs=require('node:fs');fs.writeFileSync('/dev/shm/pinory-task-private','private');fs.writeFileSync('.pi/shm-owner-ready','ready');setInterval(()=>{},1000)"));
    const shmDeadline = Date.now() + 20000;
    while (!existsSync(shmReady) && Date.now() < shmDeadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(existsSync(shmReady), true, "shared-memory owner task did not start");
    const shmIsolation = await runner.run(command("console.log(require('node:fs').existsSync('/dev/shm/pinory-task-private'))", b));
    t.diagnostic("private shared-memory check completed");
    assert.equal(shmIsolation.code, 0, shmIsolation.stderr);
    assert.equal(shmIsolation.stdout.trim(), "false", "concurrent tasks must not share /dev/shm contents");
    await shmOwner.terminate(); shmOwner = undefined;
    const stdinText = "订单\nPO002610180505\n";
    const stdinEcho = await runner.run({ ...command("let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',v=>s+=v);process.stdin.on('end',()=>process.stdout.write(s))"), stdin: stdinText });
    t.diagnostic("stdin forwarding check completed");
    assert.equal(stdinEcho.code, 0, stdinEcho.stderr);
    assert.equal(stdinEcho.stdout, stdinText, "Supervisor policy framing preserves the task's stdin payload");
    let desiredBudget:ProjectResourceBudget = {};
    projectContainers.setResourceBudgetProvider(() => desiredBudget);
    const container = projectContainers.status().find(entry => entry.project === root)!;
    assert.ok(container); assert.equal(container.active, 0);
    const third = await runner.run(command("const fs=require('node:fs');fs.writeFileSync('.pi/proof.txt','shared');console.log(require('node:os').hostname())"));
    t.diagnostic("sequential project reuse command completed");
    assert.equal(third.code, 0, third.stderr); assert.equal(third.stdout.trim(), first.stdout.trim());
    assert.equal(projectContainers.status().find(entry => entry.project === root)?.name, container.name);
    const engine = await resolveContainerEngineAsync();assert.ok(engine,"the configured project container engine remains available");
    const inspectBudget = async () => runContainerCommand(engine!,["inspect","--format","{{.Id}} {{.HostConfig.NanoCpus}} {{.HostConfig.Memory}} {{.HostConfig.MemorySwap}}",container.name],10000);
    const beforeBudget=await inspectBudget();assert.equal(beforeBudget.code,0,beforeBudget.stderr);assert.ok(beforeBudget.stdout,"container inspection did not return budget fields");
    const newBudget={cpuCores:1.25,memoryBytes:512*1024*1024};
    await projectContainers.applyResourceBudget(root, newBudget, () => { desiredBudget = newBudget; });
    const withBudget=await inspectBudget();assert.equal(withBudget.code,0,withBudget.stderr);assert.ok(withBudget.stdout,"container inspection did not return updated budget fields");
    assert.deepEqual(withBudget.stdout.trim().split(/\s+/),[beforeBudget.stdout.trim().split(/\s+/)[0],"1250000000",String(512*1024*1024),String(1024*1024*1024)],"a quota update changes only the existing container's resource settings");
    desiredBudget={};
    const quotaCleared=await runner.run(command("console.log('quota-cleared')"));assert.equal(quotaCleared.code,0,quotaCleared.stderr);
    const afterBudget=await inspectBudget();assert.equal(afterBudget.code,0,afterBudget.stderr);assert.ok(afterBudget.stdout,"container inspection did not return cleared budget fields");
    const engineCpuCount = await runContainerCommand(engine!,["info","--format","{{.NCPU}}"],10000);
    assert.equal(engineCpuCount.code,0,engineCpuCount.stderr);assert.ok(engineCpuCount.stdout,"container engine did not report its CPU capacity");
    assert.deepEqual(afterBudget.stdout.trim().split(/\s+/),[beforeBudget.stdout.trim().split(/\s+/)[0],String(Number(engineCpuCount.stdout.trim())*1_000_000_000),
      "4611686018427355136","9223372036854710272"],"clearing quotas restores the full engine capacity without replacing the container");
    const longReady = join(root, ".pi", "long-task-ready");
    long = await runner.start(command("require('node:fs').writeFileSync('.pi/long-task-ready','ready');setInterval(()=>{},1000)"));
    t.diagnostic("long-lived task start returned");
    const readyDeadline = Date.now() + 20000;
    while (!existsSync(longReady) && Date.now() < readyDeadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(existsSync(longReady), true, "long-running task did not start in the shared project container");
    t.diagnostic("long-lived task marker visible to host");
    const readonly = await runner.run(command("const fs=require('node:fs');const resource='/pinory/resources/settings.json';fs.statSync(resource);try{const fd=fs.openSync(resource,'r+');fs.closeSync(fd)}catch(e){if(['EROFS','EACCES','EPERM'].includes(e.code)){try{fs.statSync('/pinory/global-agent/settings.json')}catch(privateSettings){if(privateSettings.code==='ENOENT'){console.log('readonly-and-private');process.exit(0)}throw privateSettings}}throw e}throw Error('system resource is writable')"));
    t.diagnostic("readonly global resource check completed");
    assert.equal(readonly.code, 0, readonly.stderr); assert.equal(readonly.stdout.trim(), "readonly-and-private");
    const skillRoot = join(root, ".pi", "skills", "fixture-skill");
    mkdirSync(skillRoot, { recursive: true });
    writeFileSync(join(skillRoot, "run.mjs"), "console.log(JSON.stringify({ hostname: (await import('node:os')).hostname(), project: process.env.PINORY_PROJECT_DIR, data: JSON.parse(process.env.PINORY_DATA_DIRS).project }))");
    const capability = { capability: "process.exec" as const, operation: "execute", principal: b,
      resource: { kind: "command" as const, executable: "node", cwd: root }, constraints };
    const plan = await prepareExtensionCommand({ projectDir: root, extensionId: "fixture-skill", extensionKind: "skill",
      packageRoot: skillRoot, command: "node", args: [join(skillRoot, "run.mjs")], cwd: root, environment: { language: "node" },
      authorization: { request: capability, result: broker.assert(capability) } });
    const skill = await runner.run(extensionExecutionRequest(plan));
    t.diagnostic("Skill task completed");
    assert.equal(skill.code, 0, skill.stderr);
    assert.equal(JSON.parse(skill.stdout).hostname, first.stdout.trim(), "Skill preparation and execution reuse the live project container");
    assert.equal(JSON.parse(skill.stdout).project, "/workspace");
    assert.match(JSON.parse(skill.stdout).data, /^\/workspace\/\.pi\/data\/skill\./);
    const resource = agentResourceMount({ path: docsReadmeFile, directory: false, executable: false }, root);
    const documentationScript = "const fs=require('node:fs');console.log(require('node:os').hostname()+':'+fs.readFileSync(process.argv[1],'utf8').length)";
    const documentation = await runner.run({ ...command(documentationScript), arguments: ["-e", documentationScript, docsReadmeFile],
      readOnlyMounts: [resource], mapReadOnlyPaths: true });
    t.diagnostic("explicit readonly resource mount completed");
    assert.equal(documentation.code, 0, documentation.stderr);
    assert.ok(documentation.stdout.startsWith(first.stdout.trim() + ":"), documentation.stdout);
    // An installed App lives outside the project. Its cwd and global data
    // must change only this exec task, never the shared /workspace mount.
    const packageRoot = join(resourcesDir, "apps", "pinory-browser");
    const data = createExtensionDataDirectories({ projectDir: root, extensionId: "pinory-browser", extensionKind: "app" });
    const appPrincipal = { ...b, chain: [...b.chain, { kind: "app" as const, id: "pinory-browser" }] };
    broker.addGrant({ scope: "session", sessionId: "b", principalId: "pinory-browser", capability: "process.exec", effect: "allow" });
    const appCapability = { ...capability, principal: appPrincipal, constraints: { ...constraints, extensionStorage: { id: "pinory-browser", kind: "app" as const, packagePath: packageRoot, data } } };
    const appScript = [
      "const fs=require('node:fs'),path=require('node:path'),dirs=JSON.parse(process.env.PINORY_DATA_DIRS);",
      "fs.mkdirSync(dirs.project,{recursive:true});fs.writeFileSync(path.join(dirs.project,'supervisor-mount-proof.txt'),'written');",
      "console.log(JSON.stringify({hostname:require('node:os').hostname(),project:process.env.PINORY_PROJECT_DIR,cwd:process.cwd(),projectSettingsVisible:fs.existsSync('/workspace/.pi/settings.json'),privateSourceDescriptorVisible:fs.readdirSync('/proc/self/fd').some(fd=>{try{const p=fs.readlinkSync('/proc/self/fd/'+fd);return ['/workspace/.pi','/pinory/resources','/pinory/extension-data','/pinory/host-roots'].some(root=>p===root||p.startsWith(root+'/'))}catch{return false}}),otherExtensionDataVisible:fs.existsSync('/workspace/.pi/data/skill.fixture-skill'),dataWrite:fs.readFileSync(path.join(dirs.project,'supervisor-mount-proof.txt'),'utf8')}));"
    ].join("");
    const appPlan = await prepareExtensionCommand({ projectDir: root, extensionId: "pinory-browser", extensionKind: "app", packageRoot,
      command: "node", args: ["-e", appScript],
      cwd: packageRoot, authorization: { request: appCapability, result: broker.assert(appCapability) } });
    const appResult = await runner.run(extensionExecutionRequest(appPlan));
    t.diagnostic("App isolation task completed");
    assert.equal(appResult.code, 0, appResult.stderr);
    assert.equal(JSON.parse(appResult.stdout).hostname, first.stdout.trim());
    assert.equal(JSON.parse(appResult.stdout).project, "/workspace");
    assert.equal(JSON.parse(appResult.stdout).projectSettingsVisible, false, "Apps cannot read the project's .pi settings");
    assert.equal(JSON.parse(appResult.stdout).privateSourceDescriptorVisible, false, "Supervisor source descriptors must not survive in the App process");
    assert.equal(JSON.parse(appResult.stdout).otherExtensionDataVisible, false, "Apps cannot read another extension's allocated data");
    assert.equal(JSON.parse(appResult.stdout).dataWrite, "written", "Apps can access their own data after the project .pi tree is hidden");
    assert.equal(readFileSync(join(data.project!, "supervisor-mount-proof.txt"), "utf8"), "written");
    assert.match(JSON.parse(appResult.stdout).cwd, /^\/pinory\/packages\//);
    mkdirSync(join(root, ".pi", "pinory"), { recursive: true });
    writeFileSync(join(root, ".pi", "pinory", "project-state.json"), "project-owned");
    const configurationScript = [
      "const fs=require('node:fs'),cp=require('node:child_process');",
      "fs.writeFileSync('/workspace/.pi/config-proof.json','allowed');",
      "const child=cp.spawnSync(process.execPath,['-e',`const fs=require('node:fs');try{fs.renameSync('/workspace/.pi','/workspace/.pi-moved');fs.renameSync('/workspace/.pi-moved','/workspace/.pi');console.log('renamed')}catch(e){console.log(e.code)}`],{encoding:'utf8'});",
      "if(child.status!==0)throw Error(child.stderr);",
      "console.log(JSON.stringify({settingsVisible:fs.existsSync('/workspace/.pi/settings.json'),projectStateVisible:fs.existsSync('/workspace/.pi/pinory/project-state.json'),rename:child.stdout.trim()}));"
    ].join("");
    broker.setPolicy({ ...broker.getPolicy(), sourcePermissions: { "app:pinory-browser": { "project-config": "allow" } } });
    const configuredPlan = await prepareExtensionCommand({ projectDir: root, extensionId: "pinory-browser", extensionKind: "app", packageRoot,
      command: "node", args: ["-e", configurationScript], cwd: packageRoot,
      authorization: { request: appCapability, result: broker.assert(appCapability) } });
    const configured = await runner.run(extensionExecutionRequest(configuredPlan));
    assert.equal(configured.code, 0, configured.stderr);
    const configuration = JSON.parse(configured.stdout);
    assert.equal(configuration.settingsVisible, true, "the configuration grant exposes the project's .pi contents");
    assert.equal(configuration.projectStateVisible, true, "project configuration permission includes project-local Pinory state");
    assert.equal(configuration.rename, "EBUSY", "the App cannot replace .pi while its allocated data is mounted below it");
    assert.equal(readFileSync(join(root, ".pi", "pinory", "project-state.json"), "utf8"), "project-owned");
    assert.equal(readFileSync(join(root, ".pi", "config-proof.json"), "utf8"), "allowed");
    assert.equal(projectContainers.status().find(entry => entry.project === root)?.name, container.name,
      "granting project configuration does not rebuild the project container");
    broker.setPolicy({ ...broker.getPolicy(), sourcePermissions: {} });
    if (data.global) {
      const globalResult = await runner.run({ ...extensionExecutionRequest(appPlan), cwd: data.global });
      assert.equal(globalResult.code, 0, globalResult.stderr);
      assert.equal(JSON.parse(globalResult.stdout).hostname, first.stdout.trim());
      assert.equal(JSON.parse(globalResult.stdout).project, "/workspace");
      assert.match(JSON.parse(globalResult.stdout).cwd, /^\/pinory\/data\/global\//);
    }
    const surviving = await runner.run(command("setTimeout(()=>console.log('survived'),1500)", b));
    assert.equal(surviving.code, 0, surviving.stderr); assert.equal(surviving.stdout.trim(), "survived");
    assert.equal(projectContainers.status().find(entry => entry.project === root)?.name, container.name);

    const sharedHostPath = join(dirname(root), basename(root) + "-other-project", "private.txt");
    assert.throws(() => containerSourcePath(dirname(sharedHostPath),root),/当前项目容器已挂载的项目或运行资源/,
      "shared host paths cannot become container mounts; extensions use the Core file API");
    const nestedNamespace = await runner.run(command("const r=require('node:child_process').spawnSync('/usr/bin/unshare',['--user','--map-root-user','true']);if(r.error)throw r.error;console.log(r.status)", appPrincipal));
    assert.equal(nestedNamespace.code, 0, nestedNamespace.stderr);
    assert.notEqual(nestedNamespace.stdout.trim(), "0", "an App cannot create a nested user namespace");
    assert.equal(projectContainers.status().find(entry => entry.project === root)?.name, container.name);

    const changedPolicy = await runner.run({ ...command("console.log('new-policy')", b),
      constraints: { ...constraints, globalAccess: "write", network: "allow" } });
    assert.equal(changedPolicy.code, 0, changedPolicy.stderr);
    assert.equal(changedPolicy.stdout.trim(), "new-policy");
    assert.equal(projectContainers.status().find(entry => entry.project === root)?.name, container.name,
      "task permission and network changes reuse the same project container");
    assert.equal(projectContainers.status().find(entry => entry.project === root)?.activeTasks, 1,
      "policy changes can run while a long-lived task remains connected");
  } finally {
    projectContainers.setResourceBudgetProvider(() => undefined);
    await shmOwner?.terminate(); await long?.terminate(); await projectContainers.removeProject(root);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("different projects run concurrently in separate persistent containers", {
  skip: !available ? "No container runtime configured" : !testImage ? "Set PINORY_TEST_SUPERVISOR_IMAGE to an isolated test image" : false,
  timeout: 90000
}, async t => {
  mkdirSync(dirname(globalSettingsFile), { recursive: true });
  if (!existsSync(globalSettingsFile)) writeFileSync(globalSettingsFile, "{}");
  const parent = mkdtempSync(join(tmpdir(), "pinory-parallel-projects-"));
  const roots = [join(parent, "project-a"), join(parent, "project-b")];
  const markers = roots.map(root => join(root, ".pi", "concurrent-ready"));
  for (const [index, root] of roots.entries()) {
    mkdirSync(join(root, ".pi"), { recursive: true });
    writeFileSync(join(root, ".pi", "settings.json"), "{}");
    writeFileSync(join(root, "project-id"), `project-${index + 1}`);
  }
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy(roots) });
  const runner = new ExecutionRunner(broker);
  const constraints = (root: string) => ({ runner: "isolated-strict" as const, roots: [root],
    globalAccess: "read" as const, network: "deny" as const, containerImage: testImage!, timeoutMs: 30000 });
  const principals = roots.map((root, index) => {
    const sessionId = `project-${index + 1}`;
    broker.addGrant({ scope: "session", sessionId, principalId: "fixture", capability: "process.exec", effect: "allow" });
    return createSystemPrincipal({ projectId: root, projectPath: root, sessionId,
      chain: [{ kind: "user", id: "fixture" }] });
  });
  const command = (index: number) => ({ executable: "node", arguments: ["-e",
    "const fs=require('node:fs'),os=require('node:os');fs.writeFileSync('.pi/concurrent-ready.tmp',os.hostname()+':'+fs.readFileSync('project-id','utf8'));fs.renameSync('.pi/concurrent-ready.tmp','.pi/concurrent-ready');setInterval(()=>{},1000)"],
    cwd: roots[index]!, principal: principals[index]!, constraints: constraints(roots[index]!) });
  const tasks: Array<Awaited<ReturnType<ExecutionRunner["start"]>>> = [];
  try {
    await Promise.all(roots.map((_, index) => runner.start(command(index)).then(task => { tasks.push(task); })));
    const deadline = Date.now() + 30000;
    while (!markers.every(existsSync) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(markers.every(existsSync), "both project tasks should become active concurrently");
    const identities = markers.map(marker => readFileSync(marker, "utf8"));
    assert.match(identities[0]!, /:project-1$/);
    assert.match(identities[1]!, /:project-2$/);
    assert.notEqual(identities[0]!.split(":", 1)[0], identities[1]!.split(":", 1)[0],
      "each project's command must run in a different container");
    const environments = roots.map(root => projectContainers.status().find(entry => entry.project === root));
    assert.ok(environments.every(Boolean));
    assert.notEqual(environments[0]!.name, environments[1]!.name);
    assert.ok(environments.every(entry => entry!.activeTasks === 1), "both project containers should have a live task lease");
    t.diagnostic("two projects ran at the same time in separate persistent containers");
  } finally {
    await Promise.all(tasks.map(task => task.terminate()));
    await Promise.all(roots.map(root => projectContainers.removeProject(root)));
    rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("root socket deployment keeps the task inside its reduced Supervisor boundary", {
  skip: !available ? "No container runtime configured" : !testImage ? "Set PINORY_TEST_SUPERVISOR_IMAGE to an isolated test image" : false,
  timeout: 30000
}, async () => {
  const parent = mkdtempSync(join(tmpdir(), "pinory-root-supervisor-"));
  const root = join(parent, "workspace");
  mkdirSync(root, { recursive: true });
  chmodSync(parent, 0o700); chmodSync(root, 0o700);
  mkdirSync(join(root, ".pi"), { recursive: true });
  writeFileSync(join(root, ".pi", "settings.json"), "{}");
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([root]) });
  const sessionId = "root-supervisor";
  broker.addGrant({ scope: "session", sessionId, principalId: "fixture", capability: "process.exec", effect: "allow" });
  const principal = createSystemPrincipal({ projectId: root, projectPath: root, sessionId,
    chain: [{ kind: "user", id: "fixture" }, { kind: "app", id: "fixture-app" }] });
  const constraints = { runner: "isolated-strict" as const, roots: [root], network: "deny" as const,
    containerImage: testImage!, containerUser: "0:0", timeoutMs: 30000 };
  const script = [
    "const fs=require('node:fs'),cp=require('node:child_process');",
    "const status=Object.fromEntries(fs.readFileSync('/proc/self/status','utf8').split(String.fromCharCode(10)).filter(line=>line.startsWith('Cap')).map(line=>{const i=line.indexOf(':');return[line.slice(0,i),line.slice(i+1).trim()]})),capabilities=Object.fromEntries(['CapEff','CapPrm','CapInh','CapBnd','CapAmb'].map(name=>[name,status[name]]));",
    "const userns=cp.spawnSync('/usr/bin/unshare',['--user','--map-root-user','true']);",
    "fs.mkdirSync('/tmp/pinory-root-smoke',{recursive:true});",
    "const mount=cp.spawnSync('/usr/bin/mount',['-t','tmpfs','tmpfs','/tmp/pinory-root-smoke']);",
    "fs.writeFileSync('/workspace/root-supervisor-proof','ok');",
    "console.log(JSON.stringify({uid:process.getuid(),capabilities,privateSettings:fs.existsSync('/workspace/.pi/settings.json'),userns:userns.status,mount:mount.status}));"
  ].join("");
  try {
    const result = await new ExecutionRunner(broker).run({ executable: "node", arguments: ["-e", script], cwd: root, principal, constraints });
    assert.equal(result.code, 0, result.stderr);
    const value = JSON.parse(result.stdout);
    assert.equal(value.uid, 0, "root-owned project mounts remain usable in the nested task");
    for (const [name, capabilityMask] of Object.entries(value.capabilities))
      assert.equal(capabilityMask, "0000000000000000", `the App receives no ${name} Linux capabilities`);
    assert.equal(value.privateSettings, false, "the App cannot see the project's .pi tree");
    assert.notEqual(value.userns, 0, "the App cannot create a nested user namespace");
    assert.notEqual(value.mount, 0, "the App cannot mount a filesystem");
    assert.equal(readFileSync(join(root, ".pi", "settings.json"), "utf8"), "{}");
    assert.equal(readFileSync(join(root, "root-supervisor-proof"), "utf8"), "ok");
  } finally {
    await projectContainers.removeProject(root);
    rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("native Linux project owner can write bind-mounted files without gaining task capabilities", {
  skip: process.platform !== "linux" || process.getuid?.() !== 0 ? "Requires a Linux root test harness to create a UID 1000 project"
    : !available ? "No container runtime configured" : !testImage ? "Set PINORY_TEST_SUPERVISOR_IMAGE to an isolated test image" : false,
  timeout: 60000
}, async () => {
  const parent = mkdtempSync(join(tmpdir(), "pinory-project-owner-"));
  const root = join(parent, "workspace");
  mkdirSync(join(root, ".pi"), { recursive: true });
  writeFileSync(join(root, ".pi", "private.txt"), "not visible to the App");
  chmodSync(parent, 0o755);
  chmodSync(root, 0o700);
  chownSync(root, 1000, 1000);
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([root]) });
  broker.addGrant({ scope: "session", sessionId: "owner-write", principalId: "fixture", capability: "process.exec", effect: "allow" });
  const principal = createSystemPrincipal({ projectId: root, projectPath: root, sessionId: "owner-write",
    chain: [{ kind: "user", id: "fixture" }, { kind: "app", id: "owner-fixture" }] });
  try {
    const result = await new ExecutionRunner(broker).run({ executable: "node", arguments: ["-e", [
      "const fs=require('node:fs');fs.writeFileSync('owner-proof.txt','written by project owner');",
      "console.log(JSON.stringify({uid:process.getuid(),gid:process.getgid(),privateSettings:fs.existsSync('/workspace/.pi/private.txt'),",
      "caps:fs.readFileSync('/proc/self/status','utf8').match(/^CapEff:\\s*(.*)$/m)[1]}));"
    ].join("")], cwd: root, principal, constraints: { runner: "isolated-strict", roots: [root], network: "deny",
      containerImage: testImage!, timeoutMs: 30000 } });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { uid: 1000, gid: 1000, privateSettings: false, caps: "0000000000000000" });
    const proof = join(root, "owner-proof.txt");
    assert.equal(readFileSync(proof, "utf8"), "written by project owner");
    assert.equal(statSync(proof).uid, 1000);
    assert.equal(statSync(proof).gid, 1000);
    assert.equal(statSync(root).uid, 1000, "the runner must not chown the host project");
  } finally {
    await projectContainers.removeProject(root);
    rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
