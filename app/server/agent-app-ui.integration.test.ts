import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { provisionProjects } from "../../tests/fixtures/control-plane.ts";
import { disabledBuiltinExtensions } from "../../tests/fixtures/extension-settings.ts";
import { resizeVerificationWindow, verificationBrowserLaunchOptions, verificationTemp } from "../../tests/verification/context.mjs";
import { hostUiPlugins } from "../../scripts/host-ui-plugins.mjs";

test("real Agent opens, inspects, reloads and closes Apps in the requesting workspace", { timeout: 240_000 }, async t => {
  const root = mkdtempSync(join(verificationTemp(), "pinory-agent-app-ui-")), home = join(root, "home"), project = join(root, "project");
  mkdirSync(join(home, ".pi"), { recursive: true }); mkdirSync(join(project, ".pi", "apps", "fixture"), { recursive: true });
  provisionProjects(home, [{ id: "ui-project", name: "UI 验证", path: project, summary: "", executionMode: "host-unrestricted" }]);
  const appPath = join(project, ".pi", "apps", "fixture");
  writeFileSync(join(appPath, "app.json"), JSON.stringify({ id: "fixture", name: "界面验证", apps: [
    { id: "page", label: "普通页面", connection: "page", entry: "page.html", instanceScope: "project" },
    { id: "mcp", label: "交互页面", entry: "mcp.html", uiSource: "entry", server: "main", resourceUri: "ui://fixture/main.html", instanceScope: "project" }
  ], mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://127.0.0.1:1/mcp" } } } }));
  writeFileSync(join(appPath, "page.html"), '<!doctype html><html><body><h1>普通页面已加载</h1><input aria-label="草稿"></body></html>');
  writeFileSync(join(appPath, "mcp.html"), '<!doctype html><html><body><h1 id="state">握手中</h1><input aria-label="交互草稿"><button id="dirty">标记未保存</button><button id="compose">填入放弃命令</button><script src="mcp.js"></script></body></html>');
  await build({ stdin: { contents: `import {App} from '@modelcontextprotocol/ext-apps';
    import {bindAppDraft} from './resources/extension-runtime/app-draft.ts';
    const app=new App({name:'fixture',version:'1.0.0'},{},{autoResize:false});
    const input=document.querySelector('input');
    let revision=0,dirty=false;
    const draft=bindAppDraft(app,{read:()=>({revision,dirty}),freeze:value=>{input.readOnly=value;},save:()=>{
      if(input.value==='conflict') return 'conflict';
      if(input.value!=='save this draft') return 'save_failed';
      dirty=false; return 'saved';
    }});
    app.ontoolinput=()=>{}; setTimeout(async()=>{await app.connect();document.getElementById('state').textContent='交互页面已就绪';
      input.oninput=()=>{revision++;dirty=true;void draft.publish();};
      document.getElementById('dirty').onclick=async()=>{dirty=true;await draft.publish();await app.updateModelContext({structuredContent:{dirty}});document.getElementById('dirty').textContent='草稿待保存';};
      document.getElementById('compose').onclick=()=>app.callServerTool({name:'pinory.view.compose',arguments:{text:'/discard-and-close fixture:mcp'}});
      await draft.publish();},300);`,
    resolveDir: resolve("."), loader: "ts" }, bundle: true, format: "iife", outfile: join(appPath, "mcp.js"), logLevel: "silent" });
  const results: Array<{ command: string; messages: any[] }> = [];
  let slashTurns = 0;
  const resultEvents = new EventEmitter();
  const waitResult = async (command: string) => {
    if (!results.some(result => result.command === command)) await once(resultEvents, command, { signal: AbortSignal.timeout(60_000) });
  };
  const model = createServer(async (request, response) => {
    let text = ""; for await (const chunk of request) text += chunk;
    const body = JSON.parse(text), messages = body.messages as any[];
    const lastUser = messages.map(message => message.role).lastIndexOf("user");
    const raw = messages[lastUser]?.content;
    const prompt = typeof raw === "string" ? raw : raw?.map((part: any) => part.text ?? "").join(" ") ?? "";
    const slash = prompt.includes("/discard-and-close fixture:mcp");
    const command = slash ? `close-mcp-slash-${slashTurns + 1}` : prompt.match(/CASE:([\w-]+)/)?.[1] ?? "unknown";
    const done = messages.slice(lastUser + 1).some(message => message.role === "tool");
    response.writeHead(200, { "content-type": "text/event-stream" });
    const write = (delta: unknown, finish: string | null) => response.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture",
      choices: [{ index: 0, delta, finish_reason: finish }], ...(finish ? { usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } } : {}) })}\n\n`);
    if (!done) {
      const args = command.startsWith("catalog") ? { action: "catalog" }
        : command === "backend-reload-page" ? { action: "reload", instanceId: JSON.parse(results.find(result => result.command === "page-reuse")!.messages.at(-1)!.content).instanceId }
        : { action: /^(close|status|reload)-/.exec(command)?.[1] ?? "open", packageId: "fixture", viewId: command.includes("mcp") ? "mcp" : "page",
        ...(slash || command === "close-mcp-discard" ? { closeMode: "discard" } : command.startsWith("close-mcp-save") ? { closeMode: "save" } : {}) };
      write({ role: "assistant", tool_calls: [{ index: 0, id: "ui-open-" + Date.now(), type: "function", function: { name: "app_ui", arguments: JSON.stringify(args) } }] }, null);
      write({}, "tool_calls");
    } else {
      if (slash) slashTurns++;
      results.push({ command, messages });
      resultEvents.emit(command);
      // A slow response used to merge nearby, textless tool calls into the
      // same history identity, overwriting an earlier reply and duplicating it.
      if (command === "close-mcp-confirm") await new Promise(done => setTimeout(done, 2500));
      write({ role: "assistant", content: `DONE:${command}` }, null); write({}, "stop");
    }
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>(done => model.listen(0, "127.0.0.1", done));
  const modelOrigin = `http://127.0.0.1:${(model.address() as { port: number }).port}`;
  writeFileSync(join(home, ".pi", "settings.json"), JSON.stringify({ ...disabledBuiltinExtensions(), defaultProvider: "fixture", defaultModel: "fixture" }));
  writeFileSync(join(home, ".pi", "models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions", baseUrl: modelOrigin + "/v1", apiKey: "test-only",
    models: [{ id: "fixture", reasoning: false, input: ["text"], contextWindow: 64000, maxTokens: 4000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
  const reserve = createServer(); await new Promise<void>(done => reserve.listen(0, "127.0.0.1", done));
  const port = (reserve.address() as { port: number }).port; await new Promise<void>(done => reserve.close(() => done()));
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["--experimental-strip-types", resolve("app/server/server.ts")], {
    env: { ...process.env, PINORY_HOME: home, PINORY_RUNTIME_HOME: join(root, "runtime"), PINORY_CACHE_DIR: join(root, "cache"),
      PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let output = "", closeUi = async () => {};
  child.stdout!.on("data", chunk => { output += chunk; }); child.stderr!.on("data", chunk => { output += chunk; });
  t.after(async () => {
    await closeUi();
    if (child.exitCode === null) { child.kill(); await once(child, "exit"); }
    model.closeAllConnections(); await new Promise<void>(done => model.close(() => done()));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try { if ((await fetch(origin + "/api/auth/status")).ok) break; } catch { /* Isolated server startup. */ }
    assert.ok(Date.now() < deadline && child.exitCode === null, output); await new Promise(done => setTimeout(done, 50));
  }
  const setup = await fetch(origin + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "fixture-owner", password: "temporary password" }) });
  assert.equal(setup.status, 200, await setup.clone().text()); const cookie = setup.headers.get("set-cookie")!.split(";")[0]!;
  const language = await fetch(origin + "/api/interface-preference", { method: "PUT", headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ scope: "global", preference: "zh-CN" }) });
  assert.equal(language.status, 200, await language.clone().text());
  const api = async (path: string, body?: unknown) => {
    const response = await fetch(origin + path, { method: body ? "POST" : "GET", headers: { cookie, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.equal(response.status, 200, await response.clone().text()); return response.json();
  };
  const catalog = await api("/api/apps/catalog?projectId=ui-project");
  assert.ok(catalog.apps.some((app: any) => app.key === "fixture:page" && app.enabled && app.available), JSON.stringify(catalog));
  const opened = await api("/api/apps/open", { projectId: "ui-project", key: "fixture:page" });
  const deliveryList = () => fetch(origin + "/api/apps/platform", {
    method: "POST", headers: { cookie, "content-type": "application/json", "x-pinory-app-connection": opened.token },
    body: JSON.stringify({ action: "delivery.schedule", input: { action: "list" } }),
  });
  const allowedDelivery = await deliveryList();
  assert.equal(allowedDelivery.status, 200, await allowedDelivery.clone().text());
  assert.deepEqual(await allowedDelivery.json(), { enabled: false, targets: [], tasks: [], runs: [] });
  const networkPermission = { projectId: "ui-project", action: "permission", source: { kind: "app", id: "fixture" }, category: "network" };
  await api("/api/workspace", { ...networkPermission, choice: "deny" });
  const deniedDelivery = await deliveryList();
  assert.equal(deniedDelivery.status, 400);
  assert.match((await deniedDelivery.json()).error, /安全策略阻止/);
  await api("/api/workspace", { ...networkPermission, choice: "default" });
  const { build: buildWeb, preview } = await import("vite");
  const webOutput = join(root, "web");
  await buildWeb({ configFile: false, root: resolve("."), cacheDir: join(root, "vite-cache"), plugins: hostUiPlugins(),
    build: { outDir: webOutput, emptyOutDir: true }, logLevel: "warn" });
  const web = await preview({ configFile: false, root: resolve("."), build: { outDir: webOutput },
    preview: { host: "127.0.0.1", port: 0, strictPort: true, proxy: { "/api": { target: origin, ws: true } } } });
  const closeWeb = async () => {
    if ("closeAllConnections" in web.httpServer) web.httpServer.closeAllConnections();
    await new Promise<void>(done => web.httpServer.close(() => done()));
  };
  closeUi = closeWeb;
  const webOrigin = `http://127.0.0.1:${(web.httpServer.address() as { port: number }).port}`;
  const { chromium } = await import("playwright");
  const browser = await chromium.launch(verificationBrowserLaunchOptions({ width: 1366, height: 900 }));
  closeUi = async () => { await browser.close(); await closeWeb(); };
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, hasTouch: true });
  await context.addCookies([{ name: cookie.split("=")[0]!, value: cookie.slice(cookie.indexOf("=") + 1), url: webOrigin, httpOnly: true, sameSite: "Lax" }]);
  const page = await context.newPage(), errors: string[] = [], opens: any[] = [], receipts: any[] = [], discardHeaders: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (request.url().includes("/api/apps/open")) opens.push(request.postDataJSON());
    if (request.url().includes("/api/apps/ui-navigation")) receipts.push(request.postDataJSON());
    const intent = request.headers()["x-pinory-app-discard-intent"]; if (intent) discardHeaders.push(intent);
  });
  const theme = page.frameLocator("iframe.workspace-frontend").frameLocator('iframe[title="Pinory"]');
  const sidebar = theme.locator(".sidebar");
  const load = async () => {
    await page.goto(webOrigin, { waitUntil: "commit" });
    try { await sidebar.waitFor({ timeout: 30_000 }); }
    catch (error) {
      t.diagnostic(JSON.stringify({ text: (await page.locator("body").innerText()).slice(0, 1000), errors, server: output.slice(-1600) }));
      throw error;
    }
  };
  await load();
  // Use the real manual launcher as the comparison, with the exact same App.
  await sidebar.locator(".apps-all-button").click();
  await sidebar.getByRole("button", { name: "打开 普通页面", exact: true }).first().click();
  await page.frameLocator('iframe[title="普通页面"]').getByRole("heading", { name: "普通页面已加载" }).waitFor();
  const layout = async () => ({ sidebar: await sidebar.isVisible(), ...await page.evaluate(() => ({
    chat: document.querySelector(".chat-panel")?.getBoundingClientRect().toJSON(), tabs: document.querySelectorAll(".app-tab").length,
    frame: document.querySelector(".workspace-app-view")?.getBoundingClientRect().toJSON() })) });
  const closedLayout = async () => {
    // The theme places the conversation after the host removes the last tab.
    await page.locator(".app-tab").waitFor({ state: "detached" });
    await page.locator(".chat-panel .composer").waitFor();
    if (page.viewportSize()!.width > 980) await sidebar.waitFor();
    return layout();
  };
  const manual = await layout();
  assert.equal(manual.sidebar, false);
  assert.ok(manual.chat.width > 0 && manual.chat.x >= manual.frame.right, "desktop chat is visible to the right of the App");
  await page.getByRole("button", { name: "关闭 普通页面", exact: true }).click();
  const manuallyClosed = await closedLayout();
  const send = async (command: string, message?: string | null) => {
    const input = page.getByPlaceholder("输入你的问题或任务...").filter({ visible: true });
    if (message !== null) await input.fill(message ?? "CASE:" + command);
    await page.getByRole("button", { name: "发送", exact: true }).filter({ visible: true }).click();
    await waitResult(command);
    if (page.viewportSize()!.width > 980) {
      try { await page.getByText("DONE:" + command, { exact: true }).waitFor({ timeout: 10_000 }); }
      catch (error) {
        t.diagnostic(JSON.stringify(await page.locator("article[data-message-id]").evaluateAll(elements =>
          elements.map(element => ({ id: element.getAttribute("data-message-id"), text: element.textContent })))));
        throw error;
      }
    }
  };
  await send("page-desktop");
  const firstReceipt = results.at(-1)?.messages.at(-1)?.content;
  assert.equal(JSON.parse(firstReceipt).status, "ready", "Actual Agent tool receipt: " + firstReceipt);
  const agent = await layout(); assert.deepEqual(agent, manual, "Agent and click produce the same desktop layout");
  assert.equal(receipts.at(-1)?.error, undefined); assert.ok(receipts.at(-1)?.instanceId);
  assert.match(JSON.stringify(results.at(-1)?.messages.at(-1)?.content), /ready/);
  await page.frameLocator('iframe[title="普通页面"]').getByRole("textbox", { name: "草稿" }).fill("未提交的内容");
  const count = opens.length;
  await send("page-reuse"); assert.equal(opens.length, count); assert.equal(await page.locator(".app-tab").count(), 1);
  assert.equal(await page.frameLocator('iframe[title="普通页面"]').getByRole("textbox", { name: "草稿" }).inputValue(), "未提交的内容");
  const second = await context.newPage(); await second.goto(webOrigin, { waitUntil: "commit" });
  await second.getByPlaceholder("输入你的问题或任务...").first().waitFor();
  const secondSidebar = second.frameLocator("iframe.workspace-frontend").frameLocator('iframe[title="Pinory"]').locator(".sidebar");
  await secondSidebar.locator(".session-main").first().click();
  await second.getByText("DONE:page-reuse", { exact: true }).waitFor();
  const toolResult = (command: string) => {
    const content = results.find(result => result.command === command)!.messages.at(-1)!.content;
    try { return JSON.parse(content); }
    catch (error) { t.diagnostic(`${command}: ${content}\n${output.slice(-3000)}`); throw error; }
  };
  await send("status-page-ready");
  assert.deepEqual(toolResult("status-page-ready"), { status: "ready", dirty: false, busy: false, packageId: "fixture", viewId: "page" });
  assert.equal(opens.length, count, "status does not allocate a connection");
  writeFileSync(join(appPath, "page.html"), '<!doctype html><html><body><h1>新版普通页面已加载</h1><input aria-label="草稿"></body></html>');
  await send("backend-reload-page");
  assert.equal(toolResult("backend-reload-page").status, "reloaded");
  await page.locator(".app-host-error").filter({ hasText: "应用需要重载，页面内容已保留" }).waitFor();
  const surface = page.locator("[data-app-surface]");
  const openCount = opens.length, tabId = await surface.getAttribute("data-app-surface");
  assert.ok(tabId);
  await send("status-page-stale");
  assert.equal(toolResult("status-page-stale").status, "reload_required");
  assert.equal(opens.length, openCount, "status can see an invalidated tab without starting it");
  const workspaceDocument = await page.evaluate(() => performance.timeOrigin);
  await send("reload-page-stale");
  assert.equal(toolResult("reload-page-stale").status, "ready");
  assert.notEqual(toolResult("reload-page-stale").instanceId, toolResult("page-reuse").instanceId);
  await page.frameLocator('iframe[title="普通页面"]').getByRole("heading", { name: "新版普通页面已加载" }).waitFor();
  assert.equal(await surface.getAttribute("data-app-surface"), tabId);
  assert.equal(await page.evaluate(() => performance.timeOrigin), workspaceDocument, "only the App frame reloads");
  await send("status-page-reloaded");
  assert.equal(toolResult("status-page-reloaded").status, "ready");
  await send("mcp-desktop");
  await page.frameLocator('iframe[title="交互页面"]').getByRole("heading", { name: "交互页面已就绪" }).waitFor();
  assert.equal(await second.locator(".app-tab").count(), 0, "another window must not navigate");
  const screenshotDir = process.env.PINORY_SCREENSHOT_DIR;
  await page.bringToFront();
  if (screenshotDir) { mkdirSync(screenshotDir, { recursive: true }); await page.screenshot({ path: join(screenshotDir, "agent-open-desktop.png"), animations: "disabled" }); }
  // A plain page needs no UI tools to close, including when another window has the same App open.
  await secondSidebar.locator(".apps-all-button").click();
  await secondSidebar.getByRole("button", { name: "打开 普通页面", exact: true }).first().click();
  await second.frameLocator('iframe[title="普通页面"]').getByRole("textbox", { name: "草稿" }).fill("另一个窗口的草稿");
  const beforeClose = opens.length;
  await send("close-page-desktop");
  assert.equal(toolResult("close-page-desktop").status, "closed");
  assert.equal(await page.evaluate(() => performance.timeOrigin), workspaceDocument, "Agent close keeps the same workspace document");
  assert.equal(await page.locator('iframe[title="普通页面"]').count(), 0);
  assert.equal(await page.locator('iframe[title="交互页面"]').count(), 1, "inactive App can close without closing the active App");
  assert.equal(await second.frameLocator('iframe[title="普通页面"]').getByRole("textbox", { name: "草稿" }).inputValue(), "另一个窗口的草稿");
  await send("close-page-again");
  assert.equal(toolResult("close-page-again").status, "already_closed");
  await send("status-page-closed");
  assert.equal(toolResult("status-page-closed").status, "closed", "another window's tab is not reported in the requesting window");
  await send("reload-page-closed");
  assert.equal(toolResult("reload-page-closed").status, "not_open");
  assert.equal(opens.length, beforeClose, "close never opens the App or creates connections");
  const mcpFrame = page.frameLocator('iframe[title="交互页面"]');
  await mcpFrame.getByRole("textbox", { name: "交互草稿" }).fill("保留此草稿");
  await mcpFrame.getByRole("button", { name: "标记未保存" }).click();
  await mcpFrame.getByRole("button", { name: "草稿待保存" }).waitFor();
  await send("status-mcp-dirty");
  assert.equal(toolResult("status-mcp-dirty").dirty, true);
  const mcpTab = await surface.getAttribute("data-app-surface");
  let continueReload!: () => void;
  const reloadDelay = new Promise<void>(resolve => { continueReload = resolve; });
  await page.route("**/api/apps/reload", async route => { await reloadDelay; await route.continue(); }, { times: 1 });
  await Promise.all([send("reload-mcp-dirty"), (async () => {
    try { await page.getByText("正在重载应用，未保存的修改将丢失…", { exact: true }).waitFor({ timeout: 10_000 }); }
    finally { continueReload(); }
  })()]);
  assert.equal(toolResult("reload-mcp-dirty").status, "ready");
  assert.notEqual(toolResult("reload-mcp-dirty").instanceId, toolResult("mcp-desktop").instanceId);
  assert.equal(await surface.getAttribute("data-app-surface"), mcpTab);
  assert.equal(await page.evaluate(() => performance.timeOrigin), workspaceDocument);
  assert.equal(await mcpFrame.getByRole("textbox", { name: "交互草稿" }).inputValue(), "");
  assert.equal(await page.getByRole("button", { name: "返回应用", exact: true }).count(), 0);
  assert.equal(await second.frameLocator('iframe[title="普通页面"]').getByRole("textbox", { name: "草稿" }).inputValue(), "另一个窗口的草稿");
  await mcpFrame.getByRole("textbox", { name: "交互草稿" }).fill("保留此草稿");
  await mcpFrame.getByRole("button", { name: "标记未保存" }).click();
  await mcpFrame.getByRole("button", { name: "草稿待保存" }).waitFor();
  await send("close-mcp-confirm");
  assert.equal(toolResult("close-mcp-confirm").status, "confirmation_required");
  await page.getByText("应用有未保存的修改", { exact: true }).waitFor();
  assert.equal(await mcpFrame.getByRole("textbox", { name: "交互草稿" }).inputValue(), "保留此草稿");
  assert.equal(receipts.at(-1).status, "confirmation_required", "Agent does not wait or falsely claim closed");
  await page.getByRole("button", { name: "返回应用", exact: true }).click();
  assert.equal(await page.locator(".app-tab").count(), 1, "cancel preserves the UI and content");
  await send("close-mcp-discard");
  assert.equal(toolResult("close-mcp-discard").status, "confirmation_required");
  await page.getByRole("button", { name: "放弃并关闭", exact: true }).click();
  assert.deepEqual(await closedLayout(), manuallyClosed, "closing the final App restores the manual workspace layout");
  await send("mcp-save");
  const draftInput = mcpFrame.getByRole("textbox", { name: "交互草稿" });
  await draftInput.fill("conflict");
  await send("close-mcp-save-conflict");
  assert.equal(toolResult("close-mcp-save-conflict").status, "conflict");
  assert.equal(await draftInput.inputValue(), "conflict");
  await draftInput.fill("save this draft");
  await send("close-mcp-save");
  assert.equal(toolResult("close-mcp-save").status, "closed");
  await closedLayout();
  await send("mcp-slash");
  await draftInput.fill("discard this draft");
  await mcpFrame.getByRole("button", { name: "填入放弃命令" }).click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll(".composer textarea")).some(
    element => (element as HTMLTextAreaElement).value === "/discard-and-close fixture:mcp"));
  await send("close-mcp-slash-1", null);
  assert.equal(toolResult("close-mcp-slash-1").status, "confirmation_required");
  assert.deepEqual(discardHeaders, []);
  await page.getByRole("button", { name: "返回应用", exact: true }).click();
  await send("close-mcp-slash-2", "/discard-and-close fixture:mcp");
  assert.equal(toolResult("close-mcp-slash-2").status, "closed");
  assert.equal(discardHeaders.length, 1);
  assert.equal(JSON.stringify(results).includes(discardHeaders[0]!), false, "the model never gets the authority token");
  await closedLayout();
  await second.close();
  await send("catalog-background"); assert.equal(await page.locator(".app-tab").count(), 0, "discovery does not open UI");
  const bootstrap = await api("/api/bootstrap?projectId=ui-project");
  const created = await api("/api/agent/new?projectId=ui-project&agentId=" + bootstrap.agentId, { createOnly: true, cwd: project });
  await api(`/api/agent/${created.sessionId}?projectId=ui-project&agentId=${bootstrap.agentId}`, { type: "prompt", message: "CASE:page-no-foreground" });
  await waitResult("page-no-foreground");
  assert.match(JSON.stringify(results.find(result => result.command === "page-no-foreground")!.messages.at(-1)?.content), /没有前台界面来源/);
  const closeCreated = await api("/api/agent/new?projectId=ui-project&agentId=" + bootstrap.agentId, { createOnly: true, cwd: project });
  await api(`/api/agent/${closeCreated.sessionId}?projectId=ui-project&agentId=${bootstrap.agentId}`, { type: "prompt", message: "CASE:close-page-no-foreground" });
  await waitResult("close-page-no-foreground");
  assert.match(String(results.find(result => result.command === "close-page-no-foreground")!.messages.at(-1)?.content), /没有前台界面来源/);
  assert.equal(await page.locator(".app-tab").count(), 0);
  await resizeVerificationWindow(page, { width: 390, height: 844 });
  const toolbar = theme.getByRole("navigation", { name: "Web App 导航" });
  await page.locator('[data-placed-view="conversation-content"] .composer').waitFor();
  await toolbar.getByRole("button", { name: "项目与会话", expanded: false }).tap();
  const drawer = sidebar;
  await drawer.waitFor();
  const all = drawer.locator(".apps-all-button");
  if (await all.getAttribute("aria-pressed") === "false") await all.click();
  await drawer.getByRole("button", { name: "打开 普通页面", exact: true }).click();
  await page.frameLocator('iframe[title="普通页面"]').getByRole("heading", { name: "新版普通页面已加载" }).waitFor();
  const mobileManual = await layout();
  await page.getByRole("button", { name: "关闭 普通页面", exact: true }).click();
  const mobileManuallyClosed = await closedLayout();
  await send("page-mobile");
  await page.frameLocator('iframe[title="普通页面"]').getByRole("heading", { name: "新版普通页面已加载" }).waitFor();
  assert.deepEqual(await layout(), mobileManual, "Agent and click produce the same mobile layout");
  assert.equal(await page.locator(".app-tab").count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (screenshotDir) await page.screenshot({ path: join(screenshotDir, "agent-open-mobile.png"), animations: "disabled" });
  await toolbar.getByRole("button", { name: "会话", exact: true }).click();
  await send("close-page-mobile");
  assert.equal(toolResult("close-page-mobile").status, "closed");
  assert.deepEqual(await closedLayout(), mobileManuallyClosed, "Agent and click produce the same mobile close layout");
  await page.getByText("DONE:close-page-mobile", { exact: true }).waitFor();
  const ids = await page.locator("article[data-message-id]").evaluateAll(elements => elements.map(element => element.getAttribute("data-message-id")));
  assert.equal(new Set(ids).size, ids.length, "each displayed message owns one identity");
  for (const result of results.filter(result => !result.command.endsWith("no-foreground"))) {
    assert.equal(await page.getByText("DONE:" + result.command, { exact: true }).count(), 1, `reply preserved exactly once: ${result.command}`);
  }
  assert.deepEqual(errors, []);
  t.diagnostic(`Production Agent tool loop completed with local scripted provider: ${results.map(result => result.command).join(", ")}; ${receipts.length} UI receipts; ${opens.length} opens.`);
});
