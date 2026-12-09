import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { PassThrough } from "node:stream";
import test from "node:test";
import { readBinaryBody, readJsonBody, readIntegerQuery, requestBodyMaxBytes, sessionImportBodyMaxBytes } from "./http.ts";

function request() {
  const stream = new PassThrough() as PassThrough & { headers: Record<string, string> };
  stream.headers = {};
  return stream as PassThrough & IncomingMessage;
}

test("JSON requests preserve UTF-8 characters split across network chunks", async () => {
  const stream = request();
  const result = readJsonBody(stream);
  for (const byte of Buffer.from(JSON.stringify({ text: "中文🙂" }))) stream.write(Buffer.from([byte]));
  stream.end();
  assert.deepEqual(await result, { text: "中文🙂" });
});

test("aborted and oversized requests reject promptly", async () => {
  const stream = request();
  const aborted = assert.rejects(readJsonBody(stream), /aborted/);
  stream.emit("aborted");
  await aborted;
  const large = request();
  const limit = assert.rejects(readBinaryBody(large, 3), /too large/);
  large.end(Buffer.from("four"));
  await limit;
});

test("a body read can release its waiter before a slow upload completes", async () => {
  const stream = request();
  const controller = new AbortController();
  const reason = new Error("upload deadline");
  const result = assert.rejects(readBinaryBody(stream, 1024, controller.signal), reason);
  stream.write(Buffer.from("partial"));
  controller.abort(reason);
  await result;
  stream.end(Buffer.from("discarded"));
});

test("JSON uses a small default and cached requests still honor tighter limits", async () => {
  const large = request();
  large.headers["content-length"] = String(requestBodyMaxBytes + 1);
  await assert.rejects(readJsonBody(large), { statusCode: 413 });

  const session = request();
  const body = JSON.stringify({ content: "x".repeat(requestBodyMaxBytes) });
  const imported = readJsonBody(session, sessionImportBodyMaxBytes);
  session.end(Buffer.from(body));
  assert.equal(String((await imported).content).length, requestBodyMaxBytes);
  await assert.rejects(readJsonBody(session), { statusCode: 413 });
});

test("malformed JSON and partial integer queries return client errors", async () => {
  const stream = request();
  const malformed = assert.rejects(readJsonBody(stream), { statusCode: 400 });
  stream.end('{"unfinished":');
  await malformed;
  assert.throws(() => readIntegerQuery(new URL("http://localhost/?limit=20junk"), "limit"));
});
