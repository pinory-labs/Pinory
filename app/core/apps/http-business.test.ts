import assert from "node:assert/strict";
import test from "node:test";
import { createServer, type RequestListener } from "node:http";
import { serveAppApi } from "../../../resources/extension-runtime/app-http.ts";
import { requestAppApi } from "../../../resources/extension-runtime/app-http-client.ts";
import type { ExtensionServerApiRequest } from "../../../resources/extension-runtime/pinory-host.ts";

async function endpoint(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address(); assert.ok(address && typeof address === "object");
  return { url: `http://127.0.0.1:${address.port}`, async close() { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); } };
}

test("ordinary App JSON and progress requests execute without an MCP connection", async () => {
  let writes = 0;
  const server = await endpoint((request, response) => {
    void serveAppApi({ context: { request, response } } as ExtensionServerApiRequest, async (body, progress) => {
      if (body.action === "fail") throw new Error("业务失败");
      writes++;
      progress({ progress: 1, total: 2, message: "正在处理" });
      progress({ progress: 2, total: 2, message: "完成" });
      return { saved: body.text };
    });
  });
  try {
    assert.deepEqual(await requestAppApi(server.url, { text: "第一条" }, {}), { saved: "第一条" });
    const progress: string[] = [];
    assert.deepEqual(await requestAppApi(server.url, { text: "第二条" }, { onprogress: value => { progress.push(value.message!); } }), { saved: "第二条" });
    assert.deepEqual(progress, ["正在处理", "完成"]);
    assert.deepEqual(await requestAppApi(server.url, { text: "third" }, { onprogress: () => { throw new Error("observer failed"); } }), { saved: "third" });
    await assert.rejects(requestAppApi(server.url, { action: "fail" }, {}), /业务失败/);
    await assert.rejects(requestAppApi(server.url, { action: "fail" }, { onprogress() {} }), /业务失败/);
    assert.equal(writes, 3);
    const malformed = await fetch(server.url, { method: "POST", body: "[]" });
    assert.equal(malformed.status, 400); assert.equal(writes, 3);
    assert.equal((await fetch(server.url)).status, 405);
  } finally { await server.close(); }
});

test("an interrupted streamed App write is reported as unknown and is never replayed", async () => {
  let writes = 0;
  const server = await endpoint((_request, response) => {
    writes++;
    response.writeHead(200, { "Content-Type": "application/x-ndjson" });
    response.end(JSON.stringify({ type: "progress", progress: 1 }) + "\n");
  });
  try {
    await assert.rejects(requestAppApi(server.url, { action: "write" }, { onprogress() {} }), /结果尚未确认/);
    assert.equal(writes, 1);
  } finally { await server.close(); }
});

test("stream parsing preserves Chinese text split across byte boundaries", async () => {
  const server = await endpoint((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/x-ndjson" });
    const body = Buffer.from(JSON.stringify({ type: "result", result: { text: "中文草稿" } }));
    for (let index = 0; index < body.length; index++) response.write(body.subarray(index, index + 1));
    response.end();
  });
  try { assert.deepEqual(await requestAppApi(server.url, {}, { onprogress() {} }), { text: "中文草稿" }); }
  finally { await server.close(); }
});
