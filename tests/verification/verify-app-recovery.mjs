// Production workspace, AppHost, WebSockets, MCP and HTTP APIs. No live user data or models.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { build as buildUi } from "esbuild";
import { build as buildHost } from "vite";
import vue from "@vitejs/plugin-vue";
import { chromium } from "playwright";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { verificationTemp } from "./context.mjs";

const workspace = resolve(import.meta.dirname, "../.."), root = mkdtempSync(join(verificationTemp(), "pinory-app-recovery-"));
const project = join(root, "project"), packageDir = join(project, ".pi/apps/recovery");
process.env.PINORY_HOME = join(root, "home"); process.env.PINORY_CACHE_DIR = join(root, "cache");
mkdirSync(packageDir, { recursive: true }); mkdirSync(process.env.PINORY_HOME);
const { handleAppApi } = await import("../../app/server/app-api.ts");
const { upgradeAppEvents } = await import("../../app/server/app-event-bridge.ts");
const { readJsonBody } = await import("../../app/server/http.ts");
const { getAppConnection, closeAppConnection, listAppViews, callAppUi, invalidateAppConnections } = await import("../../app/core/apps/service.ts");
const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
const { disposeExtensionModules, extensionModuleStatus } = await import("../../app/core/extension-module-host.ts");
writeProjectRuntimeSettings(project, { approvalMode: "trusted" });
let writes = 0, discoveries = 0, opens = 0, origin, browser, page, expireNext;
const errors = [], checks = [], metrics = {};
const quick = process.argv.includes("--quick");
const staticUi = process.argv.includes("--static");
const processBackend = process.argv.includes("--process");
const businessPidFile = join(project, ".pi/data/app.recovery/business-pid.txt");
const businessPid = () => Number(readFileSync(businessPidFile, "utf8"));
const processAlive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const check = text => { checks.push(text); console.log("PASS", text); };
const html = '<html><head><script type="module" src="./client.js"></script></head><body></body></html>';
const handler = createMcpHandler(() => {
  const server = new McpServer({ name: "recovery", version: "1" }, { supportedProtocolVersions: ["2026-07-28"] });
  server.registerResource("view", "ui://recovery/main.html", { mimeType: "text/html;profile=mcp-app" }, uri => ({ contents: [{ uri: uri.href, mimeType: "text/html;profile=mcp-app", text: html }] }));
  server.registerTool("read", { inputSchema: {} }, () => ({ content: [], structuredContent: { writes } }));
  server.registerTool("write", { inputSchema: {} }, () => ({ content: [], structuredContent: { writes: ++writes } }));
  server.registerTool("uncertain", { inputSchema: {} }, () => ({ content: [] }));
  return server;
}, { legacy: "reject", keepAliveMs: 0 });
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, origin);
    if (url.pathname === "/mcp") {
      const chunks = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks), message = body.length ? JSON.parse(body) : {};
      if (message.method === "server/discover") discoveries++;
      if (message.method === "tools/call" && message.params.name === "uncertain") { writes++; response.writeHead(503).end("response lost after saving"); return; }
      const result = await handler.fetch(new Request(origin + "/mcp", { method: request.method, headers: new Headers(request.headers), ...(body.length ? { body } : {}) }));
      response.writeHead(result.status, Object.fromEntries(result.headers)); response.flushHeaders();
      if (result.body) { const stream = Readable.fromWeb(result.body); response.on("close", () => stream.destroy()); stream.pipe(response); } else response.end();
      return;
    }
    if (url.pathname === "/api/apps/open") opens++;
    if (url.pathname === "/api/apps/mcp" && request.headers["x-pinory-app-connection"] === expireNext) { closeAppConnection(expireNext); expireNext = undefined; }
    if (await handleAppApi({ request, response, url, findProject: id => id === "test" ? { id, path: project } : undefined, readBody: readJsonBody })) return;
    if (url.pathname === "/") { response.writeHead(200, { "content-type": "text/html" }).end('<link rel="stylesheet" href="/host.css"><div id="root"></div><script type="module" src="/host.js"></script>'); return; }
    if (!["/host.js", "/host.css"].includes(url.pathname)) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-type": url.pathname.endsWith("css") ? "text/css" : "text/javascript" }).end(readFileSync(join(root, "host", url.pathname.slice(1))));
  } catch (error) { if (!response.headersSent) response.writeHead(500); response.end(String(error)); }
});
server.on("upgrade", (request, socket, head) => { if (!upgradeAppEvents(request, socket, head)) socket.destroy(); });
const wait = async (fn, detail) => { const deadline = Date.now() + 20000; while (!await fn()) { assert.ok(Date.now() < deadline, detail); await new Promise(done => setTimeout(done, 30)); } };
try {
  await buildHost({ configFile: false, plugins: [vue()], build: { outDir: join(root, "host"), rollupOptions: { input: join(workspace, "tests/fixtures/app-recovery-host.ts"), output: { entryFileNames: "host.js", assetFileNames: "host.[ext]" } } }, logLevel: "warn" });
  await buildUi({ entryPoints: [join(workspace, "tests/fixtures/app-recovery-client.ts")], outfile: join(packageDir, "client.js"), bundle: true, format: "esm", platform: "browser", target: "es2022", logLevel: "silent" });
  writeFileSync(join(packageDir, "index.html"), html);
  writeFileSync(join(packageDir, "api.mjs"), 'export function value({context}) { context.response.writeHead(200,{"content-type":"application/json"}); context.response.end(JSON.stringify({ok:true})); }');
  if (processBackend) writeFileSync(join(packageDir, "business.mjs"), `import {createServer} from 'node:http';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
writeFileSync(join(JSON.parse(process.env.PINORY_DATA_DIRS).default,'business-pid.txt'),String(process.pid));
const server=createServer((req,res)=>res.writeHead(200,{'content-type':'application/json'}).end('{"ok":true}'));
server.listen(0,'127.0.0.1',()=>console.log('PINORY_READY '+JSON.stringify({port:server.address().port})));
`);
  await new Promise(done => server.listen(0, "127.0.0.1", done)); origin = `http://127.0.0.1:${server.address().port}`;
  writeFileSync(join(packageDir, "app.json"), JSON.stringify({ id: "recovery", serverApis: { value: processBackend
    ? { transport: "http", process: { command: process.execPath, args: ["./business.mjs"] } }
    : { entry: "api.mjs", handler: "value", transport: "http" } },
    mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: origin + "/mcp" } } },
    apps: ["first", "second"].map(id => ({ id, label: id, entry: "index.html", ...(staticUi ? { uiSource: "entry" } : {}), instanceScope: "project", server: "main", resourceUri: "ui://recovery/main.html" })) }));
  browser = await chromium.launch({ headless: true, ...(process.env.PINORY_BROWSER_QA_EXECUTABLE ? { executablePath: process.env.PINORY_BROWSER_QA_EXECUTABLE } : {}) });
  const context = await browser.newContext(); page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    window.sockets = [];
    const Native = WebSocket;
    window.WebSocket = class extends Native { constructor(...args) { super(...args); window.sockets.push(this); } };
  });
  await page.goto(origin); await page.waitForFunction(() => window.recoveryHost);
  const first = await page.evaluate(() => window.recoveryHost.open("recovery:first"));
  const second = await page.evaluate(() => window.recoveryHost.open("recovery:second"));
  const frames = () => page.frames().filter(frame => frame.parentFrame());
  await wait(async () => frames().length === 2 && (await Promise.all(frames().map(frame => frame.locator("output").textContent().catch(() => "")))).every(text => text === "ready"), "both Apps initialized");
  const [a, b] = frames();
  const markers = await Promise.all([a, b].map(frame => frame.evaluate(() => window.recoveryClient.marker)));
  assert.equal(discoveries, staticUi ? 0 : 1);
  if (staticUi) check("Two static Apps initialize and read HTTP data without connecting MCP");
  assert.deepEqual(await a.evaluate(() => window.recoveryClient.http()), { ok: true });
  const originalBusinessPid = processBackend ? businessPid() : undefined;
  const originalWorkerId = extensionModuleStatus(packageDir).instances[0]?.id;
  assert.deepEqual(await Promise.all([a, b].map(frame => frame.evaluate(() => window.recoveryClient.read()))), [{ writes: 0 }, { writes: 0 }]);
  assert.equal(discoveries, 1); check("First actual calls in two Apps share one MCP handshake and runtime");
  await a.evaluate(() => window.recoveryClient.draft("unsaved draft"));
  await wait(() => getAppConnection(first.token).context.structuredContent?.dirty === true, "draft publication");
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.sockets.forEach(socket => socket.close()));
    await wait(() => [first, second].every(view => getAppConnection(view.token).listeners.size === 1 && getAppConnection(view.token).uiTools.length === 1), "event channel reconnection");
    assert.equal((await a.evaluate(() => window.recoveryClient.read())).writes, 0);
  }
  assert.deepEqual(await Promise.all([a, b].map(frame => frame.evaluate(() => window.recoveryClient.marker))), markers);
  check("Three consecutive WebSocket interruptions preserve both iframes and their operations");
  if (!quick) {
    const opensBeforeQuiet = opens, discoveriesBeforeQuiet = discoveries;
    console.log("WAITING 100 seconds with no input or business requests; real WebSocket ping/pong remains active");
    await page.waitForTimeout(100000);
    assert.equal(getAppConnection(first.token).controller.signal.aborted, false);
    assert.equal(getAppConnection(second.token).controller.signal.aborted, false);
    assert.equal(opens, opensBeforeQuiet);
    assert.equal(discoveries, discoveriesBeforeQuiet);
    assert.deepEqual(await Promise.all([a, b].map(frame => frame.evaluate(() => window.recoveryClient.marker))), markers);
    assert.equal(await a.locator("input").inputValue(), "unsaved draft");
    assert.deepEqual(await a.evaluate(() => window.recoveryClient.http()), { ok: true });
    if (processBackend) {
      assert.equal(businessPid(), originalBusinessPid);
      assert.equal(extensionModuleStatus(packageDir).instances[0]?.id, originalWorkerId);
      check("An untouched online page retains both its business PID and host Worker");
    }
    check("Untouched live Apps survive the real 90-second cleanup threshold with the same iframes and draft, without MCP keepalive");
  }
  const idleStart = Date.now(), opensBeforeIdle = opens, discoveriesBeforeIdle = discoveries;
  await context.setOffline(true);
  await page.evaluate(() => window.sockets.forEach(socket => socket.close()));
  if (quick) {
    await wait(() => [first, second].every(view => getAppConnection(view.token).listeners.size === 0), "offline event streams detached");
    for (const view of [first, second]) getAppConnection(view.token).expiresAt = 0;
  } else {
    console.log("WAITING 125 seconds offline for actual heartbeat detection and 90-second lease cleanup");
    await page.waitForTimeout(125000);
  }
  assert.throws(() => getAppConnection(first.token), /失效/);
  assert.throws(() => getAppConnection(second.token), /失效/);
  await wait(() => extensionModuleStatus(packageDir).instances.length === 0
    && extensionModuleStatus(packageDir).retiring === 0
    && (!processBackend || !processAlive(originalBusinessPid)), "offline business process and host Worker actually released");
  metrics.workersAfterCleanup = extensionModuleStatus(packageDir).instances.length;
  metrics.retiringWorkersAfterCleanup = extensionModuleStatus(packageDir).retiring;
  if (processBackend) metrics.oldBusinessExited = !processAlive(originalBusinessPid);
  check("Before reconnecting, the old host Worker has actually exited and no backend ownership remains");
  assert.equal(opens, opensBeforeIdle, "offline Apps do not poll the open endpoint");
  metrics.offlineMs = Date.now() - idleStart;
  const resumedAt = Date.now(); await context.setOffline(false);
  await wait(async () => (await page.evaluate(() => window.recoveryHost.snapshot())).every(tab => ![first.token, second.token].includes(tab.connection.token)), "expired connections restored");
  await wait(() => listAppViews(project).length === 2 && listAppViews(project).every(view => view.tools.length === 1), "UI tools republished");
  metrics.recoveryMs = Date.now() - resumedAt;
  const restored = await page.evaluate(() => window.recoveryHost.snapshot());
  assert.equal(opens, opensBeforeIdle + 2, "one recovery request per App");
  assert.deepEqual(restored.map(tab => tab.connection.instanceId), [first.instanceId, second.instanceId]);
  assert.deepEqual(restored.map(tab => tab.revision), [0, 0]);
  assert.equal(restored[0].dirty, true);
  assert.equal(await a.locator("input").inputValue(), "unsaved draft");
  assert.deepEqual(await Promise.all([a, b].map(frame => frame.evaluate(() => window.recoveryClient.marker))), markers);
  assert.equal((await callAppUi(project, first.instanceId, "state", {})).structuredContent.result.draft, "unsaved draft");
  assert.equal(getAppConnection(restored[0].connection.token).context.structuredContent.draft, "unsaved draft");
  assert.deepEqual(await a.evaluate(() => window.recoveryClient.http()), { ok: true });
  assert.deepEqual(await b.evaluate(() => window.recoveryClient.http()), { ok: true });
  assert.notEqual(extensionModuleStatus(packageDir).instances[0]?.id, originalWorkerId);
  if (processBackend) {
    assert.notEqual(businessPid(), originalBusinessPid);
    assert.ok(processAlive(businessPid()));
    metrics.newBusinessStarted = true;
    check("HTTP works through a new business PID and a new Worker after real cleanup; the iframe and draft are unchanged");
  }
  if (staticUi) { assert.equal(discoveries, discoveriesBeforeIdle); check("Restoring page connections, drafts and HTTP data does not reconnect MCP"); }
  assert.equal((await a.evaluate(() => window.recoveryClient.write())).writes, 1);
  assert.equal((await b.evaluate(() => window.recoveryClient.read())).writes, 1);
  assert.equal(await page.locator(".app-host-error").count(), 0);
  check("After lease cleanup both Apps recover without reload; draft, UI tools, HTTP and on-demand MCP writes work");
  expireNext = restored[0].connection.token;
  assert.equal((await a.evaluate(() => window.recoveryClient.write())).writes, 2);
  check("A write rejected before dispatch recovers and executes exactly once");
  await assert.rejects(a.evaluate(() => window.recoveryClient.uncertain()), /response lost/);
  assert.equal(writes, 3); check("An uncertain write is reported once and is never replayed");
  await page.evaluate(() => window.recoveryHost.close("recovery:first"));
  assert.equal((await b.evaluate(() => window.recoveryClient.read())).writes, 3);
  assert.equal(listAppViews(project).length, 1); check("Closing one App leaves the other's shared MCP runtime usable");
  await page.evaluate(() => window.recoveryHost.close("recovery:second"));
  await wait(() => listAppViews(project).length === 0, "all views released");
  assert.deepEqual(errors, []); check("Closing all Apps releases all view leases without browser exceptions");
  const report = { passed: true, quick, staticUi, processBackend, checks, metrics, discoveries, opens, writes, errors };
  const reportPath = join(workspace, `reports/app-recovery-${processBackend ? "process-" : ""}${staticUi ? "static-" : ""}${quick ? "quick-" : ""}verification-2026-10-24.json`);
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} catch (error) {
  const snapshot = await page?.evaluate(() => window.recoveryHost?.snapshot()).catch(() => undefined);
  writeFileSync(join(workspace, `reports/app-recovery-${processBackend ? "process-" : ""}${staticUi ? "static-" : ""}${quick ? "quick-" : ""}failure-2026-10-24.json`),
    JSON.stringify({ passed: false, error: String(error?.stack ?? error), checks, metrics, errors, snapshot, opens, discoveries }, null, 2));
  throw error;
} finally {
  invalidateAppConnections(); await browser?.close(); await disposeExtensionModules(); server.closeAllConnections(); await new Promise(done => server.close(done));
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
