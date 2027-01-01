// Production AppHost and backend router, with real SDK Apps declaring different capabilities.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { isolatedEnvironment, verificationBrowserExecutable, verificationTemp as tmpdir } from "./context.mjs";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { build as buildUi } from "esbuild";
import { build as buildHost } from "vite";
import { hostUiPlugins } from "../../scripts/host-ui-plugins.mjs";
import { serveAppHostAsset } from "./app-host-assets.mjs";
import { chromium } from "playwright";
import { buildAppUis } from "../../scripts/build-apps.mjs";
import { interfaceLocaleEndpoint } from "../../app/shared/interface-locales.ts";
import { appBinaryFileEndpoint } from "../../resources/extension-runtime/app-binary-file-contract.ts";
import { provisionProjects } from "../fixtures/control-plane.ts";

const workspace = resolve(import.meta.dirname, "../..");
const root = mkdtempSync(join(tmpdir(), "pinory-app-capabilities-"));
const project = join(root, "project");
const hostUnrestricted = process.argv.includes("--host-unrestricted");
const wasiWorker = process.argv.includes("--wasi-worker");
const runtimeOnly = wasiWorker || process.argv.includes("--runtime-contract-only");
Object.assign(process.env, isolatedEnvironment(root));
const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
const { appHomeDir } = await import("../../app/core/paths.ts");
assert.equal(appHomeDir, process.env.PINORY_HOME, "verification must not open the live project registry");
mkdirSync(project);
writeFileSync(join(project, "share.txt"), "share me");
if (hostUnrestricted || wasiWorker) writeProjectRuntimeSettings(project, {
  approvalMode: wasiWorker ? "trusted" : "smart", executionMode: hostUnrestricted ? "host-unrestricted" : "project-isolated",
});
const { handleAppApi } = await import("../../app/server/app-api.ts");
const { upgradeAppEvents } = await import("../../app/server/app-event-bridge.ts");
const { readJsonBody } = await import("../../app/server/http.ts");
const { discoverApps } = await import("../../app/core/apps/registry.ts");
const { installExtensionHostApi } = await import("../../app/core/extension-host-api.ts");
const { listAppViews, callAppUi, invalidateAppConnections } = await import("../../app/core/apps/service.ts");
const { disposeExtensionModules } = await import("../../app/core/extension-module-host.ts");
const { interfaceLocaleStore } = await import("../../app/core/interface-locales.ts");
const { closeControlPlane, controlPlane } = await import("../../app/core/control-plane/index.ts");
const { closeAgentStates } = await import("../../app/core/agent-state.ts");
const { withRequestIdentity } = await import("../../app/core/request-identity.ts");
let ownerAuth, handleAppBinaryFile;
if (wasiWorker) {
  provisionProjects(appHomeDir, [{ id: "test", name: "WASI verification", path: project, summary: "",
    executionMode: hostUnrestricted ? "host-unrestricted" : "project-isolated" }]);
  const { OwnerAuthentication } = await import("../../app/server/owner-auth.ts");
  ownerAuth = new OwnerAuthentication(controlPlane().identity, join(appHomeDir, ".pi", "pinory", "owner-setup-code"), () => {});
  ({ handleAppBinaryFile } = await import("../../app/server/app-binary-file-api.ts"));
}
function asOwner(request, action) {
  const session = ownerAuth?.authenticate(request);
  return withRequestIdentity(session && { ...session, ownerSessionId: session.sessionId }, action);
}
installExtensionHostApi();
const errors = [];
let origin, browser, page;
let projectRuntimeAttempted = false;
let wasmRequests = 0;
let releaseWasmFailure;
const holdWasmFailure = new Promise(resolve => { releaseWasmFailure = resolve; });
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, origin);
    if (handleAppBinaryFile && url.pathname === appBinaryFileEndpoint) return await handleAppBinaryFile(request, response);
    if (ownerAuth && await ownerAuth.handle(request, response, url.pathname)) return;
    response.setHeader("Access-Control-Allow-Origin", "*");
    if (wasiWorker && /\/api\/apps\/assets\/[^/]+\/uppercase\.wasm$/.test(url.pathname) && ++wasmRequests === 1) {
      await holdWasmFailure;
      response.writeHead(503, { "Cache-Control": "no-store" }).end();
      return;
    }
    if (url.pathname === interfaceLocaleEndpoint) {
      const catalogs = await interfaceLocaleStore.read(url.searchParams.getAll("language"));
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(catalogs));
      return;
    }
    if (await asOwner(request, () => handleAppApi({ request, response, url, findProject: id => id === "test" ? { id, path: project } : undefined,
      readBody: readJsonBody }))) return;
    if (url.pathname === "/") { response.writeHead(200, { "content-type": "text/html" }).end('<link rel="stylesheet" href="/host.css"><div id="root"></div><script type="module" src="/host.js"></script>'); return; }
    serveAppHostAsset(response, join(root, "host"), url.pathname);
  } catch (error) { response.writeHead(500).end(String(error)); }
});
server.on("upgrade", (request, socket, head) => { if (!asOwner(request, () => upgradeAppEvents(request, socket, head))) socket.destroy(); });
try {
  if (!runtimeOnly) await buildAppUis();
  await buildHost({ configFile: false, plugins: hostUiPlugins(), build: { outDir: join(root, "host"), emptyOutDir: true,
    rollupOptions: { input: join(workspace, "tests/fixtures/app-host-react.tsx"), output: { entryFileNames: "host.js", assetFileNames: "host.[ext]" } } }, logLevel: "warn" });
  const ui = await buildUi({ entryPoints: [join(workspace, "tests/fixtures/app-capabilities.ts")], bundle: true, format: "esm", platform: "browser", target: "es2022", write: false, logLevel: "silent" });
  for (const mode of ["no-tools", "tools", "broken", "required-storage", "theme", "legacy"]) {
    const id = "capability-" + mode, directory = join(project, ".pi/apps", id);
    mkdirSync(join(directory, "ui"), { recursive: true });
    writeFileSync(join(directory, "app.json"), JSON.stringify({ id, name: id,
      mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", entry: "runtime.mjs", handler: "handleMcp" } } },
      apps: [{ id: "main", label: id, entry: "ui/index.html", instanceScope: "project", server: "main", resourceUri: `ui://${id}/main.html`,
        ...(mode === "theme" ? { hostCapabilities: { optional: ["theme"] } } : {}),
        acceptsFiles: true,
        ...(mode === "no-tools" ? {} : { runtime: mode === "legacy"
          ? { contractVersion: "1.0", preferred: ["web"], minimum: "web", requiredCapabilities: ["viewport", "pauseResume"] }
          : mode === "required-storage"
          ? { contractVersion: "1.1", preferred: ["web"], minimum: "web", requiredCapabilities: ["persistentBrowserStorage"], optionalCapabilities: [] }
          : { contractVersion: "1.1", preferred: ["web"], minimum: "web", requiredCapabilities: ["viewport", "pauseResume"], optionalCapabilities: mode === "tools" ? ["wasm", "dedicatedWorker", "persistentBrowserStorage", "crossOriginIsolated"] : [] } }) }] }));
    writeFileSync(join(directory, "ui/index.html"), `<html><head><script>document.documentElement.dataset.appResourceExecuted='true'</script><script type="module" src="./client.js"></script></head><body data-mode="${mode}"></body></html>`);
    writeFileSync(join(directory, "ui/client.js"), ui.outputFiles[0].contents);
    const runtimeSource = `import {readFileSync} from 'node:fs'; import {join} from 'node:path';
import {McpServer,createMcpHandler} from '@modelcontextprotocol/server';
export function handleMcp(request,context) {
 const handler=createMcpHandler(()=>{
  const server=new McpServer({name:${JSON.stringify(id)},version:'1.0.0'},{supportedProtocolVersions:['2026-07-28']});
  server.registerResource('view',${JSON.stringify(`ui://${id}/main.html`)},{mimeType:'text/html;profile=mcp-app'},uri=>({contents:[{uri:uri.href,mimeType:'text/html;profile=mcp-app',text:readFileSync(join(context.packageDir,'ui/index.html'),'utf8')}]}));
  server.registerResource('data','fixture://data',{mimeType:'text/plain'},uri=>({contents:[{uri:uri.href,mimeType:'text/plain',text:'No subscription capability'}]}));
  server.registerTool('status',{inputSchema:{}},()=>({content:[],structuredContent:{status:'ok'}}));
  return server;
 },{legacy:'reject',keepAliveMs:0});return handler.fetch(request);
}`;
    // A real isolated package cannot follow the developer's host node_modules
    // junction. Ship the fixture's pure JS dependencies as part of its module.
    await buildUi({ stdin: { contents: runtimeSource, resolveDir: workspace }, outfile: join(directory, "runtime.mjs"),
      bundle: true, platform: "node", format: "esm", target: "node22", logLevel: "silent" });
  }
  await new Promise(done => server.listen(0, "127.0.0.1", done)); origin = `http://127.0.0.1:${server.address().port}`;
  const executablePath = verificationBrowserExecutable();
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  // This fixture stacks up to three App surfaces; each must fit the host viewport.
  page = await browser.newPage({ viewport: { width: 1280, height: 2800 } }); page.on("pageerror", error => errors.push(error.message));
  if (ownerAuth) {
    const login = await page.request.post(origin + "/api/auth/setup", {
      data: { username: "verification-owner", password: "temporary verification password" },
    });
    assert.ok(login.ok(), await login.text());
  }
  await page.addInitScript(() => {
    window.appEventStreams = {};
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      send(data) {
        if (this.url.endsWith("/api/apps/events/ws")) {
          const { token } = JSON.parse(data);
          (window.appEventStreams[token] ??= []).push(this);
        }
        return super.send(data);
      }
    };
  });
  const attempts = token => page.evaluate(token => window.appEventStreams[token]?.length ?? 0, token);
  await page.goto(origin); await page.waitForFunction(() => window.fixture);
  const open = mode => {
    projectRuntimeAttempted = true;
    return page.evaluate(([project, mode]) => window.fixture.open("test", `capability-${mode}:main`, project), [project, mode]);
  };
  const frame = mode => page.frameLocator(`iframe[title="capability-${mode}"]`);
  async function waitFor(condition) {
    const deadline = Date.now() + 10000;
    while (!await condition()) { assert.ok(Date.now() < deadline, "Timed out waiting for App state"); await new Promise(done => setTimeout(done, 30)); }
  }

  let plain = await open("no-tools");
  // A new temporary project can spend more than Playwright's default timeout
  // preparing its first isolated worker. Later waits keep the normal limit.
  await frame("no-tools").getByText("Backend read: ok").waitFor({ timeout: 120000 });
  assert.deepEqual(await frame("no-tools").locator("body").evaluate(() => window.capabilityApp.hostContext().availableDisplayModes), ["inline"]);
  assert.equal(await frame("no-tools").locator("body").evaluate(() => window.capabilityApp.hostContext().displayMode), "inline");
  assert.equal(await frame("no-tools").locator("body").evaluate(() => window.capabilityApp.hostContext().pinory.runtime), undefined, "legacy declarations keep the old runtime context");
  assert.equal(await frame("no-tools").locator("body").evaluate(() => window.capabilityApp.hostContext().styles), undefined, "Apps that do not declare theme receive no host color variables");
  assert.equal(await frame("no-tools").locator("body").evaluate(() => window.capabilityApp.rawThemeStyleSummary()), undefined, "the MCP HostContext has no styles when the App does not declare theme");
  await waitFor(() => listAppViews(project).some(view => view.instanceId === plain.instanceId));
  await page.waitForTimeout(1200);
  assert.equal(await page.locator(".app-host-error").count(), 0);
  assert.deepEqual(listAppViews(project).find(view => view.instanceId === plain.instanceId).tools, []);
  assert.equal(await attempts(plain.token), 1);
  await page.evaluate(id => window.fixture.hide(id, true), plain.instanceId);
  console.log("PASS UI without tools connects and calls backend tools; resources do not require subscriptions");

  const themed = await open("theme");
  await frame("theme").getByText("Backend read: ok").waitFor();
  const themeFrame = frame("theme").locator("body");
  const themeTokenKeys = [
    "--color-background-danger", "--color-background-ghost", "--color-background-info", "--color-background-primary", "--color-background-secondary", "--color-background-tertiary",
    "--color-border-danger", "--color-border-info", "--color-border-primary", "--color-ring-danger", "--color-ring-info", "--color-text-danger", "--color-text-info", "--color-text-primary", "--color-text-secondary",
  ];
  const definedThemeKeys = variables => Object.entries(variables ?? {}).filter(([, value]) => typeof value === "string").map(([key]) => key).sort();
  const lightTheme = await themeFrame.evaluate(() => window.capabilityApp.hostContext());
  assert.deepEqual(definedThemeKeys(lightTheme.styles.variables), themeTokenKeys);
  assert.equal(lightTheme.theme, "light");
  assert.deepEqual(await themeFrame.evaluate(() => window.capabilityApp.rawThemeStyleSummary().definedKeys), themeTokenKeys, "the parsed MCP style record may contain undefined standard keys, but only the agreed subset has values");
  assert.equal(await themeFrame.evaluate(() => document.documentElement.dataset.theme), "light", "the SDK applies an opted-in theme without an extra createAppClient flag");
  assert.equal(await themeFrame.evaluate(() => document.documentElement.style.getPropertyValue("--color-background-primary")), lightTheme.styles.variables["--color-background-primary"]);
  const initialFrameTimeOrigin = await themeFrame.evaluate(() => performance.timeOrigin);
  await page.evaluate(() => window.fixture.setTheme(false, "#b84c3a"));
  await waitFor(async () => (await themeFrame.evaluate(() => window.capabilityApp.hostContext().styles.variables["--color-text-info"])) === "#b84c3a");
  const alternateLightTheme = await themeFrame.evaluate(() => window.capabilityApp.hostContext());
  assert.equal(alternateLightTheme.theme, "light", "selecting another skin keeps the existing light/dark mode");
  assert.equal(await themeFrame.evaluate(() => performance.timeOrigin), initialFrameTimeOrigin, "changing a skin does not reload the App iframe");
  assert.equal(await themeFrame.evaluate(() => document.documentElement.style.getPropertyValue("--color-text-info")), "#b84c3a", "the App receives the selected palette through the existing theme contract");
  const initialThemeChangeCount = await themeFrame.evaluate(() => window.capabilityApp.hostContextChanges().length);
  await page.evaluate(() => window.fixture.setTheme(true));
  await waitFor(async () => await themeFrame.evaluate(() => window.capabilityApp.hostContext().theme) === "dark");
  const darkTheme = await themeFrame.evaluate(() => window.capabilityApp.hostContext());
  assert.deepEqual(definedThemeKeys(darkTheme.styles.variables), themeTokenKeys);
  assert.notDeepEqual(darkTheme.styles.variables, alternateLightTheme.styles.variables, "a declared theme receives updated variables when mode changes");
  await waitFor(async () => await themeFrame.evaluate(() => window.capabilityApp.hostContextChanges().length) > initialThemeChangeCount);
  const themeUpdate = await themeFrame.evaluate(() => window.capabilityApp.hostContextChanges().at(-1));
  assert.ok(themeUpdate.styles, "the host context change carries the changed theme tokens");
  assert.equal(await themeFrame.evaluate(() => document.documentElement.style.getPropertyValue("--color-background-primary")), darkTheme.styles.variables["--color-background-primary"]);
  const changesBeforeActive = await themeFrame.evaluate(() => window.capabilityApp.hostContextChanges().length);
  await page.evaluate(id => window.fixture.setActive(id, false), themed.instanceId);
  await waitFor(async () => await themeFrame.evaluate(() => window.capabilityApp.hostContextChanges().length) > changesBeforeActive);
  const activeUpdate = await themeFrame.evaluate(() => window.capabilityApp.hostContextChanges().at(-1));
  assert.equal(activeUpdate.styles, undefined, "active state changes do not resend the unchanged theme palette");
  await page.evaluate(id => window.fixture.close(id), themed.instanceId);
  console.log("PASS theme is opt-in, limited to the documented semantic token set, updates on palette changes, and is omitted from unrelated context changes");

  const legacy = await open("legacy");
  const legacyBody = frame("legacy").locator("body");
  await frame("legacy").getByText("Backend read: ok").waitFor();
  const legacyEvent = type => legacyBody.evaluate((_, t) => window.capabilityApp.lifecycle().some(event => event.type === t), type);
  await waitFor(() => legacyEvent("ready"));
  const legacyRuntime = await legacyBody.evaluate(() => window.capabilityApp.hostContext().pinory.runtime);
  assert.equal(legacyRuntime.contractVersion, "1.0");
  assert.equal(Object.hasOwn(legacyRuntime, "snapshot"), false);
  await page.evaluate(id => window.fixture.setActive(id, false), legacy.instanceId);
  await waitFor(() => legacyEvent("pause"));
  await page.evaluate(id => window.fixture.setActive(id, true), legacy.instanceId);
  await waitFor(() => legacyEvent("resume"));
  await page.evaluate(id => window.fixture.close(id), legacy.instanceId);
  console.log("PASS A 1.0 App receives the legacy context, pauses, resumes and closes");

  const denied = await open("required-storage");
  const deniedHost = page.locator(".app-host").filter({ has: page.locator('iframe[title="capability-required-storage"]') });
  await deniedHost.locator(".app-host-error").waitFor();
  assert.equal(await frame("required-storage").locator("html").getAttribute("data-app-resource-executed"), null, "required runtime failure must happen before App entry scripts execute");
  await page.evaluate(id => window.fixture.close(id), denied.instanceId);
  console.log("PASS A required Web capability blocks the App before package scripts execute");

  const registration = Promise.withResolvers(), releaseRegistration = Promise.withResolvers();
  const holdRegistration = async route => {
    if (!route.request().postDataJSON()?.tools?.some(tool => tool.name === "read_view")) return route.continue();
    registration.resolve();
    await releaseRegistration.promise;
    await route.continue();
  };
  await page.route("**/api/apps/ui", holdRegistration);
  const waitingForTools = page.locator(".app-host").filter({ has: page.locator('iframe[title="capability-tools"]') });
  let tools;
  try {
    tools = await open("tools");
    await frame("tools").getByText("Backend read: ok").waitFor();
    await Promise.race([registration.promise, page.waitForTimeout(5000).then(() => assert.fail("App tool registration did not start"))]);
    await waitingForTools.locator(".app-host-status").waitFor({ state: "hidden" });
    assert.equal(await attempts(tools.token), 1);
  } finally {
    releaseRegistration.resolve();
    await page.unroute("**/api/apps/ui", holdRegistration);
  }
  await waitFor(() => listAppViews(project).some(view => view.instanceId === tools.instanceId && view.tools.some(tool => tool.name === "read_view")));
  console.log("PASS App UI reaches ready while Agent tool registration is still pending");
  await waitFor(async () => await frame("tools").locator("body").evaluate(() => window.capabilityApp.lifecycle().some(event => event.type === "ready")));
  assert.equal(await frame("tools").locator("body").evaluate(() => window.capabilityApp.hostContext().pinory.runtime.adapter), "web");
  const runtimeSnapshot = await frame("tools").locator("body").evaluate(() => window.capabilityApp.runtimeCapabilities());
  assert.equal(runtimeSnapshot.contractVersion, "1.1");
  assert.deepEqual(Object.keys(runtimeSnapshot.capabilities).sort(), ["crossOriginIsolated", "dedicatedWorker", "pauseResume", "persistentBrowserStorage", "viewport", "wasm"]);
  assert.equal(runtimeSnapshot.capabilities.viewport.available, true);
  assert.equal(runtimeSnapshot.capabilities.wasm.available, true);
  assert.equal(runtimeSnapshot.capabilities.dedicatedWorker.limits.blobClassic, true);
  assert.equal(typeof runtimeSnapshot.capabilities.dedicatedWorker.limits.blobModule, "boolean");
  assert.equal(runtimeSnapshot.capabilities.dedicatedWorker.limits.wasmBlobClassic, true);
  assert.equal(typeof runtimeSnapshot.capabilities.dedicatedWorker.limits.wasmBlobModule, "boolean");
  assert.equal(runtimeSnapshot.capabilities.crossOriginIsolated.available, false);
  assert.equal(runtimeSnapshot.capabilities.persistentBrowserStorage.available, false);
  assert.equal(runtimeSnapshot.capabilities.persistentBrowserStorage.reasonCode, "OPAQUE_ORIGIN_STORAGE");
  assert.deepEqual(await frame("tools").locator("body").evaluate(() => window.capabilityApp.hostContext().pinory.runtime.snapshot), runtimeSnapshot);
  console.log("PASS Runtime capability SDK returns the same sandbox-probed snapshot as initial HostContext");
  if (wasiWorker) {
    const { verifyWasiWorker } = await import("./app-wasi-worker.mjs");
    await verifyWasiWorker({ page, project, releaseWasmFailure, wasmRequests: () => wasmRequests });
  }
  if (runtimeOnly) {
    await page.evaluate(id => window.fixture.close(id), tools.instanceId);
    await page.evaluate(id => window.fixture.close(id), plain.instanceId);
    assert.deepEqual(errors, []);
    console.log("PASS Runtime contract browser checks completed independently");
  } else {
  assert.deepEqual(await frame("tools").locator("body").evaluate(() => window.capabilityApp.fileShareApi()),
    { shareFile: "function", openFileInApp: "undefined", getFileHandoffTargets: "undefined" },
    "Apps use the system share sheet instead of choosing a recipient without user confirmation");
  // The actual system sheet and production workspace open the receiver, without SSE.
  await page.evaluate(id => window.fixture.close(id), plain.instanceId);
  async function shareAndPick(method = "shareFixtureFile", target = "capability-no-tools") {
    const pending = frame("tools").locator("body").evaluate((_, method) => window.capabilityApp[method](), method).then(value => ({ value }), error => ({ error: error.message }));
    await Promise.race([page.getByRole("dialog", { name: "发送副本" }).waitFor(), pending.then(result => {
      if (result.error) throw new Error(result.error);
    })]);
    await page.getByRole("button", { name: target, exact: true }).click();
    return pending;
  }
  const shared = await shareAndPick();
  assert.equal(shared.value.cancelled, false);
  await frame("no-tools").getByText("Backend read: ok").waitFor();
  plain = await page.evaluate(() => window.fixture.state.views.find(view => view.connection.definition.key === "capability-no-tools:main").connection);
  assert.deepEqual(await frame("no-tools").locator("body").evaluate(() => window.capabilityApp.received()), [{ name: "share.txt", type: "text/plain", size: 8, text: "share me" }]);
  const prompt = await page.evaluate(id => window.fixture.state.views.find(view => view.connection.instanceId === id).sharePrompt, tools.instanceId);
  assert.equal(JSON.stringify(prompt).includes(project), false);
  assert.equal((await shareAndPick("shareBrowserFile")).value.cancelled, false);
  assert.deepEqual((await frame("no-tools").locator("body").evaluate(() => window.capabilityApp.received())).at(-1), { name: "picked.txt", type: "text/plain", size: 21, text: "browser file contents" });
  // A second share reaches the same instance, rather than relying on App initialization.
  assert.equal(await page.evaluate(id => window.fixture.state.views.filter(view => view.connection.instanceId === id).length, plain.instanceId), 1);
  console.log("PASS Real share sheet opens a new App and delivers subsequent files to the same App");
  const cancelled = frame("tools").locator("body").evaluate(() => window.capabilityApp.shareFixtureFile());
  await page.getByRole("dialog", { name: "发送副本" }).getByRole("button", { name: "取消" }).click();
  assert.deepEqual(await cancelled, { cancelled: true });
  await frame("no-tools").locator("body").evaluate(() => window.capabilityApp.rejectFile(true));
  const refused = await shareAndPick();
  assert.match(refused.error, /文件导入被拒绝/);
  await frame("no-tools").locator("body").evaluate(() => window.capabilityApp.rejectFile(false));
  assert.equal((await shareAndPick()).value.cancelled, false, "failed imports do not poison subsequent delivery");
  const timedOut = frame("tools").locator("body").evaluate(() => window.capabilityApp.shareBrowserFile(5000)).catch(error => error.message);
  await page.getByRole("dialog", { name: "发送副本" }).waitFor();
  assert.match(await timedOut, /超时/);
  await page.getByRole("dialog", { name: "发送副本" }).waitFor({ state: "hidden" });
  const unsupported = await shareAndPick("shareBrowserFile", "capability-broken");
  assert.match(unsupported.error, /不支持接收文件/);
  const unsupportedTarget = await page.evaluate(() => window.fixture.state.views.find(view => view.connection.definition.key === "capability-broken:main").connection);
  await page.evaluate(id => window.fixture.close(id), unsupportedTarget.instanceId);
  console.log("PASS Unsupported receivers report failure instead of false success");

  // Use the actual built-in Files App in both directions, including first mount.
  const firstFilesShare = await shareAndPick("shareBrowserFile", "文件");
  assert.equal(firstFilesShare.value?.cancelled, false, firstFilesShare.error);
  const filesFrame = page.frameLocator('iframe[title="文件"]');
  await filesFrame.locator(".native-file-app").waitFor();
  assert.equal(readFileSync(join(project, "Attachments/picked.txt"), "utf8"), "browser file contents");
  await filesFrame.locator(".file-preview-panel pre").getByText("browser file contents", { exact: true }).waitFor();
  assert.equal((await shareAndPick("shareBrowserFile", "文件")).value.cancelled, false);
  assert.equal(readFileSync(join(project, "Attachments/picked-1.txt"), "utf8"), "browser file contents");
  await filesFrame.locator(".preview-title strong").getByText("picked-1.txt", { exact: true }).waitFor();
  const receivedBefore = await frame("no-tools").locator("body").evaluate(() => window.capabilityApp.received().length);
  await filesFrame.locator("details.preview-more > summary").click();
  await filesFrame.getByRole("button", { name: "发送副本", exact: true }).click();
  await page.getByRole("dialog", { name: "发送副本" }).getByRole("button", { name: "capability-no-tools", exact: true }).click();
  await waitFor(async () => (await frame("no-tools").locator("body").evaluate(() => window.capabilityApp.received().length)) === receivedBefore + 1);
  assert.deepEqual((await frame("no-tools").locator("body").evaluate(() => window.capabilityApp.received())).at(-1), { name: "picked-1.txt", type: "text/plain", size: 21, text: "browser file contents" });
  await filesFrame.getByRole("button", { name: "编辑文本", exact: true }).click();
  await filesFrame.locator("textarea.preview-editor").fill("Unsaved receiver draft");
  const blockedImport = await shareAndPick("shareBrowserFile", "文件");
  assert.match(blockedImport.error, /未完成的编辑/);
  assert.equal(await filesFrame.locator("textarea.preview-editor").inputValue(), "Unsaved receiver draft");
  assert.deepEqual(readdirSync(join(project, "Attachments")).sort(), ["picked-1.txt", "picked.txt"]);
  await filesFrame.getByRole("button", { name: "取消编辑", exact: true }).click();
  const filesConnection = await page.evaluate(() => window.fixture.state.views.find(view => view.connection.definition.key === "pinory-files:files").connection);
  await page.evaluate(id => window.fixture.close(id), filesConnection.instanceId);
  console.log("PASS Production Files receives, saves and re-shares exact bytes; duplicates and dirty drafts are protected");

  // Success waits for the receiver. Closing that receiver must fail the sender.
  await frame("no-tools").locator("body").evaluate(() => window.capabilityApp.holdFile(true));
  let sourceSettled = false;
  const interrupted = frame("tools").locator("body").evaluate(() => window.capabilityApp.shareBrowserFile()).then(
    value => { sourceSettled = true; return { value }; }, error => { sourceSettled = true; return { error: error.message }; });
  await page.getByRole("dialog", { name: "发送副本" }).getByRole("button", { name: "capability-no-tools", exact: true }).click();
  await waitFor(() => frame("no-tools").locator("body").evaluate(() => window.capabilityApp.importingFile()));
  assert.equal(sourceSettled, false, "the sender cannot report success before onFile completes");
  await page.evaluate(id => window.fixture.close(id), plain.instanceId);
  assert.match((await interrupted).error, /已关闭|未交付/);
  plain = await open("no-tools");
  await frame("no-tools").getByText("Backend read: ok").waitFor();
  assert.equal((await shareAndPick()).value.cancelled, false);
  console.log("PASS Receiver close fails pending delivery, and reopening allows a clean retry");

  // Exercise the production JSON parser with the maximum supported payload.
  const largeContent = Buffer.alloc(15 * 1024 * 1024, 42).toString("base64");
  const postHandoff = async (token, body) => {
    const response = await fetch(origin + "/api/apps/file-handoff", { method: "POST", headers: { "Content-Type": "application/json", "x-pinory-app-connection": token }, body: JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.ok, true, JSON.stringify(result));
    return result;
  };
  const largeHandoff = await postHandoff(tools.token, { action: "open", targetKey: "capability-no-tools:main", origin: "outside", name: "large.bin", contentBase64: largeContent });
  const largeReceived = await postHandoff(plain.token, { action: "receive", handoffId: largeHandoff.handoffId });
  assert.equal(largeReceived.file.contentBase64, largeContent);
  await postHandoff(tools.token, { action: "release", handoffId: largeHandoff.handoffId });
  console.log("PASS 15 MB payload traverses the real HTTP route and JSON body parser without truncation");
  // Browser Files can be forwarded through the share sheet without reading project files.
  const forwarded = frame("no-tools").locator("body").evaluate(() => window.capabilityApp.shareBrowserFile());
  await page.getByRole("dialog", { name: "发送副本" }).getByRole("button", { name: "capability-tools", exact: true }).click();
  assert.equal((await forwarded).cancelled, false);
  assert.equal((await frame("tools").locator("body").evaluate(() => window.capabilityApp.received())).at(-1).text, "browser file contents");
  const abandoned = frame("no-tools").locator("body").evaluate(() => window.capabilityApp.shareBrowserFile()).catch(() => {});
  await page.getByRole("dialog", { name: "发送副本" }).waitFor();
  await page.evaluate(id => window.fixture.close(id), plain.instanceId);
  await abandoned;
  await page.getByRole("dialog", { name: "发送副本" }).waitFor({ state: "hidden" });
  plain = await open("no-tools");
  await frame("no-tools").getByText("Backend read: ok").waitFor();
  console.log("PASS Data-only Apps can forward browser files; closing the sender removes its share sheet");
  await page.evaluate(id => window.fixture.hide(id, true), plain.instanceId);
  console.log("PASS Cancellation, timeout cleanup and rejected imports have explicit results");
  await waitFor(() => listAppViews(project).some(view => view.instanceId === tools.instanceId && view.tools.some(tool => tool.name === "read_view")));
  assert.equal((await callAppUi(project, tools.instanceId, "read_view", {})).structuredContent.called, "read_view");
  await page.evaluate(id => window.fixture.setViewport(id, 390, 844), tools.instanceId);
  await waitFor(async () => await frame("tools").locator("body").evaluate(() => window.capabilityApp.lifecycle().some(event => event.type === "orientationchange" && event.orientation === "portrait")));
  await page.evaluate(id => window.fixture.setOverlay(id, true), tools.instanceId);
  await page.waitForTimeout(80);
  assert.equal(await frame("tools").locator("body").evaluate(() => window.capabilityApp.hostContext().pinory.obscured), false, "a desktop side panel is not reported as covering the App");
  assert.equal(await frame("tools").locator("body").evaluate(() => window.capabilityApp.lifecycle().some(event => event.type === "pause")), false, "desktop side panels do not pause the App");
  await page.evaluate(id => window.fixture.setOverlay(id, false), tools.instanceId);
  const desktopDisplayMode = await frame("tools").locator("body").evaluate(async () => window.capabilityApp.requestDisplayMode("fullscreen"));
  assert.equal(desktopDisplayMode.mode, "inline", "desktop never enters Pinory immersive presentation");
  await page.evaluate(id => window.fixture.setPresentation(id, { platform: "mobile", presentation: { mobile: "mobile-immersive", browserFullscreen: "optional" } }), tools.instanceId);
  await waitFor(async () => await frame("tools").locator("body").evaluate(() => window.capabilityApp.hostContext().platform) === "mobile");
  assert.deepEqual(await frame("tools").locator("body").evaluate(() => window.capabilityApp.hostContext().availableDisplayModes), ["inline", "fullscreen"]);
  await page.evaluate(id => window.fixture.setOverlay(id, true), tools.instanceId);
  await waitFor(async () => await frame("tools").locator("body").evaluate(() => window.capabilityApp.lifecycle().some(event => event.type === "pause" && event.reason === "covered")));
  await page.evaluate(id => window.fixture.setOverlay(id, false), tools.instanceId);
  await waitFor(async () => await frame("tools").locator("body").evaluate(() => window.capabilityApp.lifecycle().some(event => event.type === "resume")));
  const enteredImmersive = await frame("tools").locator("body").evaluate(async () => window.capabilityApp.requestDisplayMode("fullscreen"));
  assert.equal(enteredImmersive.mode, "fullscreen");
  await page.locator(".mobile-app-host-controls").waitFor();
  assert.equal(await page.locator(".mobile-app-host-capsule button").count(), 2, "the immersive capsule has more and close controls");
  const layoutSnapshot = () => page.locator('iframe[title="capability-tools"]').evaluate(iframe => {
    const host = iframe.closest(".app-host").getBoundingClientRect(), frame = iframe.getBoundingClientRect();
    return { x: frame.x - host.x, y: frame.y - host.y, width: frame.width, height: frame.height, hostWidth: host.width, hostHeight: host.height };
  });
  const full = await layoutSnapshot();
  assert.deepEqual(full, { x: 0, y: 0, width: full.hostWidth, height: full.hostHeight, hostWidth: full.hostWidth, hostHeight: full.hostHeight }, "omitting layout fills the host with floating controls using production CSS");
  await page.evaluate(id => window.fixture.setPresentation(id, { presentation: { mobile: "mobile-immersive", layout: "safe", browserFullscreen: "optional" } }), tools.instanceId);
  await waitFor(async () => (await layoutSnapshot()).y > 0);
  await waitFor(async () => await frame("tools").locator("body").evaluate(() => {
    const v = window.capabilityApp.hostContext().pinory.viewport;
    return v.mode === "safe" && v.capsule === null && Math.abs(v.height - innerHeight) < 1 && v.safeArea.top === 0;
  }));
  const safe = await layoutSnapshot();
  assert.equal(safe.y + safe.height, safe.hostHeight, "safe layout only reserves measured top occlusion");
  await page.evaluate(id => window.fixture.setPresentation(id, { presentation: { mobile: "mobile-immersive", browserFullscreen: "optional" } }), tools.instanceId);
  await waitFor(async () => (await layoutSnapshot()).y === 0);
  assert.deepEqual(await layoutSnapshot(), full, "returning to default restores the full frame without accumulated padding");
  await waitFor(async () => await frame("tools").locator("body").evaluate(() => {
    const v = window.capabilityApp.hostContext().pinory.viewport;
    return v.mode === "immersive" && v.capsule !== null && Math.abs(v.height - innerHeight) < 1;
  }));
  console.log("PASS Generic default/safe layouts fill or inset the actual iframe; floating capsule and local coordinates stay consistent");
  await page.getByRole("button", { name: "更多选项" }).click();
  await page.getByRole("menuitem", { name: "浏览器全屏" }).click();
  await waitFor(async () => await page.evaluate(() => Boolean(document.fullscreenElement)));
  await waitFor(async () => await frame("tools").locator("body").evaluate(() => window.capabilityApp.lifecycle().some(event => event.type === "fullscreenchange" && event.active)));
  assert.equal(await page.evaluate(() => document.fullscreenElement?.classList.contains("mobile-app-immersive")), true, "the browser fullscreen target retains host controls");
  await page.getByRole("button", { name: "更多选项" }).click();
  await page.getByRole("menuitem", { name: "退出浏览器全屏" }).click();
  await waitFor(async () => await page.evaluate(() => !document.fullscreenElement));
  await waitFor(async () => await frame("tools").locator("body").evaluate(() => window.capabilityApp.lifecycle().some(event => event.type === "fullscreenchange" && !event.active)));
  await page.getByRole("button", { name: "更多选项" }).click();
  await page.getByRole("menuitem", { name: "打开聊天 / Agent" }).click();
  assert.equal(await page.evaluate(id => window.fixture.state.views.find(view => view.connection.instanceId === id).chatCount, tools.instanceId), 1);
  assert.equal(await frame("tools").locator("body").evaluate(() => window.capabilityApp.hostContext().displayMode), "fullscreen", "opening a host panel does not reset the App instance");
  await page.getByRole("button", { name: "更多选项" }).click();
  await page.getByRole("menuitem", { name: "返回工作区" }).click();
  await waitFor(async () => await frame("tools").locator("body").evaluate(() => window.capabilityApp.hostContext().displayMode) === "inline");
  assert.equal(await page.locator(".mobile-app-host-controls").count(), 0);
  const reenteredImmersive = await frame("tools").locator("body").evaluate(async () => window.capabilityApp.requestDisplayMode("fullscreen"));
  assert.equal(reenteredImmersive.mode, "fullscreen");
  await frame("tools").locator("body").evaluate(() => window.capabilityApp.changeTools());
  await waitFor(() => listAppViews(project).some(view => view.instanceId === tools.instanceId && view.tools.some(tool => tool.name === "updated_view")));
  assert.equal((await callAppUi(project, tools.instanceId, "updated_view", {})).structuredContent.called, "updated_view");
  assert.equal(await page.locator(".app-host-error").count(), 0);
  console.log("PASS Declared UI tools are discovered, callable and refreshed after list changes");

  // A genuine disconnect must restore the declarations without replaying any UI action.
  await page.evaluate(token => { for (const stream of window.appEventStreams[token]) stream.close(); }, tools.token);
  await waitFor(async () => await attempts(tools.token) >= 2 && listAppViews(project).some(view => view.instanceId === tools.instanceId && view.tools.length === 1));
  assert.equal((await callAppUi(project, tools.instanceId, "updated_view", {})).structuredContent.called, "updated_view");
  console.log("PASS Event stream reconnect republishes UI capabilities");

  const broken = await open("broken");
  await frame("broken").getByText("Backend read: ok").waitFor();
  await page.locator(".app-host-error").getByText("应用部分功能不可用").waitFor();
  assert.ok(!(await page.locator(".app-host-error").innerText()).includes("Method not found"));
  await page.locator(".app-host-error").getByRole("button", { name: "查看详情" }).click();
  assert.match(await page.evaluate(id => window.fixture.state.views.find(view => view.connection.instanceId === id).details, broken.instanceId), /Method not found/);
  assert.equal(await attempts(broken.token), 1, "an undeclared UI method must not cause a reconnect loop");
  assert.ok(await page.evaluate(token => window.appEventStreams[token].filter(stream => stream.readyState < 2).length, broken.token) <= 1, "Failed initialization leaked event streams");
  assert.deepEqual(errors, []);
  console.log("PASS Advertised missing interfaces report errors while retaining one usable backend channel");
  await page.evaluate(id => window.fixture.close(id), broken.instanceId);
  const before = await frame("tools").locator("body").innerText();
  invalidateAppConnections("capability-tools");
  await page.getByText("应用需要重载，页面内容已保留").waitFor();
  assert.equal(await frame("tools").locator("body").innerText(), before);
  console.log("PASS Invalidated connections preserve the rendered iframe instead of discarding page state");
  await page.getByRole("button", { name: "更多选项" }).click();
  const menuItems = await page.getByRole("menuitem").allTextContents();
  assert.equal(menuItems.at(-1), "返回工作区", "return to workspace is the final menu action");
  assert.equal(menuItems.includes("关闭应用"), false, "close is a capsule action, not a menu item");
  assert.equal(menuItems.includes("应用内返回"), false, "the unresponsive in-app back action is removed");
  await page.getByRole("button", { name: "关闭应用", exact: true }).click();
  await waitFor(() => page.evaluate(id => window.fixture.lifecycleEvents(id).some(event => event.type === "closeRequested" && event.reason === "user"), tools.instanceId));
  assert.equal(await page.evaluate(id => window.fixture.state.views.find(view => view.connection.instanceId === id).closeCount, tools.instanceId), 1);
  await waitFor(() => page.evaluate(id => window.fixture.lifecycleEvents(id).some(event => event.type === "closed"), tools.instanceId));
  const closeEvents = await page.evaluate(id => window.fixture.lifecycleEvents(id).filter(event => event.type === "closeRequested"), tools.instanceId);
  assert.deepEqual(closeEvents.map(event => event.reason), ["user"], "an explicit close is not reported a second time as teardown");
  console.log("PASS User close performs teardown and emits each lifecycle event once");
  const switching = frame("no-tools").locator("body").evaluate(() => window.capabilityApp.shareBrowserFile()).catch(() => {});
  await page.getByRole("dialog", { name: "发送副本" }).waitFor();
  await page.evaluate(() => window.fixture.switchProject("other"));
  await switching;
  await page.getByRole("dialog", { name: "发送副本" }).waitFor({ state: "hidden" });
  assert.equal(await page.locator("iframe").count(), 0);
  console.log("PASS Project switch clears source dialogs and pending App instances");
  }
} catch (error) {
  const details = page?.getByRole("button", { name: "查看详情", exact: true }).first();
  if (await details?.isVisible().catch(() => false)) await details.click().catch(() => {});
  console.error("App capability verification failed", {
    pageErrors: errors,
    details: await page?.locator('[role="dialog"]').allTextContents().catch(() => []),
    views: await page?.evaluate(() => window.fixture.state.views.map(({ error, details }) => ({ error, details }))).catch(() => []),
    host: await page?.locator(".app-host").first().evaluate(element => ({ text: element.innerText,
      frame: element.querySelector("iframe")?.getAttribute("srcdoc")?.slice(0, 250) })).catch(() => undefined),
  });
  throw error;
} finally {
  await browser?.close(); invalidateAppConnections(); server.closeAllConnections();
  await disposeExtensionModules();
  if (server.listening) await new Promise(done => server.close(done));
  if (projectRuntimeAttempted && !hostUnrestricted) {
    try { await projectContainers.removeProject(project); }
    catch (error) { console.warn("Temporary App verification container could not be removed: " + project + ": " + String(error)); }
  }
  closeAgentStates();
  ownerAuth?.dispose();
  closeControlPlane();
  try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  catch (error) { console.warn("Temporary App verification directory could not be removed: " + root + ": " + String(error)); }
}
