import { provisionProjects, ownerClient } from "./control-plane.mjs";
let fetch = globalThis.fetch;
// Exercise dedicated App entrances through the real authentication and iframe bridge.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createSocket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { chromium, devices } from "playwright";
import { WebSocket } from "ws";
import { isolatedEnvironment } from "./context.mjs";
import { pathKey } from "../../resources/extension-runtime/path.ts";

const workspace = resolve(import.meta.dirname, "../..");
const root = mkdtempSync(join(tmpdir(), "pinory-launch-browser-"));
const env = isolatedEnvironment(root), home = env.PINORY_HOME;
const reportDir = resolve(process.argv[2] ?? join(root, "report"));
mkdirSync(reportDir, { recursive: true });
const projects = ["a", "b"].map(label => { const path = join(root, label); return { id: "project-" + createHash("sha256").update(pathKey(path)).digest("hex"), name: "Project " + label, path, summary: "", executionMode: "host-unrestricted" }; });
for (const project of projects) mkdirSync(project.path, { recursive: true });
mkdirSync(join(projects[1].path, ".pi/pinory"), { recursive: true });
const disabled = Object.fromEntries(readdirSync(join(workspace, "resources/extensions"), { withFileTypes: true }).filter(item => item.isDirectory()).map(item => [item.name, { enabled: false }]));
writeFileSync(join(home, ".pi/settings.json"), JSON.stringify({ plugins: { entries: disabled } }));
await provisionProjects(home, projects);
const sessionId = randomUUID(), launchId = createHash("sha256").update(JSON.stringify([projects[1].id, "launch-fixture", "main", sessionId])).digest("hex").slice(0, 32), launchPath = `/launch/${launchId}/`;
const launch = { id: launchId, projectId: projects[1].id, packageId: "launch-fixture", viewId: "main", name: "Launch fixture", url: launchPath, sessionId, sessionPending: false };
writeFileSync(join(projects[1].path, ".pi/pinory/app-launches.json"), JSON.stringify({ [launchId]: launch }));
const sessionsDir = join(projects[1].path, ".pi/sessions"); mkdirSync(sessionsDir, { recursive: true });
const sessionFile = join(sessionsDir, `2026-10-25T01-00-00-000Z_${sessionId}.jsonl`);
const stamp = new Date().toISOString();
writeFileSync(sessionFile, [
  { type: "session", version: 3, id: sessionId, timestamp: stamp, cwd: projects[1].path },
  { type: "session_info", id: "name1", parentId: null, timestamp: stamp, name: "Bound conversation" },
  { type: "message", id: "old1", parentId: "name1", timestamp: stamp, message: { role: "user", content: "Previous conversation to clear", timestamp: Date.now() } },
  { type: "message", id: "old2", parentId: "old1", timestamp: stamp, message: { role: "assistant", content: [{ type: "text", text: "Previous answer to clear" }], api: "openai-completions", provider: "test", model: "test", stopReason: "stop", timestamp: Date.now(), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } },
].map(item => JSON.stringify(item)).join("\n") + "\n");
const fixture = join(projects[1].path, ".pi/apps/launch-fixture"); mkdirSync(fixture, { recursive: true });
const businessDir = join(projects[1].path, ".pi/data/app.launch-fixture"); mkdirSync(businessDir, { recursive: true });
const writesFile = join(businessDir, "writes.json"), enteredFile = join(businessDir, "entered"), gateFile = join(businessDir, "gate");
writeFileSync(writesFile, "0");
writeFileSync(join(fixture, "api.mjs"), `import {randomUUID} from 'node:crypto';import {readFileSync,writeFileSync,existsSync} from 'node:fs';import {join} from 'node:path';
const dataFile=(context,name)=>join(context.pinory.data.default,name);
const generation=randomUUID();export async function value({context}) {
 const chunks=[];for await(const chunk of context.request)chunks.push(Buffer.from(chunk));const raw=Buffer.concat(chunks).toString();const body=raw?JSON.parse(raw):{};
 if(body.hold){writeFileSync(dataFile(context,'entered'),'yes');while(!existsSync(dataFile(context,'gate')))await new Promise(r=>setTimeout(r,10));}
 let writes=JSON.parse(readFileSync(dataFile(context,'writes.json'),'utf8'));if(body.write)writeFileSync(dataFile(context,'writes.json'),JSON.stringify(++writes));
 context.response.writeHead(200,{'content-type':'application/json'});context.response.end(JSON.stringify({result:{generation,writes}}));
}`);
await build({ stdin: { contents: `import {McpServer,createMcpHandler} from '@modelcontextprotocol/server';
const handler=createMcpHandler(()=>{const server=new McpServer({name:'launch-fixture',version:'1'},{supportedProtocolVersions:['2026-07-28']});server.registerTool('read',{inputSchema:{}},()=>({content:[],structuredContent:{ok:true}}));return server;},{legacy:'reject',keepAliveMs:0});export const handle=request=>handler.fetch(request);`, resolveDir: workspace }, outfile: join(fixture, "mcp.mjs"), bundle: true, format: "esm", platform: "node", target: "node22", logLevel: "silent" });
writeFileSync(join(projects[1].path, ".pi/settings.json"), JSON.stringify({ pinory: { approvalMode: "trusted" } }));
writeFileSync(join(fixture, "app.json"), JSON.stringify({ id: "launch-fixture", name: "Launch fixture",
  serverApis: { value: { entry: "api.mjs", handler: "value", transport: "http" } },
  mcp: { servers: { main: { entry: "mcp.mjs", handler: "handle", transport: "streamable-http", protocolVersion: "2026-07-28" } } },
  apps: [{ id: "main", label: "Launch fixture", uiSource: "entry", entry: "index.html", server: "main", resourceUri: "ui://launch-fixture/main.html", iconAsset: "icon.svg", instanceScope: "project" }] }));
