import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CapabilityBroker, createSystemPrincipal } from "../broker.ts";
import { createDefaultSecurityPolicy } from "../policy.ts";
import { ExecutionRunner, getRunnerCapabilities, resolveBackend } from "../runner.ts";
import { projectContainers } from "./project-containers.ts";
import { DEFAULT_CONTAINER_SHARED_MEMORY_BYTES } from "./docker.ts";
import { prepareExtensionCommand, extensionExecutionRequest } from "../../extension-environment.ts";
import { createExtensionDataDirectories } from "../../extension-data-context.ts";
import { agentResourceMount } from "../../agent-resources.ts";
import { docsReadmeFile, resourcesDir } from "../../paths.ts";

const available = getRunnerCapabilities().some(item => item.backend === "container" && item.available);
test("real project environment supports concurrent sessions, reuse and independent cancellation", {
  skip: available ? false : "No container runtime configured", timeout: 120000
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-shared-environment-"));
  mkdirSync(join(root, ".pi")); writeFileSync(join(root, ".pi", "settings.json"), "{}");
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([root]) });
  const runner = new ExecutionRunner(broker);
  const constraints = { runner: "isolated-strict", roots: [root], globalAccess: "read" as const, network: "deny" as const, timeoutMs: 30000 };
  assert.equal(resolveBackend("isolated-strict", constraints, root), "container");
  const principal = (sessionId: string) => {
    broker.addGrant({ scope: "session", sessionId, principalId: "fixture", capability: "process.exec", effect: "allow" });
    return createSystemPrincipal({ projectId: root, projectPath: root, sessionId, chain: [{ kind: "user", id: "fixture" }] });
  };
  const a = principal("a"), b = principal("b");
  const command = (script: string, actor = a) => ({ executable: "node", arguments: ["-e", script], cwd: root, principal: actor, constraints });
  let long: Awaited<ReturnType<ExecutionRunner["start"]>> | undefined;
  try {
    const [first, second] = await Promise.all([runner.run(command("console.log(require('node:os').hostname())")),
      runner.run(command("console.log(require('node:os').hostname())", b))]);
    assert.equal(first.code, 0, first.stderr); assert.equal(second.code, 0, second.stderr);
    assert.equal(first.stdout.trim(), second.stdout.trim());
    const sharedMemory = await runner.run(command("const s=require('node:fs').statfsSync('/dev/shm'); console.log(s.bsize*s.blocks)"));
    assert.equal(sharedMemory.code, 0, sharedMemory.stderr);
    assert.equal(Number(sharedMemory.stdout.trim()), DEFAULT_CONTAINER_SHARED_MEMORY_BYTES);
    const container = projectContainers.status().find(entry => entry.project === root)!;
    assert.ok(container); assert.equal(container.active, 0);
    const third = await runner.run(command("const fs=require('node:fs');if(fs.readdirSync('/tmp/pinory-tasks').some(file=>/\\.(cancel|done)$/.test(file)))throw Error('stale task markers');fs.writeFileSync('.pi/proof.txt','shared');console.log(require('node:os').hostname())"));
    assert.equal(third.code, 0, third.stderr); assert.equal(third.stdout.trim(), first.stdout.trim());
    assert.equal(projectContainers.status().find(entry => entry.project === root)?.name, container.name);
    const longReady = join(root, ".pi", "long-task-ready");
    long = await runner.start(command("require('node:fs').writeFileSync('.pi/long-task-ready','ready');setInterval(()=>{},1000)"));
    const readyDeadline = Date.now() + 20000;
    while (!existsSync(longReady) && Date.now() < readyDeadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(existsSync(longReady), true, "long-running task did not start in the shared project container");
    const readonly = await runner.run(command("const fs=require('node:fs');for(const p of ['/pinory/resources/settings.json','/pinory/global-agent/settings.json']){fs.statSync(p);try{const fd=fs.openSync(p,'r+');fs.closeSync(fd)}catch(e){if(['EROFS','EACCES','EPERM'].includes(e.code))continue;throw e}throw Error('host configuration is writable')}console.log('readonly')"));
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
    assert.equal(skill.code, 0, skill.stderr);
    assert.equal(JSON.parse(skill.stdout).hostname, first.stdout.trim(), "Skill preparation and execution reuse the live project container");
    assert.equal(JSON.parse(skill.stdout).project, "/workspace");
    assert.match(JSON.parse(skill.stdout).data, /^\/workspace\/\.pi\/data\/skill\./);
    const resource = agentResourceMount({ path: docsReadmeFile, directory: false, executable: false }, root);
    const documentationScript = "const fs=require('node:fs');console.log(require('node:os').hostname()+':'+fs.readFileSync(process.argv[1],'utf8').length)";
    const documentation = await runner.run({ ...command(documentationScript), arguments: ["-e", documentationScript, docsReadmeFile],
      readOnlyMounts: [resource], mapReadOnlyPaths: true });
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
      command: "node", args: ["-e", "console.log(JSON.stringify({hostname:require('node:os').hostname(),project:process.env.PINORY_PROJECT_DIR,cwd:process.cwd()}))"],
      cwd: packageRoot, authorization: { request: appCapability, result: broker.assert(appCapability) } });
    const appResult = await runner.run(extensionExecutionRequest(appPlan));
    assert.equal(appResult.code, 0, appResult.stderr);
    assert.equal(JSON.parse(appResult.stdout).hostname, first.stdout.trim());
    assert.equal(JSON.parse(appResult.stdout).project, "/workspace");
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

    // A newly submitted task with a different mount boundary waits for the
    // active generation to drain. It must not start a second project container.
    let replacementFinished = false;
    const replacementTask = runner.run({ ...command("console.log('new-boundary')"),
      constraints: { ...constraints, globalAccess: "write" } }).then(result => {
        replacementFinished = true;
        return result;
      });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(replacementFinished, false, "new boundary work must wait for active work");
    assert.equal(projectContainers.status().find(entry => entry.project === root)?.activeTasks, 1,
      "only the still-running command retains a task lease while the replacement waits");

    await long.terminate(); long = undefined;
    const replacement = await replacementTask;
    assert.equal(replacement.code, 0, replacement.stderr);
    assert.equal(replacement.stdout.trim(), "new-boundary");
    const nextGeneration = projectContainers.status().find(entry => entry.project === root);
    assert.ok(nextGeneration);
    assert.notEqual(nextGeneration.name, container.name, "a boundary change replaces the project container");
    assert.equal(nextGeneration.active, 0);
  } finally {
    await long?.terminate(); await projectContainers.closeProject(root);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
