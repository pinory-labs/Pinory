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
