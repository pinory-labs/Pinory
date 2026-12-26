import { ownerClient, provisionProjects, saveVerificationLanguage } from "./control-plane.mjs";
let fetch = globalThis.fetch;
import { verificationReport, verificationBrowserLaunchOptions } from "./context.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { verificationTemp as tmpdir } from "./context.mjs";
import { join, resolve } from "node:path";
import { createServer as createSocket } from "node:net";
import { build } from "esbuild";
import { chromium } from "playwright";
import { createAgentProvider } from "../fixtures/agent-provider.ts";

// Real compiled Core, production React shell/AppHost and shared App SDK; only model responses are scripted.
const workspace = resolve(import.meta.dirname, "../.."), root = mkdtempSync(join(tmpdir(), "pinory-app-sessions-"));
const reportArgument = process.argv.indexOf("--report-dir");
if (reportArgument >= 0 && !process.argv[reportArgument + 1]) throw new Error("--report-dir requires a directory");
const home = join(root, "home"), project = join(root, "project"), reportDir = reportArgument >= 0
  ? resolve(process.argv[reportArgument + 1]) : verificationReport('app-session-verification');
const executionMode = process.argv.includes("--isolated") ? "project-isolated" : "host-unrestricted";
const projectId = "app-sessions";
mkdirSync(home); mkdirSync(project); mkdirSync(reportDir, { recursive: true });
const packageDir = join(project, ".pi/apps/session-fixture"); mkdirSync(join(packageDir, "ui"), { recursive: true });
writeFileSync(join(packageDir, "app.json"), JSON.stringify({ id: "session-fixture", name: "会话测试", mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", entry: "runtime.mjs", handler: "handleMcp" } } },
  apps: [{ id: "main", label: "会话测试", icon: "document", entry: "ui/index.html", instanceScope: "project", server: "main", resourceUri: "ui://session-fixture/main.html" }] }));
