import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { packageApp } from "../../../scripts/package-app.mjs";

const sandbox = mkdtempSync(join(tmpdir(), "pinory-app-package-"));
const root = fileURLToPath(new URL("../../../", import.meta.url));
process.env.PINORY_HOME = join(sandbox, "home");
process.env.PINORY_RUNTIME_HOME = join(sandbox, "runtime");
process.env.PINORY_CACHE_DIR = join(sandbox, "cache");
const { writeProjectRuntimeSettings } = await import("../project-settings.ts");
const { discoverAppResources, discoverApps, resolveApp } = await import("./registry.ts");
const { createExtensionHostApi } = await import("../extension-host-api.ts");
const nativeRegistry = globalThis.__pinoryExtensionHostApi;
globalThis.__pinoryExtensionHostApi = { get(options) { const api=nativeRegistry.get(options); return {...api,background:{...api.background,schedule:async()=>{},cancel:async()=>{}}}; } };
after(async () => {
  (await import("../control-plane/index.ts")).closeControlPlane();
  rmSync(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const write = (file, content) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content); };
const json = (file, value) => write(file, JSON.stringify(value));

test("generic packaging supports root HTML, Node builtins, import-only dependencies and nested version shadowing", async () => {
  const source = join(sandbox, "fixture"), output = join(sandbox, "fixture-built");
  json(join(source, "package.json"), { name: "package-fixture", version: "1.0.0", type: "module",
    dependencies: { parent: "1", base: "1", child: "1", "import-only": "1" } });
  json(join(source, "package-lock.json"), { name: "package-fixture", version: "1.0.0", lockfileVersion: 3, requires: true,
    packages: {
      "": { name: "package-fixture", version: "1.0.0", dependencies: { parent: "1", base: "1", child: "1", "import-only": "1" } },
      "node_modules/base": { version: "1.0.0" },
      "node_modules/child": { version: "1.0.0" },
      "node_modules/import-only": { version: "1.0.0" },
      "node_modules/parent": { version: "1.0.0", dependencies: { base: "2", child: "2" } },
      "node_modules/parent/node_modules/base": { version: "2.0.0" },
      "node_modules/parent/node_modules/child": { version: "2.0.0", dependencies: { base: "1" } },
      "node_modules/parent/node_modules/child/node_modules/base": { version: "1.0.0" }
    } });
  json(join(source, "app.json"), { id: "package-fixture", name: "Package Fixture", runtimeEntries: ["runtime.mjs"],
    apps: [{ id: "main", entry: "index.html" }] });
  write(join(source, "index.html"), '<link rel="stylesheet" href="style.css">');
  write(join(source, "style.css"), "body{color:blue}");
  write(join(source, "runtime.mjs"), "import fs from 'fs'; import parent from 'parent'; import value from 'import-only'; export default [parent,value,typeof fs.readFileSync];");
  const dependency = (directory, name, version, content, dependencies = {}, importOnly = false) => {
    json(join(directory, "package.json"), { name, version, type: "module", dependencies,
      exports: importOnly ? { import: "./index.mjs" } : "./index.mjs" });
    write(join(directory, "index.mjs"), content);
  };
  const modules = join(source, "node_modules");
  dependency(join(modules, "base"), "base", "1.0.0", "export default 'one';");
  dependency(join(modules, "child"), "child", "1.0.0", "export default 'root-child';");
  dependency(join(modules, "import-only"), "import-only", "1.0.0", "export default 'import-only';", {}, true);
  dependency(join(modules, "parent"), "parent", "1.0.0", "import base from 'base'; import child from 'child'; export default [base,child];", { base: "2", child: "2" });
  dependency(join(modules, "parent/node_modules/base"), "base", "2.0.0", "export default 'two';");
  dependency(join(modules, "parent/node_modules/child"), "child", "2.0.0", "import base from 'base'; export default base;", { base: "1" });
  dependency(join(modules, "parent/node_modules/child/node_modules/base"), "base", "1.0.0", "export default 'one';");
  await packageApp(source, output, { withDependencies: true });
  const manifest = JSON.parse(readFileSync(join(output, "app.json"), "utf8"));
  const module = await import(pathToFileURL(resolve(output, manifest.runtimeEntries[0])).href);
  assert.deepEqual(module.default, [["two", "one"], "import-only", "function"]);
  assert.equal(readFileSync(join(output, "style.css"), "utf8"), "body{color:blue}");
  await assert.rejects(packageApp(source, output), /new or empty/);
  await assert.rejects(packageApp(source, join(source, "build")), /overlap/);
});

test("HTTP process services retain API references when packaged without Node service entries", async () => {
  const source = join(sandbox, "http-source"), output = join(sandbox, "http-built");
  cpSync(join(root, "docs/public/examples/http-process-app"), source, { recursive: true });
  await packageApp(source, output, { skipUiBuild: true });
  const manifest = JSON.parse(readFileSync(join(output, "app.json"), "utf8"));
  assert.deepEqual(manifest.projectServices.refresh, { api: "business", mode: "scheduled", start: "/background/register", run: "/background/run" });
  assert.ok(existsSync(join(output, "backend.py")));
  assert.equal(existsSync(join(output, "runtime-dist")), false);
});

test("both real App packages discover and execute independently in global and project installations", async () => {
  const project = join(sandbox, "project"); mkdirSync(project);
  const packages = new Map();
  const nodeEnv = process.env.NODE_ENV;
  for (const id of ["pinory-files", "pinory-tasks"]) {
    const output = join(process.env.PINORY_HOME, ".pi", "apps", id);
    await packageApp(join(root, "resources/apps", id), output, { withDependencies: true });
    packages.set(id, output);
  }
  assert.equal(process.env.NODE_ENV, nodeEnv);
  for (const scope of ["global", "project"]) {
    if (scope === "project") {
      for (const [id, previous] of packages) {
        const next = join(project, ".pi", "apps", id); mkdirSync(dirname(next), { recursive: true });
        renameSync(previous, next); packages.set(id, next);
      }
    }
    const resources = discoverAppResources(project);
    const modules = new Map();
    for (const [id, output] of packages) {
      const resource = resources.find(item => item.manifest.id === id);
      assert.equal(resource.scope, scope); assert.equal(resource.error, undefined);
      assert.equal(resource.path, output);
      const app = discoverApps(project).find(item => item.packageId === id);
      assert.equal(app.installationScope, scope); assert.equal(app.available, true);
      const manifest = resource.manifest;
      const entries = new Set([...manifest.runtimeEntries, ...Object.values(manifest.serverApis).map(item => item.entry),
        ...Object.values(manifest.projectServices).map(item => item.entry)]);
      for (const entry of entries) {
        const module = await import(pathToFileURL(resolve(output, entry)).href);
        modules.set(id + ":" + entry, module);
      }
      assert.ok(existsSync(resolve(output, manifest.apps[0].entry)));
    }
    const files = resources.find(item => item.manifest.id === "pinory-files");
    const fileApi = files.manifest.serverApis.files;
    const httpHandler = modules.get("pinory-files:" + fileApi.entry)[fileApi.handler];
    const server = createServer((request, response) => {
      void httpHandler({ body: {}, context: { projectDir: project, extensionKind: "app", extensionId: "pinory-files",
        pinory: createExtensionHostApi({cwd: project, extensionId: "pinory-files", extensionKind: "app"}), request, response, url: new URL(request.url, "http://127.0.0.1"), onResourcesChanged: async () => {} } })
        .catch(error => response.writeHead(500).end(String(error)));
    });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const upload = await fetch(base + "/?operation=upload&directory=&name=packaged-" + scope + ".txt", {
        method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: Buffer.from("Movable App") });
      assert.equal(upload.status, 200, await upload.text());
      const preview = await fetch(base + "/?operation=preview&path=packaged-" + scope + ".txt");
      assert.equal(preview.status, 200); assert.match(JSON.stringify(await preview.json()), /Movable App/);
      assert.equal(await (await fetch(base + "/?operation=download&path=packaged-" + scope + ".txt")).text(), "Movable App");
    } finally { server.closeAllConnections(); await new Promise(done => server.close(done)); }

    const tasks = resources.find(item => item.manifest.id === "pinory-tasks");
    const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
    const context = { projectDir: project, extensionId: "pinory-tasks", extensionKind: "app", pinory: createExtensionHostApi({cwd: project, extensionId: "pinory-tasks", extensionKind: "app"}) };
    const declaration = tasks.manifest.mcp.servers.main;
    const mcpModule = await import(pathToFileURL(resolve(packages.get("pinory-tasks"), declaration.entry)).href);
    const client = new Client({name: "package-test", version:"1"}, {versionNegotiation:{mode:{pin:"2026-07-28"}}});
    await client.connect(new StreamableHTTPClientTransport(new URL("http://packaged.app/mcp"), {fetch: (input, init) => mcpModule[declaration.handler](new Request(input,init),context)}));
    const rpc = async body => (await client.callTool({name:body.action==="read-config"?"tasks.read":"tasks.manage", arguments:body})).structuredContent;
    const service = tasks.manifest.projectServices.scheduler;
    const runtime = modules.get("pinory-tasks:" + service.entry);

    const created = await rpc({ action: "create-todo", text: "Movable todo " + scope });
    const todo = created.tasks.find(item => item.kind === "todo" && item.title.endsWith(scope));
    await rpc({action:"update-task",taskId:todo.id,title:"Updated "+scope});
    assert.equal((await rpc({ action: "read-config" })).tasks.find(item => item.id === todo.id).kind, "todo");
    const rejected = await client.callTool({name:"tasks.manage",arguments:{action:"not-an-action"}}); assert.equal(rejected.isError,true);
    const due = await rpc({action:"create-task",draft:{title:"Due "+scope,mode:"agent",prompt:"Stub",scheduleKind:"once",onceAt:"2020-01-01T00:00:00Z",delivery:"headless"}});
    const dueTask = due.tasks.find(item => item.title === "Due " + scope);
    assert.ok(dueTask);
    const registry = globalThis.__pinoryExtensionHostApi;
    let agentRequest;
    let executionRequest;
    globalThis.__pinoryExtensionHostApi = { get(options) {
      const api = registry.get(options);
      return {
        ...api,
        security: {
          ...api.security,
          enforceExecution: async request => { executionRequest = request; }
        },
        agent: {
          ...api.agent,
          start: async request => {
            agentRequest = request;
            const work = {
              id: "packaged-work",
              projectDir: project,
              extensionId: "pinory-tasks",
              extensionKind: "app",
              sessionId: request.sessionId,
              status: "completed",
              context: {},
              result: { content: [{ type: "text", text: "Stub complete" }] }
            };
            request.onUpdate?.(work);
            return work;
          }
        }
      };
    } };
    try {
      await runtime[service.run]({ body:{},context:{projectDir:project,pinory:globalThis.__pinoryExtensionHostApi.get({cwd:project,extensionId:"pinory-tasks",extensionKind:"app"})} });
      const deadline = Date.now() + 5000;
      while (!agentRequest) { assert.ok(Date.now() < deadline, "Packaged scheduler did not run"); await delay(10); }
      assert.equal(agentRequest.createSession, true);
      assert.match(agentRequest.sessionId, new RegExp(`^pi-tasks-.*-${dueTask.id}$`));
      assert.match(agentRequest.text, /Stub/);
      assert.equal(executionRequest, undefined, "Agent authorization belongs to the host, not task business code");
    } finally {  globalThis.__pinoryExtensionHostApi = registry; }
    await rpc({action:"delete-task",taskId:dueTask.id}); await client.close();
  }
});

