import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const root = mkdtempSync(join(tmpdir(), "pinory-app-rpc-"));
process.env.PINORY_HOME = join(root, "home");
mkdirSync(process.env.PINORY_HOME, { recursive: true });
const { handleAppApi } = await import("./app-api.ts");
const { openAppConnection, closeAppConnection, getAppConnection, getAppAssetCapability, invalidateAppConnections, subscribeApp } = await import("../core/apps/service.ts");
const { setAppAvailable } = await import("../core/apps/registry.ts");
const { AppAssetCapabilities } = await import("../core/apps/asset-capabilities.ts");
const { AppAssetVersion } = await import("../core/apps/asset-version.ts");
const { ControlDatabase } = await import("../core/control-plane/database.ts");
const { writeProjectRuntimeSettings } = await import("../core/project-settings.ts");
const { getSecurityRuntime, clearSecurityRuntime } = await import("../core/security/runtime.ts");
const { setSourcePermission } = await import("../core/security/permission-settings.ts");
const { closeControlPlane } = await import("../core/control-plane/index.ts");
const { installExtensionHostApi } = await import("../core/extension-host-api.ts");
installExtensionHostApi();
after(async () => {
  invalidateAppConnections();
  await (await import("../core/rpc-manager.ts")).destroyAllRpcSessions();
  await (await import("../core/extension-module-host.ts")).disposeExtensionModules();
  clearSecurityRuntime(); closeControlPlane(); rmSync(root, { recursive: true, force: true });
});