writeFileSync(join(packageDir, "ui/index.html"), '<html><head><script type="module" src="./client.js"></script></head><body></body></html>');
writeFileSync(join(packageDir, "runtime.mjs"), `import {readFileSync} from 'node:fs'; import {join} from 'node:path'; import {McpServer,createMcpHandler} from '@modelcontextprotocol/server';
export function handleMcp(request,context) {
  const handler=createMcpHandler(()=>{
    const server=new McpServer({name:'session-fixture',version:'1.0.0'},{supportedProtocolVersions:['2026-07-28']});
    server.registerResource('view','ui://session-fixture/main.html',{mimeType:'text/html;profile=mcp-app'},uri=>({contents:[{uri:uri.href,mimeType:'text/html;profile=mcp-app',text:readFileSync(join(context.packageDir,'ui/index.html'),'utf8')}]}));
    return server;
  },{legacy:'reject',keepAliveMs:0});return handler.fetch(request);
}`);
await build({ entryPoints: [join(packageDir, "runtime.mjs")], outfile: join(packageDir, "bundled.mjs"),
  bundle: true, platform: "node", format: "esm", target: "node22", absWorkingDir: workspace,
  nodePaths: [join(workspace, "node_modules")], banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" }, logLevel: "silent" });
rmSync(join(packageDir, "runtime.mjs"));
// The fixture is a distributable package, not a link to host dependencies.
writeFileSync(join(packageDir, "runtime.mjs"), "export { handleMcp } from './bundled.mjs';\n");
await build({ entryPoints: [join(import.meta.dirname, "../fixtures/session-app.ts")], outfile: join(packageDir, "ui/client.js"), bundle: true, format: "esm", platform: "browser", target: "es2022", logLevel: "silent" });
let releaseReply;
const provider = await createAgentProvider(home, text => text.includes("hold-agent") ? new Promise(done => { releaseReply = done; }) : Promise.resolve());
await provisionProjects(home, [{ id: projectId, path: project, name: "App session regression", summary: "", executionMode }]);
process.env.PINORY_HOME = home;
process.env.PINORY_CACHE_DIR = join(root, "cache");
const { getSecurityRuntime } = await import("../../app/core/security/runtime.ts");
getSecurityRuntime(project).broker.addGrant({ effect: "allow", scope: "project", projectId: project, principalId: "*", capability: "net.connect", resourceKind: "network", resourcePattern: "*", reason: "App session local provider fixture" });
const socket = createSocket(); await new Promise(done => socket.listen(0, "127.0.0.1", done)); const port = socket.address().port; await new Promise(done => socket.close(done));
const origin = `http://127.0.0.1:${port}`, checks = [], errors = [], failedRequests = [], initializedViews = new Set(), openedViews = new Map();
const appRequests = new Map();
let resourceListRequests = 0;
let log = "", browser, page, web;
const source = process.argv.includes("--source");
const child = spawn(process.execPath, [source ? "app/server/server.ts" : "build/server/server.js"], { cwd: workspace, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env,
  PINORY_HOME: home, PINORY_CACHE_DIR: join(root, "cache"), PINORY_RUNTIME_HOME: join(root, "runtime-home"), PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" } });
child.stdout.on("data", data => { log += data; }); child.stderr.on("data", data => { log += data; });
const check = name => { checks.push(name); console.log("PASS", name); };
async function wait(fn, detail = "condition", timeoutMs = 20000) { const deadline = Date.now() + timeoutMs; for (;;) { if (await fn()) return; assert.ok(Date.now() < deadline, `Timeout: ${detail}\n${log}`); await new Promise(done => setTimeout(done, 50)); } }
async function post(path, body, status = 200, token) {
  const response = await fetch(origin + path, { method: "POST", headers: { "content-type": "application/json", ...(token ? { "x-pinory-app-connection": token } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  const value = await response.json(); assert.equal(response.status, status, JSON.stringify(value)); return value;
}
try {
  await wait(async () => { try { return (await fetch(origin + "/api/auth/status")).ok; } catch { return false; } }, "server health");
  fetch = await ownerClient(origin);
  await saveVerificationLanguage(origin, fetch, "zh-CN");
  const policy = await fetch(origin + "/api/project-runtime-settings", { method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId, approvalMode: "trusted" }) });
  assert.equal(policy.status, 200, await policy.text());
  let webOrigin = origin;
  if (source) {
    process.env.PINORY_PORT = String(port);
    const vite = await import("vite");
    const config = { logLevel: "warn", cacheDir: join(root, "vite-cache"), build: { outDir: join(root, "dist") } };
    await vite.build(config);
    web = await vite.preview({ ...config, preview: { host: "127.0.0.1", port: 0 } });
    webOrigin = `http://127.0.0.1:${web.httpServer.address().port}`;
  }
  const viewport = { width: 1440, height: 1000 };
  browser = await chromium.launch(verificationBrowserLaunchOptions(viewport));
  page = await browser.newPage({ viewport, locale: "zh-CN" });
  await fetch.addBrowserSession(page.context()); page.setDefaultTimeout(20000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("websocket", socket => {
    if (new URL(socket.url()).pathname !== "/api/apps/events/ws") return;
    let token;
    socket.on("framesent", frame => {
      try { token = JSON.parse(String(frame.payload)).token ?? token; } catch { /* Ignore non-JSON frames. */ }
    });
    socket.on("framereceived", frame => {
      try {
        if (JSON.parse(String(frame.payload)).type === "ready" && token) initializedViews.add(token);
      } catch { /* Ignore non-JSON frames. */ }
    });
  });
  page.on("request", request => {
    if (new URL(request.url()).pathname.startsWith("/api/apps/")) {
      appRequests.set(request, { path: new URL(request.url()).pathname, started: Date.now() });
      if (appRequests.size > 60) appRequests.delete(appRequests.keys().next().value);
    }
    if (new URL(request.url()).pathname === "/api/apps/mcp" && request.postDataJSON()?.method === "resources/list") resourceListRequests++;
  });
  page.on("requestfinished", request => {
    const entry = appRequests.get(request);
    if (entry) entry.durationMs = Date.now() - entry.started;
  });
  page.on("requestfailed", request => {
    const entry = appRequests.get(request);
    if (entry) { entry.durationMs = Date.now() - entry.started; entry.failure = request.failure()?.errorText; }
  });
  page.on("response", async response => {
    const path = new URL(response.url()).pathname;
    const request = response.request();
    if (path === "/api/apps/open" && response.ok()) {
      const connection = await response.json();
      openedViews.set(connection.token, connection.instanceId);
    }
    if (path.startsWith("/api/apps/") && response.status() >= 400) {
      const body = await response.json().catch(() => ({}));
      failedRequests.push({ path, status: response.status(), error: body.error });
    }
  });
  await page.addInitScript(({ origin, projectId }) => {
    window.__appProtocol = [];
    window.__appClicks = [];
    for (const type of ["pointerdown", "pointerup", "click"]) document.addEventListener(type, event => {
      const target = event.target;
      window.__appClicks.push({ type, target: target.tagName, className: target.className,
        text: target.closest?.("button")?.textContent, x: event.clientX, y: event.clientY });
      if (window.__appClicks.length > 15) window.__appClicks.shift();
    }, true);
    window.addEventListener("message", event => {
      const message = event.data;
      if (!message || typeof message !== "object" || message.jsonrpc !== "2.0") return;
      window.__appProtocol.push({ method: message.method, name: message.params?.name, id: message.id,
        error: message.error?.message });
      if (window.__appProtocol.length > 40) window.__appProtocol.shift();
    });
    if (window !== window.top) return;
    localStorage.setItem("pinory.activeProjectId", projectId);
    const NativeEventSource = window.EventSource;
    window.EventSource = class extends NativeEventSource { constructor(url, options) { const target = new URL(url, location.href); super(origin + target.pathname + target.search, options); } };
  }, { origin: webOrigin, projectId });
  await page.goto(webOrigin); await page.locator(".new-button").click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await page.getByRole("button", { name: "打开 会话测试", exact: true }).click();
  const workspace = page.locator(".workspace");
  await workspace.waitFor({ state: "visible" });
  if (await workspace.getAttribute("data-workspace-layout") === "workbench") {
    await page.locator(".workspace.sidebar-hidden.chat-drawer-open").waitFor();
  }
  assert.equal(await page.locator(".chat-panel").isVisible(), true, "opening an App shows chat in the right column");
  let frame = await (await page.locator('.app-host-frame[title="会话测试"]').elementHandle()).contentFrame();
  await wait(async () => {
    const element = await page.locator('.app-host-frame[title="会话测试"]').elementHandle();
    frame = await element?.contentFrame() ?? frame;
    return frame.evaluate(() => Boolean(window.sessionApp)).catch(error => {
    if (error.message.includes("Execution context was destroyed")) return false;
    throw error;
    });
  // A disposable isolated project also prepares its first container/runtime.
  // Match the existing capability verifier's cold-start budget; subsequent
  // session transitions keep the normal 20-second deadline.
  }, "App view initialized", executionMode === "project-isolated" ? 120000 : 20000);
  await wait(async () => {
    const instanceId = await frame.evaluate(() => window.sessionApp.context().instanceId);
    return [...openedViews].some(([token, id]) => id === instanceId && initializedViews.has(token));
  }, "initial App event channel");
  await page.waitForTimeout(500);
  assert.equal(resourceListRequests, 0, "the first event connection does not trigger a redundant resource reload");
  const menu = page.getByRole("button", { name: "应用操作", exact: true });
  assert.equal(await menu.count(), 1);
  await menu.click();
  assert.deepEqual(await page.getByRole("menuitem").allTextContents(), ["刷新界面", "重载应用", "应用信息", "添加到主屏幕"]);
  await page.getByRole("menuitem", { name: "应用信息" }).click();
  const detailsDialog = page.getByRole("dialog", { name: "应用信息" });
  await detailsDialog.waitFor();
  const detailsText = await detailsDialog.innerText();
  assert.match(detailsText, /版本/);
  for (const technicalLabel of ["诊断信息", "运行实例", "操作记录", "原始错误详情", "修订号"]) assert.doesNotMatch(detailsText, new RegExp(technicalLabel));
  await page.getByRole("dialog").press("Escape");
  await menu.click(); await page.getByRole("menu").press("Escape");
  assert.equal(await page.getByRole("menu").count(), 0);
  assert.equal(await menu.evaluate(button => button === document.activeElement), true);
  await page.screenshot({ path: join(reportDir, "app-menu-desktop.png") });
  for (const action of ["刷新界面", "重载应用"]) {
    const previous = frame;
    await wait(async () => {
      const instanceId = await frame.evaluate(() => window.sessionApp.context().instanceId);
      return [...openedViews].some(([token, id]) => id === instanceId && initializedViews.has(token));
    }, "App event subscription/resource initialization");
    await menu.click(); await page.getByRole("menuitem", { name: action }).click();
    await wait(async () => {
      const element = await page.locator('.app-host-frame[title="会话测试"]').elementHandle();
      const candidate = await element?.contentFrame();
      if (!candidate || candidate === previous) return false;
      if (!await candidate.evaluate(() => Boolean(window.sessionApp)).catch(() => false)) return false;
      frame = candidate;
      return true;
    }, action + " initialized a replacement view");
    assert.equal(await page.locator(".app-host-error").count(), 0);
  }
  check("One compact App menu, details and explicit refresh/reload use the production shell");
  const context = () => frame.evaluate(() => window.sessionApp.context());
  async function createNewChat() {
    const button = page.locator(".new-button");
    if (!await button.isVisible()) {
      const theme = page.frameLocator("iframe.workspace-frontend").frameLocator("iframe");
      if (await workspace.getAttribute("data-workspace-layout") === "frontend") {
        await theme.getByRole("button", { name: "显示侧边栏", exact: true }).click();
      } else {
        await page.getByRole("button", { name: "显示侧边栏", exact: true }).click();
      }
    }
    await button.click();
  }
  const work = id => frame.evaluate(id => window.sessionApp.read(id), id);
  const history = async id => {
    const response = await fetch(origin + `/api/agent/${encodeURIComponent(id)}?projectId=${encodeURIComponent(projectId)}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "get_messages" })
    });
    const value = await response.json();
    assert.equal(response.status, 200, JSON.stringify(value));
    return value.data.messages;
  };
  async function completed(id) {
    let last;
    try { await wait(async () => { last = await work(id); assert.notEqual(last.status, "failed", last.error); return last.status === "completed"; }, "Agent completion"); }
    catch (error) { throw new Error(`${error.message}\nLast work: ${JSON.stringify(last)}`, { cause: error }); }
  }
  const blank = await context(); assert.equal(blank.sessionPending, true); assert.ok(blank.sessionId);
  const accepted = await frame.evaluate(() => window.sessionApp.ask("first app message"));
  const firstId = accepted._meta["pinory/sessionId"]; assert.equal(firstId, blank.sessionId);
  await completed(accepted._meta["pinory/requestId"]); await wait(async () => !(await context()).sessionPending, "blank promotion");
  assert.match(JSON.stringify(await history(firstId)), /first app message/);
  check("App first message creates the exact blank chat and promotes the production UI");

  const captured = await frame.evaluate(() => window.sessionApp.begin({ draft: "draft-at-start" })); assert.equal(captured.sessionId, firstId);
  await createNewChat();
  await wait(async () => (await context()).sessionPending && (await context()).sessionId !== firstId, "new chat B");
  const secondId = (await context()).sessionId;
  const delayed = await frame.evaluate(() => window.sessionApp.reply("delayed business result")); assert.equal(delayed._meta["pinory/sessionId"], firstId);
  await completed(delayed._meta["pinory/requestId"]);
  assert.equal((await context()).sessionId, secondId); assert.equal((await context()).sessionPending, true);
  assert.match(JSON.stringify(await history(firstId)), /delayed business result/);
  assert.match(JSON.stringify(provider.requests.at(-1).messages.filter(item => item.role === "user")), /draft-at-start/);
  const sessions = await (await fetch(origin + `/api/sessions?projectId=${projectId}`)).json(); assert.equal(sessions.sessions.some(item => item.id === secondId), false);
  check("Delayed result returns to A after New selects B; B stays blank and receives no history");
  await assert.rejects(frame.evaluate(() => window.sessionApp.reply("duplicate")), /unavailable/);
  check("The captured return address rejects duplicate replies");

  const next = await frame.evaluate(() => window.sessionApp.ask("new chat message")); assert.equal(next._meta["pinory/sessionId"], secondId); await completed(next._meta["pinory/requestId"]);
  assert.doesNotMatch(JSON.stringify(await history(secondId)), /delayed business result|draft-at-start/);
  check("Fresh App messages use B while the previous operation remains in A");

  const independent = await frame.evaluate(() => window.sessionApp.start("independent App work"));
  assert.ok(independent.sessionId !== firstId && independent.sessionId !== secondId);
  await completed(independent.id);
  assert.equal((await context()).sessionId, secondId);
  assert.doesNotMatch(JSON.stringify(await history(secondId)), /independent App work/);
  check("Independent App work stays in the App's own conversation");

  const held = await frame.evaluate(() => window.sessionApp.ask("hold-agent"));
  await wait(() => typeof releaseReply === "function", "held model stream");
  const closedCapture = await frame.evaluate(() => window.sessionApp.begin({ selected: "closed-view" }));
  const opened = await post("/api/apps/open", { projectId, key: "session-fixture:main" });
  // Locate the actual existing connection through the view URL (newly opening does not replace it).
  const instanceId = (await context()).instanceId;
  await createNewChat();
  await wait(async () => (await context()).sessionPending && (await context()).sessionId !== secondId, "new chat C");
  const thirdId = (await context()).sessionId;
  await page.getByRole("button", { name: "关闭 会话测试", exact: true }).click();
  releaseReply(); releaseReply = undefined;
  await wait(async () => !(await post(`/api/agent/${secondId}?projectId=${encodeURIComponent(projectId)}`, { type: "get_state" })).data.isStreaming, "closed-view Agent completion");
  assert.match(JSON.stringify(await history(secondId)), /hold-agent/);
  await page.locator(".sidebar").waitFor({ state: "visible" });
  await page.locator('.app-host-frame[title="会话测试"]').waitFor({ state: "hidden" });
  assert.equal(await page.locator(".right-panel").isVisible(), false, "closing the last App collapses the right panel");
  assert.equal(await page.locator(".message-list article.message").count(), 0);
  assert.equal(await page.locator(".composer-body textarea").isVisible(), true);
  const rejected = await fetch(origin + `/api/apps/view/${instanceId}/_api/missing`); assert.equal(rejected.status, 410);
  await post("/api/apps/agent", { originId: closedCapture.id, text: "closed view" }, 400, opened.token);
  await post("/api/apps/close", {}, 200, opened.token);
  assert.ok(thirdId && thirdId !== secondId); assert.ok(held._meta["pinory/requestId"]);
  check("Switching chats and closing the App leaves accepted work in B, releases unused origins and keeps C empty");

  // Exercise the production Files package with the same blank-chat contract.
  // Enable it here: its first dependency preparation belongs to the Files
  // scenario, not the unrelated session-fixture Agent requests above.
  const enableFiles = await fetch(origin + "/api/apps/availability", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId, key: "pinory-files:files", enabled: true, scope: "project" }) });
  assert.equal(enableFiles.status, 200, await enableFiles.text());
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "打开方式", exact: true }).click();
  await page.getByText("尚未设置默认打开方式。", { exact: true }).waitFor();
  await page.getByRole("button", { name: "关闭设置", exact: true }).click();
  writeFileSync(join(project, "analysis.txt"), "File context belongs to this operation.");
  // Closing the last App returns to the compact launcher; expand it before
  // opening a non-pinned built-in App.
  const allApps = page.getByRole("button", { name: "全部", exact: true });
  if (await allApps.count()) await allApps.click();
  await page.getByRole("button", { name: "打开 文件", exact: true }).click();
  const filesFrame = await (await page.locator('.app-host-frame[title="文件"]').elementHandle()).contentFrame();
  await filesFrame.getByText("analysis.txt", { exact: true }).dblclick();
  const chooser = page.getByRole("dialog", { name: "选择应用", exact: true });
  await chooser.getByRole("button", { name: "Files", exact: true }).click();
  await chooser.waitFor({ state: "hidden" });
  await page.screenshot({ path: join(reportDir, "files-before-analysis.png") });
  await filesFrame.getByRole("button", { name: "分析此文件", exact: true }).click();
  await filesFrame.getByText("分析已完成，可在会话中查看结果。", { exact: true }).waitFor();
  assert.match(JSON.stringify(await history(thirdId)), /analysis.txt/);
  await page.locator(".message-list").getByText("fixture-reply: 分析当前选中的文件，结合引用的草稿与文件内容说明。", { exact: true }).waitFor();
  assert.equal(await page.locator(".session-title-line strong").getByText("App 会话", { exact: true }).count(), 0);
  check("Production Files analysis captures the file context, creates C and receives even a fast completion");
  assert.deepEqual(errors, []);
  await page.screenshot({ path: join(reportDir, "sessions.png") });
  // Keep the resize after desktop mouse checks: external Chrome 148 paired
  // with Playwright 1.52 retains stale OOPIF hit-test bounds after emulation
  // resize. A separate minimal iframe reproduces it without any Pinory code.
  await page.setViewportSize({ width: 390, height: 844 });
  await menu.click();
  const bounds = await page.getByRole("menu").boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y + bounds.height <= 844);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(reportDir, "app-menu-mobile.png") });
  await page.getByRole("menu").press("Escape");
  check("Compact App menu remains within the mobile viewport without horizontal overflow");
  writeFileSync(join(reportDir, "report.json"), JSON.stringify({ passed: true, executionMode, checks, errors, failedRequests }, null, 2));
  rmSync(join(reportDir, "failure.log"), { force: true });
  rmSync(join(reportDir, "failure.png"), { force: true });
} catch (error) {
  await page?.getByRole("button", { name: "查看详情", exact: true }).first().click({ timeout: 1000 }).catch(() => {});
  const views = page ? await Promise.all(page.frames().map(async frame => ({
    body: await frame.locator("body").innerText().catch(() => "detached"),
    protocol: await frame.evaluate(() => window.__appProtocol).catch(() => undefined),
    clicks: await frame.evaluate(() => window.__appClicks).catch(() => undefined)
  }))) : [];
  writeFileSync(join(reportDir, "failure.log"), `${error.stack}\n${log}\n${JSON.stringify({ checks, errors, failedRequests, views,
    appRequests: [...appRequests.values()].map(({ started, ...entry }) => ({ ...entry, elapsedMs: Date.now() - started })), requests: provider.requests }, null, 2)}`);
  writeFileSync(join(reportDir, "report.json"), JSON.stringify({ passed: false, executionMode, checks, errors, failedRequests, failure: error.message }, null, 2));
  await page?.screenshot({ path: join(reportDir, "failure.png") }).catch(() => {});
  throw error;
}
finally {
  releaseReply?.(); await browser?.close();
  if (web) await new Promise(done => web.httpServer.close(done));
  child.kill();
  if (child.exitCode === null) await new Promise(done => { const timeout = setTimeout(done, 3000); child.once("exit", () => { clearTimeout(timeout); done(); }); });
  if (executionMode === "project-isolated") {
    const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
    await projectContainers.removeProject(project);
  }
  await provider.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
