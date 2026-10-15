// Real HTTP/WebSocket bridge and core viewer API; RFB upstream is a byte fixture.
// Uses a disposable local site/Profile. Never connects to business websites.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { verificationTemp as tmpdir } from "./context.mjs";
import { join } from "node:path";
import WebSocket from "ws";
const home = mkdtempSync(join(tmpdir(), "pinory-display-ws-"));
process.env.PINORY_HOME = home;
const { addProject } = await import("../../app/core/project-store.ts");
const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
const { browserCall, browserStreams, stopBrowserServices } = await import("../../app/core/browser/service.ts");
const { handleBrowserApi, invalidateBrowserViewers } = await import("../../app/server/browser-api.ts");
const { upgradeBrowserDisplay } = await import("../../app/server/browser-display-bridge.ts");
const root = join(home, "project"); mkdirSync(root);
const project = addProject(root, "Display fixture"); writeProjectRuntimeSettings(root, { approvalMode: "off" });
const site = createServer((_req, res) => res.end("<title>Local display fixture</title><h1>Local only</h1>"));
site.listen(0, "127.0.0.1"); await once(site, "listening");
const server = createServer(); server.on("upgrade", (req, socket, head) => { if (!upgradeBrowserDisplay(req, socket, head)) socket.destroy(); });
server.listen(0, "127.0.0.1"); await once(server, "listening");
const base = `ws://127.0.0.1:${server.address().port}/api/display/ws`, origin = `http://127.0.0.1:${server.address().port}`;
const originalStreams = { ...browserStreams }, now = Date.now;
let downstream, socket, received = [], closed = 0;
const rejected = (ticket, suppliedOrigin = origin) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`${base}?display_ticket=${ticket}`, { origin: suppliedOrigin });
  ws.on("unexpected-response", (_req, res) => { res.resume(); ws.terminate(); resolve(res.statusCode); });
  ws.on("open", () => { ws.close(); reject(new Error("Unexpected accepted ticket")); });
  ws.on("error", () => {});
});
const api = (action, viewerId, payload) => handleBrowserApi({ projectId: project.id, action, viewerId, payload });
try {
  for (const [name, args] of [
    ["account_save", { accountId: "default", mode: "chrome", allowedDomains: ["127.0.0.1"], confirm: true }],
    ["browser_launch", { session: "display", accountId: "default", headed: false, url: `http://127.0.0.1:${site.address().port}/`, confirm: true }]
  ]) { const result = await browserCall(root, name, args); assert.equal(Boolean(result.isError), false, JSON.stringify(result)); }
  const view = await api("observe"); assert.equal(view.session, "display");
  browserStreams.open = async (projectDir, id, session, viewer, callback) => {
    assert.equal(projectDir, root); assert.equal(session, "display"); assert.equal(viewer, view.viewerId);
    downstream = callback; callback(Buffer.from("RFB 003.008\n"));
  };
  browserStreams.input = (projectDir, id, data) => { assert.equal(projectDir, root); received.push(data); downstream(data); };
  browserStreams.close = () => { closed++; };
  const ticket = (await api("ticket", view.viewerId)).ticket;
  assert.equal(await rejected(ticket, "https://another-origin.test"), 403);
  socket = new WebSocket(`${base}?display_ticket=${ticket}`, { origin });
  const hello = once(socket, "message"); await once(socket, "open");
  assert.equal((await hello)[0].toString(), "RFB 003.008\n");
  assert.equal(await rejected(ticket), 403);
  async function echo(bytes) { const output = once(socket, "message"); socket.send(bytes); assert.deepEqual((await output)[0], bytes); }
  await echo(Buffer.from([0, 1, 2, 255]));
  // A ticket expires in 30s; an already connected viewer remains valid.
  Date.now = () => now() + 31000; await echo(Buffer.from([3, 4]));
  const expired = (await api("ticket", view.viewerId)).ticket;
  Date.now = () => now() + 62000; assert.equal(await rejected(expired), 403);
  await api("refresh", view.viewerId); // Extends live viewer expiry, not the consumed ticket clone.
  Date.now = () => now() + 330000; await echo(Buffer.from([5, 6]));
  Date.now = now;
  const revoked = (await api("ticket", view.viewerId)).ticket, disconnect = once(socket, "close");
  invalidateBrowserViewers(root); assert.equal((await disconnect)[0], 4000);
  assert.equal(await rejected(revoked), 403); assert.ok(closed > 0); assert.equal(received.length, 3);
  console.log("PASS: real WS byte relay, origin rejection, single-use/expired tickets, connected viewer beyond 30s, refreshed viewer beyond 5min, revocation closes socket");
} finally {
  Date.now = now; socket?.terminate(); Object.assign(browserStreams, originalStreams);
  await stopBrowserServices(root); await new Promise(r => server.close(r)); await new Promise(r => site.close(r));
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