function project(name: string) { const directory = join(root, name); mkdirSync(directory); writeProjectRuntimeSettings(directory, { executionMode: "host-unrestricted" }); return directory; }
function install(directory: string) {
  const app = join(directory, ".pi/apps/rpc-fixture"); mkdirSync(join(app, "ui"), { recursive: true });
  writeFileSync(join(app, "ui/index.html"), "<main>fixture</main>");
  writeFileSync(join(app, "api.mjs"), `
    export function echo({body, context}) { return {body, project: context.projectDir, id: context.extensionId, kind: context.extensionKind}; }
    export async function managed({context}) {
      await context.pinory.security.enforceExecution({capability: "file-write", source: "plugin", resource: context.projectDir + "/ordinary.txt"});
      return {ok: true};
    }
    export async function http({context}) {
      const {request, response} = context;
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (body.action !== "echo") {
        response.writeHead(400, {"content-type":"application/json"}).end(JSON.stringify({error:"Unknown fixture operation"})); return;
      }
      response.writeHead(200, {"content-type":"application/json"}).end(JSON.stringify({result:{value:body.value, project:context.projectDir}}));
    }
  `);
  writeFileSync(join(app, "app.json"), JSON.stringify({ id: "rpc-fixture", mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost:1234/mcp" } } }, apps: [{ id: "main", label: "Fixture", entry: "ui/index.html", server: "main", resourceUri: "ui://fixture/main.html", instanceScope: "project" }],
    serverApis: { echo: { entry: "api.mjs", handler: "echo" }, managed: { entry: "api.mjs", handler: "managed" }, http: { entry: "api.mjs", handler: "http", transport: "http" } } }));
}
async function serve(t: test.TestContext, directory: string) {
  const server = createServer((request, response) => { void handleAppApi({ request, response,
    url: new URL(request.url!, "http://localhost"), findProject: id => id === "p" ? { id, path: directory } : undefined,
    readBody: async req => { const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk); return JSON.parse(Buffer.concat(chunks).toString()); } }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  return (token: string, body: unknown, route = "rpc") => fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/apps/${route}`, {
    method: "POST", headers: { "content-type": "application/json", "x-pinory-app-connection": token }, body: JSON.stringify(body) });
}

test("App RPC binds identity and project to the connection and rejects undeclared, disabled or expired calls", async t => {
  const directory = project("bindings"); install(directory);
  const post = await serve(t, directory);
  const opened = openAppConnection(directory, "p", "rpc-fixture:main");
  const response = await post(opened.token, { apiId: "echo", projectId: "other", packageId: "other", body: { value: "sent" } });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).result, { body: { value: "sent" }, project: directory, id: "rpc-fixture", kind: "app" });
  assert.equal((await post(opened.token, { apiId: "not-declared", body: {} })).status, 400);
  assert.equal((await post(opened.token, { apiId: "echo", body: [] })).status, 400);
  setAppAvailable(directory, "rpc-fixture:main", false, "project");
  assert.equal((await post(opened.token, { apiId: "echo", body: {} })).status, 410);
  setAppAvailable(directory, "rpc-fixture:main", true, "project");
  const expired = openAppConnection(directory, "p", "rpc-fixture:main");
  getAppConnection(expired.token).expiresAt = Date.now() - 1;
  const rejected = await post(expired.token, { apiId: "echo", body: {} });
  assert.equal(rejected.status, 410);
  assert.equal((await rejected.json()).code, "APP_CONNECTION_UNAVAILABLE");
  const platform = await post(expired.token, { action: "capabilities" }, "platform");
  assert.equal(platform.status, 410);
  assert.equal((await platform.json()).code, "APP_CONNECTION_UNAVAILABLE");
  const resume = await post("", { projectId: "p", key: "rpc-fixture:main", resumeToken: expired.resumeToken }, "open");
  assert.equal(resume.status, 200);
  const restored = await resume.json();
  assert.equal(restored.instanceId, expired.instanceId);
  assert.equal((await post(restored.token, { apiId: "echo", body: { resumed: true } })).status, 200);
  closeAppConnection(restored.token);
});

test("static UI reads its own entry without starting MCP; dynamic resource metadata cannot be bypassed", async t => {
  const directory = project("static-ui"); install(directory);
  const file = join(directory, ".pi/apps/rpc-fixture/app.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  const post = await serve(t, directory);
  let opened = openAppConnection(directory, "p", "rpc-fixture:main");
  assert.equal((await post(opened.token, { action: "page" }, "platform")).status, 400);
  const dynamic = await (await post("", { projectId: "p", key: "rpc-fixture:main", includeStartup: true }, "open")).json();
  assert.equal(dynamic.startup.capabilities.capabilities.files.available, true);
  assert.equal(dynamic.startup.html, undefined, "Dynamic HTML and resource metadata must still come from MCP");
  closeAppConnection(dynamic.token);
  closeAppConnection(opened.token);
  manifest.apps[0].uiSource = "entry";
  writeFileSync(file, JSON.stringify(manifest));
  opened = openAppConnection(directory, "p", "rpc-fixture:main");
  t.after(() => closeAppConnection(opened.token));
  const html = await post(opened.token, { action: "page", entry: "../app.json" }, "platform");
  assert.equal(html.status, 200);
  assert.deepEqual(await html.json(), { html: "<main>fixture</main>" });
  const bundled = await (await post("", { projectId: "p", key: "rpc-fixture:main", includeStartup: true, entry: "../app.json" }, "open")).json();
  assert.equal(bundled.startup.html, "<main>fixture</main>");
  closeAppConnection(bundled.token);
  writeFileSync(join(directory, ".pi/apps/rpc-fixture/ui/index.html"), "<main>updated</main>");
  const fresh = await (await post("", { projectId: "p", key: "rpc-fixture:main", includeStartup: true }, "open")).json();
  assert.equal(fresh.startup.html, "<main>updated</main>", "Each open reads the current static entry");
  closeAppConnection(fresh.token);
  setAppAvailable(directory, "rpc-fixture:main", false, "project");
  assert.equal((await post(opened.token, { action: "page" }, "platform")).status, 410);
});

test("App static assets reuse a revision capability and advertise immutable caching", async t => {
  const directory = project("asset-cache"); install(directory);
  writeFileSync(join(directory, ".pi/apps/rpc-fixture/ui/app.js"), "export const fixture = true;");
  const server = createServer((request, response) => { void handleAppApi({ request, response,
    url: new URL(request.url!, "http://localhost"), findProject: id => id === "p" ? { id, path: directory } : undefined,
    readBody: async () => ({}) }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { invalidateAppConnections(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const first = openAppConnection(directory, "p", "rpc-fixture:main");
  const second = openAppConnection(directory, "p", "rpc-fixture:main");
  assert.equal(first.assetUrl, second.assetUrl);
  const assetPath = `${new URL(first.assetUrl, origin).pathname}app.js`;
  const response = await fetch(`${origin}${assetPath}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, max-age=31536000, immutable");
  assert.equal(response.headers.get("access-control-expose-headers"), "Content-Encoding");
  assert.equal(await response.text(), "export const fixture = true;");
  const html = await fetch(new URL(first.assetUrl, origin));
  assert.equal(html.status, 200);
  assert.equal(html.headers.get("cache-control"), "no-store");
  closeAppConnection(first.token); closeAppConnection(second.token);
  const reopened = openAppConnection(directory, "p", "rpc-fixture:main");
  assert.equal(reopened.assetUrl, first.assetUrl, "Closing the view must preserve its static cache");
  const file = join(directory, ".pi/apps/rpc-fixture/ui/app.js");
  const { atime, mtime } = statSync(file);
  writeFileSync(file, "export const fixture = null;");
  utimesSync(file, atime, mtime);
  const stale = await fetch(`${origin}${assetPath}`);
  assert.equal(stale.status, 410);
  const updated = openAppConnection(directory, "p", "rpc-fixture:main");
  assert.notEqual(updated.assetUrl, first.assetUrl);
  const fresh = await fetch(new URL(`${updated.assetUrl}app.js`, origin));
  assert.equal(await fresh.text(), "export const fixture = null;");
  invalidateAppConnections("rpc-fixture", directory);
  assert.equal((await fetch(new URL(`${updated.assetUrl}app.js`, origin))).status, 410);
});

test("App cache names survive restart but assets are not admitted until the view is opened again", t => {
  const directory = project("asset-restart"); install(directory);
  const path = join(directory, ".pi", "apps", "rpc-fixture");
  const wasm = join(path, "ui", "engine.wasm");
  writeFileSync(wasm, "one");
  const state = join(directory, "control.sqlite");
  let db = new ControlDatabase(state);
  t.after(() => db.close());
  const input = { projectDir: directory, projectId: "p", key: "rpc-fixture:main", packageId: "rpc-fixture", installedPath: path,
    entry: "ui/index.html", definitionHash: "test", ownerSessionId: "session-a", version: new AppAssetVersion(path) };
  const first = new AppAssetCapabilities(() => db).admit(input);
  db.close();
  db = new ControlDatabase(state);
  const restarted = new AppAssetCapabilities(() => db);
  assert.equal(restarted.get(first.token), undefined);
  assert.equal(restarted.admit(input).token, first.token);
  const otherSession = restarted.admit({ ...input, ownerSessionId: "session-b" });
  assert.notEqual(otherSession.token, first.token);
  restarted.revokeSessions("session-a", new Set(["p"]));
  assert.equal(restarted.get(first.token), undefined);
  assert.ok(restarted.get(otherSession.token));
  assert.notEqual(new AppAssetCapabilities(() => db).admit(input).token, first.token);
  writeFileSync(wasm, "two");
  const version = new AppAssetVersion(path);
  restarted.retireRevisions(path, version.revision);
  assert.equal(restarted.get(otherSession.token), undefined);
  const updated = restarted.admit({ ...input, version });
  assert.notEqual(updated.token, first.token);
  assert.equal(updated.version.read(wasm).toString(), "two");
  restarted.invalidate({ projectDir: directory, packageId: "rpc-fixture" });
  assert.notEqual(new AppAssetCapabilities(() => db).admit({ ...input, version }).token, updated.token);
});

test("versioned App reads verify the served bytes without scanning unrelated files", t => {
  const directory = project("asset-validation"); install(directory);
  const file = join(directory, ".pi/apps/rpc-fixture/ui/app.js");
  writeFileSync(file, "initial");
  t.after(() => invalidateAppConnections());
  const opened = openAppConnection(directory, "p", "rpc-fixture:main");
  const token = opened.assetUrl.split("/")[4]!;
  const asset = getAppAssetCapability(token);
  for (let index = 0; index < 3; index++) {
    writeFileSync(join(directory, ".pi/apps/rpc-fixture/unrelated.txt"), String(index));
    assert.equal(asset.version.read(file).toString(), "initial");
  }
  writeFileSync(file, "updated contents");
  assert.throws(() => asset.version.read(file), /changed/);
});

// This starts a real extension Worker; concurrent package builds in the full
// Windows suite can exceed five seconds before the first request completes.
test("App RPC transport does not request load approval in manual mode", { timeout: 30_000 }, async t => {
  const directory = project("manual-rpc"); install(directory);
  writeProjectRuntimeSettings(directory, { executionMode: "host-unrestricted", approvalMode: "manual" });
  const post = await serve(t, directory);
  const opened = openAppConnection(directory, "p", "rpc-fixture:main");
  t.after(() => closeAppConnection(opened.token));
  for (let i = 0; i < 3; i++) {
    const response = await post(opened.token, { apiId: "echo", body: { value: i } });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).result.body, { value: i });
  }
  assert.equal(getSecurityRuntime(directory).approvals.list().length, 0);
});

