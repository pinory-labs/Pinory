import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once, getEventListeners } from "node:events";
import WebSocket from "ws";
import { handleBrowserSocket } from "../../resources/apps/pinory-browser/runtime/index.ts";

test("display transport uses a restart close code and releases a pending read exactly once", { timeout: 10000 }, async () => {
  for (const endByClient of [false, true]) {
    const controller = new AbortController(); let resolveRead, releases = 0, reads = 0;
    const errors = [];
    const server = createServer();
    server.on("upgrade", (request, socket, head) => {
      void handleBrowserSocket({ context: { request, socket, head, url: new URL(request.url, "http://localhost"), pinory: { browser: {
        async openDisplay() { return { id: "fixture" }; },
        async readDisplay() { reads++; return new Promise(resolve => { resolveRead = resolve; }); },
        async writeDisplay() {},
        async closeDisplay() { releases++; resolveRead?.({ done: true }); },
      } } }, signal: controller.signal }).catch(error => errors.push(error));
    });
    let ws;
    try {
      await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
      ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/display?display_ticket=fixture`);
      await once(ws, "open"); assert.equal(reads, 1);
      const closed = once(ws, "close");
      if (endByClient) ws.close(); else resolveRead({ done: true });
      const [code] = await closed;
      if (!endByClient) assert.equal(code, 1012, "ordinary ending must not impersonate revoked authorization");
      await new Promise(resolve => setTimeout(resolve, 20));
      controller.abort();
      assert.equal(releases, 1); assert.equal(getEventListeners(controller.signal, "abort").length, 0);
      assert.deepEqual(errors, []);
    } finally { ws?.terminate(); await new Promise(resolve => server.close(resolve)); }
  }
});
