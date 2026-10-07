import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const root = mkdtempSync(join(tmpdir(), "pinory-app-rpc-"));
process.env.PINORY_HOME = join(root, "home");
mkdirSync(process.env.PINORY_HOME, { recursive: true });
const { handleAppApi } = await import("./app-api.ts");
const { openAppConnection, closeAppConnection, getAppConnection, invalidateAppConnections } = await import("../core/apps/service.ts");
const { setAppAvailable } = await import("../core/apps/registry.ts");
const { writeProjectRuntimeSettings } = await import("../core/project-settings.ts");
const { getSecurityRuntime, clearSecurityRuntime } = await import("../core/security/runtime.ts");
const { installPluginHostApi } = await import("../core/plugin-host-api.ts");
installPluginHostApi();
after(() => { invalidateAppConnections(); clearSecurityRuntime(); rmSync(root, { recursive: true, force: true }); });

function project(name: string) { const directory = join(root, name); mkdirSync(directory); return directory; }
function install(directory: string) {
  const app = join(directory, ".pi/apps/rpc-fixture"); mkdirSync(join(app, "ui"), { recursive: true });
  writeFileSync(join(app, "ui/index.html"), "<main>fixture</main>");
  writeFileSync(join(app, "api.mjs"), "export function echo({body, context}) { return {body, project: context.projectDir, id: context.pluginId, kind: context.extensionKind}; }");
  writeFileSync(join(app, "app.json"), JSON.stringify({ id: "rpc-fixture", apps: [{ id: "main", label: "Fixture", entry: "ui/index.html", adapterVersion: 1, instanceScope: "project", storageVersion: 1 }],
    runtime: { serverApis: { echo: { entry: "api.mjs", handler: "echo" } } } }));
}
async function serve(t: test.TestContext, directory: string) {
  const server = createServer((request, response) => { void handleAppApi({ request, response,
    url: new URL(request.url!, "http://localhost"), findProject: id => id === "p" ? { id, path: directory } : undefined,
    readBody: async req => { const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk); return JSON.parse(Buffer.concat(chunks).toString()); } }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  return (token: string, body: unknown) => fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/apps/rpc`, {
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
  assert.equal((await post(expired.token, { apiId: "echo", body: {} })).status, 410);
});

test("App RPC still requires execution authorization and closing cancels pending approval", async t => {
  const directory = project("approval"); install(directory);
  writeProjectRuntimeSettings(directory, { approvalMode: "manual" });
  const post = await serve(t, directory);
  const opened = openAppConnection(directory, "p", "rpc-fixture:main");
  const pending = post(opened.token, { apiId: "echo", body: {} });
  const queue = getSecurityRuntime(directory).approvals;
  for (let attempt = 0; queue.list().length === 0 && attempt < 100; attempt++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(queue.list().length, 1);
  assert.equal(queue.list()[0]!.request.principal.chain.at(-1)?.kind, "app");
  closeAppConnection(opened.token);
  const denied = await pending;
  assert.equal(denied.status, 400);
  assert.match((await denied.json()).error, /取消/);
  assert.equal(queue.list().length, 0);
});

test("the task App owns its configuration and data, and settings writes preserve its connection", async t => {
  const directory = project("tasks");
  const post = await serve(t, directory);
  const opened = openAppConnection(directory, "p", "pinory-tasks:tasks");
  async function call(body: unknown) {
    const response = await post(opened.token, { apiId: "tasks", body });
    const data = await response.json(); assert.equal(response.status, 200, JSON.stringify(data)); return data.result;
  }
  assert.equal((await call({ action: "read-config" })).enabled, true);
  let result = await call({ action: "create-todo", text: "A real task" });
  const task = result.tasks.find((item: { builtIn: boolean }) => !item.builtIn);
  assert.equal(task.title, "A real task");
  result = await call({ action: "update-task", taskId: task.id, title: "Changed", completed: true });
  assert.equal(result.tasks.find((item: { id: string }) => item.id === task.id).completed, true);
  result = await call({ action: "write-config", tickIntervalMs: 5000, displayTriggeredMessages: false, heartbeat: { enabled: false, prompt: "My heartbeat" } });
  assert.equal(result.tickIntervalMs, 5000); assert.equal(result.displayTriggeredMessages, false);
  assert.equal(result.tasks.find((item: { id: string }) => item.id === "heartbeat").prompt, "My heartbeat");
  const settings = JSON.parse(readFileSync(join(directory, ".pi/settings.json"), "utf8"));
  assert.equal(settings.apps.entries["pinory-tasks"].config.tickIntervalMs, 5000);
  assert.equal(settings.plugins, undefined);
  assert.ok(existsSync(join(directory, ".pi/data/app.pinory-tasks/prompts-override.json")));
  assert.equal(existsSync(join(directory, ".pi/data/plugin.pinory-tasks")), false);
  assert.ok(getAppConnection(opened.token));
  result = await call({ action: "delete-task", taskId: task.id });
  assert.equal(result.tasks.some((item: { id: string }) => item.id === task.id), false);
  closeAppConnection(opened.token);
});
