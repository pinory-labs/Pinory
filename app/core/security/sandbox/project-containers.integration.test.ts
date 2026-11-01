import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { CapabilityBroker, createSystemPrincipal } from "../broker.ts";
import { createDefaultSecurityPolicy } from "../policy.ts";
import { ExecutionRunner, getRunnerCapabilities, resolveBackend } from "../runner.ts";
import { projectContainers } from "./project-containers.ts";
import { DEFAULT_CONTAINER_SHARED_MEMORY_BYTES } from "./docker.ts";
import { prepareExtensionCommand, extensionExecutionRequest } from "../../extension-environment.ts";
import { createExtensionDataDirectories } from "../../extension-data-context.ts";
import { agentResourceMount } from "../../agent-resources.ts";
import { appHomeDir, docsReadmeFile, globalSettingsFile, resourcesDir } from "../../paths.ts";
import { sharedMountTarget } from "./mount-identity.ts";

const available = getRunnerCapabilities().some(item => item.backend === "container" && item.available);
const testImage = process.env.PINORY_TEST_SUPERVISOR_IMAGE?.trim();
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
    const container = projectContainers.status().find(entry => entry.project === root)!;
    assert.ok(container); assert.equal(container.active, 0);
    const third = await runner.run(command("const fs=require('node:fs');fs.writeFileSync('.pi/proof.txt','shared');console.log(require('node:os').hostname())"));
    t.diagnostic("sequential project reuse command completed");
    assert.equal(third.code, 0, third.stderr); assert.equal(third.stdout.trim(), first.stdout.trim());
    assert.equal(projectContainers.status().find(entry => entry.project === root)?.name, container.name);
    const longReady = join(root, ".pi", "long-task-ready");
    long = await runner.start(command("require('node:fs').writeFileSync('.pi/long-task-ready','ready');setInterval(()=>{},1000)"));
    t.diagnostic("long-lived task start returned");
    const readyDeadline = Date.now() + 20000;
    while (!existsSync(longReady) && Date.now() < readyDeadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(existsSync(longReady), true, "long-running task did not start in the shared project container");
    t.diagnostic("long-lived task marker visible to host");
    const readonly = await runner.run(command("const fs=require('node:fs');for(const p of ['/pinory/resources/settings.json','/pinory/global-agent/settings.json']){fs.statSync(p);try{const fd=fs.openSync(p,'r+');fs.closeSync(fd)}catch(e){if(['EROFS','EACCES','EPERM'].includes(e.code))continue;throw e}throw Error('host configuration is writable')}console.log('readonly')"));
    t.diagnostic("readonly global resource check completed");
    assert.equal(readonly.code, 0, readonly.stderr);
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
    const appPlan = await prepareExtensionCommand({ projectDir: root, extensionId: "pinory-browser", extensionKind: "app", packageRoot,
      command: "node", args: ["-e", "const fs=require('node:fs');console.log(JSON.stringify({hostname:require('node:os').hostname(),project:process.env.PINORY_PROJECT_DIR,cwd:process.cwd(),projectSettingsVisible:fs.existsSync('/workspace/.pi/settings.json'),otherExtensionDataVisible:fs.existsSync('/workspace/.pi/data/skill.fixture-skill')}))"],
      cwd: packageRoot, authorization: { request: appCapability, result: broker.assert(appCapability) } });
    const appResult = await runner.run(extensionExecutionRequest(appPlan));
    t.diagnostic("App isolation task completed");
    assert.equal(appResult.code, 0, appResult.stderr);
    assert.equal(JSON.parse(appResult.stdout).hostname, first.stdout.trim());
    assert.equal(JSON.parse(appResult.stdout).project, "/workspace");
    assert.equal(JSON.parse(appResult.stdout).projectSettingsVisible, false, "Apps cannot read the project's .pi settings");
    assert.equal(JSON.parse(appResult.stdout).otherExtensionDataVisible, false, "Apps cannot read another extension's allocated data");
    assert.match(JSON.parse(appResult.stdout).cwd, /^\/pinory\/packages\//);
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

    const sharedRoot = mkdtempSync(join(appHomeDir, "pinory-shared-folder-"));
    t.after(() => rmSync(sharedRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    mkdirSync(join(sharedRoot, ".pi"), { recursive: true });
    writeFileSync(join(sharedRoot, "visible.txt"), "visible");
    writeFileSync(join(sharedRoot, ".pi", "private.txt"), "private");
    const shareTarget = sharedMountTarget(sharedRoot);
    const sharedRead = await runner.run({ ...command("const fs=require('node:fs'),os=require('node:os');console.log(JSON.stringify({visible:fs.readFileSync(process.argv[1],'utf8'),private:fs.existsSync(process.argv[2]),userdataEntries:fs.readdirSync('/pinory/userdata').length,hostRootEntries:fs.readdirSync('/pinory/host-roots').length,interfaces:Object.keys(os.networkInterfaces())}))", appPrincipal),
      arguments: ["-e", "const fs=require('node:fs'),os=require('node:os');console.log(JSON.stringify({visible:fs.readFileSync(process.argv[1],'utf8'),private:fs.existsSync(process.argv[2]),userdataEntries:fs.readdirSync('/pinory/userdata').length,hostRootEntries:fs.readdirSync('/pinory/host-roots').length,interfaces:Object.keys(os.networkInterfaces())}))",
        shareTarget + "/visible.txt", shareTarget + "/.pi/private.txt"], readOnlyMounts: [{ source: sharedRoot, target: shareTarget }] });
    assert.equal(sharedRead.code, 0, sharedRead.stderr);
    assert.deepEqual(JSON.parse(sharedRead.stdout), { visible: "visible", private: false, userdataEntries: 0, hostRootEntries: 0, interfaces: ["lo"] });
    const nestedNamespace = await runner.run(command("const r=require('node:child_process').spawnSync('/usr/bin/unshare',['--user','--map-root-user','true']);if(r.error)throw r.error;console.log(r.status)", appPrincipal));
    assert.equal(nestedNamespace.code, 0, nestedNamespace.stderr);
    assert.notEqual(nestedNamespace.stdout.trim(), "0", "an App cannot create a nested user namespace");
    const sharedWrite = await runner.run({ ...command("const fs=require('node:fs');fs.writeFileSync(process.argv[1],'written-by-app');console.log(fs.existsSync(process.argv[2]))", appPrincipal),
      arguments: ["-e", "const fs=require('node:fs');fs.writeFileSync(process.argv[1],'written-by-app');console.log(fs.existsSync(process.argv[2]))",
        shareTarget + "/visible.txt", shareTarget + "/.pi/private.txt"], writableMounts: [{ source: sharedRoot, target: shareTarget }] });
    assert.equal(sharedWrite.code, 0, sharedWrite.stderr);
    assert.equal(sharedWrite.stdout.trim(), "false", "a writable business share still hides the shared project's .pi");
    assert.equal(readFileSync(join(sharedRoot, "visible.txt"), "utf8"), "written-by-app", "authorized writes reach the original shared directory");
    writeFileSync(join(sharedRoot, "late.txt"), "arrived after container start");
    const sharedUpdate = await runner.run({ ...command("console.log(require('node:fs').readFileSync(process.argv[1],'utf8'))", b),
      arguments: ["-e", "console.log(require('node:fs').readFileSync(process.argv[1],'utf8'))", shareTarget + "/late.txt"],
      readOnlyMounts: [{ source: sharedRoot, target: shareTarget }] });
    assert.equal(sharedUpdate.code, 0, sharedUpdate.stderr);
    assert.equal(sharedUpdate.stdout.trim(), "arrived after container start", "new shared files are visible without restarting the project container");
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
    await shmOwner?.terminate(); await long?.terminate(); await projectContainers.closeProject(root);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    await projectContainers.closeProject(root);
    rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
