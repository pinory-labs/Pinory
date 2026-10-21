import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { writeProjectRuntimeSettings } from "../project-settings.ts";
const directory = mkdtempSync(join(tmpdir(), "pinory-app-contract-"));
const { readAppManifest } = await import("./manifest.ts");
const { parseExtensionManifest } = await import("../plugin-manifest.ts");
const { createMcpConnection } = await import("../mcp-client.ts");
const { modelVisibleMcpTool } = await import("../../shared/mcp-policy.ts");
const { appMcp, openAppConnection, closeAppConnection, getAppConnection, listAppViews, callAppUi, subscribeApp, disconnectAppUi, beginAppOperation, invalidateAppConnections } = await import("./service.ts");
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
test("App presentation opts into mobile immersion while legacy declarations stay in the workspace", () => {
  const legacy = install("legacy-presentation");
  assert.equal(readAppManifest(legacy.path).apps[0]!.presentation, undefined);

  const declaration = { id: "main", label: "mobile", entry: "ui.html", instanceScope: "project", server: "main", resourceUri: "ui://mobile-presentation/main.html",
    presentation: { mobile: "mobile-immersive", preferredOrientation: "portrait", browserFullscreen: "optional" } };
  const mobile = install("mobile-presentation", { apps: [declaration] });
  assert.deepEqual(readAppManifest(mobile.path).apps[0]!.presentation, declaration.presentation);

  const defaults = install("presentation-defaults", { apps: [{ ...declaration, id: "main", resourceUri: "ui://presentation-defaults/main.html", presentation: { browserFullscreen: "optional" } }] });
  assert.deepEqual(readAppManifest(defaults.path).apps[0]!.presentation, { mobile: "mobile-immersive", preferredOrientation: undefined, browserFullscreen: "optional" });

  for (const presentation of [null, [], { mobile: "fullscreen" }, { preferredOrientation: "sideways" }, { browserFullscreen: "required" }, { unknown: true }]) {
    const invalid = install("invalid-presentation", { apps: [{ ...declaration, presentation }] });
    assert.throws(() => readAppManifest(invalid.path), /presentation|orientation|fullscreen/);
  }
});
test("versioned Web runtime contracts default mobile presentation while validating every runtime field", () => {
  const runtime = { contractVersion: "1.0", preferred: ["web"], minimum: "web", requiredCapabilities: ["viewport", "pauseResume"] };
  const legacy = install("legacy-runtime");
  assert.equal(readAppManifest(legacy.path).apps[0]!.runtime, undefined);
  assert.equal(readAppManifest(legacy.path).apps[0]!.presentation, undefined);

  const declaration = { id: "main", label: "runtime", entry: "ui.html", instanceScope: "project", server: "main", resourceUri: "ui://runtime-default/main.html", runtime };
  const versioned = install("runtime-default", { apps: [declaration] });
  assert.deepEqual(readAppManifest(versioned.path).apps[0]!.runtime, runtime);
  assert.deepEqual(readAppManifest(versioned.path).apps[0]!.presentation, { mobile: "mobile-immersive" });

  const explicit = install("runtime-workspace", { apps: [{ ...declaration, resourceUri: "ui://runtime-workspace/main.html", presentation: { mobile: "workspace" } }] });
  assert.deepEqual(readAppManifest(explicit.path).apps[0]!.presentation, { mobile: "workspace", preferredOrientation: undefined, browserFullscreen: undefined });

  for (const invalidRuntime of [null, [], { contractVersion: "2.0" }, { contractVersion: "1.0", preferred: ["native"] },
    { contractVersion: "1.0", minimum: "native" }, { contractVersion: "1.0", requiredCapabilities: ["camera"] }, { contractVersion: "1.0", unexpected: true }]) {
    const invalid = install("invalid-runtime", { apps: [{ ...declaration, resourceUri: "ui://invalid-runtime/main.html", runtime: invalidRuntime }] });
    assert.throws(() => readAppManifest(invalid.path), /runtime/);
  }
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

test("saving an unchanged enabled state keeps a live App connection", async () => {
  install("configured-lease");
  const { writeAppSettings } = await import("./registry.ts");
  const opened = openAppConnection(directory, "p", "configured-lease:main"), view = getAppConnection(opened.token);
  const stop = subscribeApp(opened.token, () => {});
  try {
    assert.equal(opened.definition.projectConfigured, false);
    writeAppSettings(directory, [{ packageId: "configured-lease", scope: "project", enabled: true }]);
    assert.equal(getAppConnection(opened.token), view);
    writeAppSettings(directory, [{ packageId: "configured-lease", scope: "project", enabled: false }]);
    assert.throws(() => getAppConnection(opened.token), /更新或停用/);
  } finally { stop(); closeAppConnection(opened.token); }
});

test("open Apps share a runtime independent of HTTP requests, probe idle connections and reconnect before operations", { timeout: 120000 }, async t => {
  writeProjectRuntimeSettings(directory, { approvalMode: "trusted" });
  const methods: string[] = [];
  let failProbe = false, failTool = false;
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "app-lifetime", version: "1" }, { supportedProtocolVersions: ["2026-07-28"] });
    server.registerTool("write-once", { inputSchema: {} }, () => ({ content: [{ type: "text" as const, text: "saved" }] }));
    return server;
  }, { legacy: "reject", keepAliveMs: 0 });
  // Use real HTTP: the SDK captures its default fetch when the module loads.
  const endpoint = createServer(async (incoming, outgoing) => {
    try {
      const chunks: Buffer[] = []; for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks), message = body.length ? JSON.parse(body.toString()) : {};
      if (message.method) methods.push(message.method);
      if ((message.method === "server/discover" && failProbe) || (message.method === "tools/call" && failTool)) {
        failProbe = false; outgoing.writeHead(503); outgoing.end("connection lost after idle"); return;
      }
      const headers = new Headers(); for (const [name, value] of Object.entries(incoming.headers)) if (value) headers.set(name, String(value));
      const request = new Request(`http://localhost${incoming.url}`, { method: incoming.method, headers, ...(body.length ? { body } : {}) });
      const response = await handler.fetch(request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.flushHeaders();
      if (response.body) { const stream = Readable.fromWeb(response.body as any); outgoing.on("close", () => stream.destroy()); stream.pipe(outgoing); }
      else outgoing.end();
    } catch (error) { outgoing.writeHead(500); outgoing.end(String(error)); }
  });
  await new Promise<void>(resolve => endpoint.listen(0, "127.0.0.1", resolve));
  t.after(() => { endpoint.closeAllConnections(); endpoint.close(); });
  const address = endpoint.address(); assert.ok(address && typeof address === "object");
  install("runtime-lease", { mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: `http://127.0.0.1:${address.port}/mcp` } } } });
  const first = openAppConnection(directory, "p", "runtime-lease:main"), second = openAppConnection(directory, "p", "runtime-lease:main");
  const detach = subscribeApp(second.token, () => {});
  t.after(() => { detach(); closeAppConnection(first.token); closeAppConnection(second.token); });
  const request = new AbortController();
  const client = await appMcp(first.token, request.signal);
  request.abort(); // Completing/aborting this request must not own the runtime lifetime.
  const initialRequests = methods.length;
  assert.equal(methods.filter(method => method === "server/discover").length, 1);
  assert.equal(await appMcp(second.token), client);
  assert.equal(methods.length, initialRequests, "another view reuses the connection without a new handshake");
  closeAppConnection(first.token);
  assert.equal((await (await appMcp(second.token)).callTool({ name: "write-once" })).isError, undefined);
  const now = Date.now(); t.mock.method(Date, "now", () => now + 16000);
  failProbe = true;
  const recovered = await appMcp(second.token);
  assert.notEqual(recovered, client);
  assert.equal(methods.filter(method => method === "server/discover").length, 3, "one failed probe and one replacement handshake");
  assert.equal(methods.filter(method => method === "tools/call").length, 1, "recovery must not replay a business operation");
  const recoveredRequests = methods.length;
  failTool = true;
  await assert.rejects(recovered.callTool({ name: "write-once" }), /connection lost/);
  assert.equal(methods.filter(method => method === "tools/call").length, 2);
  assert.equal(methods.length, recoveredRequests + 1, "failed writes are reported without reconnection or replay");
  failTool = false;
  // Timer maintenance uses one read-only probe for the shared runtime.
  t.mock.method(Date, "now", () => now + 32000);
  t.mock.timers.enable({ apis: ["setInterval"] });
  // Existing timers are real; a second view starts a fresh mocked maintenance timer.
  closeAppConnection(second.token);
  const third = openAppConnection(directory, "p", "runtime-lease:main"), stop = subscribeApp(third.token, () => {});
  t.after(() => { stop(); closeAppConnection(third.token); });
  const live = await appMcp(third.token);
  const discoveries = methods.filter(method => method === "server/discover").length;
  t.mock.method(Date, "now", () => now + 64000);
  t.mock.timers.tick(30000);
  for (let i = 0; i < 500 && methods.filter(method => method === "server/discover").length === discoveries; i++) await delay(10);
  assert.equal(methods.filter(method => method === "server/discover").length, discoveries + 1);
  assert.equal(await appMcp(third.token), live);
  let closed = false; live.onclose = () => { closed = true; };
  closeAppConnection(third.token);
  for (let i = 0; i < 500 && !closed; i++) await delay(10);
  assert.equal(closed, true, "closing the last view closes its runtime");
});
