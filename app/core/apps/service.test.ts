import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { writeProjectRuntimeSettings } from "../project-settings.ts";
import { beginProjectTransition } from "../project-execution-gate.ts";
import { withRequestIdentity } from "../request-identity.ts";
const directory = mkdtempSync(join(tmpdir(), "pinory-app-contract-"));
const { readAppManifest } = await import("./manifest.ts");
const { parseExtensionManifest } = await import("../plugin-manifest.ts");
const { createMcpConnection } = await import("../mcp-client.ts");
const { modelVisibleMcpTool } = await import("../../shared/mcp-policy.ts");
const { appMcp, openAppConnection, closeAppConnection, getAppConnection, listAppViews, callAppUi, subscribeApp, disconnectAppUi, beginAppOperation, runAppOperation, appDiagnostics, setAppMcpOperation, invalidateAppConnections, revokeSessionAppConnections, notifyAppWork } = await import("./service.ts");
after(() => { invalidateAppConnections(); rmSync(directory, { recursive: true, force: true }); });
function install(id: string, patch: Record<string, unknown> = {}) {
  const path = join(directory, ".pi/apps", id); mkdirSync(path, { recursive: true }); writeFileSync(join(path, "ui.html"), "<html></html>");
  const raw = { id, apps: [{ id: "main", label: id, entry: "ui.html", instanceScope: "project", server: "main", resourceUri: `ui://${id}/main.html` }],
    mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost:1234/mcp" } } }, ...patch };
  writeFileSync(join(path, "app.json"), JSON.stringify(raw)); return { path, raw };
}

test("accepted Agent work follows its resumed view and never another open view", () => {
  install("work-resume");
  const first = openAppConnection(directory, "p", "work-resume:main");
  const original = getAppConnection(first.token);
  const resumed = openAppConnection(directory, "p", "work-resume:main", first.resumeToken);
  const peer = openAppConnection(directory, "p", "work-resume:main");
  const received: unknown[] = [], other: unknown[] = [];
  const stop = subscribeApp(resumed.token, event => received.push(event));
  const stopOther = subscribeApp(peer.token, event => other.push(event));
  try {
    const work = { id: "work", status: "completed", sequence: 3 };
    notifyAppWork(original, work);
    assert.notEqual(resumed.token, first.token);
    assert.equal(resumed.instanceId, first.instanceId);
    assert.deepEqual(received, [{ type: "agent-work", work }]);
    assert.deepEqual(other, []);
  } finally { stop(); stopOther(); closeAppConnection(resumed.token); closeAppConnection(peer.token); }
});

test("App discovery and connection preserve a 1.0 view without rewriting its files", () => {
  const runtime = { contractVersion: "1.0", requiredCapabilities: ["viewport", "pauseResume"] };
  const { path, raw } = install("legacy-runtime", { apps: [{ id: "main", label: "Old", entry: "ui.html", instanceScope: "project", connection: "page", runtime }] });
  const connection = openAppConnection(directory, "project", "legacy-runtime:main");
  try {
    assert.equal(readAppManifest(path).apps[0]?.runtime?.contractVersion, "1.0");
    assert.equal(readFileSync(join(path, "app.json"), "utf8"), JSON.stringify(raw));
  } finally { closeAppConnection(connection.token); }
});

test("Apps reject old and unspecified MCP versions and obsolete UI fields; plugins retain version support", async () => {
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

test("installed business adapters exclude broken tools from both the model and the MCP server", async () => {
  const id = "adapter-inputs";
  const tools = [
    { name: "report_issue", path: "/report", inputSchema: { type: "object", required: ["title"], additionalProperties: false } },
    { name: "missing", path: "/missing" },
    { name: "lookup", path: "/lookup", inputSchema: { type: "object", properties: {} } }
  ];
  const { path } = install(id, {
    serverApis: { business: { transport: "http", entry: "./api.mjs", handler: "handle" } },
    mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", adapter: { api: "business", tools } } } }
  });
  writeFileSync(join(path, "api.mjs"), "throw new Error('listing tools must not execute business code')");
  writeProjectRuntimeSettings(directory, { executionMode: "host-unrestricted", approvalMode: "off" });
  const config = readAppManifest(path).mcp!.servers.main!;
  assert.deepEqual(config.tools?.map(tool => tool.name), ["lookup"]);
  assert.equal(config.tools, config.adapter!.tools);
  const connection = await createMcpConnection(config, {}, { extensionKind: "app", extensionId: id, projectDir: directory });
  try {
    await connection.connect();
    assert.deepEqual((await connection.listTools()).map(tool => tool.name), ["lookup"]);
    const [view] = (await connection.readResource!({ uri: `ui://${id}/main.html` })).contents;
    assert.ok(view && "text" in view);
    assert.equal(view.text, "<html></html>");
  } finally { await connection.close(); }
});

test("project revocation closes only that login's App view and active requests", () => {
  install("revoke-view");
  const open = (project: string, session: string) => withRequestIdentity({
    provider: "oidc", instanceId: "host", userId: session, username: session, ownerSessionId: session,
  }, () => openAppConnection(directory, project, "revoke-view:main"));
  const removed = open("first", "primary");
  const retained = open("second", "primary");
  const peer = open("first", "peer");
  const events: string[] = [];
  subscribeApp(removed.token, event => events.push(event.type));
  const signal = getAppConnection(removed.token).controller.signal;
  revokeSessionAppConnections("primary", new Set(["first"]));
  assert.equal(signal.aborted, true);
  assert.deepEqual(events, ["invalidated"]);
  assert.throws(() => getAppConnection(removed.token), /连接已失效/);
  assert.equal(getAppConnection(retained.token).projectId, "second");
  assert.equal(getAppConnection(peer.token).projectId, "first");
  closeAppConnection(retained.token);
  closeAppConnection(peer.token);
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

test("static UI loading is explicit and cannot override resource-only or page contracts", () => {
  const { path, raw } = install("ui-source");
  assert.equal(readAppManifest(path).apps[0]!.uiSource, undefined);
  for (const uiSource of ["entry", "resource"]) {
    writeFileSync(join(path, "app.json"), JSON.stringify({ ...raw, apps: [{ ...raw.apps[0], uiSource }] }));
    assert.equal(readAppManifest(path).apps[0]!.uiSource, uiSource);
  }
  for (const uiSource of [null, [], ["entry"], {}, "fast"]) {
    writeFileSync(join(path, "app.json"), JSON.stringify({ ...raw, apps: [{ ...raw.apps[0], uiSource }] }));
    assert.throws(() => readAppManifest(path), /uiSource/);
  }
  writeFileSync(join(path, "app.json"), JSON.stringify({ id: "ui-source", apps: [{ id: "main", label: "page", entry: "ui.html", instanceScope: "project", connection: "page", uiSource: "resource" }] }));
  assert.throws(() => readAppManifest(path), /page UI/);
});
test("versioned Web runtime contracts default mobile presentation while validating every runtime field", () => {
  const runtime = { contractVersion: "1.1", preferred: ["web"], minimum: "web", requiredCapabilities: ["viewport", "pauseResume"], optionalCapabilities: [] };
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
    { contractVersion: "1.1", preferred: ["native"] }, { contractVersion: "1.1", minimum: "native" },
    { contractVersion: "1.1", requiredCapabilities: ["camera"] }, { contractVersion: "1.1", requiredCapabilities: ["wasm", "wasm"] },
    { contractVersion: "1.1", requiredCapabilities: ["wasm"], optionalCapabilities: ["wasm"] }, { contractVersion: "1.1", unexpected: true }]) {
    const invalid = install("invalid-runtime", { apps: [{ ...declaration, resourceUri: "ui://invalid-runtime/main.html", runtime: invalidRuntime }] });
    assert.throws(() => readAppManifest(invalid.path), /runtime|requiredCapabilities|optionalCapabilities/);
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

test("App MCP diagnostics retain the current operation stage without request payloads", () => {
  install("diagnostics"); const opened = openAppConnection(directory, "p", "diagnostics:main");
  try {
    setAppMcpOperation(opened.token, "tools/list", "pending");
    assert.equal(appDiagnostics(directory, opened.instanceId).mcp.operation?.status, "pending");
    setAppMcpOperation(opened.token, "tools/list", "failed", new Error("private request body"));
    const diagnostic = appDiagnostics(directory, opened.instanceId).mcp.operation;
    assert.equal(diagnostic?.method, "tools/list");
    assert.equal(diagnostic?.status, "failed");
    assert.equal(diagnostic?.errorName, "Error");
    assert.equal("error" in (diagnostic ?? {}), false);
  } finally { closeAppConnection(opened.token); }
});

test("the first App resource read is not blocked by resource subscription setup", { timeout: 30_000 }, async t => {
  writeProjectRuntimeSettings(directory, { executionMode: "host-unrestricted", approvalMode: "trusted" });
  const uiUri = "ui://startup-subscription/main.html", stateUri = "state://startup-subscription/data";
  const methods: string[] = [];
  let subscriptionStarted = false, releaseSubscription!: () => void;
  const subscriptionGate = new Promise<void>(resolve => { releaseSubscription = resolve; });
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "startup-subscription", version: "1" }, {
      supportedProtocolVersions: ["2026-07-28"], capabilities: { resources: { subscribe: true } }
    });
    server.registerResource("view", uiUri, { mimeType: "text/html;profile=mcp-app" }, async uri => ({
      contents: [{ uri: uri.href, mimeType: "text/html;profile=mcp-app", text: "<main>ready</main>" }]
    }));
    server.registerResource("state", stateUri, { mimeType: "application/json" }, async uri => ({
      contents: [{ uri: uri.href, mimeType: "application/json", text: "{\"ready\":true}" }]
    }));
    return server;
  }, { legacy: "reject", keepAliveMs: 0 });
  const endpoint = createServer(async (incoming, outgoing) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks), message = body.length ? JSON.parse(body.toString()) : {};
      if (message.method) methods.push(message.method);
      if (message.method === "subscriptions/listen") {
        subscriptionStarted = true;
        await subscriptionGate;
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) if (value) headers.set(name, String(value));
      const request = new Request(`http://localhost${incoming.url}`, {
        method: incoming.method, headers, ...(body.length ? { body } : {})
      });
      const response = await handler.fetch(request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.flushHeaders();
      if (response.body) {
        const stream = Readable.fromWeb(response.body as any);
        outgoing.on("close", () => stream.destroy());
        stream.pipe(outgoing);
      } else outgoing.end();
    } catch (error) {
      if (!outgoing.destroyed) { outgoing.writeHead(500); outgoing.end(String(error)); }
    }
  });
  await new Promise<void>(resolve => endpoint.listen(0, "127.0.0.1", resolve));
  const address = endpoint.address(); assert.ok(address && typeof address === "object");
  const id = "startup-subscription";
  install(id, {
    apps: [{ id: "main", label: id, entry: "ui.html", instanceScope: "project", server: "main", resourceUri: uiUri }],
    mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: `http://127.0.0.1:${address.port}/mcp` } } }
  });
  const opened = openAppConnection(directory, "p", `${id}:main`);
  t.after(async () => {
    releaseSubscription();
    closeAppConnection(opened.token);
    endpoint.closeAllConnections();
    await new Promise<void>(resolve => endpoint.close(() => resolve()));
  });

  const client = await appMcp(opened.token);
  assert.equal(appDiagnostics(directory, opened.instanceId).mcp.runtime?.status, "ready");
  const deadline = Date.now() + 5_000;
  while (!subscriptionStarted && Date.now() < deadline) await delay(10);
  assert.ok(subscriptionStarted, "resource subscriptions are still established in the background");
  const view = await client.readResource!({ uri: uiUri });
  assert.ok(view.contents.some(item => "text" in item && item.text.includes("<main>ready</main>")));
  assert.ok(methods.includes("resources/read"));
  assert.equal(releaseSubscription instanceof Function, true);
  releaseSubscription();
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

