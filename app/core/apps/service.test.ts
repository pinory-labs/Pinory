import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const root = mkdtempSync(join(tmpdir(), "pinory-app-service-"));
process.env.PINORY_HOME = join(root, "home");
const project = join(root, "project");
mkdirSync(project); mkdirSync(process.env.PINORY_HOME);
const { discoverApps, resolveApp, setAppAvailable } = await import("./registry.ts");
const { openAppConnection, appOperation, getAppConnection, closeAppConnection, invalidateAppConnections, subscribeApp, AppUnavailable } = await import("./service.ts");
const { handleAppApi } = await import("../../server/app-api.ts");
const { writeProjectRuntimeSettings } = await import("../project-settings.ts");
after(() => { invalidateAppConnections(); rmSync(root, { recursive: true, force: true }); });

test("isolated Apps cannot create global state, and existing connections obey tightened isolation", () => {
  const isolated = join(root, "isolated-app-project"); mkdirSync(isolated);
  install(process.env.PINORY_HOME!, "isolated-global", { instanceScope: "global" });
  writeProjectRuntimeSettings(isolated, { executionProfile: "isolated-strict" });
  assert.throws(() => openAppConnection(isolated, "isolated", "isolated-global:test"), /安全策略/);
  assert.equal(existsSync(join(process.env.PINORY_HOME!, ".pi/data/app.isolated-global")), false);
  writeProjectRuntimeSettings(isolated, { executionProfile: "trusted-local" });
  const opened = openAppConnection(isolated, "isolated", "isolated-global:test");
  writeProjectRuntimeSettings(isolated, { executionProfile: "isolated-strict" });
  assert.throws(() => getAppConnection(opened.token), /安全策略/);
  closeAppConnection(opened.token);
});

const app = { id: "test", label: "Protocol fixture", entry: "ui/index.html", adapterVersion: 1, instanceScope: "project", storageVersion: 1,
  initialState: { value: "initial" }, stateSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"], additionalProperties: false },
  actions: [{ id: "inspect", operation: "read" }, { id: "replace", operation: "replace" }, { id: "patch", operation: "patch" }] };
function install(owner: string, id: string, overrides = {}) {
  const directory = join(owner, ".pi", "apps", id); mkdirSync(join(directory, "ui"), { recursive: true });
  const dataScopes = owner === process.env.PINORY_HOME ? ["project", "global"] : ["project"];
  writeFileSync(join(directory, "app.json"), JSON.stringify({ id, version: "1", dataScopes, apps: [{ ...app, ...overrides }], runtimeEntries: ["runtime.mjs"] }));
  writeFileSync(join(directory, "runtime.mjs"), "throw new Error('App discovery must never execute this')");
  writeFileSync(join(directory, "ui", "index.html"), '<script type="module" src="./main.js"></script>');
  writeFileSync(join(directory, "ui", "main.js"), "export const ready = true;");
  const settingsPath = join(owner, ".pi", "settings.json");
  const settings = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, "utf8")) : {};
  settings.apps ??= { entries: {} }; settings.apps.entries[id] = { enabled: true };
  writeFileSync(settingsPath, JSON.stringify(settings));
  return directory;
}

