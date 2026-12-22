import assert from "node:assert/strict";
import test from "node:test";
import { AppEventUnavailable, watchAppEventChannel } from "./app-events.ts";

class Socket {
  static instances: Socket[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  onerror?: () => void;
  closed = false;
  sent: string[] = [];
  readonly url: URL;
  constructor(url: URL) { this.url = url; Socket.instances.push(this); }
  send(data: string) { this.sent.push(data); }
  close() { this.closed = true; }
  receive(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
}
function setup(t: test.TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [key, value] of Object.entries({ WebSocket: Socket, location: { href: "http://localhost/" } })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); });
  }
  const controller = new AbortController(), events: unknown[] = [];
  let connected = false;
  const task = watchAppEventChannel({ token: "secret", signal: controller.signal, connected: async () => { connected = true; }, event: value => events.push(value) });
  const socket = Socket.instances.at(-1)!;
  return { controller, events, task, socket, connected: () => connected };
}
test("App browser channels detect silent stalls and heartbeats never reach the App", async t => {
  const { task, socket, events, connected } = setup(t);
  socket.onopen!();
  assert.deepEqual(socket.sent, ['{"token":"secret"}']);
  assert.equal(socket.url.search, "", "capability is never put in access logs");
  socket.receive({ type: "ready" });
  assert.equal(connected(), true);
  t.mock.timers.tick(60_000); socket.receive({ type: "heartbeat" });
  t.mock.timers.tick(60_000);
  assert.equal(socket.closed, false); assert.deepEqual(events, []);
  const rejected = assert.rejects(task, /not responding/);
  t.mock.timers.tick(10_000); await rejected;
  assert.equal(socket.closed, true);
});
test("App browser channels stop their timers on unmount and distinguish expired views", async t => {
  const first = setup(t);
  first.socket.receive({ type: "ready" });
  first.controller.abort(); await first.task;
  t.mock.timers.tick(100_000); assert.equal(first.socket.closed, true);
  const controller = new AbortController();
  const task = watchAppEventChannel({ token: "expired", signal: controller.signal, connected: async () => {}, event() {} });
  const rejected = assert.rejects(task, AppEventUnavailable);
  Socket.instances.at(-1)!.receive({ type: "unavailable", message: "expired" });
  await rejected;
});
