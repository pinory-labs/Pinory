import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const root = mkdtempSync(join(tmpdir(), "pinory-app-settings-"));
process.env.PINORY_HOME = join(root, "home");
mkdirSync(process.env.PINORY_HOME);
const project = join(root, "project"); mkdirSync(project);
const agent = join(process.env.PINORY_HOME, ".pi"); mkdirSync(agent);
const { discoverApps, writeAppSettings, appSkillPaths } = await import("./registry.ts");
const { readAppManifest } = await import("./manifest.ts");
const { discoverPluginResources } = await import("../plugin-discovery.ts");
const { readPluginConfigState, readPluginManifest } = await import("../plugin-manifest.ts");
const { previewResourceImport, applyResourceImport } = await import("../resource-import.ts");
const { writeProjectRuntimeSettings } = await import("../project-settings.ts");
const { handleAppApi } = await import("../../server/app-api.ts");
const { invalidateAppConnections, openAppConnection, getAppConnection } = await import("./service.ts");
after(async () => {
  invalidateAppConnections();
  (await import("../control-plane/index.ts")).closeControlPlane();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const schema = { type: "object", properties: { display: { type: "object", properties: {
  compact: { type: "boolean", default: false }, title: { type: "string", default: "Default" } }, additionalProperties: false } }, additionalProperties: false };
function install(owner: string, id: string, config: Record<string, unknown> = {}) {
  const path = join(owner, ".pi", "apps", id); mkdirSync(join(path, "ui"), { recursive: true });
  const dataScopes = Array.isArray(config.dataScopes) ? config.dataScopes : owner === project ? ["project"] : ["project", "global"];
  writeFileSync(join(path, "app.json"), JSON.stringify({ id, name: id, configSchema: schema, dataScopes,
    uiHints: { "display.compact": { label: "Compact", advanced: true } }, ...config,
    mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost:1234/mcp" } } }, apps: [{ id: "main", label: id, entry: "ui/index.html", server: "main", resourceUri: "ui://fixture/main.html", instanceScope: "project",
       iconAsset: "icon.svg", dataScopes }] }));
  writeFileSync(join(path, "ui", "icon.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>');
  writeFileSync(join(path, "ui", "index.html"), '<html><head></head><script src="./main.js"></script></html>');
  writeFileSync(join(path, "ui", "main.js"), 'window.appReady=true;');
  return path;
}
const settings = (owner: string) => JSON.parse(readFileSync(join(owner, ".pi", "settings.json"), "utf8"));
const definition = (id: string, cwd = project) => discoverApps(cwd).find(app => app.packageId === id)!;

test("App and plugin identities are independent even with the same package ID", () => {
  install(process.env.PINORY_HOME!, "same-name");
  const pluginPath = join(project, ".pi", "extensions", "same-name"); mkdirSync(pluginPath, { recursive: true });
  writeFileSync(join(pluginPath, "plugin.json"), '{"id":"same-name","configSchema":{"type":"object"}}');
  writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { "same-name": { enabled: false, config: { mode: "plugin" } } } } }));
  assert.equal(definition("same-name").enabled, true);
  assert.ok(!discoverPluginResources({ cwd: project, agentDir: agent, includeDisabled: true }).some(item => item.path.includes("same-name") && item.path.includes("apps")));
  writeAppSettings(project, [{ packageId: "same-name", scope: "project", enabled: false, config: { display: { compact: true, title: "App" } } }]);
  assert.deepEqual(readPluginConfigState(project, "same-name").effective, { mode: "plugin" });
  assert.deepEqual(settings(project).plugins.entries["same-name"], { enabled: false, config: { mode: "plugin" } });
  assert.equal(definition("same-name").enabled, false);
  const mixed = join(root, "mixed"); mkdirSync(mixed);
  writeFileSync(join(mixed, "plugin.json"), '{"id":"mixed","apps":[]}');
  assert.throws(() => readPluginManifest(mixed), /app.json/);
});