test("an App request queued behind a project transition retains its view lease", async () => {
  install("queued-operation");
  const opened = openAppConnection(directory, "p", "queued-operation:main");
  const view = getAppConnection(opened.token);
  const transition = beginProjectTransition(directory);
  await transition.ready;
  let executed = false;
  try {
    const request = runAppOperation(opened.token, "mcp", undefined, async done => {
      executed = true; done("succeeded"); return "done";
    });
    assert.equal(view.activeRequests, 1);
    view.expiresAt = 0;
    assert.equal(getAppConnection(opened.token), view);
    assert.equal(executed, false);
    const result = await runAppOperation(opened.token, "http", undefined, async done => {
      done("succeeded"); return "host done";
    }, "host");
    assert.equal(result, "host done");
    assert.equal(view.activeRequests, 1);
    assert.equal(executed, false, "host services did not release the project transition to run");
    transition.release();
    assert.equal(await request, "done");
    assert.equal(view.activeRequests, 0);
  } finally { transition.release(); closeAppConnection(opened.token); }
});

test("closing an App cancels queued HTTP work even when the request supplies its own signal", async () => {
  install("cancel-queued-operation");
  const opened = openAppConnection(directory, "p", "cancel-queued-operation:main");
  const view = getAppConnection(opened.token);
  const transition = beginProjectTransition(directory);
  await transition.ready;
  let executed = false;
  const requestController = new AbortController();
  try {
    const request = runAppOperation(opened.token, "http", requestController.signal, async done => {
      executed = true; done("succeeded");
    });
    const rejected = assert.rejects(request, /closed|关闭|失效|abort/i);
    closeAppConnection(opened.token);
    await rejected;
    assert.equal(requestController.signal.aborted, false);
    assert.equal(executed, false, "a disposed App cannot start work after the project transition releases");
    assert.equal(view.activeRequests, 0);
  } finally { transition.release(); closeAppConnection(opened.token); }
});