test("registry respects project override, disabled packages, invalid manifests, and availability inheritance", () => {
  const global = install(process.env.PINORY_HOME!, "override");
  setAppAvailable(project, "override:test", false, "global");
  assert.equal(discoverApps(project).find(x => x.key === "override:test")?.enabled, false);
  const local = install(project, "override", { label: "Project override" });
  assert.equal(resolveApp(project, "override:test").resource?.path, local);
  assert.throws(() => setAppAvailable(project, "override:test", false, "global"), /项目/);
  setAppAvailable(project, "override:test", false, "project");
  assert.equal(discoverApps(project).find(x => x.key === "override:test")?.enabled, false);
  setAppAvailable(project, "override:test", true, "project");
  const definition = resolveApp(project, "override:test").definition;
  assert.equal(definition.globalEnabled, true); assert.equal(definition.projectEnabled, true);
  writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ apps: { entries: { override: { enabled: false } } } }));
  assert.equal(discoverApps(project).find(x => x.key === "override:test")!.enabled, false);
  writeFileSync(join(project, ".pi", "settings.json"), "{}");
  writeFileSync(join(local, "app.json"), JSON.stringify({ id: "override", apps: [{ ...app, adapterVersion: 99 }] }));
  assert.equal(discoverApps(project).find(x => x.key === "override:test")!.available, false);
  assert.throws(() => resolveApp(project, "override:test"));
  assert.ok(global);
  install(project, "healthy");
  assert.equal(resolveApp(project, "healthy:test").definition.available, true);
  install(project, "project-global-state", { instanceScope: "global" });
  assert.equal(discoverApps(project).find(x => x.key === "project-global-state:test")?.available, false);
  assert.throws(() => resolveApp(project, "project-global-state:test"), /global App instance storage/i);
  // Removed preferences format has no effect on the settings namespace.
  writeFileSync(join(project, ".pi", "apps.json"), '{"healthy:test":false}');
  assert.equal(resolveApp(project, "healthy:test").definition.enabled, true);
});

test("system Apps share the catalog and open through the unified connection", () => {
  const key = "pinory-files:files";
  const native = () => discoverApps(project).find(item => item.key === key)!;
  assert.equal(native().icon, "folder");
  assert.equal(native().installationScope, "system");
  assert.equal(resolveApp(project, key).definition.entry.length > 0, true);
  const connection = openAppConnection(project, "p", key);
  assert.equal(connection.definition.key, key);
  assert.equal(connection.instanceId, "default");
  closeAppConnection(connection.token);
  setAppAvailable(project, key, false, "global");
  assert.equal(native().enabled, false);
  setAppAvailable(project, key, true, "project");
  assert.equal(native().globalEnabled, false);
  assert.equal(native().projectEnabled, true);
  assert.equal(native().enabled, true);
  const other = join(root, "native-project"); mkdirSync(other);
  assert.equal(discoverApps(other).find(item => item.key === key)!.enabled, false);
  setAppAvailable(project, key, true, "global");
  assert.equal(discoverApps(other).find(item => item.key === key)!.enabled, true);
  assert.equal(existsSync(join(project, ".pi", "data", "app.pinory-files", "files", "default")), true);
});

test("project Apps use the normal override hierarchy", () => {
  const invalid = install(project, "fake-native");
  const manifest = JSON.parse(readFileSync(join(invalid, "app.json"), "utf8"));
  manifest.dataScopes = ["project", "global"];
  writeFileSync(join(invalid, "app.json"), JSON.stringify(manifest));
  const fake = discoverApps(project).find(item => item.key === "fake-native:test")!;
  assert.equal(fake.available, false);
  const projectFiles = install(project, "pinory-files", { id: "files", label: "Project files" });
  const host = discoverApps(project).filter(item => item.packageId === "pinory-files");
  assert.equal(host.length, 1);
  assert.equal(host[0]!.label, "Project files");
  rmSync(projectFiles, { recursive: true });
});