test("App configuration follows defaults, global, project and writes only scope differences", () => {
  install(process.env.PINORY_HOME!, "layers");
  const other = join(root, "other"); mkdirSync(other);
  assert.deepEqual(definition("layers").config.effective, { display: { compact: false, title: "Default" } });
  writeAppSettings(project, [
    { packageId: "layers", scope: "global", config: { display: { compact: true, title: "Default" } } },
    { packageId: "layers", scope: "project", config: { display: { compact: true, title: "Project" } } }
  ]);
  assert.deepEqual(settings(process.env.PINORY_HOME!).apps.entries.layers.config, { display: { compact: true } });
  assert.deepEqual(settings(project).apps.entries.layers.config, { display: { title: "Project" } });
  assert.deepEqual(definition("layers", other).config.effective, { display: { compact: true, title: "Default" } });
  assert.deepEqual(definition("layers").config.effective, { display: { compact: true, title: "Project" } });
  const before = readFileSync(join(project, ".pi", "settings.json"), "utf8");
  assert.throws(() => writeAppSettings(project, [{ packageId: "layers", scope: "project", config: { display: { compact: "bad" } } }]), /结构/);
  assert.equal(readFileSync(join(project, ".pi", "settings.json"), "utf8"), before);
  writeAppSettings(project, [{ packageId: "layers", scope: "project", config: { display: { compact: true, title: "Default" } } }]);
  assert.equal(settings(project).apps.entries.layers.config, undefined);
});

test("project Apps inherit global defaults but only write project configuration and attached Skills follow App enablement", () => {
  install(process.env.PINORY_HOME!, "project-only");
  writeAppSettings(project, [{ packageId: "project-only", scope: "global", config: { display: { compact: true, title: "Global" } } }]);
  const path = install(project, "project-only", { skills: ["skills/example"] });
  mkdirSync(join(path, "skills", "example"), { recursive: true });
  writeFileSync(join(path, "skills", "example", "SKILL.md"), '---\nname: example\ndescription: fixture\n---\n');
  assert.deepEqual(definition("project-only").config.effective, { display: { compact: true, title: "Global" } });
  assert.deepEqual(definition("project-only").config.global, { display: { compact: true, title: "Global" } });
  assert.throws(() => writeAppSettings(project, [{ packageId: "project-only", scope: "global", enabled: false }]), /项目/);
  assert.ok(appSkillPaths(project).includes(join(path, "skills", "example")));
  writeAppSettings(project, [{ packageId: "project-only", scope: "project", enabled: false }]);
  assert.ok(!appSkillPaths(project).includes(join(path, "skills", "example")));
});

test("App import uses apps directories, validates app.json, and preserves plugin settings", async () => {
  const sourceOwner = join(root, "source"); mkdirSync(sourceOwner);
  const source = install(sourceOwner, "imported", { dataScopes: ["project"] });
  const preview = previewResourceImport({ kind: "app", scope: "project", sourcePath: source, projectDir: project });
  assert.equal(preview.targetPath, join(project, ".pi", "apps", "imported"));
  assert.equal(preview.manifestFormat, "app");
  const result = await applyResourceImport({ kind: "app", scope: "project", sourcePath: source, projectDir: project, overwrite: false });
  assert.equal(readAppManifest(result.preview.targetPath).id, "imported");
  assert.equal(definition("imported").installationScope, "project");
  assert.equal(settings(project).plugins.entries["same-name"].config.mode, "plugin");
  assert.throws(() => previewResourceImport({ kind: "app", scope: "global", sourcePath: source, projectDir: project }), /项目外访问权限/);
  writeProjectRuntimeSettings(project, { executionMode: "host-unrestricted" });
  const globalPreview = previewResourceImport({ kind: "app", scope: "global", sourcePath: source, projectDir: project });
  assert.equal(globalPreview.targetPath, join(agent, "apps", "imported"));
  const invalidSource = install(sourceOwner, "invalid-project-import", { dataScopes: ["global"] });
  assert.throws(() => previewResourceImport({ kind: "app", scope: "project", sourcePath: invalidSource, projectDir: project }), /data scope/);
});

