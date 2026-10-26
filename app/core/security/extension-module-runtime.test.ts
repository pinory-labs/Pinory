import assert from "node:assert/strict";
import { Server } from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createExtensionModuleRuntime } from "./extension-module-runtime.ts";
import type { WorkerRpc } from "./worker-rpc.ts";
import type { PinoryHostApi } from "../extension-host-api.ts";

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
