// Production AppHost and backend router, with real SDK Apps declaring different capabilities.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { verificationTemp as tmpdir } from "./context.mjs";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { build as buildUi } from "esbuild";
import { build as buildHost } from "vite";
import vue from "@vitejs/plugin-vue";
import { chromium } from "playwright";

const workspace = resolve(import.meta.dirname, "../..");
const root = mkdtempSync(join(tmpdir(), "pinory-app-capabilities-"));
const project = join(root, "project");
process.env.PINORY_HOME = join(root, "home");
process.env.PINORY_CACHE_DIR = join(root, "cache");
mkdirSync(process.env.PINORY_HOME); mkdirSync(project);
const { handleAppApi } = await import("../../app/server/app-api.ts");
const { installExtensionHostApi } = await import("../../app/core/extension-host-api.ts");
const { listAppViews, callAppUi, invalidateAppConnections } = await import("../../app/core/apps/service.ts");
const { disposeExtensionModules } = await import("../../app/core/extension-module-host.ts");
installExtensionHostApi();
const streams = new Map(), attempts = new Map(), errors = [];
let origin, browser;
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, origin);
    response.setHeader("Access-Control-Allow-Origin", "*");
    if (url.pathname === "/api/apps/events") {
      const token = request.headers["x-pinory-app-connection"];
      attempts.set(token, (attempts.get(token) ?? 0) + 1);
      const active = streams.get(token) ?? new Set(); active.add(response); streams.set(token, active);
      response.once("close", () => active.delete(response));
    }
    if (await handleAppApi({ request, response, url, findProject: id => id === "test" ? { id, path: project } : undefined,
      readBody: async request => { const chunks = []; for await (const chunk of request) chunks.push(chunk); return JSON.parse(Buffer.concat(chunks).toString() || "{}"); } })) return;
    if (url.pathname === "/") { response.writeHead(200, { "content-type": "text/html" }).end('<div id="root"></div><script type="module" src="/host.js"></script>'); return; }
    if (url.pathname !== "/host.js") { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-type": "text/javascript" }).end(readFileSync(join(root, "host/host.js")));
  } catch (error) { response.writeHead(500).end(String(error)); }
});
try {
  await buildHost({ configFile: false, plugins: [vue()], build: { outDir: join(root, "host"), emptyOutDir: true,
    rollupOptions: { input: join(workspace, "tests/fixtures/app-host.ts"), output: { entryFileNames: "host.js" } } }, logLevel: "warn" });
  const ui = await buildUi({ entryPoints: [join(workspace, "tests/fixtures/app-capabilities.ts")], bundle: true, format: "esm", platform: "browser", target: "es2022", write: false, logLevel: "silent" });
  for (const mode of ["no-tools", "tools", "broken"]) {
    const id = "capability-" + mode, directory = join(project, ".pi/apps", id);
    mkdirSync(join(directory, "ui"), { recursive: true });
    symlinkSync(join(workspace, "node_modules"), join(directory, "node_modules"), "junction");
    writeFileSync(join(directory, "app.json"), JSON.stringify({ id, name: id,
      mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", entry: "runtime.mjs", handler: "handleMcp" } } },
      apps: [{ id: "main", label: id, entry: "ui/index.html", instanceScope: "project", server: "main", resourceUri: `ui://${id}/main.html` }] }));
    writeFileSync(join(directory, "ui/index.html"), `<html><head><script type="module" src="./client.js"></script></head><body data-mode="${mode}"></body></html>`);
    writeFileSync(join(directory, "ui/client.js"), ui.outputFiles[0].contents);
    writeFileSync(join(directory, "runtime.mjs"), `import {readFileSync} from 'node:fs'; import {join} from 'node:path';
import {McpServer,createMcpHandler} from '@modelcontextprotocol/server';
export function handleMcp(request,context) {
 const handler=createMcpHandler(()=>{
  const server=new McpServer({name:${JSON.stringify(id)},version:'1.0.0'},{supportedProtocolVersions:['2026-07-28']});
  server.registerResource('view',${JSON.stringify(`ui://${id}/main.html`)},{mimeType:'text/html;profile=mcp-app'},uri=>({contents:[{uri:uri.href,mimeType:'text/html;profile=mcp-app',text:readFileSync(join(context.packageDir,'ui/index.html'),'utf8')}]}));
  server.registerResource('data','fixture://data',{mimeType:'text/plain'},uri=>({contents:[{uri:uri.href,mimeType:'text/plain',text:'No subscription capability'}]}));
  server.registerTool('status',{inputSchema:{}},()=>({content:[],structuredContent:{status:'ok'}}));
  return server;
 },{legacy:'reject',keepAliveMs:0});return handler.fetch(request);
}`);
  }
  await new Promise(done => server.listen(0, "127.0.0.1", done)); origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage(); page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin); await page.waitForFunction(() => window.fixture);
  const open = mode => page.evaluate(([project, mode]) => window.fixture.open("test", `capability-${mode}:main`, project), [project, mode]);
  const frame = mode => page.frameLocator(`iframe[title="capability-${mode}"]`);
  async function waitFor(condition) {
    const deadline = Date.now() + 10000;
    while (!await condition()) { assert.ok(Date.now() < deadline, "Timed out waiting for App state"); await new Promise(done => setTimeout(done, 30)); }
  }

  const plain = await open("no-tools");
  await frame("no-tools").getByText("Backend read: ok").waitFor();
  await waitFor(() => listAppViews(project).some(view => view.instanceId === plain.instanceId));
  await page.waitForTimeout(1200);
  assert.equal(await page.locator(".app-host-error").count(), 0);
  assert.deepEqual(listAppViews(project).find(view => view.instanceId === plain.instanceId).tools, []);
  assert.equal(attempts.get(plain.token), 1);
  console.log("PASS UI without tools connects and calls backend tools; resources do not require subscriptions");

  const tools = await open("tools");
  await frame("tools").getByText("Backend read: ok").waitFor();
  await waitFor(() => listAppViews(project).some(view => view.instanceId === tools.instanceId && view.tools.some(tool => tool.name === "read_view")));
  assert.equal((await callAppUi(project, tools.instanceId, "read_view", {})).structuredContent.called, "read_view");
  await frame("tools").locator("body").evaluate(() => window.capabilityApp.changeTools());
  await waitFor(() => listAppViews(project).some(view => view.instanceId === tools.instanceId && view.tools.some(tool => tool.name === "updated_view")));
  assert.equal((await callAppUi(project, tools.instanceId, "updated_view", {})).structuredContent.called, "updated_view");
  assert.equal(await page.locator(".app-host-error").count(), 0);
  console.log("PASS Declared UI tools are discovered, callable and refreshed after list changes");

  // A genuine disconnect must restore the declarations without replaying any UI action.
  for (const stream of streams.get(tools.token)) stream.end();
  await waitFor(() => attempts.get(tools.token) >= 2 && listAppViews(project).some(view => view.instanceId === tools.instanceId && view.tools.length === 1));
  assert.equal((await callAppUi(project, tools.instanceId, "updated_view", {})).structuredContent.called, "updated_view");
  console.log("PASS Event stream reconnect republishes UI capabilities");

  const broken = await open("broken");
  await frame("broken").getByText("Backend read: ok").waitFor();
  await page.locator(".app-host-error").getByText(/正在恢复应用连接/).waitFor();
  assert.ok(!(await page.locator(".app-host-error").innerText()).includes("Method not found"));
  await page.locator(".app-host-error").getByRole("button", { name: "查看详情" }).click();
  assert.match(await page.evaluate(id => window.fixture.state.views.find(view => view.connection.instanceId === id).details, broken.instanceId), /Method not found/);
  await waitFor(() => attempts.get(broken.token) >= 2);
  assert.ok(streams.get(broken.token).size <= 1, "Failed initialization leaked event streams");
  assert.deepEqual(errors, []);
  console.log("PASS Advertised missing interfaces report errors and release failed event streams");
  await page.evaluate(id => window.fixture.close(id), broken.instanceId);
  const before = await frame("tools").locator("body").innerText();
  invalidateAppConnections("capability-tools");
  await page.getByText("应用连接已失效，页面内容已保留").waitFor();
  assert.equal(await frame("tools").locator("body").innerText(), before);
  console.log("PASS Invalidated connections preserve the rendered iframe instead of discarding page state");
} finally {
  await browser?.close(); invalidateAppConnections(); server.closeAllConnections();
  await disposeExtensionModules();
  if (server.listening) await new Promise(done => server.close(done));
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
