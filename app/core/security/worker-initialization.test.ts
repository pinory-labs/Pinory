import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { LocalExtensionWorker } from "../extension-local-worker.ts";

test("concurrent role initialization reserves exactly one worker principal", async () => {
  const worker = await LocalExtensionWorker.start(async () => {});
  try {
    const first = worker.rpc.call("network.init", { config: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://127.0.0.1:1/mcp" } });
    const second = worker.rpc.call("extension.init", {});
    const results = await Promise.allSettled([first, second]);
    assert.equal(results[0]!.status, "fulfilled");
    assert.equal(results[1]!.status, "rejected");
    assert.match(String((results[1] as PromiseRejectedResult).reason), /already initialized/);
    await assert.rejects(worker.rpc.call("network.init", {}), /already initialized/);
  } finally { await worker.close(); }
});

test("a failed initialization cannot be reused under a different identity", async () => {
  const worker = await LocalExtensionWorker.start(async () => {});
  try {
    await assert.rejects(worker.rpc.call("network.init", { config: { transport: "stdio" } }), /only supports HTTP/);
    await assert.rejects(worker.rpc.call("extension.init", {}), /already initialized/);
    await assert.rejects(worker.rpc.call("network.connect"), /not initialized/);
  } finally { await worker.close(); }
});

test("Worker close listeners receive the exit reason, including late listeners", async () => {
  const worker = await LocalExtensionWorker.start(async () => {});
  const failure = Object.assign(new Error("Worker thread exited (code=17)"), { code: "WORKER_THREAD_EXITED", exitCode: 17 });
  try {
    const observed = new Promise<Error>(resolve => { worker.onclose = resolve; });
    worker.rpc.close(failure);
    assert.strictEqual(await observed, failure);

    let late: Error | undefined;
    worker.onclose = error => { late = error; };
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.strictEqual(late, failure);
  } finally { await worker.close(); }
});

test("shutdown during a deferred role import prevents initialization and releases the worker", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-init-stop-")), gate = join(root, "gate"), entered = join(root, "entered");
  const entry = join(root, "entry.mjs");
  writeFileSync(entry, `import {existsSync,writeFileSync} from 'node:fs';
    writeFileSync(${JSON.stringify(entered)},'ready');
    while(!existsSync(${JSON.stringify(gate)}))await new Promise(resolve=>setTimeout(resolve,10));`);
  const worker = await LocalExtensionWorker.start(async () => {});
  try {
    const initializing = worker.rpc.call("extension.init", { projectDir: root, pluginPath: root, entryPath: entry, pluginId: "fixture", extensionKind: "plugin",
      data: { project: root, default: root }, resource: { kind: "plugin", manifest: { id: "fixture" } }, config: { effective: {} } });
    const rejected = assert.rejects(initializing, /stopping/);
    const deadline = Date.now() + 10000;
    while (!existsSync(entered)) { assert.ok(Date.now() < deadline); await delay(10); }
    const stopping = worker.rpc.call("shutdown");
    // This acknowledgement follows shutdown on the same RPC stream, ensuring
    // shutdown has entered its pending state before the import is released.
    await assert.rejects(worker.rpc.call("network.connect"), /not initialized/);
    writeFileSync(gate, "release");
    await rejected;
    await stopping;
  } finally { writeFileSync(gate, "release"); await worker.close(); rmSync(root, { recursive: true, force: true }); }
});
