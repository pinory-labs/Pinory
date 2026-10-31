// Real App HTTP/WS transports, with a local browser and a byte-fixture RFB source.
// No business site, account, Profile or live user settings are touched.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import WebSocket from "ws";
import { verificationTemp, isolatedEnvironment } from "./context.mjs";
const home = mkdtempSync(join(verificationTemp(), "pinory-app-display-"));
Object.assign(process.env, isolatedEnvironment(home));
const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
const { browserCall, browserStreams, stopBrowserServices } = await import("../../app/builtin-apps/browser/service.ts");
const { invalidateBrowserViewers } = await import("../../app/builtin-apps/browser/panel.ts");
const { discoverApps } = await import("../../app/core/apps/registry.ts");
const { openAppConnection, closeAppConnection } = await import("../../app/core/apps/service.ts");
const { handleAppApi } = await import("../../app/server/app-api.ts");
const { upgradeExtensionBusiness } = await import("../../app/server/extension-websocket-bridge.ts");
const { disposeExtensionModules } = await import("../../app/core/extension-module-host.ts");
const { browserRoot } = await import("../../app/builtin-apps/browser/plan.ts");
const root = join(home, "project"); mkdirSync(root);
writeProjectRuntimeSettings(root, { approvalMode: "off" });
const project = { id: "fixture", path: root };
const viewKey = discoverApps(root).find(app => app.packageId === "pinory-browser").key;
const opened = openAppConnection(root, project.id, viewKey), peer = openAppConnection(root, project.id, viewKey);
const readBody = async request => { let text = ""; for await (const data of request) text += data; return JSON.parse(text || "{}"); };
const server = createServer((request, response) => {
  void handleAppApi({ request, response, url: new URL(request.url, "http://localhost"), findProject: id => id === project.id ? project : undefined, readBody })
    .then(handled => { if (!handled) response.writeHead(404).end(); }).catch(error => response.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: error.message })));
});
server.on("upgrade", (request, socket, head) => { if (!upgradeExtensionBusiness(request, socket, head, { findProject: () => project, authenticated: () => false })) socket.destroy(); });
server.listen(0, "127.0.0.1"); await once(server, "listening");
const origin = `http://127.0.0.1:${server.address().port}`;
const endpoint = id => `${origin}/api/apps/view/${id}/_api/browser`;
const api = async (action, viewerId, payload) => {
  const response = await fetch(endpoint(opened.instanceId), { method: "POST", headers: { "content-type": "application/json", origin: "null" }, body: JSON.stringify({ action, viewerId, payload }) });
  const result = await response.json(); assert.equal(response.status, 200, JSON.stringify(result)); return result;
};
const wsUrl = (ticket, id = opened.instanceId) => `${endpoint(id).replace(/^http/, "ws")}/display?display_ticket=${ticket}`;
const rejected = (ticket, suppliedOrigin = "null", id = opened.instanceId) => new Promise(resolve => {
  const ws = new WebSocket(wsUrl(ticket, id), { origin: suppliedOrigin });
  ws.on("unexpected-response", (_request, response) => { response.resume(); ws.terminate(); resolve(response.statusCode); });
  ws.on("error", () => resolve("rejected"));
  ws.on("open", () => { ws.close(); resolve("accepted"); });
});
const original = { ...browserStreams };
let socket, downstream, closed = 0;
try {
  const empty = await api("observe"); assert.equal(empty.session ?? "", "");
  for (const [name, args] of [
    ["account_save", { accountId: "default", mode: "chrome", confirm: true }],
    ["browser_launch", { session: "display", accountId: "default", headed: false, url: "about:blank", confirm: true }]
  ]) { const result = await browserCall(root, name, args); assert.equal(Boolean(result.isError), false, JSON.stringify(result)); }
  const view = await api("observe", empty.viewerId); assert.equal(view.session, "display");
  await api("take_control", view.viewerId); await api("release_control", view.viewerId);
  browserStreams.open = async (projectDir, _id, session, viewer, callback) => {
    assert.equal(projectDir, root); assert.equal(session, "display"); assert.equal(viewer, view.viewerId);
    downstream = callback; callback(Buffer.from("RFB 003.008\n"));
  };
  browserStreams.input = (_projectDir, _id, data) => downstream(data);
  browserStreams.close = () => { closed++; };
  const ticket = (await api("ticket", view.viewerId)).ticket;
  assert.equal(await rejected(ticket, "https://another-origin.test"), 403);
  socket = new WebSocket(wsUrl(ticket), { origin: "null" });
  const hello = once(socket, "message"); await once(socket, "open");
  assert.equal((await hello)[0].toString(), "RFB 003.008\n");
  const echo = once(socket, "message"); socket.send(Buffer.from([0, 1, 2, 255]));
  assert.deepEqual((await echo)[0], Buffer.from([0, 1, 2, 255]));
  assert.notEqual(await rejected(ticket), "accepted");
  const otherTicket = (await api("ticket", view.viewerId)).ticket;
  assert.notEqual(await rejected(otherTicket, "null", peer.instanceId), "accepted");
  const revoked = (await api("ticket", view.viewerId)).ticket, disconnect = once(socket, "close");
  invalidateBrowserViewers(root); await disconnect;
  assert.notEqual(await rejected(revoked), "accepted"); assert.ok(closed > 0);
  closeAppConnection(opened.token);
  assert.notEqual(await rejected((await api("ticket", view.viewerId).catch(() => ({ ticket: "invalid" }))).ticket), "accepted");
  // Closing a view leaves the project browser available to tools.
  const alive = await browserCall(root, "browser_state", { session: "display" }); assert.equal(Boolean(alive.isError), false);
  console.log("PASS: App HTTP/WS, opaque iframe Origin, byte relay, single-use ticket, per-view binding, revocation, close view preserves Worker");
} finally {
  socket?.terminate(); Object.assign(browserStreams, original);
  closeAppConnection(opened.token); closeAppConnection(peer.token);
  await stopBrowserServices(root); await disposeExtensionModules(browserRoot, root);
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