test("service supports read/save/actions, isolated scopes, expiry and invalidation", async () => {
  install(project, "operations");
  const connection = openAppConnection(project, "p", "operations:test");
  assert.deepEqual((await appOperation(connection.token, "read", {})).state, { value: "initial" });
  await appOperation(connection.token, "save", { state: { value: "saved" }, expectedRevision: 0, requestId: "save" });
  await appOperation(connection.token, "save", { patches: [{ op: "set", path: ["value"], value: "patched" }], expectedRevision: 1, requestId: "patch" });
  assert.equal((await appOperation(connection.token, "action", { actionId: "inspect" })).revision, 2);
  await appOperation(connection.token, "action", { actionId: "replace", input: { state: { value: "action" } }, expectedRevision: 2, requestId: "action" });
  await assert.rejects(appOperation(connection.token, "action", { actionId: "undeclared" }), /declared/);
  closeAppConnection(connection.token);
  const reopened = openAppConnection(project, "p", "operations:test");
  assert.equal(reopened.snapshot.revision, 3);
  getAppConnection(reopened.token).expiresAt = Date.now() - 1;
  assert.throws(() => getAppConnection(reopened.token), AppUnavailable);
  const p2 = join(root, "project-2"); mkdirSync(p2);
  install(process.env.PINORY_HOME!, "global-state", { instanceScope: "global" });
  install(p2, "operations");
  const isolated = openAppConnection(p2, "p2", "operations:test");
  assert.deepEqual(isolated.snapshot.state, { value: "initial" });
  await appOperation(isolated.token, "save", { state: { value: "project two" }, expectedRevision: 0, requestId: "same-request-other-project" });
  const original = openAppConnection(project, "p", "operations:test");
  assert.deepEqual(original.snapshot.state, { value: "action" });
  closeAppConnection(isolated.token); closeAppConnection(original.token);
  const first = openAppConnection(project, "p", "global-state:test");
  await appOperation(first.token, "save", { state: { value: "shared" }, expectedRevision: 0, requestId: "global" });
  const second = openAppConnection(p2, "p2", "global-state:test");
  assert.deepEqual(second.snapshot.state, { value: "shared" });
  const events: string[] = []; subscribeApp(first.token, e => events.push(e.type));
  invalidateAppConnections("global-state", project);
  assert.deepEqual(events, ["invalidated"]);
  assert.throws(() => getAppConnection(first.token), AppUnavailable);
  assert.ok(getAppConnection(second.token)); closeAppConnection(second.token);
});

test("HTTP routes distinguish validation/conflict/expiry and SSE releases watchers on disconnect", async () => {
  const installation = install(project, "http");
  const manifest = JSON.parse(readFileSync(join(installation, "app.json"), "utf8"));
  manifest.apps.push({ ...app, id: "sibling" });
  writeFileSync(join(installation, "app.json"), JSON.stringify(manifest));
  const server = createServer((request, response) => {
    void handleAppApi({ request, response, url: new URL(request.url!, "http://localhost"), findProject: id => id === "p" ? { id, path: project } : undefined,
      readBody: async req => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return JSON.parse(Buffer.concat(chunks).toString()); } });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let token = "";
  const post = (path: string, body: unknown) => fetch(`${origin}/api/apps/${path}`, { method: "POST", headers: { "content-type": "application/json", "x-pinory-app-connection": token }, body: JSON.stringify(body) });
  try {
    const connection = await (await post("open", { projectId: "p", key: "http:test" })).json(); token = connection.token;
    assert.equal((await post("save", { state: { value: "first" }, expectedRevision: 0, requestId: "one" })).status, 200);
    const conflict = await post("save", { state: { value: "second" }, expectedRevision: 0, requestId: "two" });
    assert.equal(conflict.status, 409); assert.equal((await conflict.json()).snapshot.revision, 1);
    assert.equal((await post("save", { state: { value: 9 }, expectedRevision: 1, requestId: "invalid" })).status, 400);
    const module = await fetch(new URL("main.js", origin + connection.sourceUrl), { headers: { Origin: "null" } });
    assert.equal(module.status, 200); assert.equal(module.headers.get("access-control-allow-origin"), "*");
    assert.equal((await fetch(new URL("..%2fapp.json", origin + connection.sourceUrl))).status, 400);
    const stream = await fetch(origin + "/api/apps/events", { headers: { "x-pinory-app-connection": token } });
    assert.equal(stream.status, 200);
    const reader = stream.body!.getReader(); await reader.read();
    assert.ok(getAppConnection(token).watcher);
    await post("save", { state: { value: "event" }, expectedRevision: 1, requestId: "event" });
    const event = await reader.read(); assert.match(new TextDecoder().decode(event.value), /"type":"state"/);
    await reader.cancel();
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal((await post("read", {})).status, 410);
    const latest = await (await post("open", { projectId: "p", key: "http:test" })).json(); token = latest.token;
    const sibling = await (await post("open", { projectId: "p", key: "http:sibling" })).json();
    await post("availability", { projectId: "p", key: "http:test", enabled: false, scope: "project" });
    assert.equal((await post("read", {})).status, 410);
    token = sibling.token;
    assert.equal((await post("read", {})).status, 410, "package availability invalidates every view in that application package");
    closeAppConnection(token);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
