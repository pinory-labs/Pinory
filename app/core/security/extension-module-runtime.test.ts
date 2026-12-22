import assert from "node:assert/strict";
import { Server } from "node:http";
import { existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createExtensionModuleRuntime } from "./extension-module-runtime.ts";
import type { WorkerRpc } from "./worker-rpc.ts";
import type { PinoryHostApi } from "../extension-host-api.ts";

test("closing a view detaches its request without cancelling the shared backend preparation", { timeout: 15000 }, async () => {
  for (const reopen of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), "pinory-backend-wait-"));
    let begin!: () => void, finish!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { begin = resolve; });
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    const completed: string[] = [];
    let calls = 0;
    const rpc = { async call(method: string, data: { id: string }) {
      if (method === "module.complete") completed.push(data.id);
      if (method === "background.release") release();
      if (method !== "backend.prepare") return;
      calls++;
      begin();
      await pending;
      return { contextId: "backend", executable: process.execPath, cwd: root, packageDir: root, env: process.env, args: ["-e",
        `require('node:fs').writeFileSync('started','yes');console.log('PINORY_READY {"port":1234}');setInterval(()=>{},1000)`] };
    } } as unknown as WorkerRpc;
    const runtime = createExtensionModuleRuntime(rpc, { projectDir: root, pluginPath: root, pluginId: "fixture", extensionKind: "app" }, { cwd: root } as PinoryHostApi);
    const operation = { mode: "http" as const, backend: true, apiId: "api", entry: "entry.py", handler: "", context: { projectDir: root } };
    try {
      const first = new AbortController();
      const opening = runtime.prepare("first", operation, first.signal);
      await started;
      first.abort();
      await assert.rejects(opening, { name: "AbortError" });
      assert.deepEqual(completed, ["first"]);
      await runtime.releaseIdleBackends();
      const second = reopen ? runtime.prepare("second", operation, new AbortController().signal) : undefined;
      await new Promise(resolve => setImmediate(resolve));
      finish();
      if (second) {
        await second;
        await runtime.release("second", false);
      } else await released;
      assert.equal(calls, 1);
      assert.equal(existsSync(join(root, "started")), reopen);
    } finally { finish(); await runtime.stop(); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
  }
});

test("idle response streams expose headers immediately and cancellation leaves peer calls usable", { timeout: 3000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-idle-stream-"));
  writeFileSync(join(root, "entry.mjs"), `export function handle(request){
    return request.method==='GET' ? new Response(new ReadableStream(), {headers:{'content-type':'text/event-stream'}})
      : Response.json({ok:true});
  }`);
  const completed = new Set<string>();
  const runtime = createExtensionModuleRuntime({ call: async (method: string, value: { id: string }) => {
    if (method === "module.complete") completed.add(value.id);
  } } as unknown as WorkerRpc, { projectDir: root, pluginPath: root, pluginId: "fixture", extensionKind: "app" }, { cwd: root } as PinoryHostApi);
  const signal = new AbortController().signal;
  try {
    const operation = { mode: "mcp" as const, entry: "entry.mjs", handler: "handle", context: { projectDir: root }, url: "http://fixture/mcp" };
    await runtime.prepare("stream", operation, signal);
    assert.equal((await runtime.request("stream", { method: "GET", headers: [] }, signal)).status, 200);
    const pendingRead = runtime.responseChunk("stream").catch(() => ({ done: true }));
    await runtime.cancel("stream");
    await pendingRead;
    await runtime.prepare("peer", operation, signal);
    assert.equal((await runtime.request("peer", { method: "POST", headers: [] }, signal)).status, 200);
    assert.deepEqual(JSON.parse(Buffer.from((await runtime.responseChunk("peer")).data!, "base64").toString()), { ok: true });
    assert.equal((await runtime.responseChunk("peer")).done, true);
    for (let i = 0; i < 50 && !completed.has("stream"); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(completed.has("stream"));
  } finally { await runtime.stop(); rmSync(root, { recursive: true, force: true }); }
});

test("module requests expose the bound worker project path and preserve caller identity", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-worker-context-"));
  writeFileSync(join(root, "entry.mjs"), `
    import {currentSecurityContext} from ${JSON.stringify(new URL("./context.ts", import.meta.url).href)};
    export function read({context}){const caller=currentSecurityContext();return {projectDir:context.projectDir,callerProject:caller.projectDir,sessionId:caller.sessionId};}
  `);
  const context = { projectDir: join(root, "host-project"), sessionId: "original-session" };
  const runtime = createExtensionModuleRuntime({ call: async () => {} } as unknown as WorkerRpc,
    { projectDir: root, pluginPath: root, pluginId: "fixture", extensionKind: "plugin" }, { cwd: root } as PinoryHostApi);
  try {
    await runtime.prepare("request", { mode: "json", entry: "entry.mjs", handler: "read", context }, new AbortController().signal);
    assert.equal((await runtime.request("request", { method: "POST", headers: [] }, new AbortController().signal)).status, 200);
    const chunk = await runtime.responseChunk("request");
    assert.deepEqual(JSON.parse(Buffer.from(chunk.data!, "base64").toString()).result,
      { projectDir: root, callerProject: root, sessionId: "original-session" });
    assert.equal(context.projectDir, join(root, "host-project"));
    await runtime.responseChunk("request");
  } finally { await runtime.stop(); rmSync(root, { recursive: true, force: true }); }
});