test("App settings and custom panels have independent HTTP endpoints and invalidate their own connections", async () => {
  install(process.env.PINORY_HOME!, "panel", { configPanel: { entry: "ui/index.html", height: 420 } });
  const server = createServer((request, response) => { void handleAppApi({ request, response,
    url: new URL(request.url!, "http://localhost"), findProject: id => id === "p" ? { id, path: project } : undefined,
    readBody: async req => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return JSON.parse(Buffer.concat(chunks).toString() || "{}"); } }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = (path: string, body: unknown) => fetch(`${origin}/api/apps/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const current = openAppConnection(project, "p", "panel:main");
    install(process.env.PINORY_HOME!, "unrelated");
    const unrelated = openAppConnection(project, "p", "unrelated:main");
    const rpc = install(process.env.PINORY_HOME!, "rpc", { configPanel: { entry: "ui/index.html", rpcEntry: "rpc.mjs" } });
    writeFileSync(join(rpc, "rpc.mjs"), "let text=''; for await (const chunk of process.stdin) text+=chunk; const input=JSON.parse(text); process.stdout.write(JSON.stringify({scope:input.scope, config:input.config, appDir:input.appDir}));");
    writeAppSettings(project, [{ packageId: "rpc", scope: "project", config: { display: { compact: false, title: "Local RPC" } } }]);
    const panel = await fetch(origin + "/api/apps/config-panel?projectId=p&packageId=panel&scope=global");
    assert.equal(panel.status, 200); assert.match(await panel.text(), /__PINORY_CONFIG_CONTEXT__.*"kind":"app"/);
    const asset = await fetch(origin + "/api/apps/config-panel/p/panel/main.js");
    assert.equal(asset.status, 200); assert.equal(await asset.text(), "window.appReady=true;");
    assert.equal((await fetch(origin + "/api/apps/config-panel/p/panel/..%2fapp.json")).status, 400);
    assert.equal((await post("config-panel/rpc", { projectId: "p", packageId: "panel", method: "read", payload: {} })).status, 400);
    const globalRpc = await post("config-panel/rpc", { projectId: "p", packageId: "rpc", scope: "global", method: "read", payload: {} });
    assert.equal(globalRpc.status, 200, await globalRpc.clone().text()); assert.deepEqual((await globalRpc.json()).config, { display: { compact: false, title: "Default" } });
    const projectRpc = await post("config-panel/rpc", { projectId: "p", packageId: "rpc", scope: "project", method: "read", payload: {} });
    assert.equal(projectRpc.status, 200); assert.deepEqual(await projectRpc.json(), { scope: "project", config: { display: { compact: false, title: "Local RPC" } }, appDir: rpc });
    const saved = await post("settings", { projectId: "p", patches: [{ packageId: "panel", scope: "project", config: { display: { compact: true, title: "Saved" } } }] });
    assert.equal(saved.status, 200);
    assert.deepEqual(definition("panel").config.effective, { display: { compact: true, title: "Saved" } });
    assert.throws(() => getAppConnection(current.token)); assert.ok(getAppConnection(unrelated.token));
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test("a local App with only a preset still opens, but cannot be published without artwork", async () => {
  const { manageServicePackage } = await import("../platform/packages.ts");
  const { appIconPng } = await import("./launch-icon.ts");
  const id = "local-no-icon", path = install(project, id);
  const manifest = JSON.parse(readFileSync(join(path, "app.json"), "utf8"));
  delete manifest.apps[0].iconAsset;
  manifest.apps[0].icon = "folder";
  writeFileSync(join(path, "app.json"), JSON.stringify(manifest));
  const view = openAppConnection(project, "p", `${id}:main`);
  assert.ok(getAppConnection(view.token));
  const fallback = await appIconPng(path, view.definition, 128);
  assert.deepEqual(await appIconPng(path, { entry: "ui/index.html", iconAsset: "absent.svg" }, 128), fallback);
  await assert.rejects(manageServicePackage(project, {action:"preview",extensionId:id,scope:"project",kind:"app"}), /iconAsset/);
});

test("single-language and privately localized Apps import, open and preview without a Pinory catalog", async () => {
  const {manageServicePackage} = await import("../platform/packages.ts");
  for (const id of ["single-language", "private-i18n"]) {
    const source = install(join(root, "independent-author"), id, {dataScopes:["project"], description:"Internal capability description"});
    if (id === "private-i18n") {
      const dir = join(source, "locales", "en");
      mkdirSync(dir, {recursive:true});
      writeFileSync(join(dir, "translation.json"), '{"menu":{"title":"Home"}}');
    }
    const result = await applyResourceImport({kind:"app",scope:"project",projectDir:project,sourcePath:source,overwrite:false});
    const app = definition(id);
    assert.equal(app.label, id);
    assert.equal(app.packageDisplayLocales, undefined);
    if (id === "private-i18n") assert.equal(readFileSync(join(result.preview.targetPath, "locales/en/translation.json"), "utf8"), '{"menu":{"title":"Home"}}');
    const view = openAppConnection(project, "p", id+":main");
    assert.ok(getAppConnection(view.token));
    const preview = await manageServicePackage(project, {action:"preview",extensionId:id,scope:"project",kind:"app"}) as {source:{name:string;summary?:string}};
    assert.equal(preview.source.name, id);
    assert.equal(preview.source.summary, undefined);
  }
});

test("package display survives a rejected update; publication previews validate the source, not its derived index", async () => {
  const {manageServicePackage} = await import("../platform/packages.ts");
  const owner=join(root,"display-author"), id="catalog-check", source=install(owner,id,{dataScopes:["project"]});
  const dir=join(source,"pinory-locales"); mkdirSync(dir);
  const catalog=(language:string, display:object)=>JSON.stringify({language,sourceVersion:"1",display,messages:{}});
  writeFileSync(join(dir,"en.json"),catalog("en",{description:"Test library"}));
  writeFileSync(join(dir,"zh-CN.json"),JSON.stringify({display:{name:"测试库"}}));
  writeFileSync(join(source,".pinory-display.json"),"forged");
  const options={kind:"app",scope:"project",projectDir:project,sourcePath:source} as const;
  const result=await applyResourceImport({...options,overwrite:false});
  const target=result.preview.targetPath;
  assert.equal(definition(id).packageDisplayLocales?.["zh-CN"]?.name,"测试库");
  const preview={action:"preview",sourceId:"fixture",extensionId:id,scope:"project",kind:"app"} as const;
  const info=await manageServicePackage(project,preview) as {source:{name:string;summary:string};files:{name:string}[]};
  assert.equal(info.source.name,id); assert.equal(info.source.summary,"Test library");
  assert.ok(info.files.some(f=>f.name==="pinory-locales/zh-CN.json"));
  assert.ok(!info.files.some(f=>f.name===".pinory-display.json"));
  writeFileSync(join(dir,"zh-CN.json"),catalog("zh-CN",{settings:{bogus:{advanced:true}}}));
  await assert.rejects(applyResourceImport({...options,overwrite:true}),/zh-CN\.json/);
  assert.equal(definition(id).packageDisplayLocales?.["zh-CN"]?.name,"测试库");
  const manifest=JSON.parse(readFileSync(join(target,"app.json"),"utf8")); delete manifest.name;
  writeFileSync(join(target,"app.json"),JSON.stringify(manifest));
  await assert.rejects(manageServicePackage(project,preview),/English/);
});
