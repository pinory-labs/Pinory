import assert from "node:assert/strict";
import test from "node:test";
import { appBinaryDiagnosticHeader, appBinaryFileHeader } from "./app-binary-file-contract.ts";
import { AppFileTransferError, receiveAppBinaryFile } from "./app-binary-file-client.ts";

const version = "bin1-" + "a".repeat(64);
const transferId = "86fed26a-5848-4140-bb2f-e134629ea1bb";
const chunkSize = 4 * 1024 * 1024;

function response(bytes: Uint8Array, total: number, range?: { start: number; end: number }, responseVersion = version) {
  const headers = new Headers({
    ETag: `"${responseVersion}"`, "Content-Length": String(bytes.byteLength), "X-Pinory-File-Size": String(total),
    [appBinaryDiagnosticHeader]: transferId,
  });
  if (range) headers.set("Content-Range", `bytes ${range.start}-${range.end}/${total}`);
  return new Response(Buffer.from(bytes), { status: range ? 206 : 200, headers });
}

test("full App reads fetch one bounded range at a time and report aggregate byte progress", async () => {
  const originalFetch = globalThis.fetch;
  const content = new Uint8Array(chunkSize + 31);
  for (let index = 0; index < content.length; index++) content[index] = index % 251;
  const requested: string[] = [];
  const progress: Array<{ progress: number; total?: number }> = [];
  globalThis.fetch = (async (_input, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(headers.get(appBinaryFileHeader), "ticket");
    const value = headers.get("range")!;
    requested.push(value);
    const [, startText, endText] = /^bytes=(\d+)-(\d+)$/.exec(value)!;
    const start = Number(startText), end = Math.min(Number(endText), content.length - 1);
    return response(content.subarray(start, end + 1), content.length, { start, end });
  }) as typeof fetch;
  try {
    const file = await receiveAppBinaryFile("https://pinory.test/api/apps/file-content", "ticket", {}, {
      signal: new AbortController().signal, onprogress: value => progress.push(value),
    }, async input => {
      assert.equal(input.version, version);
      return "ticket";
    });
    assert.equal(requested.length, 1, "later ranges wait until the first body is consumed");
    assert.equal(file.size, content.length);
    assert.equal(file.version, version);
    const bytes = new Uint8Array(await new Response(file.body).arrayBuffer());
    assert.deepEqual(bytes, content);
    assert.deepEqual(requested, [`bytes=0-${chunkSize - 1}`, `bytes=${chunkSize}-${content.length - 1}`]);
    assert.equal(progress.at(-1)?.progress, content.length);
    assert.equal(progress.at(-1)?.total, content.length);
  } finally { globalThis.fetch = originalFetch; }
});

test("a failed later range reports the confirmed byte count and offset", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async (_input, init) => {
    calls++;
    const range = new Headers(init?.headers).get("range")!;
    assert.equal(range, `bytes=0-${chunkSize - 1}`);
    return response(new Uint8Array(chunkSize), chunkSize + 1, { start: 0, end: chunkSize - 1 });
  }) as typeof fetch;
  try {
    const file = await receiveAppBinaryFile("https://pinory.test/api/apps/file-content", "ticket", {}, {
      signal: new AbortController().signal,
    }, async () => { throw new TypeError("Failed to fetch"); });
    const reader = file.body.getReader();
    const first = await reader.read();
    assert.equal(first.value?.byteLength, chunkSize);
    await assert.rejects(reader.read(), (error: unknown) => {
      assert.ok(error instanceof AppFileTransferError);
      assert.equal(error.transferId, transferId);
      assert.equal(error.bytesTransferred, chunkSize);
      assert.equal(error.failedOffset, chunkSize);
      assert.match(error.message, /Failed to fetch/);
      assert.match(error.message, new RegExp(`已读取 ${chunkSize} 字节`));
      assert.match(error.message, new RegExp(`失败偏移 ${chunkSize}`));
      return true;
    });
    assert.equal(calls, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("explicit ranges remain a single request", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async (_input, init) => {
    calls++;
    assert.equal(new Headers(init?.headers).get("range"), "bytes=8-10");
    return response(Uint8Array.of(8, 9, 10), 20, { start: 8, end: 10 });
  }) as typeof fetch;
  try {
    const file = await receiveAppBinaryFile("https://pinory.test/api/apps/file-content", "ticket",
      { range: { start: 8, end: 10 } }, { signal: new AbortController().signal });
    assert.deepEqual([...new Uint8Array(await new Response(file.body).arrayBuffer())], [8, 9, 10]);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = originalFetch; }
});
