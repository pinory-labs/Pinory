import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { ProcessManager } from "../../app/core/process-manager.ts";
import { createProcessGroupControl, waitForChildExit } from "../../app/core/security/sandbox/process.ts";

const child = spawn(process.execPath, ["-e", "const cp=require('node:child_process');const child=cp.spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log(JSON.stringify([process.pid,child.pid]));setInterval(()=>{},1000)"],
  { detached: true, stdio: ["ignore", "pipe", "inherit"] });
const control = createProcessGroupControl(child.pid);
const stop = async () => { await control.cleanup(); await waitForChildExit(child, 5000); };
try {
  const [data] = await once(child.stdout, "data");
  const pids = JSON.parse(String(data));
  const manager = new ProcessManager();
  const handle = manager.register({ projectDir: process.cwd(), kind: "command", label: "native fixture", backend: "local",
    target: { kind: "native", pid: child.pid }, activity: () => ({ busy: true }), stop });
  const { usage } = await manager.inspect(process.cwd(), handle.id);
  assert.equal(usage.state, "running"); assert.equal(usage.scope, "task-tree");
  for (const pid of pids) assert.ok(usage.processes.some(row => row.pid === pid));
  assert.ok(usage.rssBytes > 0); assert.ok(usage.cpuTimeMs >= 0);
  assert.equal((await manager.stop(process.cwd(), handle.id)).status, "busy");
  await manager.stop(process.cwd(), handle.id, true);
  for (const pid of pids) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      assert.equal(stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[0], "Z", `live process ${pid} survived shutdown`);
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  assert.equal(manager.list(process.cwd()).total, 0);
  console.log(JSON.stringify({ platform: process.platform, childVisible: true, stopped: true, usage }));
} finally {
  await stop();
}
