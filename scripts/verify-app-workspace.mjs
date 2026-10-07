// Isolated integration verification: real App API/store and Vue UI, mock host
// business APIs, temporary App fixtures, no real sessions or model calls.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer as createSocketServer } from "node:net";
import { chromium } from "playwright";

const root = mkdtempSync(join(tmpdir(), "pinory-app-browser-"));
process.env.PINORY_HOME = join(root, "home");
mkdirSync(process.env.PINORY_HOME);
const projects = ["p1", "p2"].map(id => ({ id, name: `Fixture ${id}`, path: join(root, id), createdAt: new Date().toISOString() }));
const apps = Array.from({ length: 24 }, (_, i) => ({ id: `a${i}`, label: `协议测试 ${i + 1}`, icon: ["app", "document", "code", "image", "chart"][i % 5], entry: "ui/index.html", adapterVersion: 1,
  instanceScope: "project", storageVersion: 1, initialState: { value: "initial" },
  stateSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"], additionalProperties: false }, actions: [] }));
const fixtureCode = `
let snapshot, counter = 0, init, theme, responses = {}, events = [];
const input = document.querySelector('input');
const send = (method, payload) => { const id = 'r' + ++counter; parent.postMessage({type:'pinory-app-request', id, method, payload}, '*'); return id; };
window.addEventListener('message', e => {
  if (e.source !== parent) return;
  const m = e.data;
  if (m.type === 'pinory-app-init') { init=m; snapshot=m.snapshot; theme=m.theme; document.body.dataset.ready='true'; }
  if (m.type === 'pinory-app-response') { responses[m.id]=m; if(m.ok && m.result.revision !== undefined) snapshot=m.result; }
  if (m.type === 'pinory-app-event') { events.push(m.event); if(m.event.type==='state') snapshot=m.event.snapshot; if(m.event.type==='theme') theme=m.event.theme; }
});
input.addEventListener('input', () => send('dirty', {dirty:true}));
document.querySelector('#save').onclick=() => send('save',{state:{value:input.value},expectedRevision:snapshot.revision,requestId:'save'+ ++counter});
window.fixture = { send, responses, events, get snapshot(){return snapshot}, get init(){return init}, get theme(){return theme} };
`;
for (const project of projects) {
  const directory = join(project.path, ".pi", "apps", "protocol-fixture", "ui"); mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "..", "app.json"), JSON.stringify({ id: "protocol-fixture", version: "1", apps }));
  writeFileSync(join(project.path, ".pi", "settings.json"), JSON.stringify({ apps: { entries: { "protocol-fixture": { enabled: true } } } }));
  writeFileSync(join(directory, "index.html"), '<!doctype html><meta charset="utf-8"><label>Value <input></label><button id="save">Save</button><script type="module" src="./main.js"></script>');
  writeFileSync(join(directory, "main.js"), fixtureCode);
}
const { handleAppApi } = await import("../app/server/app-api.ts");
const { isAppViewPath, requiresApiAuthentication } = await import("../app/server/api-auth-policy.ts");
const { invalidateAppConnections, getAppConnection } = await import("../app/core/apps/service.ts");
const { installPluginHostApi } = await import("../app/core/plugin-host-api.ts");
const { clearSecurityRuntime } = await import("../app/core/security/runtime.ts");
const { createPiTodo } = await import("../resources/apps/pinory-tasks/runtime/lib/task-config.ts");
const { buildAppUis } = await import("./build-apps.mjs");
installPluginHostApi();
const { createServer } = await import("vite");
const { default: vue } = await import("@vitejs/plugin-vue");
const reportDir = resolve("reports/app-architecture-verification-2026-10-07"); mkdirSync(reportDir, { recursive: true });
const report = { verifiedAt: new Date().toISOString(), passed: false, viewports: [], checks: [], pageErrors: [], consoleErrors: [], unexpectedApis: [], externalRequests: [], modelRequests: 0, mockPrompts: 0, newSessionRequests: [], appOpens: 0, appCloses: 0, sessionStreams: 0 };
const sessions = Array.from({ length: 35 }, (_, i) => ({ id: `session-${i}`, projectId: "p1", title: `测试会话 ${i}`, time: "10:00", branch: "主线", depth: 0, name: `测试会话 ${i}`, firstMessage: `测试会话 ${i}`, path: join(root, `session-${i}.jsonl`),
  cwd: projects[0].path, createdAt: new Date().toISOString(), modifiedAt: new Date().toISOString(), messageCount: 1 }));
const messages = [{ id: "message", role: "user", text: "隔离测试聊天消息", time: "10:00", attachments: [] }];
let delayOpen = 0;
let saveDelay = 0;
let fileSaveDelay = 0;
const fileTexts = new Map(projects.map(project => [project.id, "fixture"]));
const filePreview = projectId => ({ path: join(projects.find(project => project.id === projectId).path, "fixture.txt"), name: "fixture.txt", kind: "text", language: "text", mime: "text/plain", content: fileTexts.get(projectId), size: Buffer.byteLength(fileTexts.get(projectId)) });
const fixturePng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
let imageDownloads = 0;
const json = (res, data, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
const readBody = async req => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return JSON.parse(Buffer.concat(chunks).toString() || "{}"); };
async function mockHost(req, res, next) {
  const url = new URL(req.url, "http://localhost"); const path = url.pathname;
  if (!path.startsWith("/api/")) { if (path === "/") res.setHeader("Set-Cookie", "fixture-login=yes; Path=/; SameSite=Lax"); return next(); }
  if (req.headers.origin === "null" && !isAppViewPath(path)) return json(res, { error: "Use App bridge" }, 403);
  if (path.startsWith("/api/apps/")) {
    if (requiresApiAuthentication(path) && !req.headers.cookie?.includes("fixture-login=yes")) return json(res, { error: "Unauthorized" }, 401);
    if (path.endsWith("/open")) { report.appOpens++; if (delayOpen) await new Promise(resolve => setTimeout(resolve, delayOpen)); }
    if (path.endsWith("/close")) report.appCloses++;
    if (path.endsWith("/save") && saveDelay) {
      // Let real SSE deliver the commit first, then delay the HTTP result.
      const end = res.end.bind(res); res.end = (...args) => { setTimeout(() => end(...args), saveDelay); return res; };
    }
    return handleAppApi({ request: req, response: res, url, readBody, findProject: id => projects.find(x => x.id === id) });
  }
  if (path === "/api/auth/status") return json(res, { authenticated: true, required: true, mode: "token" });
  if (path === "/api/bootstrap") return json(res, { health: { ok: true, status: "ready", agentDir: root }, projects, sessions, files: [], messages: [] });
  if (path === "/api/health") return json(res, { ok: true, status: "ready", agentDir: root });
  if (path === "/api/projects") return json(res, { projects });
  if (path === "/api/active-project") return json(res, { success: true });
  if (path === "/api/sessions") return json(res, { sessions: url.searchParams.get("projectId") === "p1" ? sessions : [] });
  if (/^\/api\/sessions\/[^/]+$/.test(path)) return json(res, { messages, messagePage: { messages, total: 1, limit: 100, hasMoreBefore: false }, filePath: sessions[0].path });
  if (/^\/api\/sessions\/[^/]+\/context$/.test(path)) return json(res, { entries: [], currentLeafId: "" });
  if (/^\/api\/agent\/[^/]+\/events$/.test(path)) {
    report.sessionStreams++; res.writeHead(200, { "content-type": "text/event-stream" }); res.write(": fixture\n\n"); return;
  }
  if (path === '/api/agent/new') {
    const body = await readBody(req);
    assert.equal(body.createOnly, true, 'session initialization itself must not invoke a model');
    assert.equal(Object.hasOwn(body, 'toolNames'), false, 'the runtime owns automatic tool selection');
    report.newSessionRequests.push(body);
    return json(res, { sessionId: 'fixture-new-session' });
  }
  if (/^\/api\/agent\/[^/]+$/.test(path)) {
    if (req.method === "GET") return json(res, { running: false });
    const body = await readBody(req);
    if (body.type === "get_tools" || body.type === "get_commands") return json(res, { success: true, data: [] });
    if (path === '/api/agent/fixture-new-session' && body.type === 'prompt') {
      report.mockPrompts++; return json(res, { success: true });
    }
    report.modelRequests++; return json(res, { error: "Model requests forbidden in verification" }, 403);
  }
  if (path === "/api/models") return json(res, { modelList: [{ id: "fixture", name: "Fixture", provider: "fixture" }], defaultModel: { provider: "fixture", modelId: "fixture" } });
  if (path === "/api/models-config") return json(res, { providers: [], capabilityModels: [], defaults: {} });
  if (path === "/api/resources") return json(res, { resources: [] });
  if (path === "/api/skills") return json(res, { skills: [] });
  if (path === "/api/capabilities") return json(res, { capabilities: [] });
  if (path === "/api/prompt-files") return json(res, { files: [] });
  if (path === "/api/config-summary") return json(res, { projectRoot: resolve("."), resourcesDir: join(root, "resources"), userDataDir: process.env.PINORY_HOME, agentDir: join(process.env.PINORY_HOME, ".pi"), projectDir: projects[0].path, directoryRestriction: "workspace", executionProfile: "trusted-local", approvalMode: "smart" });
  if (path === "/api/review") return json(res, { available: false, isRepository: false, files: [], groups: [], totals: { files: 0, additions: 0, deletions: 0 } });
  if (path.startsWith("/api/security/")) return json(res, { approvals: [], grants: [], runners: [], events: [] });
  if (path === "/api/project-files") return json(res, { files: [] });
  if (path === "/api/project-directory") {
    const directory = url.searchParams.get('path') || '';
    return json(res, { path: directory, entries: [{ path: directory ? `${directory}/fixture.txt` : 'fixture.txt', name: 'fixture.txt', type: 'file', size: 7 }], total: 1, hasMore: false });
  }
  if (path === "/api/file-preview") {
    const file = url.searchParams.get('path');
    if (file === 'safe.png' || file === 'large.png') return json(res, { path: file, name: file, kind: 'image', mime: 'image/png', size: fixturePng.length, width: file === 'large.png' ? 8000 : 1, height: file === 'large.png' ? 8000 : 1, imagePreviewBlocked: file === 'large.png' });
    return json(res, filePreview(url.searchParams.get("projectId")));
  }
  if (path === '/api/file-download') {
    assert.equal(url.searchParams.get('path'), 'safe.png', 'blocked image must never reach the image download endpoint');
    imageDownloads++; res.writeHead(200, { 'content-type': 'image/png' }); return res.end(fixturePng);
  }
  if (path === "/api/file-text") {
    const body = await readBody(req); assert.equal(body.path, "fixture.txt");
    fileTexts.set(body.projectId, body.content);
    const preview = filePreview(body.projectId);
    if (fileSaveDelay) await new Promise(resolve => setTimeout(resolve, fileSaveDelay));
    return json(res, { preview });
  }
  report.unexpectedApis.push({ path, method: req.method }); return json(res, { error: "Unmocked API" }, 404);
}
let server, browser, page;
async function vm(page, fn, arg) {
  return page.evaluate(({ fn, arg }) => { const instance = document.querySelector("#app").__vue_app__._instance.proxy; return new Function("vm", "arg", `return (${fn})(vm,arg)`)(instance, arg); }, { fn: fn.toString(), arg });
}
async function settled(page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
async function setAppEnabled(page, match, enabled) {
  await vm(page, async (v, { match, enabled }) => {
    const app = v.apps.find(a => match.renderer ? a.renderer === match.renderer : a.id === match.id);
    if (v.appProjectEnabled(app) !== enabled) v.toggleAppEnabled(app, 'project');
    await v.saveAppChanges();
  }, { match, enabled });
  assert.equal(await vm(page, v => v.appSaveStatus), '已保存并重载');
}
async function composerToolsFit(page, label) {
  await contained(page, '.composer-footer,.horizontal-tool-strip,.tool-strip-viewport', label);
  const { controls, height, arrows } = await page.locator('.composer-footer').evaluate(n => {
    const rect = button => {
      const r = button.getBoundingClientRect();
      return { title: button.title || button.textContent, x: r.x, right: r.right, y: r.y, height: r.height };
    };
    return {
      height: n.getBoundingClientRect().height,
      controls: Array.from(n.querySelectorAll('.tool-strip-content > button')).map(rect),
      arrows: Array.from(n.querySelectorAll('.tool-strip-arrow')).map(button => button.getBoundingClientRect().width)
    };
  });
  assert.ok(controls.length >= 7, `${label}: all message options remain available`);
  assert.ok(height <= 38, `${label}: tool strip must occupy only one compact row, got ${height}`);
  for (const width of arrows) assert.ok(width <= 18, `${label}: arrow wastes horizontal space`);
  for (let i = 0; i < controls.length; i++) {
    const r = controls[i], previous = controls[i - 1];
    if (previous) assert.ok(r.x >= previous.right - 1 && Math.abs(r.y - previous.y) <= 2, `${label}: toolbar controls overlap or wrap ${JSON.stringify([previous,r])}`);
  }
}
async function revealComposerControl(page, selector) {
  const button = page.locator(`.composer-footer ${selector}`);
  await button.evaluate(n => {
    const viewport = n.closest('.tool-strip-viewport');
    const r = n.getBoundingClientRect(), v = viewport.getBoundingClientRect();
    if (r.x < v.x) viewport.scrollLeft -= v.x - r.x;
    else if (r.right > v.right) viewport.scrollLeft += r.right - v.right;
  });
  await settled(page);
  return button;
}
async function verifyArrowNavigation(page, label) {
  const viewport = page.locator('.tool-strip-viewport');
  const overflow = await viewport.evaluate(n => n.scrollWidth > n.clientWidth + 1);
  if (!overflow) {
    assert.equal(await page.locator('.tool-strip-arrow').count(), 0, `${label}: no arrows when content fits`);
    return;
  }
  await viewport.evaluate(n => n.scrollLeft = 0); await settled(page);
  const left = page.getByRole('button', { name: '向左滚动工具栏', exact: true });
  const right = page.getByRole('button', { name: '向右滚动工具栏', exact: true });
  assert.equal(await left.isVisible(), false, `${label}: beginning hides left arrow`);
  for (let i = 0; i < 20 && await right.isVisible(); i++) {
    await right.click();
    await page.waitForTimeout(350);
  }
  assert.equal(await right.isVisible(), false, `${label}: end hides right arrow`);
  const atEnd = await viewport.evaluate(n => n.scrollWidth - n.clientWidth - n.scrollLeft);
  assert.ok(atEnd <= 1, `${label}: click navigation reaches the end`);
  for (let i = 0; i < 20 && await left.isVisible(); i++) {
    await left.click();
    await page.waitForTimeout(350);
  }
  assert.equal(await left.isVisible(), false, `${label}: click navigation returns to the beginning`);
  assert.ok(await viewport.evaluate(n => n.scrollLeft <= 1));
}
async function frameReady(frame, predicate, arg) {
  const deadline = Date.now() + 30000;
  // Playwright's waitForFunction uses eval inside the document. Evaluate each
  // predicate via DevTools instead, retaining the production App CSP.
  while (!(await frame.evaluate(predicate, arg))) {
    assert.ok(Date.now() < deadline, `App predicate timed out: ${predicate}`);
    await new Promise(resolve => setTimeout(resolve, 40));
  }
}
async function contained(page, selector, label) {
  const rects = await page.locator(selector).evaluateAll(nodes => nodes.filter(n => n.checkVisibility()).map(n => {
    const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight };
  }));
  assert.ok(rects.length, `${label}: ${selector} visible`);
  for (const r of rects) assert.ok(r.x >= -1 && r.y >= -1 && r.right <= r.vw + 1 && r.bottom <= r.vh + 1, `${label}: ${selector} ${JSON.stringify(r)}`);
  return rects;
}
async function currentFrame(page) {
  const element = page.locator('.app-host:visible iframe'); await element.waitFor();
  const frame = await (await element.elementHandle()).contentFrame();
  await frameReady(frame, () => document.body.dataset.ready === "true"); return frame;
}
try {
  await buildAppUis();
  const fixturePort = await new Promise((resolve, reject) => {
    const socket = createSocketServer(); socket.once('error', reject);
    socket.listen(0, '127.0.0.2', () => { const port = socket.address().port; socket.close(() => resolve(port)); });
  });
  server = await createServer({ root: resolve("."), configFile: false, cacheDir: join(root, ".vite"), optimizeDeps: { entries: ["index.html"], noDiscovery: true, include: ["vue", "markdown-it"] }, plugins: [vue(), { name: "isolated-app-fixture", configureServer(server) { server.middlewares.use((req, res, next) => { void mockHost(req, res, next).catch(e => json(res, { error: e.message }, 500)); }); } }],
    server: { host: "127.0.0.2", port: fixturePort, strictPort: true, watch: { ignored: ["**/reports/**", "**/userdata/**"] } } });
  // This loopback alias keeps the UI's fixed development SSE port out of the
  // fixture, so every request stays inside this isolated temporary server.
  await server.listen(); const origin = `http://127.0.0.2:${server.httpServer.address().port}`;
  assert.equal((await fetch(origin, { signal: AbortSignal.timeout(30000) })).status, 200, 'fixture server responds before browser navigation');
  const executablePath = [process.env.PINORY_VERIFY_BROWSER, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", chromium.executablePath()].filter(Boolean).find(existsSync);
  browser = await chromium.launch({ headless: true, args: ["--no-proxy-server", "--window-size=1600,1200"], ...(executablePath ? { executablePath } : {}) });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(keys => { if (window !== window.top) return; localStorage.setItem("pinory.activeProjectId", "p1"); localStorage.setItem("pinory.pinnedApps.p1", JSON.stringify(keys)); }, apps.map(x => `protocol-fixture:${x.id}`));
  await context.route("**/*", route => {
    if (new URL(route.request().url()).origin !== origin) { report.externalRequests.push(route.request().url()); return route.abort(); }
    return route.continue();
  });
  page = await context.newPage(); page.setDefaultTimeout(30000);
  page.on("pageerror", e => report.pageErrors.push(e.stack || e.message));
  page.on("console", msg => { if (msg.type() === "error") report.consoleErrors.push(msg.text()); });
  console.log("Isolated server and browser ready");
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.locator(".app-list-row").first().waitFor();
  if (!process.env.PINORY_VERIFY_TASKS_ONLY) {
  assert.equal(await page.locator('.apps-view-list').count(), 1);
  await page.getByRole('button', { name: '切换为图标视图', exact: true }).click();
  assert.equal(await page.locator('.apps-view-icons .app-list-row').count(), 24);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.apps-view-icons .app-list-row').first().waitFor();
  await page.getByRole('button', { name: '切换为列表视图', exact: true }).click();
  report.checks.push('single-button list/icon views and reload persistence');
  console.log("Isolated UI initialized");
  const input = page.locator(".composer textarea"); await input.fill("保留草稿与选区");
  await input.evaluate(n => { window.originalComposer=n; window.originalChat=document.querySelector('.chat-panel'); n.setSelectionRange(2,5); });
  const streams = report.sessionStreams;
  const heights = await page.locator(".sidebar-lists").evaluate(n => Array.from(n.children).map(c => c.getBoundingClientRect().height));
  assert.ok(Math.abs(heights[0] - heights[1]) <= 2, JSON.stringify(heights));
  for (const selector of [".sessions-list", ".apps-list"]) {
    assert.ok(await page.locator(selector).evaluate(n => { n.scrollTop=50; return n.scrollTop > 0; }), `${selector} independently scrolls`);
  }
  const initialSessionHeight = heights[0];
  await vm(page, v => v.isAppsExpanded = false); await settled(page);
  assert.ok((await page.locator(".sessions-section").boundingBox()).height > initialSessionHeight);
  await vm(page, v => v.isAppsExpanded = true);
  await vm(page, async v => await v.openApp(v.apps.find(a => a.id === 'a0')));
  let frame = await currentFrame(page);
  assert.equal(await frame.evaluate(() => Object.hasOwn(fixture.init, "token")), false);
  assert.equal(await frame.evaluate(() => { try { return parent.document.body !== null; } catch { return false; } }), false);
  assert.equal(await frame.evaluate(() => { try { localStorage.setItem('x','x'); return true; } catch { return false; } }), false);
  // Module load and bridge above ran with authentication required and an opaque origin.
  await frame.locator("input").fill("first draft"); await frame.locator("#save").click();
  await frameReady(frame, () => fixture.snapshot.revision === 1);
  await vm(page, async v => await v.openApp(v.apps.find(a => a.id === 'a1'))); await currentFrame(page);
  await page.locator(".app-tab").first().locator("button").first().click();
  frame = await currentFrame(page); assert.equal(await frame.locator("input").inputValue(), "first draft");
  await frame.locator("input").fill("unsaved draft");
  await page.getByRole("button", { name: "关闭 协议测试 1", exact: true }).click();
  await page.getByRole("alertdialog").waitFor(); await page.getByRole("button", { name: "返回应用", exact: true }).click();
  assert.equal(await frame.locator("input").inputValue(), "unsaved draft");
  // Ignore host-window messages that forge an App request.
  const beforeForgery = await vm(page, v => v.appTabs.flatMap(t => t.connection ? [t.connection] : [])[0].snapshot.revision);
  await page.evaluate(() => window.postMessage({ type:'pinory-app-request', id:'forged', method:'save', payload:{expectedRevision:1,requestId:'forged',state:{value:'forged'}} }, '*'));
  await settled(page); assert.equal(await vm(page, v => v.appTabs.flatMap(t => t.connection ? [t.connection] : [])[0].snapshot.revision), beforeForgery);
  // A delayed successful save must not clear newer edits, nor roll back a newer SSE snapshot.
  saveDelay=350; await frame.locator("#save").click();
  await frameReady(frame, () => fixture.snapshot.revision === 2);
  await frame.locator("input").fill("new edit during save");
  const token = await vm(page, v => v.appTabs.flatMap(t => t.connection ? [t.connection] : [])[0].token);
  const external = await context.request.post(`${origin}/api/apps/save`, { headers: { "x-pinory-app-connection": token }, data: { expectedRevision: 2, requestId: "external", state: { value: "external" } } }); assert.equal(external.status(),200);
  await frameReady(frame, () => fixture.snapshot.revision === 3);
  await page.waitForTimeout(420); saveDelay=0;
  assert.equal(await vm(page, v => v.appDirty[v.appTabs.flatMap(t => t.connection ? [t.connection] : [])[0].token]), true);
  assert.equal(await vm(page, v => v.appTabs.flatMap(t => t.connection ? [t.connection] : [])[0].snapshot.revision), 3, "late HTTP result must not roll back newer SSE");
  assert.equal(await frame.evaluate(() => fixture.snapshot.revision), 3);
  const conflictId = await frame.evaluate(() => fixture.send("save", { expectedRevision: 1, requestId: "conflict", state: { value: "old" } }));
  await frameReady(frame, id => fixture.responses[id]?.status === 409, conflictId);
  assert.equal(await frame.evaluate(id => fixture.responses[id].snapshot.revision, conflictId), 3);
  await vm(page, v => v.toggleTheme()); await frameReady(frame, () => fixture.theme === "dark");
  assert.equal(report.sessionStreams, streams, "opening Apps must not start extra session streams");
  report.checks.push("cookie-authenticated opaque module and bridge", "token/DOM/storage isolation", "forged source ignored", "drafts across tabs", "dirty close and late save", "external state and conflict", "theme", "one session stream", "sidebar equal independent scroll areas");
  console.log("App protocol and sidebar verified");

  for (const [width,height] of [[1440,1000],[1024,768],[720,900],[430,932],[390,844],[360,800],[320,568],[844,390]]) {
    await page.setViewportSize({width,height}); await settled(page);
    await vm(page, v => v.selectRightPanelTab("chat")); await settled(page);
    await contained(page, ".app-workspace-tabs", `${width} App header`);
    await contained(page, ".chat-panel,.chat-topbar,.composer,.composer-submit-row", `${width} chat`);
    await composerToolsFit(page, `${width} tools`);
    const savedSummary = await vm(page, v => v.gitReviewSummary);
    await vm(page, v => { v.gitReviewSummary = { repository: {}, files: Array.from({length:42}, () => ({})), additions:12345, deletions:6789 }; });
    await settled(page); await composerToolsFit(page, `${width} tools with Git changes`);
    await vm(page, (v, summary) => { v.gitReviewSummary = summary; }, savedSummary);
    await page.locator('.session-actions-menu summary').click();
    await contained(page, '.session-actions-list,.session-actions-list button', `${width} session menu`);
    await page.locator('.session-actions-menu summary').press('Escape');
    assert.equal(await page.locator('.session-actions-menu').evaluate(n => n.open), false);
    assert.equal(await page.getByRole('button', { name: /工具预设/ }).count(), 0);
    for (const title of ['选择 Skill 或能力','切换模型','切换思考等级','功能模型']) {
      const control = await revealComposerControl(page, `button[title="${title}"]`);
      await control.click();
      await contained(page,'.composer-detached-popover:visible',`${width} ${title}`);
      assert.equal(await page.locator('.composer-detached-popover').evaluate(n => n.closest('.tool-strip-viewport') === null), true, 'menu escapes scroll clipping');
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.composer-detached-popover').count(), 0);
      assert.equal(await control.evaluate(n => document.activeElement === n), true, 'Escape restores the trigger focus');
    }
    await verifyArrowNavigation(page, `${width} tools`);
    await vm(page, v => { v.compactStatus='总结状态仍然可见'; v.isStreaming=true; }); await settled(page);
    await revealComposerControl(page, '.stop-inline-button');
    await contained(page,'.composer-compact-feedback,.stop-inline-button',`${width} generation controls`);
    assert.equal(await page.locator('.stop-inline-button').evaluate(n => n.closest('details')===null),true);
    await vm(page, v => { v.compactStatus=''; v.isStreaming=false; }); await settled(page);
    await page.locator('.tool-strip-viewport').evaluate(n => n.scrollLeft = 0); await settled(page);
    assert.equal(await page.locator(".chat-panel").count(), 1);
    assert.equal(await input.inputValue(), "保留草稿与选区");
    assert.equal(await input.evaluate(n => n === window.originalComposer && document.querySelector('.chat-panel') === window.originalChat), true);
    const rects = await page.locator(".chat-topbar,.message-list,.composer-shell").evaluateAll(nodes => nodes.map(n => { const r=n.getBoundingClientRect(); return {y:r.y,bottom:r.bottom}; }));
    assert.ok(rects[0].bottom <= rects[1].y+1 && rects[1].bottom <= rects[2].y+1, `${width} composer overlap: ${JSON.stringify(rects)}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (await vm(page, v => v.isAppDrawerMode)) {
      await vm(page, v => v.toggleSidebar()); await settled(page);
      assert.equal(await page.locator(".chat-panel").isVisible(), false);
      await vm(page, v => v.selectRightPanelTab("chat")); await settled(page);
      assert.equal(await vm(page, v => v.isSidebarOpen), false);
      await page.locator('.chat-panel .right-panel-tabs').getByRole('button',{name:'审核',exact:true}).click();
      assert.equal(await page.locator('.chat-panel').isVisible(),false);
      await contained(page,'.right-panel',`${width} review`);
      await page.locator('.right-panel > .right-panel-tabs').getByRole('button',{name:'对话',exact:true}).click();
    }
    if ([1440,390,320].includes(width)) await page.screenshot({path:join(reportDir,`workspace-${width}.png`)});
    report.viewports.push({width,height,passed:true});
    console.log(`Viewport ${width}x${height} verified`);
  }
  await page.setViewportSize({width:1440,height:1000});
  for (const width of [320,380,440]) {
    await vm(page,(v,w) => { v.rightPanelWidth=w; v.isSidebarVisible=false; },width); await settled(page);
    await contained(page,'.composer,.chat-topbar',`right column ${width}`);
    await composerToolsFit(page, `right column ${width}`);
  }
  assert.deepEqual(await input.evaluate(n => [n.selectionStart,n.selectionEnd]), [2,5]);
  await page.setViewportSize({width:390,height:844});
  await vm(page, v => { v.selectRightPanelTab("chat"); v.openDialog('skillManager'); }); await settled(page);
  await page.locator('.extension-category-tabs').getByRole('button',{name:'应用',exact:true}).click();
  await page.locator('.dialog > header').getByRole('button',{name:'关闭',exact:true}).click();
  await page.setViewportSize({width:1440,height:1000}); await settled(page);
  report.checks.push("same chat DOM, draft and selection", "mobile mutually exclusive drawers", "no input overlap", "320-440 right columns", "session/more menus, summary feedback and stop controls");

  // Extension management and the relocated existing file workspace.
  await vm(page,v => { v.isSidebarVisible=true; v.openDialog('skillManager'); });
  await page.locator('.extension-category-tabs').waitFor();
  for(const name of ['应用','插件','Skill']) await page.locator('.extension-category-tabs').getByRole('button',{name,exact:true}).click();
  await page.locator('.extension-category-tabs').getByRole('button',{name:'应用',exact:true}).click();
  // The system Files App owns its configuration, while using the shared form.
  await vm(page,v => v.selectApp(v.apps.find(a => a.renderer === 'files')));
  const hiddenFiles = page.locator('.plugin-config-field').filter({hasText:'默认显示隐藏文件'}).locator('input[type=checkbox]');
  await hiddenFiles.check();
  await page.getByRole('button',{name:'保存并重载',exact:true}).click();
  await page.getByText('已保存并重载',{exact:true}).waitFor();
  assert.equal(await vm(page,v => v.apps.find(a => a.renderer === 'files').config.effective.showHiddenFiles),true);
  await vm(page,v => { v.appConfigScope='global'; });
  assert.equal(await hiddenFiles.isChecked(),false,'project setting must not change global config');
  await vm(page,v => { v.appConfigScope='project'; });
  await page.screenshot({path:join(reportDir,'files-app-settings-1440.png')});
  await hiddenFiles.uncheck();
  await page.getByRole('button',{name:'保存并重载',exact:true}).click();
  await page.getByText('已保存并重载',{exact:true}).waitFor();
  report.checks.push('independent App settings page, shared form, real save and project/global separation');
  await vm(page,v => { v.togglePinnedApp(v.apps.find(a => a.id === 'a0')); v.closeDialog(); });
  assert.equal(await page.locator('.app-list-row').count(),23);
  await vm(page,v => v.togglePinnedApp(v.apps.find(a => a.id === 'a0'))); assert.equal(await page.locator('.app-list-row').count(),24);
  await vm(page,v => { v.selectRightPanelTab('review'); v.isAllAppsOpen=true; });
  const sandboxOpens = report.appOpens;
  await page.getByRole('button', { name:'打开 文件', exact:true }).click();
  await page.locator('.native-file-app .file-list-row').waitFor();
  await page.getByRole('button', { name:'打开 文件', exact:true }).click();
  assert.equal(await page.locator('.app-tab').count(), 3, 'native open deduplicates');
  assert.equal(report.appOpens, sandboxOpens + 1, 'File opens through the unified App connection');
  assert.equal(await vm(page, v => v.appTabs.flatMap(t => t.connection ? [t.connection] : []).length), 3);
  assert.equal(await page.locator('.settings-nav button').filter({hasText:'文件'}).count(), 0);
  await page.getByRole('button',{name:'新建文件',exact:true}).click();
  await page.locator('.file-operation-dialog input').fill('pending-file.txt');
  await page.getByRole('button',{name:'关闭 文件',exact:true}).click();
  await page.getByRole('alertdialog').waitFor();
  await page.getByRole('button',{name:'返回应用',exact:true}).click();
  assert.equal(await page.locator('.file-operation-dialog input').inputValue(),'pending-file.txt');
  await page.locator('.file-operation-dialog header button').click();
  assert.equal(await vm(page,v => v.appDirty[v.activeAppTab.id]),false);
  await vm(page,v => { v.togglePinnedApp(v.apps.find(a => a.renderer === 'files')); v.isAllAppsOpen=false; });
  for (const view of ['list','icons']) {
    if (await vm(page,v => v.appListView) !== view) await page.locator('.apps-view-button').click();
    await page.locator('.apps-list').evaluate(n => n.scrollTop=0);
    await contained(page, '.apps-section,.apps-list', `desktop ${view}`);
    await page.screenshot({path:join(reportDir,`apps-${view}-1440.png`)});
  }
  await vm(page,v => v.toggleTheme());
  for (const view of ['list','icons']) {
    if (await vm(page,v => v.appListView) !== view) await page.locator('.apps-view-button').click();
    await page.screenshot({path:join(reportDir,`apps-${view}-light-1440.png`)});
  }
  await vm(page,v => v.toggleTheme());
  await page.locator('.native-file-app .file-list-row').dblclick();
  const filePanel = page.locator('.native-file-app .right-panel-preview');
  await filePanel.locator('pre').filter({hasText:'fixture'}).waitFor();
  await filePanel.locator('button[title="编辑文本"]').click();
  const fileEditor = filePanel.locator('textarea');
  await fileEditor.fill('edited fixture');
  await fileEditor.evaluate(n => window.originalFileEditor=n);
  await page.locator('.app-tab').getByRole('button',{name:'协议测试 2',exact:true}).click();
  assert.equal(await filePanel.isVisible(), false);
  await page.locator('.app-tab').filter({hasText:'文件'}).locator('button').first().click();
  assert.equal(await fileEditor.inputValue(), 'edited fixture');
  assert.equal(await fileEditor.evaluate(n => n===window.originalFileEditor), true);
  await page.getByRole('button',{name:'关闭 文件',exact:true}).click();
  await page.getByRole('alertdialog').waitFor();
  await page.getByRole('button',{name:'返回应用',exact:true}).click();
  await filePanel.locator('button[title="关闭预览"]').click();
  await page.getByRole('alertdialog',{name:'文件有未保存的修改'}).waitFor();
  await page.getByRole('button',{name:'返回编辑',exact:true}).click();
  assert.equal(await fileEditor.inputValue(), 'edited fixture');
  fileSaveDelay=250;
  const saved = page.waitForResponse(response => response.url().endsWith('/api/file-text'));
  await filePanel.locator('button[title="保存"]').click();
  await fileEditor.fill('new edit during file save');
  await saved; await settled(page); fileSaveDelay=0;
  assert.equal(await fileEditor.inputValue(), 'new edit during file save');
  assert.equal(await vm(page,v => v.appDirty[v.activeAppTab.id]), true);
  await filePanel.locator('button[title="保存"]').click();
  await filePanel.locator('pre').filter({hasText:'new edit during file save'}).waitFor();
  assert.equal(await vm(page,v => v.appDirty[v.activeAppTab.id]), false);
  for (const [width,height] of [[1440,1000],[720,900],[390,844],[320,568]]) {
    await page.setViewportSize({width,height}); await settled(page);
    await contained(page,'.native-file-app,.native-file-app .right-panel-preview,.native-file-app .right-panel-preview-head button',`${width} native files`);
    if(width===1440) assert.equal(await page.locator('.native-file-app .file-workspace').isVisible(),true);
    else assert.equal(await page.locator('.native-file-app .file-workspace').isVisible(),false);
    if(width===1440) await contained(page,'.native-file-app .file-list-head > *, .native-file-app .file-list-row > *','desktop file columns');
    await page.screenshot({path:join(reportDir,`files-${width}.png`)});
  }
  await filePanel.locator('button[title="关闭预览"]').click();
  await page.locator('.native-file-app .file-workspace').waitFor();
  await contained(page,'.native-file-app .file-workspace','mobile return to file list');
  await contained(page,'.native-file-app .file-list-head > *, .native-file-app .file-list-row > *','mobile file columns');
  await page.screenshot({path:join(reportDir,'files-list-320.png')});
  await contained(page,'.native-file-app .file-list-row-actions > *','mobile inline file actions');
  await page.setViewportSize({width:1440,height:1000}); await settled(page);
  await vm(page,v => v.selectRightPanelTab("chat")); await settled(page);
  const withRightColumn = (await page.locator('.app-workspace-panel').boundingBox()).width;
  await page.locator('.app-workspace-tabs .right-panel-toggle').click(); await settled(page);
  assert.equal(await page.locator('.chat-panel').isVisible(),false);
  assert.equal(await page.locator('.right-panel-resizer').count(),0);
  assert.ok((await page.locator('.app-workspace-panel').boundingBox()).width > withRightColumn + 300);
  await page.locator('.app-workspace-tabs .right-panel-toggle').click(); await settled(page);
  assert.equal(await page.locator('.chat-panel').isVisible(),true);
  await vm(page,v => { v.activeAppTab.navigation = { path:'nested', type:'folder', revision:(v.activeAppTab.navigation?.revision ?? 0)+1 }; });
  await page.locator('.file-breadcrumbs').getByRole('button',{name:'nested',exact:true}).waitFor();
  await page.locator('.file-root-button').click();
  await page.locator('.file-breadcrumbs').getByRole('button',{name:'nested',exact:true}).waitFor({state:'detached'});
  await vm(page,v => { v.activeAppTab.navigation = { path:'safe.png', type:'file', revision:(v.activeAppTab.navigation?.revision ?? 0)+1 }; });
  const safeImage = page.locator('.native-file-app .preview-image-button img'); await safeImage.waitFor();
  await page.waitForFunction(() => document.querySelector('.native-file-app img')?.naturalWidth === 1);
  assert.equal(imageDownloads,1);
  await page.locator('.app-tab').getByRole('button',{name:'协议测试 2',exact:true}).click();
  assert.equal(await page.locator('.native-file-app img').count(),0,'inactive File App unloads its decoded image');
  await page.locator('.app-tab').filter({hasText:'文件'}).locator('button').first().click(); await safeImage.waitFor();
  await page.waitForFunction(() => document.querySelector('.native-file-app img')?.naturalWidth === 1);
  const downloadsBeforeBlocked = imageDownloads;
  await vm(page,v => { v.activeAppTab.navigation = { path:'large.png', type:'file', revision:(v.activeAppTab.navigation?.revision ?? 0)+1 }; });
  await page.locator('.native-file-app .preview-large-file').waitFor();
  assert.equal(await page.locator('.native-file-app img').count(),0);
  assert.equal(imageDownloads,downloadsBeforeBlocked,'compressed large image does not load');
  assert.equal(await page.locator('.right-panel-tabs').getByRole('button',{name:'资源',exact:true}).count(),0);
  await filePanel.locator('button[title="关闭预览"]').click();
  report.checks.push('right column close/reopen releases space', 'explicit root navigation', 'File App receives folder and preview navigation', 'safe image loads on demand and unloads across tabs', 'compressed large image never downloads', 'no duplicate Resources view');
  await page.setViewportSize({width:320,height:568}); await settled(page);
  await vm(page,v => v.toggleSidebar()); await settled(page);
  for(const view of ['list','icons']) {
    if (await vm(page,v => v.appListView) !== view) await page.locator('.apps-view-button').click();
    await page.locator('.apps-list').evaluate(n => n.scrollTop=0);
    await contained(page,'.apps-section,.apps-list','mobile app views');
    await page.screenshot({path:join(reportDir,`apps-${view}-320.png`)});
  }
  await vm(page,v => v.toggleSidebar());
  await page.getByRole('button',{name:'关闭文件',exact:true}).click();
  await page.setViewportSize({width:1440,height:1000}); await settled(page);
  report.checks.push('extension categories and immediate pin updates', 'unified App catalog and connection deduplication', 'file drafts across tabs and dirty close/preview guards', 'file operation form dirty close protection', 'file save retains newer edits', 'file App desktop columns, 720/390/320 preview and mobile return', 'desktop and mobile list/icon screenshots');

  // Disable an active App through real availability API and assert immediate invalidation.
  await setAppEnabled(page,{id:'a0'},false);
  await page.waitForFunction(() => document.querySelectorAll('.app-tab').length===0);
  assert.throws(() => getAppConnection(token));
  await vm(page,async v => await v.closeApp(v.activeAppKey,true));
  assert.equal(await page.locator('.app-tab').count(),0);
  assert.equal(await input.evaluate(n => n===window.originalComposer),true);
  // Native availability and project changes follow the same workspace lifecycle.
  await vm(page,async v => await v.openApp(v.apps.find(a => a.renderer === 'files')));
  await page.locator('.native-file-app').waitFor();
  await setAppEnabled(page,{renderer:'files'},false);
  assert.equal(await page.locator('.native-file-app').count(),0);
  await setAppEnabled(page,{renderer:'files'},true);
  await vm(page,async v => await v.openApp(v.apps.find(a => a.renderer === 'files')));
  await page.locator('.native-file-app').waitFor();
  // Switching projects while open is pending releases its late connection.
  delayOpen=250;
  const opensBefore=report.appOpens, closesBefore=report.appCloses;
  await setAppEnabled(page,{id:'a0'},true);
  await vm(page,v => { void v.openApp(v.apps.find(a => a.id==='a2')); void v.openApp(v.apps.find(a => a.id==='a2')); });
  await vm(page,async v => await v.selectProject('p2'));
  await page.waitForTimeout(400); delayOpen=0;
  assert.equal(report.appOpens,opensBefore+1,"deduplicated open");
  assert.ok(report.appCloses>closesBefore,"late open connection released");
  assert.equal(await page.locator('.app-tab').count(),0);
  assert.equal(await page.locator('.app-list-row').count(),1,'new project defaults to the native pinned App');
  await page.getByRole('button',{name:'打开 文件',exact:true}).click();
  await page.locator('.native-file-app .file-list-row').waitFor();
  await page.locator('.native-file-app .file-list-row').dblclick();
  await page.locator('.native-file-app pre').filter({hasText:'fixture'}).waitFor();
  await page.getByRole('button',{name:'关闭 文件',exact:true}).click();
  assert.equal(await page.locator('.app-tab').count(),0);
  report.checks.push("availability invalidation for native and sandbox", "last App restores chat", "deduplicated opens and late project cleanup", 'native project isolation and default pin');

  // Verify the native touch scroller and automatic new-session tool selection
  // in a fresh context. All session and prompt responses remain local fixtures.
  const touchContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await touchContext.addInitScript(() => localStorage.setItem('pinory.activeProjectId', 'p1'));
  await touchContext.route('**/*', route => {
    if (new URL(route.request().url()).origin !== origin) { report.externalRequests.push(route.request().url()); return route.abort(); }
    return route.continue();
  });
  const touchPage = await touchContext.newPage();
  touchPage.on('pageerror', error => report.pageErrors.push(error.message));
  await touchPage.goto(origin, { waitUntil: 'domcontentloaded' });
  await touchPage.locator('.tool-strip-viewport').waitFor();
  await settled(touchPage);
  await composerToolsFit(touchPage, 'native touch');
  const touchScroller = touchPage.locator('.tool-strip-viewport');
  const touchBox = await touchScroller.boundingBox();
  const cdp = await touchContext.newCDPSession(touchPage);
  const y = touchBox.y + touchBox.height / 2, x = touchBox.x + touchBox.width - 20;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 6; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - i * 24, y }] });
    await touchPage.waitForTimeout(25);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await touchPage.waitForTimeout(250);
  assert.ok(await touchScroller.evaluate(n => n.scrollLeft > 40), 'a real touch swipe scrolls the tool strip');
  const vertical = await touchPage.evaluate(() => scrollY);
  assert.equal(vertical, 0, 'horizontal swipe does not scroll the document');
  const modelControl = await revealComposerControl(touchPage, 'button[title="切换模型"]');
  await modelControl.tap();
  await contained(touchPage, '.composer-detached-popover', 'touch model menu');
  // The detached layer intentionally owns pointer events, so tap its backdrop
  // instead of targeting an element underneath it.
  await touchPage.locator('.composer-popover-layer').tap({ position: { x: 2, y: 2 } });
  assert.equal(await touchPage.locator('.composer-detached-popover').count(), 0, 'tap outside closes the menu');
  await vm(touchPage, v => v.createNewSession());
  await touchPage.locator('.composer textarea').fill('自动工具初始化验证');
  await vm(touchPage, async v => await v.submitPrompt());
  assert.equal(report.newSessionRequests.length, 1);
  assert.equal(report.mockPrompts, 1);
  await touchPage.screenshot({ path: join(reportDir, 'composer-touch-390.png') });
  await touchContext.close();
  report.checks.push('single-row overflow and compact click arrows across all viewports', 'all four menus escape clipping and Escape restores focus', 'native touch swipe and outside-tap dismissal', 'new sessions delegate tool selection to the runtime');
  }

  // The shipped task UI and its RPC run unchanged against temporary project data.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await vm(page, async v => { await v.selectProject('p1'); v.isAllAppsOpen = true; });
  assert.equal(await vm(page, v => v.apps.find(a => a.key === 'pinory-tasks:tasks')?.available), true);
  await page.getByRole('button', { name: '打开 任务', exact: true }).click();
  const taskFrame = await (await page.locator('.app-host:visible iframe').elementHandle()).contentFrame();
  await taskFrame.getByRole('button', { name: /待办事项/ }).waitFor();
  await taskFrame.getByText('暂无任务。', { exact: true }).waitFor();
  assert.equal(await taskFrame.getByText('任务 App 已加载', { exact: true }).count(), 0);
  const taskToken = await vm(page, v => v.activeAppTab.connection.token);
  const seeded = createPiTodo(projects[0].path, '任务 App 验收待办');
  const seededTask = seeded.tasks.find(task => !task.builtIn);
  await taskFrame.getByRole('button', { name: '刷新', exact: true }).click();
  await taskFrame.getByText(seededTask.title, { exact: true }).waitFor();
  await taskFrame.getByRole('button', { name: '修改内容', exact: true }).click();
  await taskFrame.locator('.task-title-edit input').fill('已修改的验收待办');
  await taskFrame.getByRole('button', { name: '保存', exact: true }).click();
  await taskFrame.getByText('已修改的验收待办', { exact: true }).waitFor();
  await taskFrame.locator('.task-note-row input[type="checkbox"]').check();
  await taskFrame.getByRole('button', { name: /已完成事项/ }).click();
  await taskFrame.getByText('已修改的验收待办', { exact: true }).waitFor();
  await taskFrame.getByRole('button', { name: '删除', exact: true }).click();
  await taskFrame.getByText('确认删除？', { exact: true }).waitFor();
  await taskFrame.getByRole('button', { name: '删除', exact: true }).click();
  await taskFrame.getByText('暂无任务。', { exact: true }).waitFor();
  await taskFrame.locator('.task-nav-system button').first().click();
  const heartbeatPrompt = taskFrame.locator('.plan-prompt-textarea');
  await heartbeatPrompt.waitFor();
  await heartbeatPrompt.fill('任务 App 验收心跳提示');
  await taskFrame.getByRole('button', { name: '保存设置', exact: true }).click();
  await taskFrame.getByRole('status').getByText('已保存', { exact: true }).waitFor();
  assert.equal(await heartbeatPrompt.inputValue(), '任务 App 验收心跳提示');
  assert.ok(getAppConnection(taskToken), 'saving task settings keeps the App connected');
  const taskSettings = JSON.parse(readFileSync(join(projects[0].path, '.pi/settings.json'), 'utf8'));
  assert.ok(taskSettings.apps.entries['pinory-tasks'].config.heartbeat);
  assert.equal(taskSettings.plugins, undefined);
  assert.ok(existsSync(join(projects[0].path, '.pi/data/app.pinory-tasks/prompts-override.json')));
  await taskFrame.getByRole('button', { name: /^梦境/ }).click();
  await taskFrame.getByLabel('启用梦境任务').waitFor();
  assert.equal(await taskFrame.locator('.task-error').count(), 0);
  for (const [width, height] of [[1440, 1000], [720, 900], [390, 844], [320, 568]]) {
    await page.setViewportSize({ width, height }); await settled(page);
    await contained(taskFrame, '.task-app,.task-toolbar,.manager-detail', `${width} task App`);
    assert.equal(await taskFrame.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'task document fits');
    await page.screenshot({ path: join(reportDir, `tasks-${width}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await vm(page, v => v.toggleTheme());
  await frameReady(taskFrame, dark => document.querySelector('.task-app').classList.contains('dark') === dark, await vm(page, v => v.isDarkMode));
  await taskFrame.getByRole('button', { name: /待办事项/ }).click();
  await taskFrame.locator('.task-capture input').fill('未提交的任务草稿');
  await page.getByRole('button', { name: '关闭 任务', exact: true }).click();
  await page.getByRole('alertdialog').waitFor();
  await page.getByRole('button', { name: '返回应用', exact: true }).click();
  assert.equal(await taskFrame.locator('.task-capture input').inputValue(), '未提交的任务草稿');
  await taskFrame.locator('.task-capture input').fill('');
  await page.getByRole('button', { name: '关闭 任务', exact: true }).click();
  await vm(page, v => { v.isSidebarVisible = true; v.openDialog('skillManager'); v.selectApp(v.apps.find(a => a.packageId === 'pinory-tasks')); });
  assert.equal(await page.locator('.settings-nav').getByRole('button', { name: '任务', exact: true }).count(), 0);
  assert.equal(await page.locator('.dialog .task-capture').count(), 0, 'settings does not contain a second task board');
  await page.screenshot({ path: join(reportDir, 'tasks-extension-settings.png') });
  await vm(page, v => v.closeDialog());
  await vm(page, async v => { await v.selectProject('p2'); v.isAllAppsOpen = true; });
  await page.getByText('Fixture p2', { exact: true }).waitFor();
  await page.getByRole('button', { name: '打开 任务', exact: true }).click();
  const otherTaskFrame = await (await page.locator('.app-host:visible iframe').elementHandle()).contentFrame();
  await otherTaskFrame.getByText('暂无任务。', { exact: true }).waitFor();
  const otherSystemTaskButtons = otherTaskFrame.locator('.task-nav-system .manager-list-item');
  const otherHeartbeatButton = otherSystemTaskButtons.nth(0);
  await page.screenshot({ path: join(reportDir, 'tasks-project-switch.png') });
  await otherHeartbeatButton.click();
  assert.match(await otherHeartbeatButton.getAttribute('class'), /\bactive\b/, 'heartbeat navigation selects its panel after switching projects');
  await otherTaskFrame.locator('.plan-prompt-textarea').waitFor();
  assert.notEqual(await otherTaskFrame.locator('.plan-prompt-textarea').inputValue(), '任务 App 验收心跳提示');
  const otherDreamButton = otherSystemTaskButtons.nth(1);
  await otherDreamButton.click();
  assert.match(await otherDreamButton.getAttribute('class'), /\bactive\b/, 'dream navigation selects its panel after switching projects');
  await otherTaskFrame.getByLabel('启用梦境任务').waitFor();
  await otherTaskFrame.locator('.plan-advanced-prompt-actions button').nth(0).click();
  await otherTaskFrame.locator('.plan-prompt-textarea').waitFor();
  await page.getByRole('button', { name: '关闭 任务', exact: true }).click();
  report.checks.push('shipped task App discovery and opening from All Apps', 'task edit, completion and delete through real RPC', 'heartbeat save preserves connection and App data namespace', 'dream and task navigation after project switch', 'dream and task UI on desktop/mobile', 'task theme and dirty close', 'no duplicate settings task board', 'task project isolation');
  assert.equal(report.modelRequests,0); assert.deepEqual(report.externalRequests,[]); assert.deepEqual(report.unexpectedApis,[]); assert.deepEqual(report.pageErrors,[]);
  report.passed=true;
  await context.close();
} catch(error) {
  report.failure={message:error.message,stack:error.stack};
  await page?.screenshot({path:join(reportDir,'failure.png')}).catch(() => {});
  throw error;
}
finally {
  await browser?.close(); invalidateAppConnections(); clearSecurityRuntime(); server?.httpServer?.closeAllConnections(); await server?.close();
  writeFileSync(join(reportDir,'verification.json'),JSON.stringify(report,null,2));
  rmSync(root,{recursive:true,force:true});
  console.log(JSON.stringify(report,null,2));
}
