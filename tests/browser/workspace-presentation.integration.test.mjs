import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createModelServer } from "node:http";
import { createServer as reservePort } from "node:net";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { chromium, devices, webkit } from "playwright";
import { build, preview } from "vite";
import { hostUiPlugins, hostUiBuildOptions } from "../../scripts/host-ui-plugins.mjs";
import { isRecoveryEntry, recoveryDocument } from "../../app/server/workspace-recovery-navigation.ts";
import { provisionProjects } from "../fixtures/control-plane.ts";
import { ownerClient, saveVerificationLanguage } from "../verification/control-plane.mjs";
import { stopVerificationServer } from "../verification/local-server.mjs";
import { isolatedEnvironment, verificationBrowserLaunchOptions, verificationTemp } from "../verification/context.mjs";
import { pageZip as themeZip, testFrontend, wallpaperPng } from "../fixtures/workspace-theme.ts";

const apiPath = "/api/workspace-presentation";
const themeDataPath = apiPath + "/data";
const homePath = "/?projectId=theme-recovery";
const projectId = "theme-recovery";
const otherProjectId = "theme-second";
const sendProjectId = "theme-send";
const device = "37c8c06f4e904920a8947ddc4a3d810a";
const settingsKey = "pinory.workspace.device";
const plannerRole = "整理跨团队项目的需求和资料，梳理实施计划、交付范围、优先顺序和风险。每次讨论后更新决策记录，并为下一次评审准备清单。";

async function chineseContext(browser, options) {
  return browser.newContext({ locale: "zh-CN", ...options });
}

async function until(check, message, time = 20_000) {
  const deadline = Date.now() + time;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) assert.fail(message);
    await delay(80);
  }
}

