import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { loadAppAsset, type AppAssetProgress } from "./app-assets.ts";

function documentBase(t: test.TestContext) {
  Object.defineProperty(globalThis, "document", { configurable: true, value: { baseURI: "https://pinory.test/api/apps/assets/example/" } });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
}

test("a packaged asset shows intermediate byte progress and leaves caching to the browser", async t => {
  documentBase(t);
  let pull = 0;
  const data = new ReadableStream<Uint8Array>({
    async pull(controller) {
      await delay(160);
      controller.enqueue(Uint8Array.of(++pull));
      if (pull === 2) controller.close();
    },
  });
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    assert.equal(url.pathname, "/api/apps/assets/example/engine.wasm");
    assert.equal(init.cache, undefined);
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    return new Response(data, { headers: { "content-length": "2", "content-type": "application/wasm" } });
  });
  const events: AppAssetProgress[] = [];
  const bytes = await loadAppAsset("./engine.wasm", { contentType: "application/wasm", onProgress: item => events.push(item) });
  assert.deepEqual([...new Uint8Array(bytes)], [1, 2]);
  assert.deepEqual(events, [{ received: 0, total: 2 }, { received: 1, total: 2 }, { received: 2, total: 2 }]);
});

test("compressed or unmeasured transfers report bytes without a percent", async t => {
  documentBase(t);
  const responses = [{ "content-length": "50", "content-encoding": "gzip" }, {}];
  t.mock.method(globalThis, "fetch", async () => new Response("abc", { headers: new Headers(responses.shift() as Record<string, string>) }));
  for (let index = 0; index < 2; index++) {
    const events: AppAssetProgress[] = [];
    await loadAppAsset("audio.bin", { onProgress: item => events.push(item) });
    assert.deepEqual(events, [{ received: 0, total: undefined }, { received: 3, total: undefined }]);
  }
});

test("abort cancels the asset stream and failed or out-of-scope resources do not finish", async t => {
  documentBase(t);
  let cancelled = false;
  const request = t.mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({ cancel() { cancelled = true; } })));
  await assert.rejects(loadAppAsset("../another/engine.wasm"), /inside the App resource directory/);
  assert.equal(request.mock.callCount(), 0);
  const controller = new AbortController();
  await assert.rejects(loadAppAsset("engine.wasm", { signal: controller.signal, onProgress: () => controller.abort() }), { name: "AbortError" });
  assert.ok(cancelled);
  request.mock.mockImplementation(async () => new Response("unavailable", { status: 503 }));
  await assert.rejects(loadAppAsset("engine.wasm"), /HTTP 503/);
  request.mock.mockImplementation(async () => new Response("not wasm", { headers: { "content-type": "text/html" } }));
  await assert.rejects(loadAppAsset("engine.wasm", { contentType: "application/wasm" }), /Invalid asset response/);
});