const bundle = await build({ stdin: { contents: `import {createAppClient} from ${JSON.stringify(join(workspace, "resources/extension-runtime/app-client.ts").replaceAll("\\", "/"))};
const show=context=>{ document.querySelector('#context').textContent=JSON.stringify(context); document.body.dataset.ready='true'; };
const client=createAppClient({name:'launch-fixture',init:show,changed:show});
document.querySelector('#inspect').onclick=()=>{document.querySelector('#context').textContent=JSON.stringify(client.getContext());};
window.reloadFixture={marker:crypto.randomUUID(),state:body=>client.request('value',body),ping:()=>client.call('read'),dirty:value=>client.dirty(value)};`, resolveDir: workspace }, bundle: true, write: false, format: "esm", target: "es2022" });
writeFileSync(join(fixture, "icon.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="teal" d="M0 0h16v16H0z"/></svg>');
writeFileSync(join(fixture, "index.html"), '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;min-height:100%;background:#def}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style></head><body><button id="inspect">Inspect context</button><input aria-label="draft"><pre id="context"></pre><script type="module">' + bundle.outputFiles[0].text.replaceAll("</script", "<\\/script") + '</script></body></html>');
async function freePort() { const socket = createSocket(); await new Promise(done => socket.listen(0, "127.0.0.1", done)); const port = socket.address().port; await new Promise(done => socket.close(done)); return port; }
const port = await freePort(), origin = `http://127.0.0.1:${port}`;
const checks = [], errors = [], mutations = [];
let child, browser, page, dev, output = "", devErrors = [], reloadChecks = [];
const check = value => { checks.push(value); console.log("PASS", value); };
async function waitFor(test, description, ms = 40_000) { const deadline = Date.now() + ms; while (!await test()) { assert.ok(Date.now() < deadline, `${description}\n${output.slice(-1500)}`); await new Promise(done => setTimeout(done, 75)); } }
async function contextOf(page) { return JSON.parse(await page.frameLocator('iframe[title="Launch fixture"]').locator("#context").innerText()); }
async function ready(page) { await page.frameLocator('iframe[title="Launch fixture"]').locator('body[data-ready="true"]').waitFor({ timeout: 40_000 }); const context = await contextOf(page); assert.equal(context.project.id, projects[1].id); assert.equal(context.sessionId, sessionId); return context; }
async function menu(page, name) { await page.getByRole("button", { name: "更多选项", exact: true }).click(); if (name) await page.getByRole("menuitem", { name, exact: true }).click(); }
async function login(page) { await page.getByLabel("账号", { exact: true }).fill("test-owner"); await page.getByLabel("密码", { exact: true }).fill("temporary test password"); await page.getByRole("button", { name: "登录", exact: true }).click(); }
async function newPage(options = {}) {
  const context = await browser.newContext({ ...options, extraHTTPHeaders: { "x-forwarded-for": "192.0.2.10" } });
  const page = await context.newPage(); page.on("pageerror", error => errors.push(String(error)));
  await page.addInitScript(() => {
    window.reloadErrors = [];
    document.addEventListener("DOMContentLoaded", () => {
      new MutationObserver(() => { const message = document.querySelector('.app-host-error')?.textContent; if (message) window.reloadErrors.push(message); }).observe(document.body, { subtree: true, childList: true, characterData: true });
    }, { once: true });
  });
  page.on("request", request => { if (request.method() === "POST" && /\/api\/agent\//.test(request.url())) mutations.push(JSON.parse(request.postData() ?? "{}")); });
  return page;
}
try {
  child = spawn(process.execPath, ["build/server/server.js"], { cwd: workspace, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...env, NODE_ENV: "production", PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" } });
  child.stdout.on("data", chunk => { output += chunk; }); child.stderr.on("data", chunk => { output += chunk; });
  await waitFor(async () => { try { return (await fetch(origin + "/api/auth/status")).ok; } catch { return false; } }, "server startup");
  fetch = await ownerClient(origin);
  browser = await chromium.launch({ headless: true, ...(process.env.PINORY_TEST_CHROME ? { executablePath: process.env.PINORY_TEST_CHROME } : {}) });
  page = await newPage({ viewport: { width: 1440, height: 1000 } });
  const target = launchPath + "?exclusive=1";
  await page.goto(origin + target);
  const auth = await (await page.request.get(origin + "/api/auth/status")).json(); assert.equal(auth.required, true); assert.equal(auth.authenticated, false);
  assert.equal(await page.title(), "Launch fixture");
  const manifestUrl = await page.locator('link[rel="manifest"]').getAttribute("href");
  const manifest = await (await page.request.get(origin + manifestUrl)).json(); assert.equal(manifest.start_url, target);
  const pngResponse = await page.request.get(origin + await page.locator('link[rel="apple-touch-icon"]').getAttribute("href"));
  assert.equal(pngResponse.headers()["content-type"], "image/png"); const png = await pngResponse.body(); assert.equal(png.readUInt32BE(16), 512);
  check("Unauthenticated shortcut serves App name, manifest and PNG icon; remote authentication is required");
  await login(page); assert.equal((await ready(page)).exclusive.agentPanel, false);
  assert.equal(new URL(page.url()).pathname, launchPath);
  assert.equal(await page.locator(".chat-panel").isVisible(), false);
  assert.equal(await page.locator(".sidebar").isVisible(), false);
  assert.equal(await page.locator(".app-workspace-tabs").count(), 0);
  await menu(page); assert.equal(await page.getByRole("menuitem", { name: /打开对话|返回工作区/ }).count(), 0);
  await page.getByRole("button", { name: "更多选项", exact: true }).click();
  const frameBox = await page.locator('iframe[title="Launch fixture"]').boundingBox(); assert.ok(frameBox.width > 1438 && frameBox.height > 998, JSON.stringify(frameBox));
  check("Desktop exclusive App fills workspace without sidebar, topbar, tabs or companion chat");
  await menu(page, "添加到主屏幕");
  const address = await page.getByLabel("应用地址", { exact: true }).inputValue(); assert.equal(address, origin + target);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await page.getByRole("button", { name: "复制链接", exact: true }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), address);
  await page.evaluate(() => { window.__testClipboard = navigator.clipboard; Object.defineProperty(navigator, "clipboard", { configurable: true, get: () => undefined }); });
  await page.getByRole("button", { name: "复制链接", exact: true }).click();
  assert.equal(await page.evaluate(() => window.__testClipboard.readText()), address);
  await page.evaluate(() => { delete navigator.clipboard; delete window.__testClipboard; });
  await page.getByLabel("提供右栏 Agent 对话").check(); assert.ok((await page.getByLabel("应用地址", { exact: true }).inputValue()).endsWith("?exclusive=1&agent=1"));
  await page.getByRole("dialog", { name: "添加到主屏幕", exact: true }).getByRole("button", { name: "关闭", exact: true }).click();
  check("Installation options generate stable links with the bound conversation and selected Agent panel");
  await page.goto(origin + target + "&agent=1"); await ready(page);
  await page.locator(".chat-panel").waitFor({ state: "visible" });
  await page.getByRole("button", { name: "关闭对话", exact: true }).click(); await page.locator(".chat-panel").waitFor({ state: "hidden" });
  await menu(page, "打开对话 / Agent"); await page.locator(".chat-panel").waitFor({ state: "visible" });
  check("Optional desktop Agent panel closes and reopens correctly");
  await menu(page, "清空会话"); await page.getByRole("dialog", { name: "清空当前会话？", exact: true }).getByRole("button", { name: "清空会话", exact: true }).click();
  await waitFor(() => !readFileSync(sessionFile, "utf8").includes("Previous"), "permanent conversation clearing");
  assert.equal(JSON.parse(readFileSync(sessionFile, "utf8").split("\n")[0]).id, sessionId);
  await page.reload(); await ready(page); assert.equal(readFileSync(sessionFile, "utf8").includes('"type":"message"'), false);
  assert.equal(await page.getByText("Previous conversation to clear", { exact: true }).count(), 0);
  check("Clear permanently removes original messages and branches; refresh retains the same empty conversation");
  await page.screenshot({ path: join(reportDir, "desktop-exclusive.png") });
  await page.context().close();
  page = await newPage({ ...devices["iPhone 13"], viewport: { width: 390, height: 844 } });
  await page.addInitScript(() => { Object.defineProperty(navigator, "standalone", { configurable: true, get: () => true }); });
  await page.goto(origin + target); await login(page); const mobile = await ready(page); assert.equal(mobile.presentation, "mobile-immersive");
  assert.equal(await page.locator(".standalone-bottom-bar").count(), 0);
  assert.equal(await page.getByRole("button", { name: "关闭应用", exact: true }).count(), 0);
  const mobileBox = await page.locator('iframe[title="Launch fixture"]').boundingBox(); assert.ok(mobileBox.x < 1 && mobileBox.y < 1 && mobileBox.width > 389 && mobileBox.height > 843, JSON.stringify(mobileBox));
  await page.reload(); await ready(page);
  await page.screenshot({ path: join(reportDir, "iphone-exclusive.png") });
  check("iPhone Web App simulation makes an ordinary App fullscreen; relaunch keeps project, conversation and mode");
  await page.goto(origin + launchPath); await ready(page); assert.equal(await page.locator(".exclusive-app-mode").count(), 0);
  check("Shortcut without exclusive parameters uses the normal workspace");
  assert.equal(mutations.some(command => ["prompt", "steer", "follow_up", "compact"].includes(command.type)), false);
  assert.deepEqual(errors, []);
  check("Navigation, installation and clearing trigger zero model-generation requests");
  await page.context().close();
  Object.assign(process.env, env);
  const { createServer: createDevServer, createLogger, loadConfigFromFile } = await import("vite");
  const logger = createLogger("error", { allowClearScreen: false });
  logger.error = message => { devErrors.push(String(message)); console.log("VITE", String(message)); };
  const devConfig = (await loadConfigFromFile({ command: "serve", mode: "development" }, join(workspace, "vite.config.ts"))).config;
  // Production verification already built shipped UI assets. Keep the real
  // development routing without rebuilding every unrelated App a second time.
  dev = await createDevServer({ ...devConfig, plugins: devConfig.plugins.filter(plugin => plugin?.name !== "pinory-app-ui-development"), root: workspace, configFile: false, cacheDir: join(root, "vite-cache"), customLogger: logger, optimizeDeps: { noDiscovery: true },
    server: { host: "127.0.0.1", port: await freePort(), strictPort: true, preTransformRequests: false, proxy: {
      "^/launch/[a-f0-9]{32}/(?:manifest\\.webmanifest|icon(?:\\.png)?)(?:\\?|$)": { target: origin },
      "/api": { target: origin, ws: true, xfwd: true },
    } } });
  await dev.listen(); let devOrigin = `http://127.0.0.1:${dev.httpServer.address().port}`;
  const devHtml = await (await fetch(devOrigin + target + "&agent=1")).text();
  assert.ok(devHtml.includes(launchPath + "manifest.webmanifest?exclusive=1&amp;agent=1"));
  const devManifest = await (await fetch(devOrigin + launchPath + "manifest.webmanifest?exclusive=1&agent=1")).json();
  assert.equal(devManifest.start_url, target + "&agent=1");
  assert.equal((await fetch(devOrigin + launchPath + "icon.png")).headers.get("content-type"), "image/png");
  check("Vite development entry preserves the same App metadata, mode and icon as production");
  await dev.close();
  // Exercise the production UI over Vite's real WebSocket proxy. Dependency
  // prebundling is unrelated to the lifecycle or socket behavior under test.
  dev = await createDevServer({ configFile: false, root: reportDir, customLogger: logger, optimizeDeps: { noDiscovery: true },
    server: { cors: false, host: "127.0.0.1", port: await freePort(), strictPort: true, proxy: { "/": { target: origin, ws: true, xfwd: true } } } });
  await dev.listen(); devOrigin = `http://127.0.0.1:${dev.httpServer.address().port}`;
  const desktop = await newPage({ viewport: { width: 1440, height: 1000 } });
  const phone = await newPage({ ...devices["iPhone 13"] });
  await phone.addInitScript(() => { Object.defineProperty(navigator, "standalone", { configurable: true, get: () => true }); });
  for (const client of [desktop, phone]) { page = client; await client.goto(devOrigin + target); await login(client); await ready(client); }
  const appFrame = client => client.frames().find(frame => frame.parentFrame());
  const readState = (client, body = {}) => appFrame(client).evaluate(body => window.reloadFixture.state(body), body);
  const marker = client => appFrame(client).evaluate(() => window.reloadFixture.marker);
  const channels = new Map([[desktop, []], [phone, []]]);
  // Initial connections are already established. Count any later invalidation
  // or reconnection on the peer, including a short-lived failure banner.
  for (const client of [desktop, phone]) {
    client.on("websocket", socket => { if (socket.url().includes("/api/apps/events/ws")) channels.get(client).push(socket); });
    assert.deepEqual(await appFrame(client).evaluate(() => window.reloadFixture.ping()), { ok: true });
  }
  await menu(phone);
  const menuItems = await phone.getByRole("menuitem").allTextContents();
  assert.ok(menuItems.indexOf("清空会话") < menuItems.indexOf("刷新界面"));
  await phone.getByRole("button", { name: "更多选项", exact: true }).click();
  for (let attempt = 0; attempt < 4; attempt++) {
    const initiating = attempt % 2 === 0 ? phone : desktop, peer = attempt % 2 === 0 ? desktop : phone;
    const previousMarker = await marker(initiating), peerMarker = await marker(peer), previous = await readState(peer), channelCount = channels.get(peer).length;
    await peer.frameLocator('iframe[title="Launch fixture"]').getByLabel("draft").fill("keep peer state " + attempt);
    const logStart = devErrors.length;
    await menu(initiating, "重载应用");
    await waitFor(async () => { try { return await marker(initiating) !== previousMarker; } catch { return false; } }, "initiating App remount");
    await ready(initiating);
    const state = await readState(peer, { write: true });
    assert.notEqual(state.generation, previous.generation, "reload really restarts the shared business worker");
    assert.equal(state.writes, attempt + 1, "a peer write executes exactly once");
    assert.equal(await marker(peer), peerMarker, "peer iframe is never reloaded");
    assert.equal(await peer.frameLocator('iframe[title="Launch fixture"]').getByLabel("draft").inputValue(), "keep peer state " + attempt);
    assert.deepEqual(await appFrame(peer).evaluate(() => window.reloadFixture.ping()), { ok: true });
    assert.equal(channels.get(peer).length, channelCount, "peer event socket stays connected");
    assert.deepEqual(await peer.evaluate(() => window.reloadErrors), []);
    reloadChecks.push({ direction: attempt % 2 === 0 ? "phone-to-PC" : "PC-to-phone", peerPagePreserved: true, backendRestarted: true, writes: state.writes, viteErrors: devErrors.slice(logStart) });
  }
  check("Four alternating phone/PC reloads restart the shared backend while peer pages, input state, event sockets, HTTP and lazy MCP remain usable");
  await desktop.frameLocator('iframe[title="Launch fixture"]').getByLabel("draft").fill("unsaved peer draft");
  await appFrame(desktop).evaluate(() => window.reloadFixture.dirty(true));
  await menu(phone, "重载应用");
  await phone.locator(".app-host-error").getByRole("button", { name: "查看详情" }).waitFor();
  assert.equal(await desktop.frameLocator('iframe[title="Launch fixture"]').getByLabel("draft").inputValue(), "unsaved peer draft");
  await appFrame(desktop).evaluate(() => window.reloadFixture.dirty(false));
  check("A peer's declared unsaved edits still block shared backend restart without losing its page");
  const running = readState(desktop, { hold: true, write: true });
  await waitFor(() => { try { return readFileSync(enteredFile, "utf8") === "yes"; } catch { return false; } }, "write entered");
  const nextReload = phone.waitForResponse(response => response.url().endsWith("/api/apps/reload"));
  await menu(phone, "重载应用");
  const denied = await nextReload; assert.equal(denied.status(), 400); assert.match((await denied.json()).error, /正在执行/);
  writeFileSync(gateFile, "continue"); assert.equal((await running).writes, 5);
  assert.equal(JSON.parse(readFileSync(writesFile, "utf8")), 5);
  check("An in-flight peer write blocks reload, completes once and is never replayed");
  writeFileSync(join(fixture, "api.mjs"), readFileSync(join(fixture, "api.mjs"), "utf8") + "\n// changed package\n");
  await menu(phone, "重载应用"); await ready(phone);
  await desktop.getByText("应用需要重载，页面内容已保留", { exact: false }).waitFor();
  check("A real package change still invalidates incompatible peer pages");
  await desktop.context().close(); await phone.context().close();
  const opened = await (await fetch(origin + "/api/apps/open", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId: projects[1].id, key: "launch-fixture:main" }) })).json();
  assert.ok(opened.token);
  async function subscribe() {
    const ws = new WebSocket(devOrigin.replace("http:", "ws:") + "/api/apps/events/ws", { origin: devOrigin, headers: { cookie: fetch.cookie } });
    await once(ws, "open", { signal: AbortSignal.timeout(10_000) });
    const message = once(ws, "message", { signal: AbortSignal.timeout(10_000) }); ws.send(JSON.stringify({ token: opened.token }));
    assert.equal(JSON.parse(String((await message)[0])).type, "ready"); return ws;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const ws = await subscribe(); const closed = once(ws, "close", { signal: AbortSignal.timeout(10_000) });
    ws._socket.resetAndDestroy(); await closed;
  }
  const recovered = await subscribe(); const pong = once(recovered, "pong", { signal: AbortSignal.timeout(10_000) }); recovered.ping(); await pong;
  const stopped = once(recovered, "close"); recovered.close(); await stopped;
  const capabilities = await fetch(devOrigin + "/api/apps/platform", { method: "POST", headers: { "Content-Type": "application/json", "x-pinory-app-connection": opened.token }, body: JSON.stringify({ action: "capabilities" }) });
  assert.equal(capabilities.status, 200);
  check("After three real TCP resets through Vite, the same App connection reconnects and remains usable");
  assert.deepEqual(devErrors.filter(error => !error.includes("ECONNRESET")), []);
  assert.deepEqual(reloadChecks.flatMap(check => check.viteErrors), [], "normal reload must not produce Vite connection-reset errors");
  assert.deepEqual(errors, []);
  assert.equal(mutations.some(command => ["prompt", "steer", "follow_up", "compact"].includes(command.type)), false);
  writeFileSync(join(reportDir, "result.json"), JSON.stringify({ passed: true, checks, errors, modelGenerationRequests: 0, reloadChecks, viteResetErrors: devErrors }, null, 2));
} catch (error) {
  await page?.screenshot({ path: join(reportDir, "failure.png") }).catch(() => {});
  const overlay = await page?.locator("vite-error-overlay").evaluate(node => node.shadowRoot?.textContent).catch(() => undefined);
  writeFileSync(join(reportDir, "result.json"), JSON.stringify({ passed: false, checks, errors, reloadChecks, devErrors, overlay, error: String(error), output: output.slice(-5000) }, null, 2));
  throw error;
} finally {
  await dev?.close(); await browser?.close();
  if (child && child.exitCode === null) { const exit = once(child, "exit"); child.kill(); await exit; }
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
