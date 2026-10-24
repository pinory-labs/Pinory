import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { upgradeAppEvents } from "./app-event-bridge.ts";
import { openAppConnection, getAppConnection, closeAppConnection, callAppUi } from "../core/apps/service.ts";

test("App WebSockets validate origin and capability, hold the view lease, and never replay abandoned calls", { timeout: 15_000 }, async t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-app-ws-"));
  const directory = join(project, ".pi/apps/fixture"); mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "app.json"), JSON.stringify({ id: "fixture", apps: [{ id: "main", label: "Fixture", connection: "page", entry: "index.html", instanceScope: "project" }] }));
  writeFileSync(join(directory, "index.html"), "<html></html>");
  const server = createServer();
  server.on("upgrade", (request, socket, head) => { if (!upgradeAppEvents(request, socket, head)) socket.destroy(); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address() as { port: number }, origin = `http://127.0.0.1:${address.port}`;
  const opened = openAppConnection(project, "project", "fixture:main");
  const clients: WebSocket[] = [];
  const connect = (clientOrigin = origin) => {
    const ws = new WebSocket(`ws://127.0.0.1:${address.port}/api/apps/events/ws`, { origin: clientOrigin });
    clients.push(ws); return ws;
  };
  const subscribe = async (token: string) => {
    const ws = connect(); await once(ws, "open");
    const message = once(ws, "message"); ws.send(JSON.stringify({ token }));
    return { ws, value: JSON.parse(String((await message)[0])) };
  };
  try {
    const foreign = connect("http://different.invalid");
    assert.match(String((await once(foreign, "error"))[0]), /403/);
    const invalid = await subscribe("missing-token");
    assert.equal(invalid.value.type, "unavailable");
    assert.equal((await once(invalid.ws, "close"))[0], 4004);

    t.mock.timers.enable({ apis: ["setInterval"] });
    const first = await subscribe(opened.token), view = getAppConnection(opened.token);
    assert.equal(first.value.type, "ready");
    assert.equal(view.listeners.size, 1);
    view.expiresAt = 0;
    const ping = once(first.ws, "ping"), heartbeat = once(first.ws, "message"); t.mock.timers.tick(25_000); await ping;
    assert.equal(JSON.parse(String((await heartbeat)[0])).type, "heartbeat");
    assert.equal(getAppConnection(opened.token), view, "attached idle Apps keep their lease");
    view.uiTools = [{ name: "write", inputSchema: { type: "object" } }];
    const received = once(first.ws, "message");
    const pending = callAppUi(project, opened.instanceId, "write", {});
    const rejected = assert.rejects(pending, /disconnected/);
    assert.equal(JSON.parse(String((await received)[0])).type, "ui-call");
    const disconnected = once(first.ws, "close"); first.ws.close(); await disconnected; await rejected;
    assert.equal(view.listeners.size, 0);
    assert.equal(view.calls.size, 0);
    assert.equal(view.uiTools.length, 0);
    const replacement = await subscribe(opened.token);
    assert.equal(replacement.value.type, "ready");
    assert.equal(view.calls.size, 0, "reconnection cannot rerun an uncertain write");
    const invalidated = once(replacement.ws, "message"), closed = once(replacement.ws, "close");
    closeAppConnection(opened.token);
    assert.equal(JSON.parse(String((await invalidated)[0])).type, "invalidated");
    assert.equal((await closed)[0], 4004);
  } finally {
    closeAppConnection(opened.token);
    for (const ws of clients) if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
    await new Promise<void>(done => server.close(() => done()));
    rmSync(project, { recursive: true, force: true });
  }
});

test("a phone killed without a close frame loses its lease after missed pong and grace", { timeout: 15_000 }, async t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-app-ws-killed-"));
  const directory = join(project, ".pi/apps/fixture"); mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "app.json"), JSON.stringify({ id: "fixture", apps: [{ id: "main", label: "Fixture", connection: "page", entry: "index.html", instanceScope: "project" }] }));
  writeFileSync(join(directory, "index.html"), "<html></html>");
  const server = createServer();
  server.on("upgrade", upgradeAppEvents); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  const opened = openAppConnection(project, "p", "fixture:main"), view = getAppConnection(opened.token);
  const ws = new WebSocket(origin.replace("http:", "ws:") + "/api/apps/events/ws", { origin, autoPong: false });
  try {
    await once(ws, "open"); const ready = once(ws, "message"); ws.send(JSON.stringify({ token: opened.token })); await ready;
    const ping = once(ws, "ping"); t.mock.timers.tick(25_000); await ping;
    const closed = once(ws, "close"); t.mock.timers.tick(25_000); await closed;
    // Allow the server's close callback to detach its listener.
    await new Promise<void>(done => setImmediate(done));
    assert.equal(view.listeners.size, 0);
    view.activeRequests = 1; // an abandoned business handler does not own the UI
    t.mock.timers.tick(120_000);
    assert.equal(view.controller.signal.aborted, true);
    assert.throws(() => getAppConnection(opened.token), /失效/);
  } finally {
    closeAppConnection(opened.token); ws.terminate();
    await new Promise<void>(done => server.close(() => done())); rmSync(project, { recursive: true, force: true });
  }
});

test("an untouched live App survives one hour and a brief network interruption without losing its view", { timeout: 20_000 }, async t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-app-ws-idle-"));
  const directory = join(project, ".pi/apps/fixture"); mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "app.json"), JSON.stringify({ id: "fixture", apps: [{ id: "main", label: "Fixture", connection: "page", entry: "index.html", instanceScope: "project" }] }));
  writeFileSync(join(directory, "index.html"), "<html></html>");
  const server = createServer(); server.on("upgrade", upgradeAppEvents);
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  const opened = openAppConnection(project, "p", "fixture:main"), view = getAppConnection(opened.token);
  let socket: WebSocket | undefined;
  const connect = async () => {
    socket = new WebSocket(origin.replace("http:", "ws:") + "/api/apps/events/ws", { origin });
    await once(socket, "open"); const ready = once(socket, "message"); socket.send(JSON.stringify({ token: opened.token }));
    assert.equal(JSON.parse(String((await ready)[0])).type, "ready");
  };
  try {
    await connect();
    for (let i = 0; i < 144; i++) {
      const ping = once(socket!, "ping"); t.mock.timers.tick(25_000); await ping;
      // Real network frames, automatic pong; there are no user actions or business requests.
      // A client ping follows its automatic pong on the same TCP stream. Receiving
      // the answer proves the server processed that pong before the next clock tick.
      const pong = once(socket!, "pong"); socket!.ping(); await pong;
      assert.equal(view.controller.signal.aborted, false);
    }
    assert.equal(getAppConnection(opened.token), view);
    assert.equal(view.mcpContext, undefined, "keeping a view does not connect MCP");
    const closed = once(socket!, "close"); socket!.close(); await closed;
    await new Promise<void>(done => setImmediate(done));
    t.mock.timers.tick(30_000); await connect();
    for (let i = 0; i < 5; i++) {
      const ping = once(socket!, "ping"); t.mock.timers.tick(25_000); await ping;
      const pong = once(socket!, "pong"); socket!.ping(); await pong;
    } // Reattachment clears the detached deadline.
    assert.equal(getAppConnection(opened.token), view);
    assert.equal(view.controller.signal.aborted, false);
  } finally {
    closeAppConnection(opened.token); socket?.terminate();
    await new Promise<void>(done => server.close(() => done())); rmSync(project, { recursive: true, force: true });
  }
});