test("a detached phone view expires even when its request never finishes; reconnect renews ownership", t => {
  install("detached-operation");
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  const opened = openAppConnection(directory, "p", "detached-operation:main"), view = getAppConnection(opened.token);
  const finish = beginAppOperation(opened.token, "http");
  let stop = subscribeApp(opened.token, () => {});
  try {
    stop(); t.mock.timers.tick(60_000);
    // In-flight traffic cannot extend the lease of a client that has gone away.
    assert.equal(getAppConnection(opened.token), view);
    stop = subscribeApp(opened.token, () => {});
    t.mock.timers.tick(120_000);
    assert.equal(getAppConnection(opened.token), view);
    stop(); t.mock.timers.tick(120_000);
    assert.equal(view.controller.signal.aborted, true);
    assert.throws(() => getAppConnection(opened.token), /失效/);
  } finally { stop(); finish("cancelled"); closeAppConnection(opened.token); }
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

test("an expired App restores its view identity without retaining runtime state or accepting a different package", () => {
  const installed = install("resume-view");
  install("other-view");
  const first = openAppConnection(directory, "p", "resume-view:main");
  getAppConnection(first.token).context = { structuredContent: { dirty: true, draft: "old server context" } };
  getAppConnection(first.token).expiresAt = 0;
  assert.throws(() => getAppConnection(first.token), /失效/);
  const restored = openAppConnection(directory, "p", "resume-view:main", first.resumeToken);
  try {
    assert.notEqual(restored.token, first.token);
    assert.equal(restored.instanceId, first.instanceId);
    assert.equal(restored.sourceUrl, first.sourceUrl);
    assert.equal(restored.assetUrl, first.assetUrl);
    assert.deepEqual(getAppConnection(restored.token).context, {}, "context is republished by the existing UI, not retained after cleanup");
    assert.throws(() => openAppConnection(directory, "other-project", "resume-view:main", first.resumeToken), /更新/);
    assert.throws(() => openAppConnection(directory, "p", "other-view:main", first.resumeToken), /更新/);
    assert.throws(() => openAppConnection(directory, "p", "resume-view:main", `x${first.resumeToken}`), /重启/);
    const stop = subscribeApp(restored.token, () => {});
    assert.throws(() => openAppConnection(directory, "p", "resume-view:main", first.resumeToken), /仍在使用/);
    stop();
    writeFileSync(join(installed.path, "ui.html"), "<main>changed package</main>");
    assert.throws(() => openAppConnection(directory, "p", "resume-view:main", first.resumeToken), /更新/);
  } finally { closeAppConnection(restored.token); }
});

test("Apps share MCP, avoid periodic keepalive, release it after five idle minutes and reconnect on demand", { timeout: 120000 }, async t => {
  // Keep periodic maintenance deterministic while real HTTP runs below. A
  // loaded test machine must not consume the injected failure in another probe.
  t.mock.timers.enable({ apis: ["setInterval"] });
  writeProjectRuntimeSettings(directory, { executionMode: "host-unrestricted", approvalMode: "trusted" });
  const methods: string[] = [];
  const businessMethods = () => methods.filter(method => method !== "resources/list" && method !== "subscriptions/listen");
  let failProbe = false, failTool = false;
  let toolGate: Promise<void> | undefined;
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "app-lifetime", version: "1" }, { supportedProtocolVersions: ["2026-07-28"], capabilities: { resources: { subscribe: true } } });
    server.registerResource("state", "state://app-lifetime/data", { mimeType: "application/json" }, uri => ({ contents: [{ uri: uri.href, text: "{}" }] }));
    server.registerTool("write-once", { inputSchema: {} }, async () => { await toolGate; return { content: [{ type: "text" as const, text: "saved" }] }; });
    return server;
  }, { legacy: "reject", keepAliveMs: 0 });
  // Use real HTTP: the SDK captures its default fetch when the module loads.
  const endpoint = createServer(async (incoming, outgoing) => {
    try {
      // This fixture jumps Date.now to age the App runtime. Keep real HTTP
      // sockets out of that simulated clock so Undici's idle pool cannot add
      // an unrelated transport failure before the injected HTTP 503.
      outgoing.setHeader("Connection", "close");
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
  assert.equal(appDiagnostics(directory, first.instanceId).mcp.runtime?.stage, "ready");
  assert.equal(appDiagnostics(directory, first.instanceId).mcp.runtime?.status, "ready");
  request.abort(); // Completing/aborting this request must not own the runtime lifetime.
  const initialRequests = businessMethods().length;
  assert.equal(businessMethods().filter(method => method === "server/discover").length, 1);
  assert.equal(await appMcp(second.token), client);
  assert.equal(businessMethods().length, initialRequests, "another view reuses the connection without a new handshake");
  closeAppConnection(first.token);
  assert.equal((await (await appMcp(second.token)).callTool({ name: "write-once" })).isError, undefined);
  const now = Date.now(); t.mock.method(Date, "now", () => now + 16000);
  const busy = openAppConnection(directory, "p", "runtime-lease:main");
  await appMcp(busy.token, undefined, false);
  const finish = beginAppOperation(busy.token);
  const beforeBusyCheck = businessMethods().length;
  assert.equal(await appMcp(second.token), client);
  assert.equal(businessMethods().length, beforeBusyCheck, "an idle view cannot probe a shared runtime while another view is operating");
  const another = beginAppOperation(busy.token);
  assert.equal(await appMcp(busy.token), client);
  assert.equal(businessMethods().length, beforeBusyCheck, "parallel requests in one view also suppress the idle probe");
  another("succeeded"); finish("succeeded"); closeAppConnection(busy.token);
  failProbe = true;
  const recovered = await appMcp(second.token);
  assert.notEqual(recovered, client);
  assert.equal(businessMethods().filter(method => method === "server/discover").length, 3, "one failed probe and one replacement handshake");
  assert.equal(businessMethods().filter(method => method === "tools/call").length, 1, "recovery must not replay a business operation");
  const recoveredRequests = businessMethods().length;
  failTool = true;
  await assert.rejects(recovered.callTool({ name: "write-once" }), /connection lost/);
  assert.equal(businessMethods().filter(method => method === "tools/call").length, 2);
  assert.deepEqual(businessMethods().slice(recoveredRequests), ["tools/list", "tools/call"],
    "the replacement connection reads its tool definition once, then reports the failed write without reconnecting or replaying");
  failTool = false;
  // View events and data updates do not keep MCP alive. A running tool does.
  t.mock.method(Date, "now", () => now + 32000);
  // Start a fresh lease and advance the maintenance interval explicitly.
  closeAppConnection(second.token);
  const third = openAppConnection(directory, "p", "runtime-lease:main"), stop = subscribeApp(third.token, () => {});
  t.after(() => { stop(); closeAppConnection(third.token); });
  const live = await appMcp(third.token);
  const discoveries = businessMethods().filter(method => method === "server/discover").length;
  let closed = false; live.onclose = () => { closed = true; };
  t.mock.method(Date, "now", () => now + 64000);
  t.mock.timers.tick(30000);
  assert.equal(businessMethods().filter(method => method === "server/discover").length, discoveries, "no periodic MCP probe");
  let releaseTool!: () => void;
  toolGate = new Promise<void>(resolve => { releaseTool = resolve; });
  const running = live.callTool({ name: "write-once" });
  t.mock.method(Date, "now", () => now + 400000); t.mock.timers.tick(30000);
  assert.equal(closed, false, "a long-running tool is not reclaimed");
  releaseTool(); await running; toolGate = undefined;
  t.mock.method(Date, "now", () => now + 699999); t.mock.timers.tick(30000);
  assert.equal(closed, false, "idle duration starts after the operation finishes");
  t.mock.method(Date, "now", () => now + 700001); t.mock.timers.tick(30000);
  for (let i = 0; i < 500 && !closed; i++) await delay(10);
  assert.equal(closed, true, "idle MCP is closed even while the view remains attached");
  assert.ok(getAppConnection(third.token));
  assert.equal(businessMethods().filter(method => method === "server/discover").length, discoveries, "idle cleanup does not reconnect");
  const reopened = await appMcp(third.token);
  assert.notEqual(reopened, live);
  assert.equal(businessMethods().filter(method => method === "server/discover").length, discoveries + 1);
  assert.equal((await reopened.callTool({ name: "write-once" })).isError, undefined);
  closed = false; reopened.onclose = () => { closed = true; };
  closeAppConnection(third.token, { keepWarm: true });
  assert.equal(closed, false, "closing a view keeps its ready runtime warm");
  const fourth = openAppConnection(directory, "p", "runtime-lease:main");
  t.after(() => closeAppConnection(fourth.token));
  assert.equal(await appMcp(fourth.token), reopened, "reopening during the warm window reuses the MCP Worker");
  closeAppConnection(fourth.token, { keepWarm: true });
  t.mock.method(Date, "now", () => now + 1_000_002);
  t.mock.timers.tick(30_000);
  for (let i = 0; i < 500 && !closed; i++) await delay(10);
  assert.equal(closed, true, "the maintenance timer releases a warm runtime after the idle window");
  const fifth = openAppConnection(directory, "p", "runtime-lease:main");
  const retiring = await appMcp(fifth.token), originalClose = retiring.close.bind(retiring);
  let finishClose!: () => void;
  const closeGate = new Promise<void>(resolve => { finishClose = resolve; });
  retiring.close = async () => { await closeGate; await originalClose(); };
  closeAppConnection(fifth.token);
  const sixth = openAppConnection(directory, "p", "runtime-lease:main");
  t.after(() => closeAppConnection(sixth.token));
  const beforeReplacement = businessMethods().length, replacement = appMcp(sixth.token);
  await delay(20);
  assert.equal(businessMethods().length, beforeReplacement, "A reopened page waits for its previous transport to finish closing");
  finishClose(); assert.notEqual(await replacement, retiring);
});

test("business update notifications work without MCP and stay within their project and App identity", async t => {
  const { notifyExtensionDataChanged } = await import("../extension-data-events.ts");
  install("notify-data"); install("notify-other");
  const first = openAppConnection(directory, "p", "notify-data:main"), other = openAppConnection(directory, "p", "notify-other:main");
  const received: unknown[] = [], wrong: unknown[] = [];
  const stop = subscribeApp(first.token, event => received.push(event)), stopOther = subscribeApp(other.token, event => wrong.push(event));
  t.after(() => { stop(); stopOther(); closeAppConnection(first.token); closeAppConnection(other.token); });
  const input = { projectDir: directory, extensionId: "notify-data", extensionKind: "app" as const };
  notifyExtensionDataChanged({ ...input, extensionKind: "plugin" });
  notifyExtensionDataChanged({ ...input, projectDir: join(directory, "foreign") });
  for (let index = 0; index < 3; index++) notifyExtensionDataChanged(input);
  for (let index = 0; !received.length && index < 100; index++) await delay(10);
  assert.equal(received.length, 1, "bursts are coalesced without an MCP subscription");
  assert.equal(wrong.length, 0);
  assert.equal(getAppConnection(first.token).mcpContext, undefined);
  notifyExtensionDataChanged({ ...input, sharedFiles: true });
  for (let index = 0; !wrong.length && index < 100; index++) await delay(10);
  assert.equal(wrong.length, 1, "shared file refreshes reach other Apps through the existing channel");
  assert.equal(received.length, 2);
  const { notifyFileSourcesChanged }=await import('../file-source-events.ts');
  notifyFileSourcesChanged([join(directory,'foreign')]);await delay(20);assert.equal(wrong.length,1);
  notifyFileSourcesChanged([directory,directory]);
  assert.equal(received.length,3);assert.equal(wrong.length,2);
  assert.deepEqual(received.at(-1),{type:'notification',notification:{method:'pinory/notifications/file-sources-changed',params:{}}});
});