const guest = page => page.frameLocator("iframe.workspace-frontend").frameLocator("iframe");
function recoveryPreview() {
  return {
    name: "test-recovery-entry",
    configurePreviewServer(server) {
      server.middlewares.use((req,res,next) => {
        const url = new URL(req.url,"http://localhost");
        if (!isRecoveryEntry(url.pathname)) return next();
        const html = readFileSync(join(server.config.build.outDir,"safe-mode.html"),"utf8");
        res.setHeader("Content-Type","text/html; charset=utf-8");
        res.end(recoveryDocument(html,req,res,url));
      });
    },
  };
}
async function assertBottomNavigationFits(page) {
  const bar = guest(page).locator("nav").filter({ has: guest(page).locator("button#directory") });
  await bar.waitFor();
  assert.ok(await bar.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
}
async function openTasksApp(page) {
  await guest(page).locator("#directory").click();
  const region = page.getByRole("region", { name: "常用应用" });
  const app = region.getByRole("button", { name: "打开 任务", exact: true });
  if (!await app.isVisible()) await region.getByRole("button", { name: "全部", exact: true }).click();
  await app.click();
}

async function openThemeSettings(page) {
  await page.locator("main[data-workspace-layout]").waitFor();
  const themes = page.getByRole("region", { name: "可用主题", exact: true });
  if (await themes.isVisible()) return themes;
  const navigation = guest(page).getByRole("navigation", { name: "设置页面导航" });
  const selectTheme = async () => {
    await navigation.waitFor();
    const menu = navigation.getByLabel("选择设置", { exact: true });
    if (await menu.isVisible()) await menu.click();
    await navigation.getByRole("button", { name: "主题", exact: true }).click();
  };
  if (await navigation.isVisible()) {
    await selectTheme();
  } else {
    const settings = guest(page).locator("#settings");
    if (await settings.isVisible()) {
      await settings.click();
      await selectTheme();
    } else {
      const sidebar = page.locator(".sidebar .settings-nav");
      if (!await sidebar.isVisible()) await guest(page).locator("#directory").click();
      await sidebar.locator("summary").click();
      await sidebar.getByRole("button", { name: "主题", exact: true }).click();
    }
  }
  await page.getByRole("region", { name: "主题", exact: true }).waitFor();
  await themes.waitFor();
  return themes;
}

async function selectWorkspaceTheme(page, name) {
  const theme = await openThemeSettings(page);
  const button = theme.getByRole("button", { name, exact: true });
  await button.waitFor();
  const scope = page.locator(".workspace-theme-scope");
  const projectOnly = await button.evaluate(node => node.closest("li")?.dataset.layer === "project");
  const switchScope = projectOnly && await scope.isVisible() &&
    await scope.locator('button[aria-pressed="true"]').innerText() === "跟随全局";
  if (switchScope) {
    assert.equal(await button.innerText(), "本项目独立");
    await button.click();
    await scope.getByRole("status").filter({ hasText: "已选择：" }).waitFor();
    assert.equal(await scope.locator('button[aria-pressed="true"]').innerText(), "本项目独立");
    await scope.getByRole("button", { name: "取消" }).click();
    assert.equal(await scope.locator('button[aria-pressed="true"]').innerText(), "跟随全局");
  }
  await button.click();
  if (switchScope) await scope.getByRole("button", { name: "保存", exact: true }).click();
  return theme;
}

async function useWorkspaceTheme(page, name) {
  const response = page.waitForResponse(response => new URL(response.url()).pathname === apiPath &&
    response.request().postDataJSON()?.action === "activate");
  const theme = await selectWorkspaceTheme(page, name);
  const result = await response;
  assert.ok(result.ok(), `${result.status()} ${await result.text()}`);
  if (name==="使用元栖桌面" && await page.evaluate(()=>innerWidth>980)) {
    await guest(page).locator('article:has([data-pinory-view="settings-content"])').getByTitle("关闭",{exact:true}).click();
  } else await page.getByRole("button", { name: "关闭设置", exact: true }).click();
  await theme.waitFor({ state: "hidden" });
}

async function verifyWebKit(origin, entry, api) {
  const browser = await webkit.launch();
  try {
    const context = await chineseContext(browser, devices["iPhone 13"]);
    await api.addBrowserSession(context);
    const phoneDevice = "37c8c06f4e904920a8947ddc4a3d810b";
    await context.addInitScript(({ settingsKey, phoneDevice }) => {
      if (window.parent === window) {
        localStorage.setItem(settingsKey, phoneDevice);
        return;
      }
      // Record the viewport sent through the real App bridge.
      window.addEventListener("message", ({ data, source }) => {
        if (source === window.parent && data?.method === "ui/notifications/host-context-changed" && data.params?.pinory?.viewport) {
          window.testHostViewport = data.params.pinory.viewport;
        }
      });
    }, { settingsKey, phoneDevice });
    const page = await context.newPage();
    await page.clock.install();
    await page.goto(origin + homePath);
    const workbench = page.locator('main[data-workspace-preset="standard"]');
    await workbench.waitFor();
    await guest(page).locator("#directory").waitFor();
    await openTasksApp(page);
    const surface = page.locator(".workspace-app-view iframe").contentFrame().locator("body");
    await surface.evaluate(node => {
      const input = document.createElement("input");
      input.id = "soft-keyboard-probe";
      input.value = "手机上未提交的输入";
      node.prepend(input);
    });
    const input = surface.locator("#soft-keyboard-probe");
    await useWorkspaceTheme(page, "使用元栖桌面");
    const mobileLayout = page.locator('main[data-workspace-preset="desktop"]');
    await mobileLayout.waitFor();
    await assertBottomNavigationFits(page);
    await guest(page).locator("#conversation").click();
    await page.locator('[data-surface="conversation"][data-placed]').waitFor();
    await guest(page).locator('#conversation[aria-expanded="true"]').click();
    await page.locator('[data-surface="conversation"][data-placed]').waitFor({state:"hidden"});
    await input.focus();
    // Inject an OS-keyboard-sized change to the visual viewport only.
    await page.evaluate(() => {
      const viewport = window.visualViewport;
      const height = viewport.height - 300;
      Object.defineProperty(viewport, "height", { configurable: true, value: height });
      viewport.dispatchEvent(new Event("resize"));
    });
    const appViewport = () => surface.evaluate(() => window.testHostViewport);
    await until(async () => (await appViewport())?.keyboard.visible === true, "the App did not see the simulated keyboard");
    const reduced = await appViewport();
    assert.ok(reduced.keyboard.height > 0 && reduced.visibleRect.height < reduced.height);
    assert.equal(await input.inputValue(), "手机上未提交的输入");
    assert.equal(await mobileLayout.isVisible(), true);
    await page.evaluate(() => {
      const viewport = window.visualViewport;
      delete viewport.height;
      viewport.dispatchEvent(new Event("resize"));
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await until(async () => (await appViewport())?.keyboard.visible === false, "the App did not see the keyboard close");
    await page.evaluate(() => { delete document.visibilityState; });
    await page.clock.fastForward(31_000);
    await mobileLayout.waitFor();
    assert.equal(await input.inputValue(), "手机上未提交的输入");
    await input.evaluate(node => node.remove());
    const screenshots = process.env.PINORY_TEST_WORKSPACE_SCREENSHOTS;
    if (screenshots) await page.screenshot({ path: join(screenshots, "pinory-desktop-phone-app.png"), animations: "disabled" });
    await useWorkspaceTheme(page, "使用pinory默认");
    await workbench.waitFor();
    await page.setViewportSize({ width: 844, height: 390 });
    await workbench.waitFor();
    await page.route("**" + entry, route => route.fulfill({
      contentType: "application/javascript", body: "document.body.replaceChildren();",
    }));
    await page.reload();
    assert.equal(await page.locator("body").textContent(), "");
    await page.unroute("**" + entry);
    await page.goto(origin + "/safe-mode?projectId=" + projectId, { waitUntil: "commit" });
    await workbench.waitFor();
    assert.equal(new URL(page.url()).searchParams.get("projectId"), projectId);
  } finally { await browser.close(); }
}

async function verifyWindowsWebApp(executable, root, origin, entry, api) {
  const profile = join(root, "windows-web-app");
  const manifestId = origin + "/";
  // Browser-owned install commands require the trusted debugging pipe. Keep
  // that pipe and the installation separate from the user's browser profile.
  const context = await chromium.launchPersistentContext(profile, { locale: "zh-CN", executablePath: executable, headless: false });
  let cdp, installed = false;
  try {
    await api.addBrowserSession(context);
    const installer = context.pages()[0] ?? await context.newPage();
    const recovery = await context.newPage();
    await installer.goto(origin + homePath);
    await installer.locator("main[data-workspace-preset]").waitFor();
    cdp = await context.newCDPSession(recovery);
    const installerSession = await context.newCDPSession(installer);
    await installerSession.send("PWA.install", { manifestId, installUrlOrBundleUrl: origin + homePath });
    installed = true;
    // DevTools installs can default to opening in a browser tab. Explicitly
    // exercise the installed app's standalone mode in the disposable profile.
    await installerSession.send("PWA.changeAppUserSettings", { manifestId, displayMode: "standalone" });
    // Open the installed app in a dedicated window while preserving the
    // current project URL. A normal browser tab is not a passing result.
    await installerSession.send("PWA.openCurrentPageInApp", { manifestId });
    let app;
    await until(async () => {
      for (const page of context.pages()) {
        if (page.url().startsWith(origin + "/") &&
            await page.evaluate(() => matchMedia("(display-mode: standalone)").matches).catch(() => false)) {
          app = page;
          return true;
        }
      }
      return false;
    }, "the installed Web App did not open a window");
    await app.locator("main[data-workspace-preset]").waitFor();
    await useWorkspaceTheme(app, "使用元栖桌面");
    await app.locator('main[data-workspace-preset="desktop"]').waitFor();
    await guest(app).locator("#tasks").waitFor();
    const wideViewport = await app.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await app.setViewportSize({ width: 390, height: 760 });
    await assertBottomNavigationFits(app);
    await guest(app).locator("#settings").click();
    await app.getByRole("region", { name: "账户", exact: true }).waitFor();
    await app.getByRole("combobox", { name: "界面语言" }).selectOption("en");
    await app.getByRole("region", { name: "Account", exact: true }).waitFor();
    await guest(app).locator('html[lang="en"]').waitFor();
    assert.equal(await app.evaluate(() => matchMedia("(display-mode: standalone)").matches), true);
    await app.getByRole("combobox", { name: "Interface language" }).selectOption("zh-CN");
    await app.locator(".settings-page-close").click();
    await app.setViewportSize(wideViewport);
    await app.route("**" + entry, route => route.fulfill({
      contentType: "application/javascript", body: "document.body.replaceChildren();",
    }));
    await app.reload();
    assert.equal(await app.locator("body").textContent(), "");
    // Users can always recover in a browser tab even if the App shell is blank.
    await recovery.goto(origin + "/safe-mode?projectId=" + projectId);
    await recovery.locator('main[data-workspace-preset="standard"]').waitFor();
    await app.unroute("**" + entry);
    await app.reload();
    await app.locator('main[data-workspace-preset="standard"]').waitFor();
    await assertBottomNavigationFits(app);
  } finally {
    try { if (installed) await cdp?.send("PWA.uninstall", { manifestId }); }
    finally { await context.close(); }
  }
}

test("workspace activation and independent recovery preserve the running Pinory project", { timeout: 300_000 }, async t => {
  const root = mkdtempSync(join(verificationTemp(), "pinory-theme-browser-"));
  const env = isolatedEnvironment(root);
  const project = join(root, "project");
  const projectFile = join(project, "notes.txt");
  mkdirSync(project);
  writeFileSync(projectFile, "项目文件保持原样\n");
  const secondProject = join(root, "second-project");
  mkdirSync(secondProject, { recursive: true });
  const sendProject = join(root, "send-project");
  mkdirSync(join(sendProject, ".pi"), { recursive: true });
  const prompts = [];
  const provider = createModelServer(async (request, response) => {
    if (request.url !== "/v1/chat/completions" || request.method !== "POST") {
      response.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const prompt = JSON.stringify(body.messages).match(/独立主题发送验收 [12]/gu)?.at(-1);
    if (!prompt) {
      response.writeHead(400).end();
      return;
    }
    prompts.push(prompt);
    const envelope = { id: "theme-composition-test", object: "chat.completion.chunk", created: 1, model: "fixture-theme" };
    response.writeHead(200, { "content-type": "text/event-stream" }).end([
      { ...envelope, choices: [{ index: 0, delta: { role: "assistant", content: `本地模型已收到第 ${prompt.at(-1)} 条消息` }, finish_reason: null }] },
      { ...envelope, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 25, completion_tokens: 12, total_tokens: 37 } },
    ].map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  t.after(() => { provider.closeAllConnections(); return new Promise(done => provider.close(done)); });
  await once(provider, "listening");
  provisionProjects(env.PINORY_HOME, [
    { id: projectId, name: "主题恢复测试", path: project, summary: "", executionMode: "host-unrestricted" },
    { id: otherProjectId, name: "第二个主题测试项目", path: secondProject, summary: "", executionMode: "host-unrestricted" },
    { id: sendProjectId, name: "主题发送验收项目", path: sendProject, summary: "", executionMode: "host-unrestricted" },
  ]);
  writeFileSync(join(env.PINORY_HOME, ".pi/settings.json"), JSON.stringify({
    plugins: { entries: { "pi-channels": { enabled: false }, "pi-knowledge": { enabled: false } } },
    apps: { entries: { "pinory-tasks": { enabled: true, backgroundEnabled: true, config: { dryRun: true } } } },
  }));
  const dbPath = join(env.PINORY_HOME, ".pi/pinory/workspace-presentation.sqlite");
  const socket = reservePort();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise(done => socket.close(done));
  const backend = `http://127.0.0.1:${port}`;
  let web, browser, db, scheduler, output = "";
  const pageErrors = [];
  const child = spawn(process.execPath, [resolve("app/server/server.ts")], {
    env: { ...env, PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" },
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output = (output + chunk).slice(-8_000); });
  const oldPort = process.env.PINORY_PORT, oldHome = process.env.PINORY_HOME;
  t.after(async () => {
    if (oldPort === undefined) delete process.env.PINORY_PORT; else process.env.PINORY_PORT = oldPort;
    if (oldHome === undefined) delete process.env.PINORY_HOME; else process.env.PINORY_HOME = oldHome;
    try { await browser?.close(); } finally {
      try {
        if (web) await web.close();
      } finally {
        db?.close();
        scheduler?.close();
        await stopVerificationServer(child);
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    }
  });
  try {
    await until(() => fetch(backend + "/api/auth/status").then(r => r.ok).catch(() => false), "server did not start", 60_000);
    const api = await ownerClient(backend);
    await saveVerificationLanguage(backend, api);
    const modelSetup = async (path, body, method = "POST") => {
      const response = await api(backend + path, { method, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: sendProjectId, ...body }) });
      assert.equal(response.status, 200, await response.text());
    };
    await modelSetup("/api/project-runtime-settings", { approvalMode: "trusted" }, "PATCH");
    await modelSetup("/api/models-config/provider", { scope: "project", switchScope: true, name: "fixture", displayName: "本地验收模型",
      baseUrl: `http://127.0.0.1:${provider.address().port}/v1`, api: "openai-completions", apiKey: "test-fixture",
      models: [{ id: "fixture-theme", name: "本地验收模型", api: "openai-completions", input: ["text"], contextWindow: 20000, maxTokens: 2048 }] });
    await modelSetup("/api/models-config/capabilities", { scope: "project", defaultChatModel: { provider: "fixture", modelId: "fixture-theme" },
      capabilityModels: {} });
    const policy = await api(backend + "/api/project-runtime-settings", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, approvalMode: "trusted" }),
    });
    assert.equal(policy.status, 200, await policy.clone().text());
    const bootstrap = await api(backend + `/api/bootstrap?projectId=${projectId}`).then(r => r.json());
    assert.equal(bootstrap.projectId, projectId);
    const history = SessionManager.create(project, join(project, ".pi/agents", bootstrap.agentId, "sessions"));
    history.appendThinkingLevelChange("off");
    history.appendMessage({ role: "user", content: "安全模式保留这段历史", timestamp: Date.now() });
    history.appendMessage({ role: "assistant", content: [{ type: "text", text: "会话数据还在" }],
      api: "openai-completions", provider: "fixture", model: "fixture", stopReason: "stop", timestamp: Date.now(),
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
    const historyFile = history.getSessionFile();
    const beforeHistory = readFileSync(historyFile);
    const another = SessionManager.create(project, join(project, ".pi/agents", bootstrap.agentId, "sessions"));
    another.appendThinkingLevelChange("off");
    another.appendMessage({ role: "user", content: "另一条会话用于切换", timestamp: Date.now() });
    another.appendMessage({ role: "assistant", content: [{ type: "text", text: "另一条会话已加载" }],
      api: "openai-completions", provider: "fixture", model: "fixture", stopReason: "stop", timestamp: Date.now(),
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
    const plannerResponse = await api(backend + `/api/agents?projectId=${projectId}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "桌面策划与项目交付协调助手", description: plannerRole }),
    });
    assert.equal(plannerResponse.status, 201, await plannerResponse.clone().text());
    const { agent: planner } = await plannerResponse.json();
    const plannerSession = SessionManager.create(project, join(project, ".pi/agents", planner.id, "sessions"));
    plannerSession.appendThinkingLevelChange("off");
    plannerSession.appendMessage({ role: "user", content: "策划的独立会话", timestamp: Date.now() });
    plannerSession.appendMessage({ role: "assistant", content: [{ type: "text", text: "策划会话已加载" }],
      api: "openai-completions", provider: "fixture", model: "fixture", stopReason: "stop", timestamp: Date.now(),
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
    const disposableSession = SessionManager.create(project, join(project, ".pi/agents", planner.id, "sessions"));
    disposableSession.appendMessage({ role: "user", content: "仅供桌面删除验收", timestamp: Date.now() });
    disposableSession.appendMessage({ role: "assistant", content: [{ type: "text", text: "临时测试会话" }],
      api: "openai-completions", provider: "fixture", model: "fixture", stopReason: "stop", timestamp: Date.now(),
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });

    process.env.PINORY_PORT = String(port);
    process.env.PINORY_HOME = env.PINORY_HOME;
    browser = await chromium.launch(verificationBrowserLaunchOptions({ width: 1366, height: 900 }));
    const vite = { configFile:false, plugins:[...hostUiPlugins(), recoveryPreview()], logLevel: "warn",
      cacheDir: join(root, "vite-cache"), build: { ...hostUiBuildOptions(process.cwd()), outDir: join(root, "dist") } };
    await build(vite);
    web = await preview({ ...vite, preview: { host:"127.0.0.1",port:0,
      proxy:{"/api":{target:backend,ws:true,xfwd:true}} } });
    const origin = `http://127.0.0.1:${web.httpServer.address().port}`;
    await t.test("shared workspace loading errors offer retry without changing the theme or layout", async () => {
      const ctx = await chineseContext(browser);
      try {
        await api.addBrowserSession(ctx);
        const tab = await ctx.newPage(), docs = [], actions = [];
        tab.on("request", req => {
          const url = new URL(req.url());
          if (req.isNavigationRequest() && req.frame() === tab.mainFrame()) docs.push(url.pathname);
          if (url.pathname === apiPath && req.method() === "POST") actions.push(req.postDataJSON()?.action);
        });
        // The confirmation screen must not read a theme or write settings while waiting.
        const assets = join(root, "dist", "assets"), blocked = [];
        const themeCode = new Set(readdirSync(assets).filter(file => file.endsWith(".js") &&
          readFileSync(join(assets, file), "utf8").includes("desktop-horizon")).map(file => "/assets/" + file));
        assert.ok(themeCode.size, "located the production chunks containing the desktop theme");
        const themeRequest = url => themeCode.has(url.pathname);
        await tab.route(themeRequest, route => { blocked.push(route.request().url()); return route.abort(); });
        await tab.goto(origin + "/safe-mode?confirm=1");
        await tab.getByRole("button", {name:"恢复默认主题"}).waitFor();
        assert.deepEqual(blocked, [], "the independent recovery page must not load theme code");
        await tab.unroute(themeRequest);
        assert.deepEqual(actions, []);
        const { user } = await api(backend + "/api/auth/status").then(r => r.json());
        const ownKey = `pinory.workspace.personal.v1:${encodeURIComponent(user.userId)}:${projectId}`;
        const peerKey = `pinory.workspace.personal.v1:someone-else:${projectId}`;
        await tab.evaluate(([key,peer]) => {
          localStorage.setItem(key, "{"); localStorage.setItem(peer, "preserve");
        }, [ownKey,peerKey]);
        const rootChunk = url => /\/assets\/ReactWorkspaceRoot[^/]*\.js$/.test(url.pathname);
        let failures = 1;
        await tab.route(rootChunk, route => {
          if (failures > 0) { failures--; return route.abort(); }
          return route.continue();
        });
        docs.length = 0;
        await tab.goto(origin + homePath, {waitUntil:"commit"});
        await tab.getByRole("alert").waitFor();
        assert.deepEqual(docs, ["/"]);
        assert.deepEqual(actions.filter(x => x === "reject" || x === "reset"), []);
        assert.equal(new URL(tab.url()).searchParams.get("projectId"), projectId);
        assert.deepEqual(await tab.evaluate(([key,peer]) => [localStorage.getItem(key),localStorage.getItem(peer)], [ownKey,peerKey]), ["{","preserve"]);

        failures = Infinity; docs.length = 0; actions.length = 0;
        await tab.reload({waitUntil:"commit"});
        await tab.getByRole("alert").waitFor();
        assert.deepEqual(docs, ["/"]);
        assert.deepEqual(actions.filter(x => x === "reject" || x === "reset"), []);
        failures = 0;
        await tab.getByRole("button", {name:"重试连接"}).click();
        await tab.locator('main[data-workspace-layout]').waitFor();
        assert.equal(await tab.locator("main[data-workspace-layout]").getAttribute("data-workspace-layout"), "frontend");
        assert.deepEqual(actions.filter(x => x === "reject" || x === "reset"), [], "retry only reopens the workspace");
      } finally { await ctx.close(); }
    });
    const normalEntry = (await fetch(origin + homePath).then(response => response.text()))
      .match(/<script\b[^>]+src="([^"]+\.js)"/)?.[1];
    assert.ok(normalEntry, "production workbench entry script");
    const context = await chineseContext(browser, { viewport: { width: 1366, height: 900 } });
    await api.addBrowserSession(context);
    await context.addInitScript(({ settingsKey, device }) => {
      if (window.parent === window) localStorage.setItem(settingsKey, device);
    }, { settingsKey, device });
    const page = await context.newPage();
    page.on("pageerror", error => pageErrors.push(error.stack ?? error.message));
    page.on("console", message => {
      if (message.type() === "error" && /设置页打开失败|工作区界面打开失败/.test(message.text())) pageErrors.push(message.text());
    });
    const work = page.locator("main[data-workspace-layout]");
    const preset = name => page.locator(`main[data-workspace-preset="${name}"]`);
    await page.goto(origin + homePath);
    await work.waitFor();
    const screenshots = process.env.PINORY_TEST_WORKSPACE_SCREENSHOTS;
    if (screenshots) {
      mkdirSync(screenshots, { recursive: true });
      await page.getByText(/^(会话数据还在|另一条会话已加载)$/).first().waitFor({ timeout: 3000 }).catch(() => {});
      await page.screenshot({ path: join(screenshots, "pinory-standard-wide-preview.png") });
      await page.setViewportSize({ width: 412, height: 850 });
      await page.locator(".chat-topbar").waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.screenshot({ path: join(screenshots, "pinory-standard-phone-preview.png") });
      await page.setViewportSize({ width: 1366, height: 900 });
    }
    db = new DatabaseSync(dbPath);
    const row = () => db.prepare("SELECT * FROM workspace_presentation WHERE device_id=?").get(`project:${projectId}`);
    const inheritedPreset = () => {
      const snapshot = db.prepare("SELECT current_snapshot FROM workspace_presentation WHERE user_id=? AND device_id=?")
        .get("workspace-global", "theme")?.current_snapshot;
      return snapshot ? JSON.parse(snapshot).preset : "standard";
    };
    assert.equal(await page.locator(".workspace-system,.workspace-trial").count(), 0);
    const listStarted = Promise.withResolvers(), listRelease = Promise.withResolvers();
    const holdThemeList = async route => {
      const request = route.request();
      const body = request.headers()["content-type"]?.includes("json") ? request.postDataJSON() : undefined;
      if (body?.action === "list") {
        listStarted.resolve();
        await listRelease.promise;
      }
      await route.continue();
    };
    await page.route("**" + apiPath, holdThemeList);
    const systemPalettes = page.getByRole("group", { name: "配色方案" });
    try {
      const themeList = await openThemeSettings(page);
      const nav = guest(page).getByRole("navigation", { name: "设置页面导航" });
      for (const name of ["账户", "Agent", "权限", "扩展", "模型", "项目存储", "打开方式", "主题"]) {
        await nav.getByRole("button", { name, exact: true }).click();
        const panel = page.getByRole("region", { name, exact: true });
        await panel.waitFor();
        await nav.locator('button[aria-current="page"]').filter({hasText:name}).waitFor();
        assert.equal(await panel.getByRole("heading", { name, exact: true, level: 1 }).count(), 0);
      }
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(await themeList.locator(".workspace-theme-card-caption strong").allTextContents(),
        ["pinory默认", "元栖桌面"]);
      if (screenshots) {
        await themeList.getByRole("img", { name: "pinory默认 · 桌面预览" }).waitFor();
        await themeList.getByRole("img", { name: "元栖桌面 · 桌面预览" }).waitFor();
        await themeList.screenshot({ path: join(screenshots, "theme-cards.png") });
      }
      assert.deepEqual(await systemPalettes.getByRole("button").allTextContents(), ["浅丁香", "深暮紫", "雾蓝晨光", "莓夜微光"]);
      assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue("--ui-accent")), "#6856d9");
      await listStarted.promise;
      assert.equal(await systemPalettes.getByRole("button", { name: "深暮紫" }).isEnabled(), true,
        "customization does not wait for the theme directory listing");
      await systemPalettes.getByRole("button", { name: "深暮紫" }).click();
      await until(() => page.evaluate(() => document.documentElement.dataset.theme === "dark"), "default dark palette did not apply");
    } finally {
      listRelease.resolve();
      await page.unroute("**" + apiPath, holdThemeList);
    }
    await systemPalettes.getByRole("button", { name: "浅丁香" }).click();
    await until(() => page.evaluate(() => document.documentElement.dataset.theme === "light"),
      `default light palette did not apply: ${JSON.stringify(await page.evaluate(() => ({
        theme: document.documentElement.dataset.theme,
        accent: getComputedStyle(document.documentElement).getPropertyValue("--ui-accent").trim(),
        palettes: [...document.querySelectorAll(".workspace-palette-picker button")].map(button => ({
          text: button.textContent?.trim(), pressed: button.getAttribute("aria-pressed"), disabled: button.disabled,
        })),
      })))}`);
    await page.getByRole("button", { name: "关闭设置", exact: true }).click();

    await t.test("a theme change preserves live model communication", async () => {
      const send = await context.newPage();
      await send.goto(origin + "/?projectId=" + sendProjectId);
      for (const index of [1,2]) {
        if (index === 2) {
          await useWorkspaceTheme(send,"使用元栖桌面");
          await guest(send).locator('#agents .person-open[aria-pressed="true"]').click();
        }
        const chat = send.locator('[data-surface="conversation"][data-placed]');
        const input = chat.locator(".composer-shell textarea").first();
        await chat.getByText(/本地验收模型/).first().waitFor();
        await input.fill("独立主题发送验收 " + index);
        await chat.getByRole("button",{name:"发送",exact:true}).click();
        await chat.getByText("本地模型已收到第 " + index + " 条消息",{exact:true}).waitFor();
        assert.equal(await input.inputValue(),"");
      }
      assert.deepEqual(prompts,["独立主题发送验收 1","独立主题发送验收 2"]);
      await useWorkspaceTheme(send,"使用pinory默认");
      await send.close();
    });
    if (process.env.PINORY_VERIFY_WORKSPACE_WEBKIT === "1") {
      await t.test("WebKit phone viewport, keyboard and independent recovery", () => verifyWebKit(origin, normalEntry, api));
    }

    const image = "assets/wall.png";
    const design = { format:"pinory-workspace-theme",schemaVersion:4,id:"browser-example",name:"Test page",
      frontend:testFrontend, wide:{wallpaper:image} };
    const input = page.locator('input[accept*=".zip"]');
    await openThemeSettings(page);
    const upload = async buffer => {
      const reply = page.waitForResponse(r => new URL(r.url()).pathname === apiPath &&
        r.request().headers()["content-type"] === "application/zip");
      await input.setInputFiles({name:"theme.zip",mimeType:"application/zip",buffer});
      return reply;
    };
    assert.equal((await upload(Buffer.from("not a ZIP"))).status(),400);
    assert.equal((await upload(await themeZip(design,[[image,wallpaperPng([21,80,75])]]))).status(),200);
    const credentials = await api(backend + "/api/auth/status").then(r => r.json());
    const headers = {
      "Content-Type": "application/json",
      "X-Pinory-Session": credentials.session.id,
      "X-Pinory-Workspace-Device": device,
      "X-Pinory-Workspace-Project": projectId,
    };
    const resetRequest = (send, changes = {}, body = { action: "reset" }) =>
      send(backend + apiPath, { method: "POST", headers: { ...headers, ...changes }, body: JSON.stringify(body) });
    assert.equal((await resetRequest(fetch)).status, 401);
    assert.equal((await resetRequest(api, { "X-Pinory-Session": "different-session" })).status, 409);
    assert.equal((await resetRequest(api, { Origin: "https://different.invalid" })).status, 403);
    assert.equal((await resetRequest(api, {}, { action: "reset", userId: "another-account" })).status, 400);
    const list = await resetRequest(api, {}, { action: "list" }).then(r => r.json());
    const installed = list.themes.find(entry => entry.theme?.id === design.id);
    const current = await resetRequest(api, {}, { action:"boot" }).then(r=>r.json());
    const invalidGlobal = await resetRequest(api, {}, { action:"activate", preset:"standard", scope:"global",
      themeKey:installed.key, revision:current.revision, globalRevision:current.globalRevision });
    assert.equal(invalidGlobal.status,409);
    assert.deepEqual(await resetRequest(api, {}, { action:"boot" }).then(r=>r.json()),current);
    const standalone = await resetRequest(api, {}, { action:"activate", preset:"standard", scope:"project",revision:current.revision });
    assert.equal(standalone.status,200,await standalone.clone().text());
    const resource = backend + `${apiPath}?themeKey=${installed.key}&asset=${encodeURIComponent(image)}`;
    assert.equal((await api(resource, { headers })).status, 200);
    assert.equal((await resetRequest(api, {}, { action: "activate", scope: "project", revision: row().revision,
      preset: "standard", themeKey: installed.key, preferences: { backgroundColor: "url(https://invalid.example/x)" } })).status, 400);

    const safety = await context.newPage();
    const requests = [];
    safety.on("request", request => requests.push(new URL(request.url()).pathname));
    await safety.goto(origin + "/safe-mode?confirm=1&projectId=" + projectId);
    await safety.getByRole("heading", { name: "Pinory 安全模式" }).waitFor();
    await safety.evaluate(() => localStorage.removeItem("pinory.activeProjectId"));
    assert.deepEqual(requests.filter(path => path.startsWith("/api/")).sort(),
      ["/api/auth/status", "/api/interface-locales", "/api/interface-preference"]);
    assert.equal(requests.some(path => /ReactWorkspaceRoot|WorkspaceSettings/.test(path) || path === normalEntry || path === themeDataPath), false);
    const arrived = Promise.withResolvers(), release = Promise.withResolvers();
    const delayedActivation = async route => {
      if (route.request().postDataJSON()?.action === "activate") {
        arrived.resolve();
        await release.promise;
      }
      await route.continue();
    };
    await openThemeSettings(page);
    const isPresentationRequest = url => new URL(url).pathname === apiPath;
    await page.route(isPresentationRequest, delayedActivation);
    const stale = page.evaluate(async ({ device, projectId, session, revision, themeKey }) => {
      const response = await fetch("/api/workspace-presentation", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Pinory-Workspace-Device": device,
          "X-Pinory-Workspace-Project": projectId,
          "X-Pinory-Session": session,
        },
        body: JSON.stringify({ action: "activate", revision, preset: "standard", themeKey, scope: "project" }),
      });
      return response.status;
    }, { device, projectId, session: credentials.session.id, revision: row().revision, themeKey: installed.key });
    await Promise.race([
      arrived.promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error("stale theme activation was not intercepted")), 5_000)),
    ]);
    try {
      await safety.getByRole("button", { name: "恢复默认主题" }).click();
      await safety.locator('main[data-workspace-preset="standard"]').waitFor();
    } finally { release.resolve(); }
    assert.equal(await stale, 409);
    await page.unroute(isPresentationRequest, delayedActivation);
    await safety.close();

    // Damage the selected theme and the local personal layout at the same time.
    db.prepare("UPDATE workspace_presentation SET current_snapshot=? WHERE device_id=?").run("{", `project:${projectId}`);
    await page.evaluate(userId => localStorage.setItem(`pinory.workspace.personal.v1:${userId}:theme-recovery`, "{"), credentials.user.userId);
    await page.reload();
    await page.locator(`main[data-workspace-preset="${inheritedPreset()}"]`).waitFor();
    assert.equal(row().current_snapshot, null);
    assert.deepEqual(pageErrors, []);

    const globalSelection = db.prepare("SELECT revision FROM workspace_presentation WHERE user_id=? AND device_id=?")
      .get("workspace-global", "theme");
    const standardGlobal = await resetRequest(api, {}, {
      action: "activate", revision: globalSelection?.revision ?? null, preset: "standard", scope: "global",
    });
    assert.equal(standardGlobal.status, 200);
    const failedSettingsPage = await context.newPage();
    await failedSettingsPage.route(url => /\/assets\/WorkspaceSettings[^/]*\.js$/.test(url.pathname), route => route.abort());
    await failedSettingsPage.goto(origin + homePath);
    const failedNav = failedSettingsPage.locator(".sidebar .settings-nav");
    await failedNav.getByRole("button", { name: "设置", exact: true }).click();
    await failedNav.getByRole("button", { name: "主题", exact: true }).click();
    await failedSettingsPage.getByRole("alert").filter({ hasText: "设置暂时无法打开" }).waitFor();
    await failedSettingsPage.getByRole("button", { name: "关闭此设置页", exact: true }).click();
    await failedSettingsPage.locator("main[data-workspace-layout]").waitFor();
    assert.equal(new URL(failedSettingsPage.url()).pathname, "/");
    await failedSettingsPage.close();

    const tasks = async body => {
      const response = await api(backend + `/api/extensions/http/app/${projectId}/pinory-tasks/tasks`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      assert.equal(response.status, 200, await response.clone().text());
      const { result } = await response.json();
      assert.ok(result);
      return result;
    };
    const title = "安全模式期间的定时提醒";
    assert.equal((await tasks({ action: "read-config" })).dryRun, true);
    const dueAt = Date.now() + 10_000;
    const configured = await tasks({ action: "create-task", draft: {
      title, mode: "reminder", scheduleKind: "once", onceAt: new Date(dueAt).toISOString(),
    } });
    assert.equal(configured.backgroundWarning, undefined);
    const taskId = configured.tasks.find(task => task.title === title).id;
    scheduler = new DatabaseSync(join(project, ".pi/pinory/background.sqlite"), { readOnly: true });
    const plan = scheduler.prepare("SELECT key,due FROM plans WHERE key LIKE '%pinory-tasks%'").get();
    assert.equal(plan?.due, dueAt, "the Tasks App must persist its alarm before layout recovery");
    assert.equal(configured.runs.some(run => run.taskId === taskId), false);
    const mobileContext = await chineseContext(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await api.addBrowserSession(mobileContext);
    await mobileContext.addInitScript(({ settingsKey, device }) => {
      if (window.parent === window) localStorage.setItem(settingsKey, device);
    }, { settingsKey, device });
    const blank = await mobileContext.newPage();
    await blank.route("**" + normalEntry, route => route.abort(), { times: 2 });
    await blank.goto(origin + homePath, { waitUntil: "commit" });
    await blank.locator("[data-boot-retry]").click();
    await blank.locator('main[data-workspace-preset="standard"]').waitFor();
    assert.equal(new URL(blank.url()).searchParams.get("projectId"), projectId);
    await until(async () => {
      const config = await tasks({ action: "read-config" });
      const runs = config.runs.filter(run => run.taskId === taskId);
      if (!runs.length) return false;
      assert.equal(runs.length, 1);
      assert.equal(runs[0].trigger, "auto");
      assert.equal(runs[0].status, "dry-run");
      assert.ok(runs[0].finishedAt);
      assert.ok(config.tasks.some(task => task.id === taskId));
      return true;
    }, "server scheduler did not run the task after theme recovery").catch(error => {
      const executions = scheduler.prepare("SELECT state,error FROM executions WHERE plan=?").all(plan.key);
      throw new Error(`${error.message}: ${JSON.stringify(executions)}`, { cause: error });
    });
    assert.deepEqual(readFileSync(historyFile), beforeHistory);
    assert.equal(readFileSync(projectFile, "utf8"), "项目文件保持原样\n");
    await mobileContext.close();
    await browser.close();
    browser = undefined;
    if (process.env.PINORY_VERIFY_WORKSPACE_PWA) {
      await t.test("Windows installed Web App recovery", () =>
        verifyWindowsWebApp(process.env.PINORY_VERIFY_WORKSPACE_PWA, root, origin, normalEntry, api));
    }

    // Revocation must close an existing data stream, not just reject a new
    // request. Use the same authenticated session that was trying the theme.
    const eventsUrl = `${backend}/api/agent/${history.getSessionId()}/events?${new URLSearchParams({
      projectId, agentId: bootstrap.agentId,
    })}`;
    const lifetime = AbortSignal.timeout(12_000);
    const events = await api(eventsUrl, { signal: lifetime });
    assert.equal(events.status, 200);
    const reader = events.body.getReader();
    try {
      const decode = new TextDecoder();
      let received = "";
      while (!received.includes('"type":"connected"')) {
        const { done, value } = await reader.read();
        assert.equal(done, false, "the authorized subscription must be live before revocation");
        received += decode.decode(value, { stream: true });
      }
      const revoke = await api(backend + "/api/auth/sessions/revoke", {
        method: "POST", headers, body: JSON.stringify({ sessionId: credentials.session.id }),
      });
      assert.equal(revoke.status, 200);
      await (async () => {
        try { while (!(await reader.read()).done) { /* Drain frames sent before revocation. */ } }
        catch (error) { if (lifetime.aborted) throw error; }
      })();
      assert.equal(lifetime.aborted, false, "revocation must disconnect the active stream before the client times out");
      assert.equal((await api(eventsUrl)).status, 401, "the old session may not reconnect");
      assert.equal((await api(resource, { headers })).status, 401, "the old session may not read theme resources");
    } finally {
      await reader.cancel().catch(() => {});
    }
  } catch (error) {
    throw new Error(`Workspace acceptance failed:\n${error.stack ?? error}\n${pageErrors.join("\n")}\n${output}`, { cause: error });
  }
});
