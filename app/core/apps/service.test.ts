import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const directory = mkdtempSync(join(tmpdir(), "pinory-app-contract-"));
const { readAppManifest } = await import("./manifest.ts");
const { parseExtensionManifest } = await import("../plugin-manifest.ts");
const { createMcpConnection } = await import("../mcp-client.ts");
const { modelVisibleMcpTool } = await import("../../shared/mcp-policy.ts");
const { openAppConnection, closeAppConnection, getAppConnection, listAppViews, callAppUi, subscribeApp, disconnectAppUi, beginAppOperation, invalidateAppConnections } = await import("./service.ts");
after(() => { invalidateAppConnections(); rmSync(directory, { recursive: true, force: true }); });
function install(id: string, patch: Record<string, unknown> = {}) {
  const path = join(directory, ".pi/apps", id); mkdirSync(path, { recursive: true }); writeFileSync(join(path, "ui.html"), "<html></html>");
  const raw = { id, apps: [{ id: "main", label: id, entry: "ui.html", instanceScope: "project", server: "main", resourceUri: `ui://${id}/main.html` }],
    mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost:1234/mcp" } } }, ...patch };
  writeFileSync(join(path, "app.json"), JSON.stringify(raw)); return { path, raw };
}
test("Apps reject old and unspecified MCP versions and old UI contracts; plugins retain version support", async () => {
  for (const protocolVersion of [undefined, "2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]) {
    const { path, raw } = install("old", { mcp: { servers: { main: { transport: "streamable-http", protocolVersion, url: "http://localhost/mcp" } } } });
    assert.throws(() => readAppManifest(path), /App MCP requires/);
    assert.ok(parseExtensionManifest(raw, path, "plugin").mcp);
    await assert.rejects(createMcpConnection(raw.mcp.servers.main as any, undefined, { extensionKind: "app" }), /App MCP requires/);
  }
  const { path, raw } = install("modern"); assert.equal(readAppManifest(path).apps[0]!.server, "main");
  writeFileSync(join(path, "app.json"), JSON.stringify({ ...raw, apps: [{ ...raw.apps[0], adapterVersion: 1 }] }));
  assert.throws(() => readAppManifest(path), /obsolete field/);
});
test("every declared App MCP server is validated and UI-only tool metadata stays hidden from the model", () => {
  for (const invalid of [{}, { transport: "invalid" }, { transport: "stdio", protocolVersion: "2026-07-28" }, null]) {
    const {path} = install("invalid-extra", {mcp: {servers: {main: {transport:"streamable-http",protocolVersion:"2026-07-28",url:"http://localhost/mcp"}, extra: invalid}}});
    assert.throws(() => readAppManifest(path), /App MCP|Invalid App/);
  }
  assert.equal(modelVisibleMcpTool({_meta:{ui:{visibility:["app"]}}}), false);
  assert.equal(modelVisibleMcpTool({_meta:{ui:{visibility:["app","model"]}}}), true);
  assert.equal(modelVisibleMcpTool({}), true);
});
test("UI calls bind project and instance, await execution receipts, and disappear on close or expiry", async () => {
  install("view"); const opened = openAppConnection(directory, "p", "view:main"), view = getAppConnection(opened.token);
  view.uiTools = [{ name: "select", inputSchema: { type: "object" } }]; view.context = { selection: "first" };
  const stop = subscribeApp(opened.token, event => { if (event.type === "ui-call") view.calls.get(event.requestId)!.resolve({ status: "applied", selection: event.arguments.id }); });
  assert.deepEqual(await callAppUi(directory, opened.instanceId, "select", { id: "second" }), { status: "applied", selection: "second" });
  assert.throws(() => callAppUi(join(directory, "other"), opened.instanceId, "select", {}), /project/);
  assert.throws(() => callAppUi(directory, opened.instanceId, "undeclared", {}), /unavailable/);
  assert.equal(listAppViews(directory).some(item => item.instanceId === opened.instanceId), true);
  stop(); const pending = callAppUi(directory, opened.instanceId, "select", {}); closeAppConnection(opened.token); await assert.rejects(pending, /closed/);
  assert.throws(() => callAppUi(directory, opened.instanceId, "select", {}), /unavailable/);
  const expired = openAppConnection(directory, "p", "view:main"); getAppConnection(expired.token).expiresAt = 0;
  assert.throws(() => getAppConnection(expired.token), /失效/);
});

test("live streams survive delayed expiry checks; detached views receive bounded reconnect grace", (t) => {
  install("lease");
  t.mock.timers.enable({ apis: ["setInterval"] });
  const opened = openAppConnection(directory, "p", "lease:main"), view = getAppConnection(opened.token);
  const events: string[] = [], stop = subscribeApp(opened.token, event => events.push(event.type));
  try {
    view.expiresAt = 0;
    t.mock.timers.tick(30_000);
    assert.deepEqual(events, []);
    assert.equal(getAppConnection(opened.token), view);
    view.expiresAt = 0;
    stop();
    assert.ok(view.expiresAt > Date.now());
    assert.equal(getAppConnection(opened.token), view);
    // Once detached and past grace, both timer cleanup and access reject the view.
    view.expiresAt = 0;
    t.mock.timers.tick(30_000);
    assert.throws(() => getAppConnection(opened.token), /失效/);
  } finally { stop(); closeAppConnection(opened.token); }
});

test("long operations hold their view lease and release it after completion", () => {
  install("operation-lease");
  const opened = openAppConnection(directory, "p", "operation-lease:main"), view = getAppConnection(opened.token);
  const finish = beginAppOperation(opened.token);
  try {
    view.expiresAt = 0;
    assert.equal(getAppConnection(opened.token), view);
    view.expiresAt = 0;
    finish("succeeded"); finish("succeeded");
    assert.equal(view.activeRequests, 0);
    assert.ok(view.expiresAt > Date.now());
    view.expiresAt = 0;
    assert.throws(() => getAppConnection(opened.token), /失效/);
  } finally { finish("cancelled"); closeAppConnection(opened.token); }
});

test("closing an old event stream cannot disconnect its replacement UI or pending receipt", async () => {
  install("handover");
  const opened = openAppConnection(directory, "p", "handover:main"), view = getAppConnection(opened.token);
  view.uiTools = [{ name: "select", inputSchema: { type: "object" } }];
  const stopOld = subscribeApp(opened.token, () => {});
  let receiptId = "";
  const stopNew = subscribeApp(opened.token, event => { if (event.type === "ui-call") receiptId = event.requestId; });
  try {
    const pending = callAppUi(directory, opened.instanceId, "select", {});
    stopOld(); disconnectAppUi(opened.token);
    assert.equal(view.uiTools.length, 1);
    assert.equal(view.calls.size, 1);
    view.calls.get(receiptId)!.resolve({ applied: true });
    assert.deepEqual(await pending, { applied: true });
    const abandoned = callAppUi(directory, opened.instanceId, "select", {});
    stopNew(); disconnectAppUi(opened.token);
    await assert.rejects(abandoned, /disconnected/);
    assert.equal(view.calls.size, 0);
    assert.equal(view.uiTools.length, 0);
  } finally { stopOld(); stopNew(); closeAppConnection(opened.token); }
});

test("a live lease does not bypass package changes or explicit invalidation", () => {
  const { path, raw } = install("changed-lease");
  const opened = openAppConnection(directory, "p", "changed-lease:main");
  const events: string[] = [], stop = subscribeApp(opened.token, event => events.push(event.type));
  try {
    writeFileSync(join(path, "app.json"), JSON.stringify({ ...raw, name: "Changed" }));
    assert.throws(() => getAppConnection(opened.token), /更新或停用/);
    assert.deepEqual(events, ["invalidated"]);
  } finally { stop(); closeAppConnection(opened.token); }
});
