import test from "node:test";
import assert from "node:assert/strict";
import { BrowserDisplayConnection } from "../../resources/apps/pinory-browser/ui/display-connection.mjs";
function setup(overrides = {}) {
  const clients = [], errors = [], timers = new Map(), target = {}; let next = 0;
  class RFB extends EventTarget {
    constructor(target, url) { super(); assert.equal(typeof url, "string"); this.url = url; this.target = target; clients.push(this); }
    disconnect() { this.closed = true; this.dispatchEvent(new Event("disconnect")); }
  }
  const connection = new BrowserDisplayConnection({ target: () => target, ticket: async () => "fresh", url: token => `ws://test/${token}`,
    load: async () => RFB, ready() {}, error: (message, code) => errors.push(code ?? message),
    timers: { setTimeout(fn) { timers.set(++next, fn); return next; }, clearTimeout(id) { timers.delete(id); } }, ...overrides });
  return { connection, clients, errors, timers, async tick() { const [id, fn] = timers.entries().next().value; timers.delete(id); fn(); await new Promise(resolve => setImmediate(resolve)); } };
}
test("noVNC receives a URL and owns opening its socket, including reconnects", async () => {
  const s = setup(); await s.connection.connect("initial");
  assert.equal(s.clients[0].url, "ws://test/initial");
  s.clients[0].disconnect(); assert.equal(s.timers.size, 1);
  await s.connection.ensure(); assert.equal(s.clients.length, 1, "polling must not bypass backoff");
  await s.tick(); assert.equal(s.clients[1].url, "ws://test/fresh");
  s.clients[1].disconnect(); s.connection.dispose(); assert.equal(s.timers.size, 0);
});
test("switching session invalidates a pending ticket and module import", async () => {
  let resolveTicket;
  const s = setup({ ticket: () => new Promise(resolve => { resolveTicket = resolve; }) });
  const stale = s.connection.connect(); await Promise.resolve();
  await s.connection.connect("new-session"); resolveTicket("old-session"); await stale;
  assert.equal(s.clients.length, 1); assert.equal(s.clients[0].url, "ws://test/new-session");
  s.connection.dispose();
});
test("closing while connecting creates no client and leaves no retry timer", async () => {
  let resolveTicket;
  const s = setup({ ticket: () => new Promise(resolve => { resolveTicket = resolve; }) });
  const pending = s.connection.connect(); s.connection.dispose(); resolveTicket("late"); await pending;
  assert.equal(s.clients.length, 0); assert.equal(s.timers.size, 0);
});
test("revoked tickets stop automatic reconnects without repeated authorization requests", async () => {
  let calls = 0;
  const s = setup({ ticket: async () => { calls++; throw new Error("观看授权已撤销或失效"); } });
  await s.connection.connect(); await s.connection.ensure(); await s.connection.ensure();
  assert.equal(calls, 1); assert.match(s.errors.at(-1), /已撤销/);
});
test("repeated immediate disconnects stop after three retries", async () => {
  const s = setup(); await s.connection.connect();
  for (let i = 0; i < 3; i++) { s.clients.at(-1).disconnect(); await s.tick(); }
  s.clients.at(-1).disconnect(); await s.connection.ensure();
  assert.equal(s.clients.length, 4); assert.equal(s.timers.size, 0); assert.equal(s.errors.at(-1), "displayDisconnected");
});

test("a cleared display releases its client and cancels retries until a view is available", async () => {
  let target = {};
  const s = setup({ target: () => target });
  await s.connection.connect();
  const first = s.clients[0];
  target = undefined;
  await s.connection.ensure();
  assert.equal(first.closed, true);
  assert.equal(s.connection.client, undefined);
  assert.equal(s.timers.size, 0);
  target = {};
  await s.connection.ensure();
  assert.equal(s.clients.length, 2);
  s.clients[1].disconnect();
  assert.equal(s.timers.size, 1);
  target = undefined;
  await s.connection.ensure();
  assert.equal(s.timers.size, 0);
  await s.connection.ensure();
  assert.equal(s.clients.length, 2);
  s.connection.dispose();
});

test("a target removed during ticket loading never creates a stale display client", async () => {
  let target = {}, resolveTicket;
  const s = setup({ target: () => target, ticket: () => new Promise(resolve => { resolveTicket = resolve; }) });
  const pending = s.connection.connect();
  target = undefined;
  resolveTicket("late");
  await pending;
  assert.equal(s.clients.length, 0);
  assert.equal(s.connection.pending, false);
  assert.deepEqual(s.errors, []);
  s.connection.dispose();
});

test("a socket that never opens reports failure once and releases the unpainted client", async () => {
  let tickets = 0;
  const s = setup({ ticket: async () => { tickets++; return "fresh"; } });
  await s.connection.connect();
  assert.equal(s.timers.size, 1);
  await s.tick();
  assert.equal(s.clients[0].closed, true);
  assert.equal(s.connection.client, undefined);
  assert.equal(s.timers.size, 0);
  assert.equal(s.errors.at(-1), "displayConnectTimeout");
  await s.connection.ensure(); await s.connection.ensure();
  assert.equal(tickets, 1, "passive polling must not retry a failed handshake indefinitely");
  await s.connection.connect();
  assert.equal(s.clients.length, 2, "explicit reconnect remains available");
  s.clients[1].dispatchEvent(new Event("connect"));
  assert.equal(s.timers.size, 0, "a connected display has no handshake timer");
  assert.equal(s.errors.at(-1), "");
  s.connection.dispose();
});

test("closing a view or failing client setup releases the handshake timer", async () => {
  const s = setup();
  await s.connection.connect();
  s.connection.dispose();
  assert.equal(s.timers.size, 0);
  const failing = setup({ ready() { throw new Error("setup failed"); } });
  await failing.connection.connect();
  assert.equal(failing.clients[0].closed, true);
  assert.equal(failing.timers.size, 0);
  assert.equal(failing.errors.at(-1), "setup failed");
});
