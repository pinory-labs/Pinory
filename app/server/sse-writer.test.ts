import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import test from "node:test";
import { SseWriter } from "./sse-writer.ts";
class Response extends EventEmitter {
  frames: string[] = []; destroyed = false; ready = false;
  write(frame: string) { this.frames.push(frame); return this.ready; }
  destroy() { this.destroyed = true; this.emit("close"); return this; }
}
test("a slow SSE consumer drains in order and overflow releases its queue", () => {
  const response = new Response(), writer = new SseWriter(response as unknown as ServerResponse, 10);
  writer.send("one"); writer.send("two"); writer.send("three");
  assert.deepEqual(response.frames, ["one"]);
  response.ready = true; response.emit("drain");
  assert.deepEqual(response.frames, ["one", "two", "three"]);
  response.ready = false; writer.send("four"); writer.send("x".repeat(11));
  assert.equal(response.destroyed, true);
  assert.equal(response.listenerCount("drain"), 0);
  writer.send("late"); assert.equal(response.frames.at(-1), "four");
});
test("SSE stalled for 30 seconds is disconnected rather than accumulating memory", context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const response = new Response(), writer = new SseWriter(response as unknown as ServerResponse);
  writer.send("one"); context.mock.timers.tick(30_000);
  assert.equal(response.destroyed, true); assert.equal(response.listenerCount("drain"), 0);
});
