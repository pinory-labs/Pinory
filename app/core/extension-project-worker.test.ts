import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { terminateExtensionChildTree } from "./security/extension-child-processes.ts";

test("abrupt Core exit closes the project transport and reaps the project Worker and its child", { timeout: 30000 }, async () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-project-owner-exit-"));
  const pkg = join(project, "package"), data = join(project, "data"), ready = join(project, "ready.json");
  mkdirSync(pkg); mkdirSync(data);
  writeFileSync(join(pkg, "service.mjs"), `import {spawn} from 'node:child_process';import {writeFileSync} from 'node:fs';
    export async function start() {
      const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
      await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)});
      writeFileSync(${JSON.stringify(ready)},JSON.stringify({projectPid:process.pid,childPid:child.pid}));
      return {stop(){}};
    }`);
  const init = { projectDir: project, pluginPath: pkg, pluginId: "owner-exit", extensionKind: "app", localModule: true, moduleRuntime: true,
    data: { project: data, default: data }, resource: { kind: "app", manifest: { id: "owner-exit" } }, config: { effective: {} } };
  const source = new URL("./extension-project-worker.ts", import.meta.url).href;
  const code = `const {ProjectExtensionWorker}=await import(${JSON.stringify(source)});
    const worker=await ProjectExtensionWorker.start(${JSON.stringify(project)},()=>{});worker.retain();
    await worker.rpc.call('extension.init',${JSON.stringify(init)});
    await worker.rpc.call('extension.service.start',{id:'service',entry:'service.mjs',startName:'start',serviceId:'service',context:{projectDir:${JSON.stringify(project)}}});
    console.log('ready');setInterval(()=>{},1000);`;
  const owner = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let output = "", stderr = "";
  owner.stdout.on("data", chunk => { output += chunk; });
  owner.stderr.on("data", chunk => { stderr = (stderr + String(chunk)).slice(-4096); });
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  let owned: { projectPid: number; childPid: number } | undefined;
  try {
    const readyDeadline = Date.now() + 15000;
    while (!output.includes("ready")) { assert.ok(owner.exitCode === null && Date.now() < readyDeadline, stderr || "Owner did not start its Worker"); await delay(25); }
    owned = JSON.parse(readFileSync(ready, "utf8"));
    assert.ok(alive(owned!.projectPid) && alive(owned!.childPid));
    // Windows may report exit before the inherited pipe handles are closed.
    // Keep the real process-death assertions, but release transport ownership
    // before deleting the temporary project directory.
    const closed = once(owner, "close"); owner.kill(); await closed;
    const deadline = Date.now() + 8000;
    while (alive(owned!.projectPid) || alive(owned!.childPid)) {
      assert.ok(Date.now() < deadline, "Core exit must not leave a project process or extension command running");
      await delay(25);
    }
  } finally {
    if (owner.exitCode === null) owner.kill();
    if (owned) for (const pid of [owned.childPid, owned.projectPid]) if (alive(pid)) await terminateExtensionChildTree(pid);
    rmSync(project, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
