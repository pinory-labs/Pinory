import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { botRequestBody, forwardBotFile, readBotFile, readBotRequest } from "./wire.ts";
import type { IncomingMessage } from "node:http";

test("a read-only Bot operation rejects multipart before buffering attachments", async () => {
  const request = { headers: { "content-type": "multipart/form-data; boundary=fixture" } } as IncomingMessage;
  await assert.rejects(readBotRequest(request, false), { statusCode: 400, message: /不接受附件/ });
});

test("Bot submission preserves multipart metadata and binary bytes", async t => {
  const server = createServer(async (request, response) => {
    try {
      const { command, files } = await readBotRequest(request);
      response.end(JSON.stringify({ command, files: files.map(file => ({ name: file.name, bytes: [...file.content] })) }));
    } catch { response.writeHead(400).end(); }
  });
  server.listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  const command = { text: "看这个文件" };
  const { body } = botRequestBody(command, [{ name: "项目.bin", content: Buffer.of(0, 255, 13, 10) }]);
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const result = await fetch(`http://127.0.0.1:${address.port}`, { method: "POST", body });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { command, files: [{ name: "项目.bin", bytes: [0, 255, 13, 10] }] });
});

test("missing and malformed author-side files keep safe status and release the remote body", async () => {
  for (const [upstream, downstream] of [[404, 404], [410, 404], [403, 403], [429, 429], [500, 502], [200, 502]]) {
    let cancelled = false;
    const body = new ReadableStream({ cancel() { cancelled = true; } });
    await assert.rejects(readBotFile(new Response(body, { status: upstream })), { status: downstream });
    assert.equal(cancelled, true);
  }
});

test("an authorized cross-host Bot download forwards bytes before the full package arrives", { timeout: 10_000 }, async () => {
  const head = Buffer.from("package head");
  const tail = Buffer.alloc(17 * 1024 * 1024, 0x5a);
  const name = "游戏/游戏.zip";
  const headers = { "Content-Type": "application/octet-stream", "Content-Length": String(head.length + tail.length),
    "X-Pinory-Bot-Filename": encodeURIComponent(name) };
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let cancelled = false;
  const server = createServer((request, response) => {
    const permitted = request.url === "/authorized";
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(head);
        return pending.then(() => {
          if (!permitted) return;
          controller.enqueue(tail);
          controller.close();
        });
      },
      cancel() { cancelled = true; },
    });
    void forwardBotFile(new Response(body, { headers }), response, () => {
      if (!permitted) throw new Error("No access");
    }).catch(() => { response.writeHead(403).end(); });
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const download = await fetch(`${origin}/authorized`, { signal: AbortSignal.timeout(5000) });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("Content-Length"), String(head.length + tail.length));
    assert.equal(decodeURIComponent(download.headers.get("X-Pinory-Bot-Filename")!), name);
    const reader = download.body!.getReader();
    let prefix = Buffer.alloc(0);
    while (prefix.length < head.length) {
      const part = await reader.read();
      assert.ok(!part.done && part.value);
      prefix = Buffer.concat([prefix, part.value]);
    }
    assert.deepEqual(prefix, head);
    release();
    let read = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      assert.equal(Buffer.from(part.value).compare(tail.subarray(read, read + part.value.length)), 0);
      read += part.value.length;
    }
    assert.equal(read, tail.length);
    const forbidden = await fetch(`${origin}/forbidden`, { signal: AbortSignal.timeout(2000) });
    assert.equal(forbidden.status, 403);
    assert.equal(await forbidden.text(), "");
    assert.equal(cancelled, true);
  } finally {
    release();
    await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); });
  }
});