test("prepared module requests release their identity with the correct completion status", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-module-preload-"));
  writeFileSync(join(root, "entry.mjs"), "export function handle(){throw new Error('Preparation must not execute handlers');}");
  const completed: Array<{ id: string; failed: boolean }> = [];
  const released: string[] = [];
  const rpc = { call: async (method: string, value: { id: string; failed: boolean }) => {
    if (method === "module.complete") completed.push(value);
  } } as unknown as WorkerRpc;
  const api = { cwd: root } as PinoryHostApi;
  const runtime = createExtensionModuleRuntime(rpc, { projectDir: root, pluginPath: root, pluginId: "fixture", extensionKind: "plugin" },
    api, () => api, id => { released.push(id); });
  try {
    for (const [id, failed] of [["preloaded", false], ["cancelled", true]] as const) {
      await runtime.prepare(id, { mode: "mcp", entry: "entry.mjs", handler: "handle", context: { projectDir: root } }, new AbortController().signal);
      await runtime.release(id, failed);
      await runtime.release(id, failed);
    }
    assert.deepEqual(released, ["preloaded", "cancelled"]);
    assert.deepEqual(completed, [{ id: "preloaded", failed: false }, { id: "cancelled", failed: true }]);
  } finally { await runtime.stop(); rmSync(root, { recursive: true, force: true }); }
});

test("background service uses no HTTP listener; concurrent first requests share one and stop closes it", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-lazy-listener-"));
  writeFileSync(join(root, "service.mjs"), "let running=false; export function start(){running=true;} export function stop(){running=false;} export function read(){return {running};}");
  const servers: Server[] = [];
  const listen = Server.prototype.listen;
  t.mock.method(Server.prototype, "listen", function (this: Server, ...args: any[]) {
    servers.push(this); return Reflect.apply(listen, this, args);
  });
  const runtime = createExtensionModuleRuntime({ call: async () => {} } as unknown as WorkerRpc,
    { projectDir: root, pluginPath: root, pluginId: "fixture", extensionKind: "plugin" }, {} as PinoryHostApi);
  try {
    await runtime.startService({ id: "service", entry: "service.mjs", startName: "start", stopName: "stop", serviceId: "background", context: { projectDir: root } });
    assert.equal(servers.length, 0);
    await Promise.all(["a", "b"].map(id => runtime.prepare(id, { mode: "json", entry: "service.mjs", handler: "read", context: { projectDir: root } }, new AbortController().signal)));
    assert.equal(servers.length, 1);
    assert.equal(servers[0]!.listening, true);
    for (const id of ["a", "b"]) {
      const response = await runtime.request(id, { method: "POST", headers: [] }, new AbortController().signal);
      assert.equal(response.status, 200);
      const chunk = await runtime.responseChunk(id);
      assert.deepEqual(JSON.parse(Buffer.from(chunk.data!, "base64").toString()), { result: { running: true } });
      assert.equal((await runtime.responseChunk(id)).done, true);
    }
    await Promise.all([runtime.stop(), runtime.stop()]);
    assert.equal(servers[0]!.listening, false);
    await assert.rejects(runtime.prepare("late", { mode: "json", entry: "service.mjs", handler: "read", context: { projectDir: root } }, new AbortController().signal), /stopping/);
  } finally { await runtime.stop(); rmSync(root, { recursive: true, force: true }); }
});

test("stop during the first listener startup closes it and rejects the pending request", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-listener-stop-"));
  writeFileSync(join(root, "entry.mjs"), "export function read(){return {};}");
  const runtime = createExtensionModuleRuntime({ call: async () => {} } as unknown as WorkerRpc,
    { projectDir: root, pluginPath: root, pluginId: "fixture", extensionKind: "app" }, {} as PinoryHostApi);
  let server: Server | undefined, stopping: Promise<void> | undefined;
  const listen = Server.prototype.listen;
  t.mock.method(Server.prototype, "listen", function (this: Server, ...args: any[]) {
    server = this;
    const result = Reflect.apply(listen, this, args);
    queueMicrotask(() => { stopping = runtime.stop(); });
    return result;
  });
  try {
    await assert.rejects(runtime.prepare("first", { mode: "json", entry: "entry.mjs", handler: "read", context: { projectDir: root } }, new AbortController().signal), /stopping/);
    await stopping;
    assert.equal(server!.listening, false);
  } finally { await runtime.stop(); rmSync(root, { recursive: true, force: true }); }
});

test("runtime shutdown invokes HTTP service stop before closing its listener", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-http-shutdown-"));
  writeFileSync(join(root, "http.mjs"), `import {writeFileSync} from 'node:fs';
    export function http({context:{request,response}}) {
      if(request.url==='/stop')writeFileSync(${JSON.stringify(join(root,"stopped"))},'yes');
      request.resume();response.end('{}');
    }`);
  const runtime = createExtensionModuleRuntime({ call: async () => {} } as unknown as WorkerRpc,
    { projectDir: root, pluginPath: root, pluginId: "fixture", extensionKind: "app" }, {} as PinoryHostApi);
  try {
    await runtime.startService({ id: "service", entry: "http.mjs", startName: "/start", stopName: "/stop", serviceId: "receiver",
      context: { projectDir: root }, http: { apiId: "business", handler: "http", backend: false } });
    await runtime.stop();
    const { readFileSync } = await import("node:fs");
    assert.equal(readFileSync(join(root,"stopped"),"utf8"),"yes");
  } finally { await runtime.stop(); rmSync(root, { recursive: true, force: true }); }
});