test("App Agent origins bind the real view and project, reject replacement and are consumed once", async t => {
  const directory = project("agent-origins"); install(directory);
  const post = await serve(t, directory);
  const first = openAppConnection(directory, "p", "rpc-fixture:main"), second = openAppConnection(directory, "p", "rpc-fixture:main");
  const foreignDir = project("foreign-origins"); install(foreignDir);
  const foreign = openAppConnection(foreignDir, "foreign", "rpc-fixture:main");
  t.after(() => { for (const view of [first, second, foreign]) closeAppConnection(view.token); });
  const response = await post(first.token, { capture: true, sessionId: "blank-a", createSession: true, context: { draft: "original" } }, "agent");
  assert.equal(response.status, 200); const origin = await response.json(); assert.equal(origin.sessionId, "blank-a");
  for (const view of [second, foreign]) {
    assert.equal((await post(view.token, { originId: origin.id, text: "stolen" }, "agent")).status, 400);
    assert.equal((await post(view.token, { release: true, originId: origin.id }, "agent")).status, 400);
  }
  for (const extra of [{ sessionId: "b" }, { createSession: true }, { context: { draft: "replaced" } }]) {
    assert.equal((await post(first.token, { originId: origin.id, text: "retargeted", ...extra }, "agent")).status, 400);
  }
  const accepted = await post(first.token, { originId: origin.id, text: "owned" }, "agent");
  assert.equal(accepted.status, 202); const work = await accepted.json();
  assert.equal(work.sessionId, "blank-a"); assert.deepEqual(work.context, { draft: "original" });
  assert.equal((await post(first.token, { originId: origin.id, text: "repeated" }, "agent")).status, 400);
  assert.equal((await post(second.token, { requestId: work.id }, "agent")).status, 400);
  assert.equal((await post(first.token, { requestId: work.id, cancel: true }, "agent")).status, 200);
});

