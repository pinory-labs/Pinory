import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import test from "node:test";
import { createRequestLifetime } from "./request-lifecycle.ts";

function fixture() {
  const request = Object.assign(new EventEmitter(), { aborted: false }) as unknown as IncomingMessage;
  const response = Object.assign(new EventEmitter(), { destroyed: false, writableFinished: false }) as unknown as ServerResponse;
  return { request, response };
}

test("an extension request releases its task signal when the client disconnects", async () => {
  const { request, response } = fixture();
  const lifetime = createRequestLifetime(request, response, 1000);
  request.emit("aborted");
  assert.equal(lifetime.signal.aborted, true);
  assert.equal(lifetime.timedOut, false);
  lifetime.dispose();
});

test("a finished response does not abort, while an unfinished response close does", () => {
  const first = fixture();
  const finished = createRequestLifetime(first.request, first.response, 1000);
  (first.response as unknown as { writableFinished: boolean }).writableFinished = true;
  first.response.emit("close");
  assert.equal(finished.signal.aborted, false);
  finished.dispose();

  const second = fixture();
  const interrupted = createRequestLifetime(second.request, second.response, 1000);
  second.response.emit("close");
  assert.equal(interrupted.signal.aborted, true);
  interrupted.dispose();
});

test("a stalled extension request reaches a finite deadline", async () => {
  const { request, response } = fixture();
  const lifetime = createRequestLifetime(request, response, 5);
  await new Promise<void>(resolve => lifetime.signal.addEventListener("abort", () => resolve(), { once: true }));
  assert.equal(lifetime.signal.aborted, true);
  assert.equal(lifetime.timedOut, true);
  lifetime.dispose();
});
