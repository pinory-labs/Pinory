import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createExtensionProcessRuntime } from "./extension-process-runtime.ts";
import type { WorkerRpc } from "./worker-rpc.ts";
import type { PinoryHostApi } from "../extension-host-api.ts";
import { APP_WORKER_IDLE_MS } from "../../shared/extension-runtime.ts";

test("a process backend gets five idle minutes after actual work and restarts on demand", { timeout: 15000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-process-idle-"));
  let now = Date.now(), prepared = 0, released = 0;
  t.mock.method(Date, "now", () => now);
  let entered!: () => void, unblock!: () => void;
  const enteredHost = new Promise<void>(resolve => { entered = resolve; });
  const blockedHost = new Promise<void>(resolve => { unblock = resolve; });
  const api = { cwd: root, extensionId: "fixture", ai: { async generate() { entered(); await blockedHost; return { text: "ok" }; } } } as unknown as PinoryHostApi;
  const script = `const http=require('node:http');const server=http.createServer(async(req,res)=>{
    for await(const chunk of req){}
    if(req.url==='/work')await fetch(process.env.PINORY_HOST_URL+'/v1/call/ai.generate',{method:'POST',headers:{authorization:'Bearer '+process.env.PINORY_HOST_TOKEN,'content-type':'application/json'},body:'{}'}).then(r=>r.text());
    res.end(JSON.stringify({pid:process.pid}));
  });server.listen(0,'127.0.0.1',()=>console.log('PINORY_READY '+JSON.stringify({port:server.address().port})));`;
  const rpc = { async call(method: string) {
    if (method === "backend.prepare") { prepared++; return { contextId: "fixture", executable: process.execPath, args: ["-e", script], cwd: root, packageDir: root, env: process.env }; }
    if (method === "background.release") { released++; return; }
    throw new Error("Unexpected RPC " + method);
  } } as unknown as WorkerRpc;
  const runtime = createExtensionProcessRuntime(rpc, api);
  const signal = new AbortController().signal;
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  let pending: Promise<any> | undefined;
  try {
    pending = runtime.invoke("main", "/work", {}, signal);
    await enteredHost;
    now += APP_WORKER_IDLE_MS * 2;
    await runtime.releaseIdle();
    assert.equal(released, 0, "an executing operation is never idle");
    unblock();
    const first = await pending;
    assert.ok(alive(first.pid));
    await runtime.releaseIdle();
    assert.equal(released, 0, "a just-finished operation must not inherit Core's older idle deadline");
    now += APP_WORKER_IDLE_MS - 1;
    await runtime.releaseIdle(); assert.equal(released, 0);
    now++;
    await runtime.releaseIdle(); assert.equal(released, 1); assert.equal(alive(first.pid), false);
    const second = await runtime.invoke("main", "/state", {}, signal);
    assert.equal(prepared, 2); assert.ok(alive(second.pid));
    assert.notEqual(second.pid, first.pid);
  } finally {
    unblock(); await pending?.catch(() => {}); await runtime.stop();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