test("known App resolution and catalog discovery share installation identity and invalid-package reporting", () => {
  const project = join(sandbox, "targeted-project");
  const apps = join(project, ".pi/apps");
  mkdirSync(join(apps, "renamed-package"), { recursive: true });
  json(join(apps, "renamed-package/app.json"), { id: "known", apps: [{ id: "main", label: "Known", entry: "index.html", instanceScope: "project", connection: "page", uiSource: "entry" }] });
  write(join(apps, "renamed-package/index.html"), "<html>known</html>");
  mkdirSync(join(apps, "unrelated"), { recursive: true });
  write(join(apps, "unrelated/app.json"), "{ this is deliberately invalid }");

  const resolved = resolveApp(project, "known:main");
  assert.equal(resolved.definition.packageId, "known");
  assert.equal(resolved.resource.path, join(apps, "renamed-package"));
  assert.equal(discoverAppResources(project).some(item => item.manifest.id === "unrelated" && item.error), true,
    "the full catalog path still reports broken unrelated packages");
});
test("the documented example packages, serves standard MCP resources and preserves data on uninstall", async () => {
  const source = join(sandbox, "notes-source"), project = join(sandbox, "notes-project"), id = "pinory-notes-example";
  cpSync(join(root, "docs/public/examples/notes-app"), source, { recursive: true }); mkdirSync(project);
  writeProjectRuntimeSettings(project, { executionMode: "host-unrestricted" });
  symlinkSync(join(root, "node_modules"), join(source, "node_modules"), "junction");
  const { build } = await import("esbuild");
  await build({ entryPoints: [join(root, "docs/public/examples/notes-app/ui/client.mjs")], outfile: join(source, "ui/client.js"), bundle: true, format: "esm", platform: "browser" });
  const output = join(project, ".pi/apps", id); await packageApp(source, output, { withDependencies: true });
  const resource = discoverAppResources(project).find(item => item.manifest.id === id); assert.equal(resource.error, undefined);
  const { fetchExtensionModule, disposeExtensionModules } = await import("../extension-module-host.ts");
  const http = async body => {
    const response = await fetchExtensionModule({ projectDir: project, packagePath: output, extensionId: id, extensionKind: "app",
      entry: join(output, resource.manifest.serverApis.notes.entry), handler: "handleHttp", mode: "http", context: { projectDir: project } },
    new Request("http://notes.invalid/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    return { status: response.status, ...await response.json() };
  };
  assert.deepEqual((await http({ action: "read" })).result, { text: "", revision: "empty" });
  const httpSaved = await http({ action: "save", text: "界面独立保存", expectedRevision: "empty" });
  assert.equal(httpSaved.status, 200);
  assert.equal((await http({ action: "save", text: 42, expectedRevision: httpSaved.result.revision })).status, 400);
  const { createMcpConnection } = await import("../mcp-client.ts");
  const config = resource.manifest.mcp.servers.main;
  const client = await createMcpConnection({ ...config, entry: resolve(output, config.entry) }, undefined, { projectDir: project, extensionKind: "app", extensionId: id });
  try {
    await client.connect(); await client.listTools();
    assert.equal((await client.callTool({name:"notes.read",arguments:{}})).structuredContent.text,"界面独立保存");
    const resource = await client.readResource({uri: "ui://pinory-notes-example/notes.html"}); assert.match(resource.contents[0].text, /client.js/);
    const saved = await client.callTool({name: "notes.save", arguments:{text:"Independent example",expectedRevision:httpSaved.result.revision}}); assert.equal(saved.isError, undefined);
    const conflict = await client.callTool({name: "notes.save", arguments:{text:"Overwrite",expectedRevision:"empty"}}); assert.equal(conflict.isError, true);
    assert.equal((await client.callTool({name:"notes.read",arguments:{}})).structuredContent.text,"Independent example");
    assert.equal((await http({action:"read"})).result.text,"Independent example");
  } finally { await client.close(); await disposeExtensionModules(output); }
  const data = join(project, ".pi/data", `app.${id}`, "note.json");
  rmSync(output, { recursive: true, force: true });
  assert.equal(discoverApps(project).some(app => app.packageId === id), false); assert.equal(JSON.parse(readFileSync(data,"utf8")).text,"Independent example");
});
