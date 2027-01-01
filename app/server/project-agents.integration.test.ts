import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as reservePort } from "node:net";
import { join, resolve } from "node:path";
import test from "node:test";
import { provisionProjects } from "../../tests/fixtures/control-plane.ts";
import { saveVerificationLanguage } from "../../tests/verification/control-plane.mjs";
import { resizeVerificationWindow, verificationBrowserExecutable, verificationBrowserLaunchOptions, verificationTemp } from "../../tests/verification/context.mjs";
import { hostUiBuildOptions, hostUiPlugins } from "../../scripts/host-ui-plugins.mjs";
import { openControlPlane } from "../core/control-plane/index.ts";
import { BotRepository } from "../core/bots/repository.ts";
import { defaultRunnerConfig } from "../core/security/runner-config.ts";
import { botSourceModelRequired } from "../shared/bots.ts";

test("real multi-Agent APIs and React menus/settings preserve identity, permissions and mobile layout", { timeout: 240_000 }, async t => {
  const root = mkdtempSync(join(verificationTemp(), "pinory-multi-agent-ui-")), home = join(root, "home"), project = join(root, "project");
  mkdirSync(project, { recursive: true });
  provisionProjects(home, [{ id: "ui-project", name: "验收项目", path: project, summary: "", executionMode: "host-unrestricted" }]);
  if (process.platform === "win32") {
    const runnerConfig = {
      ...defaultRunnerConfig, wslDistribution: `pinory-test-${process.pid}-unused`
    };
    for (const pinoryHome of [home, process.env.PINORY_HOME].filter(Boolean) as string[]) {
      mkdirSync(join(pinoryHome, ".pi", "pinory"), { recursive: true });
      writeFileSync(join(pinoryHome, ".pi", "pinory", "security-runner.json"), JSON.stringify(runnerConfig));
    }
  }
  // This fixture cannot contact a real model, business database or runtime.
  mkdirSync(join(project, ".pi"), { recursive: true });
  writeFileSync(join(project, ".pi/settings.json"), "{}");
  const projectModels = JSON.stringify({ providers: {
    fixture: { name: "验收供应商", api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", apiKey: "fixture-only",
      models: [{ id: "fixture-chat", name: "验收文字模型" }, { id: "another-model", name: "会话自选模型" }] },
  } });
  writeFileSync(join(project, ".pi/models.json"), projectModels);
  mkdirSync(join(project, "参考资料"));
  const reservation = reservePort(); reservation.listen(0, "127.0.0.1"); await once(reservation, "listening");
  const port = (reservation.address() as { port: number }).port; await new Promise<void>(done => reservation.close(() => done()));
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["--experimental-strip-types", resolve("app/server/server.ts")], {
    env: { ...process.env, PINORY_HOME: home, PINORY_RUNTIME_HOME: join(root, "runtime"), PINORY_CACHE_DIR: join(root, "cache"), PINORY_PORT: String(port), PINORY_HOST: "127.0.0.1", PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" },
    stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let output = ""; child.stdout!.on("data", chunk => { output += String(chunk); }); child.stderr!.on("data", chunk => { output += String(chunk); });
  let closeUi = async () => {};
  let cleanupProjects = async () => {};
  const createdPaths = new Set([project]);
  t.after(async () => {
    await closeUi();
    try { if (child.exitCode === null) await cleanupProjects(); }
    finally {
      if (child.exitCode === null) { child.kill(); await once(child, "exit"); }
      // Projects deleted earlier in the UI are no longer in bootstrap. Release
      // their execution resources after the server and late work have stopped.
      const { projectContainerName } = await import("../core/security/sandbox/project-containers.ts");
      const { resolveContainerEngineAsync } = await import("../core/security/sandbox/container-engine.ts");
      const { runContainerCommand } = await import("../core/security/sandbox/container-command.ts");
      const engine = await resolveContainerEngineAsync();
      for (const path of createdPaths) {
        assert.ok(resolve(path).startsWith(root + (process.platform === "win32" ? "\\" : "/")));
        if (!engine) continue;
        // The test owns these exact resource names. Docker can recreate an
        // unlabeled empty volume if a late startup races a UI project removal.
        // After stopping the server there can be no further startup.
        for (const args of [["rm", "-f", projectContainerName(path)]]) {
          const result = await runContainerCommand(engine, args, 15_000);
          assert.ok(result.code === 0 || /no such|no volume with name|not found/i.test(result.stderr), result.stderr);
        }
      }
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
  const deadline = Date.now() + 30_000;
  while (true) { try { if ((await fetch(origin + "/api/auth/status")).ok) break; } catch { /* Isolated startup. */ } assert.ok(Date.now() < deadline && child.exitCode === null, output); await new Promise(done => setTimeout(done, 50)); }
  assert.equal((await fetch(origin + "/api/agents?projectId=ui-project")).status, 401);
  const setup = await fetch(origin + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "test-owner", password: "temporary password" }) });
  assert.equal(setup.status, 200, await setup.clone().text());
  const cookie = setup.headers.get("set-cookie")!.split(";")[0];
  const call = async (url: string, method = "GET", body?: unknown) => {
    const response = await fetch(origin + url, { method, headers: { cookie, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, value: await response.json() as any };
  };
  await saveVerificationLanguage(origin, async (url, init) => fetch(url, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), cookie } }), "zh-CN");
  cleanupProjects = async () => {
    assert.equal((await call("/api/project-runtime-settings", "PATCH", { projectId: "ui-project", executionMode: "host-unrestricted" })).status, 200);
    const projects = (await call("/api/bootstrap?projectId=ui-project")).value.projects;
    for (const item of [...projects.filter((entry: any) => entry.id !== "ui-project"), ...projects.filter((entry: any) => entry.id === "ui-project")]) {
      assert.ok(resolve(item.path).startsWith(root + (process.platform === "win32" ? "\\" : "/")), "Cleanup stays inside this test's root");
      const result = await call("/api/project-delete", "POST", { projectId: item.id, permissionProjectId: "ui-project", mode: "keepData" });
      assert.equal(result.status, 200, JSON.stringify(result.value));
    }
  };
  const base = "/api/agents?projectId=ui-project", first = (await call(base)).value.agents[0];
  const firstAgentConfig = join(project, ".pi", "agents", first.id, "agent.json");
  const savedAgentConfig = readFileSync(firstAgentConfig);
  try {
    writeFileSync(firstAgentConfig, "{\"name\":");
    const failedRead = await call(`/api/agents/${first.id}?projectId=ui-project`);
    assert.equal(failedRead.status, 500);
    assert.deepEqual(failedRead.value, { error: "服务器内部错误" });
    assert.equal(JSON.stringify(failedRead.value).includes("Unexpected end"), false);
  } finally { writeFileSync(firstAgentConfig, savedAgentConfig); }
  assert.deepEqual((await call("/api/models?projectId=ui-project")).value.defaultModel, { provider: "fixture", modelId: "fixture-chat" });
  const startupModelsConfig = (await call("/api/models-config?projectId=ui-project&includeAuth=0")).value;
  assert.ok(startupModelsConfig.providers.every((provider: any) => provider.auth === undefined));
  assert.equal(first.description, "日常事务");
  assert.equal((await call("/api/agents?projectId=other")).status, 404);
  assert.equal((await call(base, "POST", { name: "乙", description: "" })).status, 400);
  const second = (await call(base, "POST", { name: "核对助手", description: "检查业务结果" })).value.agent;
  assert.equal(second.model.mode, "inherit"); assert.equal(second.extensions.mode, "inherit");
  const item = `/api/agents/${second.id}?projectId=ui-project`;
  assert.equal((await call(item, "PATCH", { instructions: "先核对原始资料", extensions: { mode: "select", extensionIds: [] }, isDefault: true })).status, 200);
  const bootstrap = (await call("/api/bootstrap?projectId=ui-project")).value;
  assert.equal(bootstrap.agentId, second.id); assert.equal(bootstrap.shellPolicy.projectNavigation, "local-picker");
  assert.equal((await call(`/api/agents/${second.id}?projectId=other`)).status, 404);
  assert.equal((await call(`/api/agents/${first.id}?projectId=ui-project`, "DELETE")).status, 200);
  assert.equal((await call(item, "DELETE")).status, 400, "Last Agent cannot be deleted");
  const isolatedMode = await call("/api/project-runtime-settings", "PATCH", { projectId: "ui-project", executionMode: "project-isolated" });
  assert.equal(isolatedMode.status, 200, JSON.stringify(isolatedMode.value));
  const renamedWhileIsolated = await call("/api/project-name", "POST", {
    projectId: "ui-project", permissionProjectId: "ui-project", name: "隔离项目管理"
  });
  assert.equal(renamedWhileIsolated.status, 200);
  const renamedProject = renamedWhileIsolated.value.projects.find((project: any) => project.id === "ui-project");
  assert.equal(renamedProject.name, "隔离项目管理");
  assert.equal(renamedProject.executionMode, "project-isolated");
  assert.equal((await call("/api/project-name", "POST", {
    projectId: "ui-project", permissionProjectId: "ui-project", name: "验收项目"
  })).status, 200);
  const localMode = await call("/api/project-runtime-settings", "PATCH", { projectId: "ui-project", executionMode: "host-unrestricted" });
  assert.equal(localMode.status, 200, `${JSON.stringify(localMode.value)}\n${output}`);
  assert.equal((await call("/api/bots?projectId=ui-project", "POST", { agentId: second.id })).status, 403);
  assert.equal((await call(item, "PATCH", {
    model: { mode: "select", provider: "missing-fixture", modelId: "missing-fixture" },
  })).status, 200);
  // Retained local previews still belong in the Agent picker after hosting
  // became a prerequisite for creating new Bots.
  const plane = openControlPlane(join(home, ".pi", "pinory", "control.sqlite"));
  try {
    new BotRepository(plane.database).create("ui-project", second.id, plane.identity.ownerId, "核对助手", "检查业务结果", true);
  } finally { plane.database.close(); }

  const browserExecutable = verificationBrowserExecutable();
  if (!browserExecutable) { t.diagnostic("Browser unavailable: API checks completed; browser checks not run"); return; }
  const { build, preview } = await import("vite");
  const buildConfig = { configFile: false as const, root: resolve("."), cacheDir: join(root, "vite-cache"),
    plugins: hostUiPlugins(), logLevel: "warn" as const,
    build: { ...hostUiBuildOptions(resolve(".")), outDir: join(root, "dist"), emptyOutDir: true } };
  await build(buildConfig);
  const web = await preview({ ...buildConfig,
    preview: { host: "127.0.0.1", port: 0, cors: false, strictPort: true, proxy: { "/api": { target: origin, ws: true } } } });
  closeUi = async () => { await web.close(); };
  const webOrigin = `http://127.0.0.1:${(web.httpServer!.address() as { port: number }).port}`;
  const { chromium } = await import("playwright");
  const desktopViewport = { width: 1366, height: 900 };
  const browser = await chromium.launch(verificationBrowserLaunchOptions(desktopViewport));
  closeUi = async () => { await browser.close(); await web.close(); };
  const context = await browser.newContext({ locale: "zh-CN", hasTouch: true, viewport: desktopViewport });
  await context.addCookies([{ name: cookie.slice(0, cookie.indexOf("=")), value: cookie.slice(cookie.indexOf("=") + 1), url: webOrigin, httpOnly: true, sameSite: "Lax" }]);
  const page = await context.newPage(), errors: string[] = [];
  page.setDefaultTimeout(15_000);
  page.on("pageerror", error => errors.push(error.message));
  // The theme owns the sidebar; its menu slot places host-owned controls over it.
  const theme = page.frameLocator("iframe.workspace-frontend").frameLocator('iframe[title="Pinory"]');
  const sidebar = theme.locator(".theme-directory .sidebar");
  const directoryMenu = page.locator('[data-surface="directory-menu"][data-placed]');
  const agentMenu = sidebar.getByRole("button", { name: "Agent 菜单", exact: true });
  const projectMenu = sidebar.getByRole("button", { name: "项目菜单", exact: true });
  await page.goto(webOrigin, { waitUntil: "commit", timeout: 120_000 });
  await agentMenu.waitFor({ timeout: 90_000 });
  await agentMenu.click();
  await directoryMenu.waitFor();
  assert.equal(await directoryMenu.locator(".agent-project-link").count(), 0, "Agent menu no longer nests project navigation");
  const retainedBot = directoryMenu.getByRole("button", { name: "核对助手 自用 Bot", exact: true });
  await retainedBot.waitFor();
  assert.equal(await directoryMenu.getByRole("button", { name: "创建 Bot", exact: true }).count(), 0);
  await retainedBot.click();
  const selfBot = page.getByRole("region", { name: "核对助手" });
  await selfBot.getByText("自用 Bot", { exact: true }).waitFor();
  await selfBot.getByRole("textbox", { name: "消息", exact: true }).waitFor();
  assert.equal(await page.locator(".chat-panel:visible").count(), 1, "Bot replaces the main chat, rather than opening a dialog");
  assert.deepEqual(await selfBot.getByRole("group", { name: "消息附件" }).getByRole("button").evaluateAll(buttons =>
    buttons.map(button => button.getAttribute("aria-label"))), ["添加图片", "添加文件"]);
  assert.equal(await page.getByRole("dialog").count(), 0, "Author management does not interrupt normal Bot use");
  await selfBot.getByRole("button", { name: "Bot 设置", exact: true }).click();
  const botSettings = page.getByRole("dialog", { name: "Bot 设置" });
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const positions = await Promise.all(
      ["上下文预算（Token）", "文件保留天数", "暂存上限（MiB）"].map(async name => [
        (await botSettings.getByText(name, { exact: true }).boundingBox())?.y,
        (await botSettings.getByRole("spinbutton", { name, exact: true }).boundingBox())?.y,
      ]),
    );
    assert.ok(positions[0].every(y => typeof y === "number"));
    assert.deepEqual(positions, [positions[0], positions[0], positions[0]], `Bot settings fields align at ${width}px`);
  }
  await page.setViewportSize({ width: 1366, height: 900 });
  await botSettings.getByRole("button", { name: "运行配置", exact: true }).click();
  const dataAccess = botSettings.getByRole("region", { name: "作者资料与扩展数据" });
  await dataAccess.getByRole("button", { name: "📁 参考资料", exact: true }).waitFor();
  await dataAccess.getByRole("heading", { name: "作者项目里的扩展数据（可选）" }).waitFor();
  await botSettings.getByRole("button", { name: "关闭", exact: true }).click();
  const rejected = page.waitForResponse(response =>
    /\/api\/bots\/[^/]+\/runs$/.test(new URL(response.url()).pathname) && response.request().method() === "POST");
  await selfBot.getByRole("textbox", { name: "消息", exact: true }).fill("Model setup check");
  await selfBot.getByRole("button", { name: "发送", exact: true }).click();
  assert.equal((await (await rejected).json()).code, botSourceModelRequired);
  await selfBot.getByRole("button", { name: "去来源 Agent 选模型" }).click();
  const sourceSettings = page.getByRole("region", { name: "Agent 设置" });
  await sourceSettings.getByLabel("Agent 模型", { exact: true }).waitFor();
  assert.equal(await sourceSettings.getByLabel("正在设置的 Agent").inputValue(), second.id);
  await page.getByRole("button", { name: "关闭设置", exact: true }).click();
  await selfBot.getByRole("button", { name: "返回 Agent", exact: true }).click();
  await selfBot.waitFor({ state: "detached" });
  const circle = sidebar.getByRole("button", { name: "切换到 自用 Bot 核对助手", exact: true });
  const botTouch = await context.newCDPSession(page);
  const agentBox = await sidebar.locator(".agent-circle.selected").boundingBox();
  assert.ok(agentBox);
  const cardX = agentBox.x + agentBox.width - 10, cardY = agentBox.y + 20;
  await botTouch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: cardX, y: cardY }] });
  await botTouch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: cardX - 44, y: cardY }] });
  await botTouch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: cardX - 78, y: cardY }] });
  await circle.getByText("检查业务结果", { exact: true }).waitFor();
  await botTouch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await botTouch.detach();
  assert.equal(await circle.getAttribute("aria-pressed"), "false", "Swipe previews without opening the Bot");
  await circle.tap();
  await selfBot.waitFor();
  await circle.and(sidebar.locator('[aria-pressed="true"]')).waitFor();
  await agentMenu.click();
  const entry = directoryMenu.getByRole("button", { name: "核对助手 自用 Bot", exact: true });
  await entry.getByText("检查业务结果", { exact: true }).waitFor();
  await entry.locator("..").getByRole("button", { name: "改名 核对助手", exact: true }).click();
  await directoryMenu.getByLabel("名称", { exact: true }).fill("我的核对 Bot");
  await directoryMenu.getByRole("button", { name: "保存", exact: true }).click();
  const renamed = page.getByRole("region", { name: "我的核对 Bot", exact: true });
  await renamed.waitFor();
  await sidebar.getByRole("button", { name: "切换到 自用 Bot 我的核对 Bot", exact: true }).waitFor();
  assert.equal((await call(item)).value.agent.name, "核对助手");
  await directoryMenu.getByRole("button", { name: "核对助手 检查业务结果", exact: true }).click();
  await renamed.waitFor({ state: "detached" });
  if (await agentMenu.getAttribute("aria-expanded") === "false") {
    await agentMenu.click();
  }
  await directoryMenu.getByRole("button", { name: "新建 Agent", exact: true }).click();
  await directoryMenu.getByLabel("名称", { exact: true }).fill("写作助手");
  await directoryMenu.getByLabel("职责", { exact: true }).fill("撰写和整理文稿");
  await directoryMenu.getByRole("button", { name: "创建", exact: true }).click();
  await sidebar.locator(".agent-circle.selected strong").filter({ hasText: "写作助手" }).waitFor();
  const settingsNav = sidebar.locator(".settings-nav");
  const openSidebarSettings = async (name: string) => {
    // External headless Chromium may clip pointer input near the iframe's footer.
    if (await settingsNav.getAttribute("open") === null) await settingsNav.locator("summary").press("Enter");
    await settingsNav.getByRole("button", { name, exact: true }).press("Enter");
  };
  await openSidebarSettings("Agent");
  await page.getByRole("region", { name: "Agent 设置" }).waitFor();
  const writer = (await call(base)).value.agents.find((agent: any) => agent.name === "写作助手");
  assert.ok(writer);
  await page.getByLabel("正在设置的 Agent").selectOption(writer.id);
  await page.getByRole("button", { name: "身份与职责", exact: true }).click();
  await page.getByLabel("补充指令", { exact: true }).fill("简练清楚，先检查文件再动笔。");
  await page.getByRole("navigation", { name: "Agent 设置分类" }).getByRole("button", { name: "模型", exact: true }).click();
  assert.equal(await page.getByLabel("使用项目默认模型").isChecked(), true);
  await page.getByText("当前：验收供应商 · 验收文字模型", { exact: true }).waitFor();
  await page.getByRole("button", { name: "可用扩展", exact: true }).click();
  await page.getByLabel("单独选择扩展").check();
  assert.equal(await page.locator('.agent-extension-list input[type="checkbox"]').count() > 0, true);
  const screenshotDirectory = process.env.PINORY_SCREENSHOT_DIR;
  if (screenshotDirectory) { mkdirSync(screenshotDirectory, { recursive: true }); await page.screenshot({ path: join(screenshotDirectory, "agent-settings-desktop.png") }); }
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "Mobile page must not overflow");
  if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, "agent-settings-mobile.png") });
  const savingWriter = page.waitForResponse(response => response.request().method() === "PATCH"
    && new URL(response.url()).pathname === `/api/agents/${writer.id}`);
  await page.getByRole("button", { name: "保存设置", exact: true }).click();
  assert.equal((await savingWriter).status(), 200);
  const saved = (await call(`/api/agents/${writer.id}?projectId=ui-project`)).value.agent;
  assert.equal(saved.instructions, "简练清楚，先检查文件再动笔。"); assert.equal(saved.extensions.mode, "select");
  // Exercise the production navigation, not a separate mockup component.
  const navigationShots = process.env.PINORY_SCREENSHOT_DIR;
  const shot = async (name: string) => { if (navigationShots) await sidebar.locator(".project-picker-section").screenshot({ path: join(navigationShots, name + ".png") }); };
  const openMobileDirectory = async () => {
    const button = theme.getByRole("button", { name: "项目与会话", exact: true });
    if (await button.getAttribute("aria-expanded") === "false") await button.click();
    await sidebar.locator('.agent-navigation[data-mobile="true"]').waitFor();
  };
  const reloadWorkspace = async () => {
    await page.reload({ waitUntil: "commit" });
    if (page.viewportSize()!.width < 800) await openMobileDirectory();
    await sidebar.locator(".agent-circle.selected").waitFor();
  };
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.getByRole("button", { name: "关闭设置", exact: true }).click();
  const composerModel = page.getByTitle("切换模型", { exact: true });
  await composerModel.getByText("验收文字模型", { exact: true }).waitFor();
  await composerModel.click();
  await page.getByRole("button", { name: "会话自选模型 验收供应商", exact: true }).click();
  await composerModel.getByText("会话自选模型", { exact: true }).waitFor();
  if (!await sidebar.isVisible()) await page.getByRole("button", { name: "项目与会话", exact: true }).click();
  await sidebar.getByTitle("新会话", { exact: true }).click();
  await composerModel.getByText("验收文字模型", { exact: true }).waitFor();
  await shot("agent-navigation-desktop-fits");
  for (let index = 0; index < 7; index++) assert.equal((await call(base, "POST", { name: "资料助手" + index, description: "整理项目资料" })).status, 201);
  await reloadWorkspace();
  assert.equal(await sidebar.locator(".agent-circle-overflow").count(), 0);
  await shot("agent-navigation-desktop-day");
  const nav = sidebar.locator(".agent-navigation");
  const rail = nav.locator(".agent-navigation-rail");
  const selected = rail.locator(".agent-circle.selected");
  const expanded = rail.locator(".agent-circle.expanded");
  const waitForExpandedAgent = (index: string | number | null) =>
    rail.locator(`.agent-circle.expanded[data-agent-index="${index}"]`).waitFor();
  const bounds = await nav.evaluate(nav => { const box = nav.getBoundingClientRect(); return { right:box.right, actions:[...nav.querySelectorAll(".agent-navigation-action")].map(button=>button.getBoundingClientRect().right) }; });
  assert.ok(bounds.actions.every(right=>right<=bounds.right+1));
  assert.ok(await rail.locator(".agent-circle:not(.expanded)").count()>0);
  const selectedId = await selected.getAttribute("data-agent-index");
  const hit = await rail.evaluate(element => {
    const box = element.getBoundingClientRect(), y = box.top + 23;
    for (let x = box.left + 1; x < box.right; x += 2) {
      const button = document.elementFromPoint(x, y)?.closest<HTMLElement>(".agent-circle:not(.expanded)");
      if (button?.dataset.agentIndex) return { x: x - box.left, y: y - box.top, index: button.dataset.agentIndex };
    }
    return null;
  });
  const railBox = await rail.boundingBox();
  assert.ok(hit && railBox);
  await page.mouse.move(railBox.x + hit.x, railBox.y + hit.y);
  await waitForExpandedAgent(hit.index);
  await shot("agent-navigation-desktop-preview");
  assert.equal(await selected.getAttribute("data-agent-index"), selectedId, "Hover previews without changing Agent");
  await agentMenu.hover();
  await waitForExpandedAgent(selectedId);
  const appearance = await selected.evaluate(selected => ({
    fill: getComputedStyle(selected).backgroundColor,
    avatarFill: getComputedStyle(selected.querySelector(".agent-circle-avatar")!).backgroundColor,
    avatarRadius: getComputedStyle(selected.querySelector(".agent-circle-avatar")!).borderRadius,
  }));
  assert.notEqual(appearance.fill, "rgba(0, 0, 0, 0)", JSON.stringify(appearance));
  assert.notEqual(appearance.avatarFill, "rgba(0, 0, 0, 0)", JSON.stringify(appearance));
  assert.equal(appearance.avatarRadius, "50%");
  await selected.click();
  assert.equal(await selected.locator("strong").innerText(), "写作助手");
  await agentMenu.click();
  await directoryMenu.getByRole("button", { name: "改名 写作助手", exact: true }).click();
  await directoryMenu.getByLabel("名称", { exact: true }).fill("文稿助手");
  await directoryMenu.getByRole("button", { name: "保存", exact: true }).click();
  await selected.locator("strong").filter({ hasText: "文稿助手" }).waitFor();
  const removeAgent = directoryMenu.getByRole("button", { name: "删除 资料助手6", exact: true });
  await removeAgent.click();
  await directoryMenu.getByRole("button", { name: "确认删除", exact: true }).click();
  await removeAgent.waitFor({ state: "detached" });
  assert.equal((await call(base)).value.agents.some((agent: any) => agent.name === "资料助手6"), false);
  await projectMenu.click();
  await directoryMenu.locator(".project-menu").waitFor();
  assert.equal(await directoryMenu.locator(".agent-switcher-menu").count(), 0);
  assert.equal(await agentMenu.getAttribute("aria-expanded"), "false");
  await directoryMenu.getByRole("button", { name: "添加项目", exact: true }).click();
  await directoryMenu.getByPlaceholder("项目名称", { exact: true }).fill("导航临时项目");
  await directoryMenu.getByRole("button", { name: "添加", exact: true }).click();
  await directoryMenu.locator(".project-menu").waitFor({ state: "detached" });
  const createdProject = (await call("/api/bootstrap")).value.projects.find((entry: any) => entry.name === "导航临时项目");
  assert.ok(createdProject);
  createdPaths.add(createdProject.path);
  mkdirSync(join(createdProject.path, ".pi"), { recursive: true });
  writeFileSync(join(createdProject.path, ".pi/models.json"), projectModels);
  writeFileSync(join(createdProject.path, ".pi/settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "another-model" }));
  await projectMenu.click();
  const projectItem = (name: string) => directoryMenu.locator(".project-menu-item").filter({ hasText: name });
  await projectItem("验收项目").click();
  await composerModel.getByText("验收文字模型", { exact: true }).waitFor();
  await projectMenu.click();
  await projectItem("导航临时项目").click();
  await composerModel.getByText("会话自选模型", { exact: true }).waitFor();
  await projectMenu.click();
  await projectItem("验收项目").click();
  await composerModel.getByText("验收文字模型", { exact: true }).waitFor();
  await projectMenu.click();
  const projectRow = directoryMenu.locator(".project-menu-row").filter({ hasText: "导航临时项目" });
  await projectRow.getByRole("button", { name: "改名", exact: true }).click();
  const projectRename = directoryMenu.locator(".project-rename-input");
  await projectRename.fill("导航项目二");
  await projectRename.press("Enter");
  const renamedProjectRow = directoryMenu.locator(".project-menu-row").filter({ hasText: "导航项目二" });
  await renamedProjectRow.getByRole("button", { name: "删除项目", exact: true }).click();
  const deletion = page.waitForResponse(response => new URL(response.url()).pathname === '/api/project-delete' && response.request().method() === 'POST').catch(async error => {
    t.diagnostic('Project deletion server output: ' + output.slice(-8_000));
    t.diagnostic('Page errors: ' + JSON.stringify(errors));
    t.diagnostic('Current project menu: ' + await directoryMenu.locator('.project-menu').innerText({ timeout: 1000 }).catch(() => '(closed)'));
    throw error;
  });
  await directoryMenu.getByRole("button", { name: "保留数据", exact: true }).click();
  const deleted = await deletion; assert.equal(deleted.status(), 200, await deleted.text());
  await renamedProjectRow.waitFor({ state: "detached" });
  if (await projectMenu.getAttribute("aria-expanded") === "true") await projectMenu.click();
  await openSidebarSettings("主题");
  await page.getByRole("group", { name: "配色方案" }).getByRole("button", { name: "深暮紫", exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await page.getByRole("button", { name: "关闭设置", exact: true }).click();
  await shot("agent-navigation-desktop-night");
  await resizeVerificationWindow(page, { width: 390, height: 844 });
  await openMobileDirectory();
  assert.equal(await sidebar.locator(".agent-circle-overflow").count(), 0);
  await shot("agent-navigation-mobile-night");
  const touch=await page.context().newCDPSession(page), box=await rail.boundingBox(); assert.ok(box);
  const original=await selected.getAttribute("data-agent-index");
  const initialPreview=Number(await expanded.getAttribute("data-agent-index"));
  const agentCount=(await call(base)).value.agents.length;
  const expandedBox=await expanded.boundingBox();assert.ok(expandedBox);
  const x=expandedBox.x+expandedBox.width/2,y=box.y+23;
  await touch.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y}]});
  await touch.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:x-45,y}]});
  await touch.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:x-85,y}]});
  // Raw CDP input dispatch does not wait for React to commit the new preview.
  // Observe the last move before comparing it with the selection on release.
  // The navigation advances one card per 72px to keep touch previews deliberate.
  await waitForExpandedAgent(Math.min(agentCount-1,initialPreview+1));
  assert.equal(await selected.getAttribute("data-agent-index"),original,"Dragging only previews");
  const target=await expanded.getAttribute("data-agent-index"); assert.notEqual(target,original);
  await touch.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  assert.equal(await selected.getAttribute("data-agent-index"),original,"Releasing a swipe must not select or open an Agent");
  assert.equal(await agentMenu.isVisible(),true,"Preview leaves navigation open");
  await shot("agent-navigation-mobile-preview");
  // A real pointerup can arrive without the browser's compatibility click
  // after swiping. Suppress that click deliberately and verify the tap itself
  // selects once. Desktop and keyboard clicks are covered earlier above.
  const documentRoot = theme.locator("html");
  const compatibilityClick = await documentRoot.evaluateHandle(owner => {
    const stop = (event: Event) => { if ((event.target as Element).closest('.agent-circle')) event.stopImmediatePropagation(); };
    owner.addEventListener('click', stop, true);
    return stop;
  });
  try {
    await expanded.tap();
    const targetAgent = (await call(base)).value.agents[Number(target)].id;
    await page.waitForFunction(({projectId,agentId})=>localStorage.getItem(`pinory.agent.${projectId}`)===agentId,{projectId:"ui-project",agentId:targetAgent});
  } finally {
    await compatibilityClick.evaluate(stop => document.documentElement.removeEventListener('click', stop, true));
    await compatibilityClick.dispose();
  }
  await openMobileDirectory();
  await rail.locator(`.agent-circle.selected[data-agent-index="${target}"]`).waitFor();
  await touch.detach();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await shot("agent-navigation-mobile-selected");
  // Verify edition visibility with a controlled bootstrap policy, without
  // changing the actual host deployment or its authorization configuration.
  for (const deploymentKind of ["enterprise", "cloud"] as const) {
    await page.route("**/api/bootstrap*", async route => {
      const response = await route.fetch(), data = await response.json();
      await route.fulfill({ response, json: { ...data, shellPolicy: { deploymentKind, projectNavigation: "managed" } } });
    });
    await reloadWorkspace();
    assert.equal(await projectMenu.count(), 0);
    assert.equal(await agentMenu.count(), 1);
    await page.unroute("**/api/bootstrap*");
  }
  if (navigationShots) writeFileSync(join(navigationShots, "agent-navigation-result.json"), JSON.stringify({ passed: true, checks: ["Real Agent create, rename, remove and settings save", "Desktop hover preview without activation and bounded positional stacking", "Independent Agent and project menus without overflow entry", "Real project create, switch, rename and remove", "Day and night screenshots", "Mobile swipes preview and release does not select; click selects", "Enterprise and cloud policy hide project navigation"], errors }, null, 2));
  assert.deepEqual(errors, []);
});
