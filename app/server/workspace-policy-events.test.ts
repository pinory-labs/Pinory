import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { resolve } from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import { appCatalogChanges } from "../core/apps/catalog-changes.ts";
import { upgradeWorkspaceUpdates, workspaceUpdatesSocketPath } from "./workspace-policy-events.ts";

test("workspace updates are project-scoped and send the latest revision on reconnect", { timeout: 5000 }, async () => {
  const one = resolve("one"), two = resolve("two");
  const server = createServer();
  server.on("upgrade", (request, socket, head) => upgradeWorkspaceUpdates(request, socket, head,
    new URL(request.url!, "http://localhost"), id => id === "one" ? { path: one } : undefined));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as { port: number };
  const origin = `http://127.0.0.1:${address.port}`;
  const clients: WebSocket[] = [];
  const connect = (projectId: string, browserOrigin = origin) => {
    const socket = new WebSocket(origin.replace("http:", "ws:") + workspaceUpdatesSocketPath + `?projectId=${projectId}`, { origin: browserOrigin });
    clients.push(socket);
    return socket;
  };
  const revision = (socket: WebSocket) => once(socket, "message").then(([message]) => JSON.parse(message.toString()));
  const expected = () => ({ type: "app-catalog", revision: appCatalogChanges.revision(one) });
  try {
    await assert.rejects(revision(connect("two")), /403/);
    await assert.rejects(revision(connect("one", "http://another-origin.invalid")), /403/);
    const socket = connect("one");
    assert.deepEqual(await revision(socket), expected());

    const next = revision(socket);
    appCatalogChanges.committed(two, "project");
    appCatalogChanges.committed(one, "project");
    assert.deepEqual(await next, expected());
    const global = revision(socket);
    appCatalogChanges.committed(two, "global");
    assert.deepEqual(await global, expected());

    const disconnect = once(socket, "close");
    socket.close();
    await disconnect;
    appCatalogChanges.committed(one, "project");
    assert.deepEqual(await revision(connect("one")), expected());
  } finally {
    for (const client of clients) client.terminate();
    await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
  }
});