test("closing an App view releases its unused Agent origins", async t => {
  const directory = project("closed-origins"); install(directory);
  const post = await serve(t, directory), opened = openAppConnection(directory, "p", "rpc-fixture:main");
  const origin = await (await post(opened.token, { capture: true }, "agent")).json();
  closeAppConnection(opened.token);
  const { startExtensionWork } = await import("../core/extension-ai.ts");
  assert.throws(() => startExtensionWork({ projectDir: directory, extensionKind: "app", extensionId: "rpc-fixture", instanceId: opened.instanceId, originId: origin.id, text: "late" }), /unavailable/);
  assert.equal((await post(opened.token, { originId: origin.id, text: "late" }, "agent")).status, 410);
});

test("App host capability calls still require operation approval and closing cancels it", async t => {
  const directory = project("approval"); install(directory);
  writeProjectRuntimeSettings(directory, { executionMode: "host-unrestricted", approvalMode: "manual" });
  const post = await serve(t, directory);
  const opened = openAppConnection(directory, "p", "rpc-fixture:main");
  const pending = post(opened.token, { apiId: "managed", body: {} });
  const queue = getSecurityRuntime(directory).approvals;
  for (let attempt = 0; queue.list().length === 0 && attempt < 100; attempt++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(queue.list().length, 1);
  assert.equal(queue.list()[0]!.request.capability, "fs.write");
  assert.equal(queue.list()[0]!.request.principal.chain.at(-1)?.kind, "app");
  closeAppConnection(opened.token);
  const denied = await pending;
  assert.equal(denied.status, 400);
  assert.match((await denied.json()).error, /取消/);
  assert.equal(queue.list().length, 0);
});

test("Files App with saved write permission uploads, downloads and previews without prompting", { timeout: 30_000 }, async t => {
  const directory = project("manual-files");
  writeProjectRuntimeSettings(directory, { executionMode: "host-unrestricted", approvalMode: "manual" });
  setSourcePermission(directory, { kind: "app", id: "pinory-files" }, "files-write", "allow");
  const server = createServer((request, response) => { void handleAppApi({ request, response,
    url: new URL(request.url!, "http://localhost"), findProject: id => id === "p" ? { id, path: directory } : undefined,
    readBody: async () => ({}) }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const opened = openAppConnection(directory, "p", "pinory-files:files");
  t.after(async () => {
    closeAppConnection(opened.token);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const path = new URL(opened.sourceUrl, origin).pathname + "_api/files";
  const payload = "uploaded by the Files App";
  const uploaded = await fetch(`${origin}${path}?operation=upload&name=note.txt&directory=`, {
    method: "POST", headers: { "content-type": "application/octet-stream" }, body: payload, signal: t.signal });
  assert.equal(uploaded.status, 200, await uploaded.text());
  assert.equal(readFileSync(join(directory, "note.txt"), "utf8"), payload);
  const preview = await fetch(`${origin}${path}?operation=preview&path=note.txt`, { signal: t.signal });
  assert.equal(preview.status, 200);
  assert.equal((await preview.json()).content, payload);
  const download = await fetch(`${origin}${path}?operation=download&path=note.txt`, { signal: t.signal });
  assert.equal(download.status, 200);
  assert.match(download.headers.get("content-disposition")!, /attachment/);
  assert.equal(await download.text(), payload);
  assert.equal(getSecurityRuntime(directory).approvals.list().length, 0);
  closeAppConnection(opened.token);
  const closed = await fetch(`${origin}${path}?operation=download&path=note.txt`);
  assert.equal(closed.status, 410);
});

test("the task App owns its configuration and data, and settings writes preserve its connection", async t => {
  const directory = project("tasks");
  mkdirSync(join(directory, ".pi"), { recursive: true });
  const hostPath = join(directory, ".pi/settings.json");
  writeFileSync(hostPath, JSON.stringify({ apps: { entries: { "pinory-tasks": { config: { tickIntervalMs: 5000, displayTriggeredMessages: false } } } } }));
  const original = readFileSync(hostPath, "utf8");
  const post = await serve(t, directory);
  const opened = openAppConnection(directory, "p", "pinory-tasks:tasks");
  async function call(body: unknown) {
    const args = body as {action: string};
    const response = await post(opened.token, { method: "tools/call", params: { name: args.action === "read-config" ? "tasks.read" : "tasks.manage", arguments: args } }, "mcp");
    const data = await response.json(); assert.equal(response.status, 200, JSON.stringify(data)); assert.equal(data.isError, undefined, JSON.stringify(data)); return data.structuredContent;
  }
  assert.equal((await call({ action: "read-config" })).enabled, true);
  let result = await call({ action: "create-todo", text: "A real task" });
  const task = result.tasks.find((item: { builtIn: boolean }) => !item.builtIn);
  assert.equal(task.title, "A real task");
  result = await call({ action: "update-task", taskId: task.id, title: "Changed", completed: true });
  assert.equal(result.tasks.find((item: { id: string }) => item.id === task.id).completed, true);
  result = await call({ action: "write-settings", heartbeat: { enabled: false, prompt: "My heartbeat" } });
  assert.equal(result.tickIntervalMs, undefined); assert.equal(result.displayTriggeredMessages, false);
  assert.equal(result.tasks.find((item: { id: string }) => item.id === "heartbeat").prompt, "My heartbeat");
  assert.equal(readFileSync(hostPath, "utf8"), original);
  const settings = JSON.parse(original);
  assert.equal(settings.apps.entries["pinory-tasks"].config.tickIntervalMs, 5000);
  assert.equal(settings.plugins, undefined);
  const appSettings = JSON.parse(readFileSync(join(directory, ".pi/data/app.pinory-tasks/settings.json"), "utf8"));
  assert.equal(appSettings.heartbeat.prompt, "My heartbeat");
  assert.equal(existsSync(join(directory, ".pi/data/plugin.pinory-tasks")), false);
  assert.ok(getAppConnection(opened.token));
  result = await call({ action: "delete-task", taskId: task.id });
  assert.equal(result.tasks.some((item: { id: string }) => item.id === task.id), false);
  closeAppConnection(opened.token);
});

test("Tasks HTTP reads and writes work before MCP starts and share data with Agent tools", async t => {
  const directory = project("http-tasks");
  writeProjectRuntimeSettings(directory, { executionMode: "host-unrestricted", approvalMode: "manual" });
  const post = await serve(t, directory);
  const opened = openAppConnection(directory, "p", "pinory-tasks:tasks");
  const updates: unknown[] = [];
  const stop = subscribeApp(opened.token, event => { if (event.type === "notification" && event.notification.method === "pinory/notifications/data-changed") updates.push(event); });
  t.after(stop);
  t.after(() => closeAppConnection(opened.token));
  const call = async (body: unknown) => {
    const response = await post(opened.token, body, `view/${opened.instanceId}/_api/tasks`);
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data)); return data.result;
  };
  await call({ action: "read-config" });
  const created = await call({ action: "create-todo", text: "HTTP without MCP" });
  const task = created.tasks.find((item: { title: string }) => item.title === "HTTP without MCP");
  assert.ok(task);
  await call({ action: "update-task", taskId: task.id, completed: true });
  for (let attempt = 0; !updates.length && attempt < 100; attempt++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(updates.length, "business updates reach the view without an MCP subscription");
  assert.equal(getAppConnection(opened.token).mcpContext, undefined);
  assert.equal(getAppConnection(opened.token).activeRequests, 0);
  const response = await post(opened.token, { method: "tools/call", params: { name: "tasks.read", arguments: {} } }, "mcp");
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  assert.equal(data.structuredContent.tasks.find((item: { id: string }) => item.id === task.id).completed, true);
  const deleted = await call({ action: "delete-task", taskId: task.id });
  assert.equal(deleted.tasks.some((item: { id: string }) => item.id === task.id), false);
  assert.equal(getSecurityRuntime(directory).approvals.list().length, 0);
});

test("Installed App HTTP works without MCP and releases the operation lease after success or rejection", async t => {
  const directory = project("http-fixture"); install(directory);
  writeProjectRuntimeSettings(directory, { executionMode: "host-unrestricted", approvalMode: "manual" });
  const post = await serve(t, directory);
  const opened = openAppConnection(directory, "p", "rpc-fixture:main");
  t.after(() => closeAppConnection(opened.token));
  const call = (body: unknown) => post(opened.token, body, `view/${opened.instanceId}/_api/http`);
  const loaded = await call({ action: "echo", value: "without MCP" });
  assert.equal(loaded.status, 200);
  assert.deepEqual((await loaded.json()).result, { value: "without MCP", project: directory });
  const rejected = await call({ action: "invalid" });
  assert.equal(rejected.status, 400);
  assert.ok((await rejected.json()).error);
  // Receiving response headers does not mean the worker/HTTP pipeline has
  // finished releasing its operation lease.
  for (let attempt = 0; getAppConnection(opened.token).activeRequests && attempt < 100; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(getAppConnection(opened.token).mcpContext, undefined);
  assert.equal(getAppConnection(opened.token).activeRequests, 0);
  assert.equal(getSecurityRuntime(directory).approvals.list().length, 0);
});
