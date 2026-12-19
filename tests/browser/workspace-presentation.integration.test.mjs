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
import { build, createServer as createViteServer, preview } from "vite";
import { hostUiPlugins } from "../../scripts/host-ui-plugins.mjs";
import { provisionProjects } from "../fixtures/control-plane.ts";
import { ownerClient } from "../verification/control-plane.mjs";
import { isolatedEnvironment, verificationBrowserLaunchOptions, verificationTemp } from "../verification/context.mjs";
import { readWorkspaceThemeArchive } from "../../resources/extension-runtime/workspace-theme-archive.ts";
import { workspaceThemeAssetPaths } from "../../resources/extension-runtime/workspace-theme.ts";
import { themeZip, wallpaperPng } from "../fixtures/workspace-theme.ts";

const apiPath = "/api/workspace-presentation";
const themeDataPath = apiPath + "/data";
const homePath = "/?projectId=theme-recovery";
const projectId = "theme-recovery";
const otherProjectId = "theme-second";
const sendProjectId = "theme-send";
const device = "37c8c06f4e904920a8947ddc4a3d810a";
const settingsKey = "pinory.workspace.device";
const plannerRole = "整理跨团队项目的需求和资料，梳理实施计划、交付范围、优先顺序和风险。每次讨论后更新决策记录，并为下一次评审准备清单。";

async function setChineseInterface(context) {
  await context.addInitScript(() => {
    if (window === window.top) localStorage.setItem("pinory.interface-language", "zh-CN");
  });
  return context;
}

async function chineseContext(browser, options) {
  return setChineseInterface(await browser.newContext({ locale: "zh-CN", ...options }));
}

async function until(check, message, time = 20_000) {
  const deadline = Date.now() + time;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) assert.fail(message);
    await delay(80);
  }
}

async function assertBottomNavigationFits(page) {
  const bounds = await page.getByRole("navigation", { name: "Web App 导航", exact: true }).evaluate(node => {
    const { top, bottom } = node.getBoundingClientRect();
    const panel = node.querySelector(".workspace-view");
    return { top, bottom, height: window.innerHeight, bottomStroke: panel && getComputedStyle(panel).borderBottomWidth };
  });
  assert.ok(bounds.top >= 0 && bounds.bottom > bounds.top && bounds.bottom <= bounds.height + 1,
    `the bottom navigation is clipped: ${JSON.stringify(bounds)}`);
  assert.equal(bounds.bottomStroke, "0px", "the built-in theme must not draw a line below the bottom navigation");
}

async function openTasksApp(page) {
  const apps = page.getByRole("region", { name: "常用应用" });
  const app = apps.getByRole("button", { name: "打开 任务", exact: true });
  const sidebar = page.getByRole("button", { name: "显示侧边栏", exact: true });
  await until(async () => await apps.isVisible() || await sidebar.isVisible(), "the App launcher is not reachable");
  if (!(await apps.isVisible())) await sidebar.click();
  await apps.waitFor();
  if (!(await app.isVisible())) {
    const all = apps.getByRole("button", { name: "全部", exact: true });
    if (!(await all.isVisible())) await apps.getByRole("button", { name: /常用应用/ }).click();
    await all.click();
  }
  const opened = page.waitForResponse(response => new URL(response.url()).pathname === "/api/apps/open" && response.ok());
  await app.click();
  return (await opened).json();
}

async function openThemeSettings(page) {
  await page.locator("main[data-workspace-layout]").waitFor();
  const themes = page.getByRole("region", { name: "可用主题", exact: true });
  if (await themes.isVisible()) return themes;
  const navigation = page.getByRole("navigation", { name: "设置页面导航" });
  const selectTheme = async () => {
    await navigation.waitFor();
    const menu = navigation.getByLabel("选择设置", { exact: true });
    if (await menu.isVisible()) await menu.click();
    await navigation.getByRole("button", { name: "主题", exact: true }).click();
  };
  if (await navigation.isVisible()) {
    await selectTheme();
  } else {
    const dock = page.getByRole("group", { name: "桌面任务栏" });
    if (await dock.isVisible()) {
      await dock.getByRole("button", { name: "设置", exact: true }).click();
      await selectTheme();
    } else {
      const sidebarSettings = page.locator(".sidebar .settings-nav");
      const bottom = page.getByRole("navigation", { name: "Web App 导航" });
      const settings = bottom.getByRole("button", { name: "打开设置", exact: true });
      if (await settings.isVisible()) {
        await settings.click();
        await selectTheme();
      } else {
        if (!(await sidebarSettings.isVisible())) {
          const directory = bottom.getByRole("button", { name: /^(打开会话列表|打开设置导航)$/ });
          await (await directory.isVisible() ? directory : page.getByRole("button", { name: "显示侧边栏", exact: true })).click();
        }
        await sidebarSettings.getByRole("button", { name: "设置", exact: true }).click();
        await sidebarSettings.getByRole("button", { name: "主题", exact: true }).click();
      }
    }
  }
  await page.getByRole("heading", { name: "主题", exact: true }).waitFor();
  await themes.waitFor();
  return themes;
}

async function useWorkspaceTheme(page, name) {
  const theme = await openThemeSettings(page);
  const response = page.waitForResponse(response => new URL(response.url()).pathname === apiPath &&
    response.request().postDataJSON()?.action === "activate");
  await theme.getByRole("button", { name }).click();
  assert.ok((await response).ok());
  await page.locator('[data-surface="settings"]').getByRole("button", { name: "关闭设置", exact: true }).click();
  await theme.waitFor({ state: "hidden" });
}

async function verifyDevelopmentActivation(browser, api, root, backend) {
  const previousNodeEnv = process.env.NODE_ENV;
  let dev, context, page;
  const errors = [];
  try {
    process.env.NODE_ENV = "development";
    dev = await createViteServer({
      configFile: false, plugins: hostUiPlugins(), logLevel: "warn", cacheDir: join(root, "vite-dev-cache"),
      server: { host: "127.0.0.1", port: 0, hmr: false, watch: null,
        proxy: { "/api": { target: backend, ws: true, xfwd: true } } },
    });
    await dev.listen();
    const origin = `http://127.0.0.1:${dev.httpServer.address().port}`;
    context = await chineseContext(browser, { viewport: { width: 1366, height: 900 } });
    await api.addBrowserSession(context);
    page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    page.on("response", response => {
      if (response.status() >= 400) errors.push(`${response.status()} ${new URL(response.url()).pathname}`);
    });
    page.setDefaultTimeout(45_000);
    await page.goto(origin + homePath, { waitUntil: "commit" });
    await page.locator('main[data-workspace-preset="standard"]').waitFor();
    const saved = () => page.waitForResponse(response => new URL(response.url()).pathname === apiPath &&
      response.request().postDataJSON()?.action === "finish");
    const activation = saved();
    await useWorkspaceTheme(page, "使用元栖桌面");
    assert.deepEqual(await (await activation).json(), {}, "desktop startup must be accepted, not reverted");
    const restart = saved();
    await page.reload();
    const card = page.getByRole("region", { name: "最近会话", exact: true });
    await card.waitFor();
    await page.locator('main[data-workspace-preset="desktop"][data-workspace-wallpaper]').waitFor();
    assert.deepEqual(await (await restart).json(), {});
    assert.equal(await card.evaluate(node => getComputedStyle(node).borderTopLeftRadius), "20px");
    const themes = await openThemeSettings(page);
    await themes.getByRole("listitem").filter({ hasText: "使用中" }).getByText("元栖桌面", { exact: true }).waitFor();
  } catch (error) {
    const screen = await page?.locator("body").innerText({ timeout: 2000 }).catch(() => undefined);
    throw new Error([error.message, screen?.slice(0, 600), ...errors.slice(0, 10)].filter(Boolean).join("\n"), { cause: error });
  } finally {
    await context?.close();
    await dev?.close();
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previousNodeEnv;
  }
}

async function verifyPackOnlyInteraction(browser, api, origin) {
  const context = await chineseContext(browser, { viewport: { width: 1440, height: 950 } });
  try {
    await api.addBrowserSession(context);
    const page = await context.newPage();
    await page.goto(origin + homePath);
    const first = JSON.parse(readFileSync(resolve("resources/workspace-themes/desktop/theme.json"), "utf8"));
    first.id = "portable-canvas";
    first.name = "独立画布一";
    first.wide.layout.canvas = {
      columns: [{ weight: 1 }, { weight: 1 }, { weight: 1 }], rows: [{ pixels: 120 }, { weight: 1 }, { pixels: 120 }],
      inset: 24, cells: [{ column: 2, row: 1, title: "项目速览", content: [{ block: "projects", display: "list" }] }],
    };
    first.wide.layout.chrome.find(item => item.view === "shortcuts").items = ["settings"];
    const scene = first.wide.ui.panels.shortcuts.children[0].scene;
    const river = JSON.parse(readFileSync(resolve("docs/public/examples/workspace-themes/desktop.json"), "utf8"));
    const { programs } = river.wide.ui;
    first.wide.ui.programs = programs;
    scene.arrange = "river-layout";
    Object.assign(scene.edit, { move: "river-move", step: 12 });
    first.wide.stylesheet = "styles/canvas.css";
    const viewSlot = name => ({ node: "slot", name });
    first.wide.ui.panels.composer = { label: "编辑区", look: "view-column",
      children: [viewSlot("composer-input"), viewSlot("composer-tools"), viewSlot("composer-submit")] };
    const second = structuredClone(first);
    second.id = "portable-canvas-two";
    second.name = "独立画布二";
    second.wide.layout.canvas.cells[0].row = 3;
    second.wide.ui.panels.chat.children = [viewSlot("chat-history"), viewSlot("chat-toolbar"),
      viewSlot("chat-details"), viewSlot("chat-composer")];
    second.wide.ui.panels.composer.children = [viewSlot("composer-tools"), viewSlot("composer-submit"), viewSlot("composer-input")];
    second.wide.ui.panels.window.children.reverse();
    second.wide.ui.state = ["show-note"];
    second.wide.ui.programs = { "toggle-note": { args: ["previous"], body: ["not", ["var", "previous"]] } };
    second.wide.ui.panels.shortcuts.children = [
      { node: "state-button", change: { key: "show-note", program: "toggle-note" }, whenState: { key: "show-note", exists: false },
        children: [{ node: "text", value: "显示桌面提示" }] },
      { node: "text", value: "这是主题自己的提示", whenState: { key: "show-note", is: true }, look: "shortcut-caption" },
      { node: "state-button", change: { key: "show-note" }, whenState: { key: "show-note", is: true },
        children: [{ node: "text", value: "恢复默认提示" }] },
    ];
    const assets = workspaceThemeAssetPaths(first).map(path => [path, path === first.wide.stylesheet
      ? Buffer.from("window { border-color: #321359; }")
      : readFileSync(resolve("resources/workspace-themes/desktop", path))]);
    const firstEntry = first.wide.ui.panels.rail.children.find(node => node.source === "entries").children[0];
    const secondEntry = second.wide.ui.panels.rail.children.find(node => node.source === "entries").children[0];
    firstEntry.children[0] = { node: "text", value: "一号布局", look: "avatar" };
    secondEntry.children = [{ node: "text", value: { field: "description" }, look: "agent-role" },
      { node: "text", value: { field: "name" }, look: "agent-name" }];
    second.wide.ui.panels.rail.children.reverse();
    const launcher = second.wide.ui.panels.tasks.children.shift();
    launcher.label = "程序目录";
    launcher.trigger = [{ node: "text", value: "找程序", look: "task-label" }, { node: "icon", value: "search", look: "task-icon" }];
    launcher.children[1].label = "查找程序";
    second.wide.ui.panels.tasks.children.push(launcher);
    const settings = second.wide.ui.panels.settings;
    const [tabs] = settings.children;
    const appearanceFilter = { field: "type", is: "appearance" };
    // This version places Theme first, and uses a menu instead of the strip of tabs.
    settings.children = [{ node: "menu", label: "选择设置", placement: "below", align: "start",
      look: "settings-tab", contentLook: "app-menu", trigger: [{ node: "text", value: "选择设置" }],
      children: [{ ...tabs, filter: appearanceFilter, limit: 1, look: undefined }, ...["models", "extensions",
        "permissions", "projectStorage", "applications", "agent", "account"].map(type => ({
        ...tabs, filter: { field: "type", is: type }, limit: 1, look: undefined,
      }))] }];
    const chrome = second.wide.layout.chrome;
    Object.assign(chrome.find(item => item.view === "agents"), { edge: "end", panel: "inline" });
    chrome.find(item => item.view === "dock").edge = "start";
    second.wide.layout.interactions = second.wide.layout.interactions.filter(item =>
      item.event !== "session.opened" && !(item.event === "task.activate" && item.when) && !(item.event === "dock.release" && item.when));
    second.wide.layout.interactions.find(item => item.event === "dock.release").then = ["view.undock", "dock.keep"];
    const upload = async manifest => {
      const library = await openThemeSettings(page);
      const chooser = page.waitForEvent("filechooser");
      await library.getByRole("button", { name: "安装主题包" }).click();
      await (await chooser).setFiles({ name: manifest.id + ".zip", mimeType: "application/zip", buffer: await themeZip(manifest, assets) });
      await library.getByRole("button", { name: `使用${manifest.name}`, exact: true }).scrollIntoViewIfNeeded();
      await library.getByRole("img", { name: `${manifest.name} · 桌面预览` }).waitFor();
      await useWorkspaceTheme(page, `使用${manifest.name}`);
    };
    let firstLayout;
    for (const [manifest, changed] of [[first, false], [second, true]]) {
      await upload(manifest);
      if (!changed) {
        const shortcuts = page.getByRole("group", { name: "桌面快捷方式" });
        await shortcuts.locator("[data-placement-ready]").waitFor();
        const button = shortcuts.getByRole("button", { name: "设置", exact: true });
        const [x, y] = await button.evaluate(node => [node.parentElement.offsetLeft, node.parentElement.offsetTop]);
        const saved = page.waitForResponse(response => new URL(response.url()).pathname === themeDataPath &&
          response.request().postDataJSON()?.action === "save" && response.ok());
        await button.press("Alt+ArrowDown");
        await button.press("Enter");
        firstLayout = { "shortcut-positions": { settings: [x, y + 12] } };
        assert.deepEqual((await (await saved).json()).data, firstLayout);
      } else {
        const button = page.getByRole("button", { name: "显示桌面提示" });
        const saved = page.waitForResponse(response => new URL(response.url()).pathname === themeDataPath &&
          response.request().postDataJSON()?.action === "save" && response.ok());
        await button.click();
        assert.deepEqual((await (await saved).json()).data, { "show-note": true });
        await page.getByText("这是主题自己的提示", { exact: true }).waitFor();
      }
      const overview = page.getByRole("region", { name: "项目速览" });
      const card = await overview.boundingBox();
      assert.ok(card && (changed ? card.y > 500 : card.y < 80), "the same project directory moves with the ZIP");
      await overview.getByRole("button", { name: "主题恢复测试", exact: true }).waitFor();
      const rail = page.getByRole("navigation", { name: "Agent 和 Bot" });
      assert.equal(await rail.getAttribute("data-side"), changed ? "end" : "start");
      assert.equal(await rail.getAttribute("data-panel"), changed ? "inline" : "end");
      const entry = rail.locator('[data-look="agent-row"]').first();
      assert.equal(await entry.locator(":scope > :first-child").getAttribute("data-look"), changed ? "agent-role" : "avatar");
      if (!changed) await entry.getByText("一号布局", { exact: true }).waitFor();
      const menu = page.getByRole("group", { name: "桌面任务栏" }).locator("summary");
      assert.equal(await menu.getAttribute("aria-label"), changed ? "程序目录" : "应用");
      await menu.click();
      await page.getByRole("searchbox", { name: changed ? "查找程序" : "搜索应用" }).press("Escape");
      const dock = page.getByRole("group", { name: "桌面任务栏" });
      await dock.getByRole("button", { name: "设置", exact: true }).click();
      const settingsWindow = page.getByRole("article", { name: "设置窗口", exact: true });
      const settingsNav = settingsWindow.getByRole("navigation", { name: "设置页面导航" });
      if (changed) {
        assert.equal(await settingsNav.getByRole("button", { name: "Agent", exact: true }).count(), 0);
        await settingsNav.getByLabel("选择设置").click();
      }
      assert.equal(await settingsNav.getByRole("button").first().getAttribute("aria-label"), changed ? "主题" : "账户");
      await settingsNav.getByRole("button", { name: "Agent", exact: true }).click();
      await settingsWindow.getByRole("heading", { name: "Agent", exact: true, level: 1 }).waitFor();
      const agentName = settingsWindow.getByRole("textbox", { name: "名称", exact: true });
      await agentName.fill("不会被保存的主题验收名称");
      await settingsWindow.getByRole("button", { name: "关闭设置", exact: true }).click();
      const leave = page.getByRole("button", { name: "继续编辑", exact: true });
      await leave.click();
      assert.equal(await agentName.inputValue(), "不会被保存的主题验收名称");
      await settingsWindow.getByRole("button", { name: "关闭设置", exact: true }).click();
      await page.getByRole("button", { name: "放弃并离开", exact: true }).click();
      await settingsWindow.waitFor({ state: "detached" });
      await entry.click();
      const directory = rail.locator(".desktop-agent-sessions");
      await directory.getByRole("button", { name: /安全模式保留这段历史/ }).click();
      const chat = page.getByRole("article", { name: "对话窗口", exact: true });
      await chat.getByText("会话数据还在", { exact: true }).waitFor();
      await directory.waitFor({ state: changed ? "visible" : "hidden" });
      if (changed) await directory.getByRole("button", { name: "关闭会话列表" }).click();
      // Two packages place the same live controls in different regions.
      const editor = chat.locator(".composer-shell textarea").first();
      const [history, branch, input, send] = await Promise.all([
        chat.locator(".message-list").boundingBox(), chat.getByRole("button", { name: "分支", exact: true }).boundingBox(),
        editor.boundingBox(), chat.getByRole("button", { name: "发送", exact: true }).boundingBox(),
      ]);
      assert.ok((changed ? branch.y > history.y : branch.y < history.y) && (changed ? send.y < input.y : send.y > input.y));
      if (changed) assert.equal(await editor.inputValue(), "保留跨主题草稿");
      else await editor.fill("保留跨主题草稿");
      if (changed) {
        const close = await chat.getByRole("button", { name: "关闭对话窗口", exact: true }).boundingBox();
        const handle = await chat.locator('[data-gesture="move"]').boundingBox();
        assert.ok(close && handle && close.x + close.width <= handle.x + 1, "the custom theme can place its controls on the left");
      }
      await chat.getByRole("button", { name: "分支", exact: true }).click();
      await chat.locator(".topbar-popover").waitFor();
      await chat.getByRole("button", { name: "分支", exact: true }).click();
      await chat.locator(".topbar-popover").waitFor({ state: "hidden" });
      const task = dock.getByRole("button", { name: /(?:最小化|打开).*对话/ });
      await task.click();
      await chat.waitFor({ state: changed ? "visible" : "hidden" });
      if (!changed) await dock.getByRole("button", { name: /恢复.*对话/ }).click();
      if (changed) await chat.getByRole("button", { name: "移入辅助栏" }).click();
      const auxiliary = page.getByRole("complementary", { name: "辅助栏", exact: true });
      const panel = await auxiliary.boundingBox();
      assert.ok(panel && (changed ? panel.x < 30 : panel.x > 720));
      await auxiliary.getByRole("button", { name: "弹出为窗口" }).click();
      await auxiliary.waitFor({ state: changed ? "visible" : "hidden" });
      if (changed) {
        await page.reload();
        await page.getByText("这是主题自己的提示", { exact: true }).waitFor();
        const remove = page.waitForResponse(response => new URL(response.url()).pathname === themeDataPath &&
          response.request().postDataJSON()?.action === "save" && response.ok());
        await page.getByRole("button", { name: "恢复默认提示" }).click();
        assert.deepEqual((await (await remove).json()).data, {});
        await page.getByRole("button", { name: "显示桌面提示" }).waitFor();
      }
    }
    await useWorkspaceTheme(page, `使用${first.name}`);
    const library = await openThemeSettings(page);
    const replacement = { ...first, name: "独立画布一新版" };
    const zip = await themeZip(replacement, assets);
    const replace = async accept => {
      const dialog = page.waitForEvent("dialog");
      const chooser = page.waitForEvent("filechooser");
      await library.getByRole("button", { name: "安装主题包" }).click();
      await (await chooser).setFiles({ name: first.id + ".zip", mimeType: "application/zip", buffer: zip });
      const confirmation = await dialog;
      const message = confirmation.message();
      await (accept ? confirmation.accept() : confirmation.dismiss());
      assert.match(message, /确认覆盖/);
    };
    await replace(false);
    await library.getByRole("listitem").filter({ hasText: "使用中" }).getByText(first.name, { exact: true }).waitFor();
    const retainedLayout = page.waitForResponse(response => new URL(response.url()).pathname === themeDataPath &&
      response.request().postDataJSON()?.action === "read" && response.ok());
    await replace(true);
    assert.deepEqual((await (await retainedLayout).json()).data, firstLayout);
    await library.getByRole("listitem").filter({ hasText: "使用中" }).getByText(replacement.name, { exact: true }).waitFor();
    assert.equal(await library.getByText(first.name, { exact: true }).count(), 0);

    // Send through the real host against a local fixture model, in a separate
    // project so that the recovery checks can compare their histories byte for byte.
    await page.evaluate(project => {
      localStorage.setItem("pinory.activeProjectId", project);
      const url = new URL(location.href);
      url.searchParams.set("projectId", project);
      history.replaceState(history.state, "", url);
    }, sendProjectId);
    for (const [index, name] of [replacement.name, second.name].entries()) {
      await page.reload();
      if (index) await useWorkspaceTheme(page, `使用${name}`);
      const rail = page.getByRole("navigation", { name: "Agent 和 Bot" });
      await rail.locator('[data-look="agent-row"]').first().click();
      await rail.getByRole("button", { name: "新建", exact: true }).click();
      const chat = page.getByRole("article", { name: "对话窗口", exact: true });
      const input = chat.locator(".composer-shell textarea").first();
      await chat.getByText(/本地验收模型/).first().waitFor();
      await input.fill(`独立主题发送验收 ${index + 1}`);
      await chat.getByRole("button", { name: "发送", exact: true }).click();
      try {
        await chat.getByText(`本地模型已收到第 ${index + 1} 条消息`, { exact: true }).waitFor({ timeout: 15_000 });
      } catch (cause) {
        throw new Error(`主题发送失败：${(await chat.innerText()).slice(-700)}`, { cause });
      }
      assert.equal(await input.inputValue(), "");
    }
  } finally { await context.close(); }
}

async function verifyComposedTheme(browser, api, origin) {
  const context = await chineseContext(browser, { viewport: { width: 1366, height: 900 } });
  try {
    await api.addBrowserSession(context);
    await context.addInitScript(({ key }) => {
      if (window.parent === window) localStorage.setItem(key, "37c8c06f4e904920a8947ddc4a3d810f");
    }, { key: settingsKey });
    const page = await context.newPage();
    await page.goto(origin + homePath);
    const settings = await openThemeSettings(page);
    const chooser = page.waitForEvent("filechooser");
    await settings.getByRole("button", { name: "安装主题包" }).click();
    await (await chooser).setFiles(resolve("docs/public/examples/workspace-themes/cards.zip"));
    const businessWrites = [];
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/") && path !== apiPath && !["GET", "HEAD", "OPTIONS"].includes(request.method())) businessWrites.push(path);
    });
    await useWorkspaceTheme(page, "使用原野卡片");
    const work = page.locator('main[data-workspace-layout="grid"]');
    const home = work.getByRole("heading", { name: "原野 · 首页" });
    await home.waitFor();
    assert.equal(await work.getByText("工作区入口", { exact: true }).count(), 0);
    assert.deepEqual(businessWrites, [], "theme activation must not launch apps or mutate business state");
    const capture = async name => {
      const output = process.env.PINORY_TEST_WORKSPACE_SCREENSHOTS;
      if (output) { mkdirSync(output, { recursive: true }); await page.screenshot({ path: join(output, name) }); }
    };
    await capture("pinory-cards.png");
    const projectMenu = work.getByRole("region", { name: "切换工作" }).locator("details");
    await projectMenu.locator("summary").click();
    await projectMenu.getByRole("button", { name: "主题恢复测试", exact: true }).click();
    assert.equal(await projectMenu.evaluate(node => node.open), true);
    assert.equal(await home.isVisible(), true);

    const sessionCards = work.getByRole("group", { name: "会话卡片" }).getByRole("button");
    assert.equal(await sessionCards.count(), 2);
    await sessionCards.first().focus();
    await page.keyboard.press("ArrowRight");
    await until(() => sessionCards.last().evaluate(node => node === document.activeElement), "directional card focus must move");
    await page.keyboard.press("Enter");
    await work.getByRole("heading", { name: "原野 · 对话" }).waitFor();
    await work.locator('[data-surface="conversation"] .chat-panel').waitFor();
    await work.getByRole("button", { name: "返回", exact: true }).click();
    await home.waitFor();
    await work.getByRole("button", { name: "打开目录", exact: true }).click();
    const directory = work.locator('[data-surface="directory"]');
    await directory.getByRole("complementary").waitFor();
    assert.deepEqual(await directory.locator("[data-directory-section]").evaluateAll(nodes => nodes.map(node => node.dataset.directorySection)),
      ["toolbar", "navigation", "apps", "projects", "sessions", "settings"]);
    await directory.getByRole("group", { name: "快速切换" }).getByRole("button").first().click();
    await work.getByRole("heading", { name: "原野 · 工作目录" }).waitFor();
    await work.getByRole("button", { name: "返回", exact: true }).click();
    await home.waitFor();
    const opened = page.waitForResponse(response => new URL(response.url()).pathname === "/api/apps/open" && response.ok());
    await work.getByRole("group", { name: "应用横列" }).getByRole("button", { name: "任务", exact: true }).click();
    await opened;
    await work.getByRole("heading", { name: "原野 · 应用" }).waitFor();
    const appFrame = work.locator('[data-surface="applications"] iframe');
    const appNavigation = work.locator('[data-workspace-view="app-navigation"]');
    await appNavigation.getByRole("button", { name: "打开 任务", exact: true }).waitFor();
    await appNavigation.getByRole("button", { name: "关闭 任务", exact: true }).waitFor();
    const taskApp = appFrame.contentFrame();
    await taskApp.getByRole("button", { name: "新建任务", exact: true }).waitFor();
    await taskApp.locator("body").evaluate(body => {
      const draft = body.ownerDocument.createElement("input");
      draft.id = "theme-frame-draft";
      draft.value = "切页后仍有草稿";
      body.append(draft);
    });
    await work.getByRole("button", { name: "返回", exact: true }).click();
    await home.waitFor();
    await work.getByRole("button", { name: "会话与应用并排", exact: true }).click();
    await work.getByRole("heading", { name: "原野 · 并排工作" }).waitFor();
    const chatPanel = work.locator('[data-surface="conversation"] .chat-panel');
    await chatPanel.waitFor();
    const [appBounds, chatBounds] = await Promise.all([appFrame.boundingBox(), chatPanel.boundingBox()]);
    assert.ok(appBounds.x + appBounds.width <= chatBounds.x + 1, "the package places the App to the left of the chat");
    assert.equal(await appFrame.contentFrame().locator("#theme-frame-draft").inputValue(), "切页后仍有草稿");
    await page.setViewportSize({ width: 390, height: 800 });
    await page.locator('main[data-workspace-layout="workbench"]').waitFor();
    assert.equal(await home.count(), 0, "missing compact variant should use the built-in mobile layout");
    await page.setViewportSize({ width: 1366, height: 900 });
    await work.getByRole("heading", { name: "原野 · 并排工作" }).waitFor();
    assert.equal(await appFrame.contentFrame().locator("#theme-frame-draft").inputValue(), "切页后仍有草稿", "screen fallback must not re-create the App frame");

    // A separate compact-only package uses the same contract with a one-page home
    // and dedicated screens, instead of trying to shrink the desktop composition.
    await page.setViewportSize({ width: 390, height: 800 });
    const compactSettings = await openThemeSettings(page);
    const compactChooser = page.waitForEvent("filechooser");
    const surfacePage = (surface, name) => ({
      id: surface, name, columns: [{ weight: 1 }], rows: [{ weight: 1 }], cells: [{ column: 1, row: 1, surface }],
    });
    await compactSettings.getByRole("button", { name: "安装主题包" }).click();
    await (await compactChooser).setFiles({ name: "theme-phone.zip", mimeType: "application/zip", buffer: await themeZip({
      format: "pinory-workspace-theme", schemaVersion: 3, id: "pocket-pages", name: "口袋页面",
      narrow: { regions: { top: [{ block: "back" }] }, layout: { grid: { initial: "home", pages: [
        { id: "home", name: "口袋 · 首页", columns: [{ weight: 1 }], rows: ["auto", { weight: 1 }], gap: 6, inset: 8, cells: [
          { column: 1, row: 1, content: [{ block: "link", label: "进入口袋对话", page: "conversation" }, { block: "settings" },
            { block: "project" }, { block: "changes" }, { block: "apps", display: "menu", source: "available" }] },
          { column: 1, row: 2, content: [{ block: "sessions", title: "口袋会话", display: "list", onSelect: { page: "conversation" } }] },
        ] },
        surfacePage("directory", "口袋 · 目录"), surfacePage("conversation", "口袋 · 对话"),
        surfacePage("applications", "口袋 · 应用"), surfacePage("inspector", "口袋 · 审阅"), surfacePage("settings", "口袋 · 设置"),
      ] } } },
    }) });
    await useWorkspaceTheme(page, "使用口袋页面");
    await work.getByRole("heading", { name: "口袋 · 首页", exact: true }).waitFor();
    await work.getByRole("button", { name: "进入口袋对话", exact: true }).click();
    await work.getByRole("heading", { name: "口袋 · 对话", exact: true }).waitFor();
    await chatPanel.waitFor();
    assert.ok((await chatPanel.boundingBox()).width <= 390);
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.locator('main[data-workspace-layout="workbench"]').waitFor();
  } finally { await context.close(); }
}

async function verifyProgramRecovery(browser, api, origin) {
  const context = await chineseContext(browser, { viewport: { width: 1366, height: 900 } });
  try {
    await api.addBrowserSession(context);
    await context.addInitScript(({ key }) => {
      if (window.parent === window) localStorage.setItem(key, "37c8c06f4e904920a8947ddc4a3d8110");
    }, { key: settingsKey });
    const page = await context.newPage();
    const writes = [];
    page.on("request", request => {
      if (new URL(request.url()).pathname === themeDataPath && request.postDataJSON()?.action === "save") writes.push(request);
    });
    await page.goto(origin + homePath);
    const design = JSON.parse(readFileSync(resolve("resources/workspace-themes/desktop/theme.json"), "utf8"));
    design.id = "program-budget-test";
    design.name = "规则超限测试";
    design.wide.layout.chrome.find(item => item.view === "shortcuts").items = ["settings"];
    const stalledDesign = structuredClone(design);
    stalledDesign.id = "program-timeout-test";
    stalledDesign.name = "规则超时测试";
    design.wide.ui.programs["desktop-layout"].body =
      ["map", ["range", 1024], "outer", ["map", ["range", 1024], "inner", ["var", "inner"]]];
    const assets = workspaceThemeAssetPaths(design).map(path => [path, readFileSync(resolve("resources/workspace-themes/desktop", path))]);
    for (const pack of [design, stalledDesign]) {
      const themes = await openThemeSettings(page);
      const chooser = page.waitForEvent("filechooser");
      await themes.getByRole("button", { name: "安装主题包" }).click();
      await (await chooser).setFiles({ name: `${pack.id}.zip`, mimeType: "application/zip", buffer: await themeZip(pack, assets) });
      await themes.getByRole("button", { name: `使用${pack.name}`, exact: true }).waitFor();
    }
    const recovered = async name => {
      const settings = await openThemeSettings(page);
      const response = page.waitForResponse(response => new URL(response.url()).pathname === apiPath &&
        response.request().postDataJSON()?.action === "reject" && response.ok());
      await settings.getByRole("button", { name, exact: true }).click();
      await response;
      await page.locator('main[data-workspace-preset="standard"]').waitFor();
      assert.equal(writes.length, 0, "starting or rejecting a theme program cannot save project data");
    };
    await recovered("使用规则超限测试");
    const workerPath = /\/assets\/workspace-theme-program\.worker-[^/]+\.js$/;
    let stalled = 0;
    await page.route(workerPath, route => {
      stalled++;
      return route.fulfill({ contentType: "text/javascript", body: "self.onmessage = () => {};" });
    });
    const settings = await openThemeSettings(page);
    await settings.getByRole("button", { name: "使用规则超时测试", exact: true }).click();
    await page.getByText("此页面暂用默认主题。刷新后会重试你选用的主题。", { exact: true }).waitFor();
    assert.ok(stalled > 0, "the fault must stall the actual compiled program worker");
    await page.unroute(workerPath);
    await page.reload();
    await page.locator('main[data-workspace-layout="desktop"]').waitFor();
  } finally { await context.close(); }
}

async function verifyDesktop(browser, api, origin) {
  const context = await chineseContext(browser, { viewport: { width: 1366, height: 900 } });
  try {
    await api.addBrowserSession(context);
    await context.addInitScript(({ settingsKey }) => {
      if (window.parent === window) localStorage.setItem(settingsKey, "37c8c06f4e904920a8947ddc4a3d810e");
    }, { settingsKey });
    const page = await context.newPage();
    const messageReads = [];
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/sessions/") && url.searchParams.get("view") === "chat") messageReads.push(url);
    });
    await page.route(url => url.pathname === "/api/bootstrap", async route => {
      const response = await route.fetch();
      const bootstrap = await response.json();
      await route.fulfill({ response, json: { ...bootstrap, shellPolicy: { ...bootstrap.shellPolicy, privateBots: true, externalBots: true } } });
      await page.route(url => url.pathname === "/api/bots", own => own.fulfill({ json: { bots: [
        { id: "own-desktop-bot", agentId: bootstrap.agents.find(agent => agent.isDefault).id, kind: "own",
          name: "桌面自用 Bot", description: "整理项目资料与会议纪要", state: "live", shortcut: true },
      ] } }));
    });
    await page.route(url => url.pathname === "/api/bots/external", route => route.fulfill({ json: { bots: [
      { id: "desktop-bot", name: "桌面测试 Bot", summary: "汇总公开资料并生成简报", service_state: "live", shortcut: true, source: "invitation", accepted_at: "2026-01-01" },
      { id: "hidden-bot", name: "未加入快捷栏 Bot", summary: "", service_state: "live", shortcut: false, source: "invitation", accepted_at: "2026-01-01" },
    ] } }));
    await page.route(url => url.pathname.startsWith("/api/bots/external/desktop-bot/"), route => route.fulfill({ json: {
      sessions: [{ id: "13bc1ca2-a152-4a8e-b712-bce1ae03302a", title: "Bot 的一条历史", updatedAt: Date.now() }], runs: [], items: [],
    } }));
    await page.goto(origin + homePath);
    await useWorkspaceTheme(page, "使用元栖桌面");
    async function checkCaption(window, maximized = false) {
      const caption = window.locator(".workspace-window-chrome");
      const buttons = caption.locator(".workspace-window-controls > button");
      const bounds = await caption.boundingBox();
      const layout = await buttons.evaluateAll(nodes => nodes.map(node => {
        const { left, right, height } = node.getBoundingClientRect();
        return { left, right, height, label: node.getAttribute("aria-label") };
      }));
      assert.equal(layout.length, 3);
      const [min, max, close] = layout;
      assert.equal(min.label, "最小化窗口");
      assert.equal(max.label, maximized ? "还原窗口" : "最大化窗口");
      assert.match(close.label, /^关闭/);
      assert.ok(min.right <= max.left + 1 && max.right <= close.left + 1 &&
        Math.abs(close.right - bounds.x - bounds.width) <= 2 && layout.every(b => b.height >= bounds.height - 2),
        JSON.stringify({ layout, bounds }));
    }
    const work = page.locator('main[data-workspace-layout="desktop"]');
    await work.waitFor();
    const shortcuts = page.getByRole("group", { name: "桌面快捷方式" });
    const dock = page.getByRole("group", { name: "桌面任务栏" });
    const chat = work.getByRole("article", { name: "对话窗口", exact: true });
    const people = work.getByRole("navigation", { name: "Agent 和 Bot" });
    const defaultAgent = people.getByRole("button").filter({ has: page.getByText("Agent", { exact: true }) }).first();
    const testBot = people.getByRole("button", { name: /桌面测试 Bot/ });
    const anotherAgent = people.getByRole("button", { name: /桌面策划/ });
    const popover = people.locator(".desktop-agent-sessions");
    const aux = work.getByRole("complementary", { name: "辅助栏", exact: true });
    const recent = work.getByRole("region", { name: "最近会话", exact: true });
    assert.equal(await chat.isVisible(), false);
    assert.equal(await work.locator(".sidebar").count(), 0);
    assert.equal(await aux.isVisible(), false);
    const output = process.env.PINORY_TEST_WORKSPACE_SCREENSHOTS;
    const capture = async filename => {
      if (output) await page.screenshot({ path: join(output, filename), animations: "disabled" });
    };
    const checkDockedComposer = async () => {
      const composer = chat.locator(".composer-shell:visible");
      const [input, voice, send, tools] = await Promise.all([
        composer.locator("textarea").first().boundingBox(),
        composer.getByRole("button", { name: "开始语音输入", exact: true }).boundingBox(),
        composer.getByRole("button", { name: "发送", exact: true }).boundingBox(),
        composer.locator(".composer-footer").boundingBox(),
      ]);
      assert.ok(input && voice && send && tools, "the docked composer shows its input, voice, send and tools");
      const aligned = button => input.y < button.y + button.height && button.y < input.y + input.height;
      assert.ok(input.x + input.width <= voice.x && voice.x + voice.width <= send.x && aligned(voice) && aligned(send),
        "voice and send sit on the input row");
      assert.ok(tools.y >= Math.max(input.y + input.height, send.y + send.height) && tools.width > send.x - tools.x,
        "tools have their own full-width row");
    };
    await page.reload();
    await work.waitFor();
    assert.equal(await work.locator(".workspace-desktop-bar").count(), 0);
    await testBot.waitFor();
    await page.locator("[data-workspace-wallpaper]").waitFor();
    const recentSession = recent.getByRole("button", { name: "安全模式保留这段历史", exact: true });
    await recentSession.waitFor();
    assert.equal(await recentSession.evaluate(node => getComputedStyle(node).color), "rgb(42, 32, 56)");
    assert.equal(await recent.locator('[data-look="recent-panel"]').evaluate(node => getComputedStyle(node).borderTopLeftRadius), "17px");
    const projectMenu = people.locator(".project-picker-section > .project-menu");
    const manage = people.getByRole("button", { name: "管理 Agent 和 Bot" });
    const project = people.getByRole("button", { name: "切换项目", exact: true });
    const menuSurface = locator => locator.evaluate(node => getComputedStyle(node).backgroundColor);
    const isAgentSessionList = url => url.pathname === "/api/sessions" && url.searchParams.has("agentId");
    const longDirectory = async route => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({ response, json: { ...data, sessions: [
        ...data.sessions,
        ...Array.from({ length: 113 }, (_, i) => ({ id: `desktop-scroll-${i + 1}`, title: `滚动测试会话 ${i + 1}`, time: "09:30" })),
      ] } });
    };
    for (const [width, height] of [[1000, 650], [1366, 900]]) {
      const compact = width === 1000;
      if (compact) await page.route(isAgentSessionList, longDirectory);
      await page.setViewportSize({ width, height });
      const cardBounds = await recent.boundingBox(), railBounds = await people.boundingBox();
      assert.ok(cardBounds.x >= railBounds.x + railBounds.width && cardBounds.x + cardBounds.width <= width,
        "the recent sessions board remains reachable beside the Agent rail");
      assert.ok(await anotherAgent.locator('[data-look="agent-role"]').evaluate(node => node.scrollHeight > node.clientHeight),
        "long responsibilities do not increase the rail item beyond two lines");
      await anotherAgent.click();
      await popover.getByText(plannerRole, { exact: true }).waitFor();
      const list = popover.getByRole("group", { name: "会话列表", exact: true });
      const tail = list.getByRole("button", { name: compact ? /滚动测试会话 113/ : /策划的独立会话/ });
      await tail.waitFor();
      const createSession = popover.getByRole("button", { name: "新建", exact: true });
      assert.equal(await popover.getByRole("searchbox").count(), 0);
      const header = popover.locator('[data-look="directory-header"]');
      const close = header.getByRole("button", { name: "关闭会话列表", exact: true });
      assert.equal(await header.getByRole("button", { name: "新建", exact: true }).count(), 1);
      const newBounds = await createSession.boundingBox(), closeBounds = await close.boundingBox();
      assert.ok(Math.abs(newBounds.y + newBounds.height / 2 - closeBounds.y - closeBounds.height / 2) <= 1,
        "new conversation and close are on a single header row");
      const { clientHeight, scrollHeight } = await list.evaluate(node => ({
        clientHeight: node.clientHeight, scrollHeight: node.scrollHeight,
      }));
      assert.equal(scrollHeight > clientHeight, compact, "only a long directory needs a scrollbar");
      assert.equal(await popover.evaluate(node => node.scrollHeight > node.clientHeight), false,
        "the directory header stays outside the scrolling list");
      if (compact) {
        const before = await createSession.boundingBox();
        await tail.scrollIntoViewIfNeeded();
        assert.equal(await tail.evaluate(node => {
          const button = node.getBoundingClientRect();
          const list = node.closest('[aria-label="会话列表"]').getBoundingClientRect();
          return button.top >= list.top - 1 && button.bottom <= list.bottom + 1;
        }), true, "the last conversation can be scrolled into view");
        assert.deepEqual(await createSession.boundingBox(), before, "scrolling does not move the new session button");
        await list.getByRole("button", { name: /滚动测试会话 49/ }).waitFor();
        await list.getByRole("button", { name: /滚动测试会话 51/ }).waitFor();
        await list.evaluate(node => { node.scrollTop = 0; });
      }
      const popupBounds = await popover.boundingBox();
      assert.ok(popupBounds.x >= railBounds.x + railBounds.width && popupBounds.x + popupBounds.width <= width
        && popupBounds.y + popupBounds.height <= height, "the directory fits beside the rail even at the smallest desktop width");
      assert.ok(await popover.locator('[data-look="full-role"]').evaluate(node => node.scrollHeight <= node.clientHeight),
        "the session directory shows the complete responsibility");
      if (compact) await capture("pinory-desktop-compact.png");
      await createSession.press("Escape");
      await popover.waitFor({ state: "hidden" });
      if (compact) await page.unroute(isAgentSessionList, longDirectory);
    }
    await testBot.getByText("外部 Bot", { exact: true }).waitFor();
    await testBot.getByText("汇总公开资料并生成简报", { exact: true }).waitFor();
    const ownBot = people.getByRole("button", { name: "桌面自用 Bot" });
    await ownBot.getByText("自用 Bot", { exact: true }).waitFor();
    await ownBot.getByText("整理项目资料与会议纪要", { exact: true }).waitFor();
    assert.equal(await people.getByText("Agent 与 Bot", { exact: true }).count(), 0);
    assert.equal(await people.getByRole("button", { name: /未加入快捷栏 Bot/ }).count(), 0);
    assert.equal(await people.getAttribute("data-side"), "start");
    const desktopSettings = work.getByRole("article", { name: "设置窗口" });
    assert.equal(await shortcuts.getByRole("button", { name: "对话", exact: true }).count(), 0);
    assert.equal(await shortcuts.getByRole("button", { name: "Agent", exact: true }).count(), 0);
    assert.equal(await shortcuts.locator("[data-free-layout]").count(), 1);
    assert.equal(await shortcuts.getByRole("button", { name: "设置", exact: true }).count(), 0);
    await dock.getByRole("button", { name: "设置", exact: true }).click();
    await desktopSettings.getByRole("heading", { name: "账户", exact: true, level: 1 }).waitFor();
    await dock.waitFor();
    const controls = desktopSettings.locator('[data-workspace-view="window"]');
    await checkCaption(desktopSettings);
    assert.equal(await controls.getByRole("button").last().getAttribute("aria-label"), "关闭设置");
    await desktopSettings.getByRole("button", { name: "主题", exact: true }).click();
    await desktopSettings.getByRole("region", { name: "可用主题", exact: true }).waitFor();
    assert.equal(await desktopSettings.getByText("固定当前会话").count(), 0);
    await desktopSettings.getByText("浅丁香", { exact: true }).waitFor();
    await dock.getByRole("button", { name: "设置", exact: true }).click();
    await desktopSettings.waitFor({ state: "hidden" });
    await dock.getByRole("button", { name: "设置", exact: true }).click();
    await desktopSettings.getByRole("heading", { name: "主题", exact: true }).waitFor();
    await capture("pinory-desktop-settings.png");
    await desktopSettings.getByRole("button", { name: "关闭设置", exact: true }).click();
    await desktopSettings.waitFor({ state: "detached" });
    await capture("pinory-desktop.png");
    await project.click();
    await projectMenu.waitFor();
    const lightMenuSurface = await menuSurface(projectMenu);
    await projectMenu.getByRole("button", { name: /主题恢复测试/ }).first().press("Escape");
    await projectMenu.waitFor({ state: "hidden" });
    assert.equal(await project.evaluate(node => node === document.activeElement), true);
    await manage.click();
    await projectMenu.getByRole("button", { name: "新建 Agent", exact: true }).waitFor();
    assert.equal(await menuSurface(projectMenu), lightMenuSurface);
    await capture("pinory-desktop-management.png");
    await projectMenu.getByRole("button", { name: "新建 Agent", exact: true }).press("Escape");
    await projectMenu.waitFor({ state: "hidden" });
    assert.equal(await manage.evaluate(node => node === document.activeElement), true);
    await recent.getByRole("button", { name: "另一条会话用于切换", exact: true }).click();
    await chat.getByText("另一条会话已加载", { exact: true }).waitFor();
    await aux.waitFor();
    assert.equal(await chat.getAttribute("data-window-docked"), "true");
    await page.setViewportSize({ width: 1000, height: 650 });
    await checkDockedComposer();
    await capture("pinory-desktop-docked-composer.png");
    await page.setViewportSize({ width: 1366, height: 900 });
    await aux.getByRole("button", { name: "弹出为窗口" }).click();
    await chat.getByRole("button", { name: "关闭对话窗口", exact: true }).click();
    await chat.waitFor({ state: "hidden" });
    const launcher = dock.locator("summary");
    await launcher.click();
    await dock.getByRole("searchbox", { name: "搜索应用" }).waitFor();
    assert.equal(await menuSurface(dock.locator('[data-look="app-menu"]')), lightMenuSurface);
    for (const id of ["store", "browser", "tasks", "files", "starbreaker"]) {
      const picture = dock.locator(`[data-look="app-grid"] .app-icon img[src*="key=pinory-${id}%3A"]`).first();
      await picture.waitFor();
      assert.equal(await picture.evaluate(async img => { await img.decode(); return img.naturalWidth; }), 128);
    }
    await capture("pinory-desktop-apps.png");
    if (output) {
      await page.setViewportSize({ width: 412, height: 850 });
      await page.getByRole("navigation", { name: "Web App 导航", exact: true }).waitFor();
      await capture("pinory-desktop-phone-preview.png");
      await page.setViewportSize({ width: 1366, height: 900 });
      await work.waitFor();
      if (!(await launcher.evaluate(node => node.parentElement.open))) await launcher.click();
    }
    await dock.getByRole("searchbox").press("Escape");
    assert.equal(await launcher.evaluate(node => node === document.activeElement), true);
    await openThemeSettings(page);
    await desktopSettings.getByRole("button", { name: "深暮紫", exact: true }).click();
    await until(() => page.evaluate(() => document.documentElement.dataset.theme === "dark"), "desktop dark palette did not apply");
    await desktopSettings.getByRole("button", { name: "关闭设置", exact: true }).click();
    await desktopSettings.waitFor({ state: "detached" });
    await launcher.click();
    await dock.getByRole("searchbox", { name: "搜索应用" }).waitFor();
    const darkMenuSurface = await menuSurface(dock.locator('[data-look="app-menu"]'));
    assert.notEqual(darkMenuSurface, lightMenuSurface);
    await dock.getByRole("searchbox").press("Escape");
    await anotherAgent.click();
    await popover.getByText(plannerRole, { exact: true }).waitFor();
    const directorySurface = popover.locator('[data-look="directory"]');
    assert.equal(await directorySurface.evaluate(node => getComputedStyle(node).getPropertyValue("--theme-fill").trim()),
      "#2f253b");
    await capture("pinory-desktop-dark-menu.png");
    await popover.getByRole("button", { name: "新建", exact: true }).press("Escape");
    await project.click();
    await projectMenu.waitFor();
    assert.equal(await menuSurface(projectMenu), darkMenuSurface);
    await project.press("Escape");
    await projectMenu.waitFor({ state: "hidden" });
    await openThemeSettings(page);
    await desktopSettings.getByRole("button", { name: "浅丁香", exact: true }).click();
    await until(() => page.evaluate(() => document.documentElement.dataset.theme === "light"), "desktop light palette did not apply");
    await desktopSettings.getByRole("button", { name: "关闭设置", exact: true }).click();
    await desktopSettings.waitFor({ state: "detached" });
    await testBot.click();
    await popover.getByRole("button", { name: /Bot 的一条历史/ }).waitFor();
    assert.equal(await chat.isVisible(), false, "opening a Bot directory does not open or change chat");
    await popover.getByRole("button", { name: "新建", exact: true }).click();
    await chat.getByText("给桌面测试 Bot发一条消息开始对话").waitFor();
    await aux.waitFor();
    const botHeader = chat.locator('[data-look="bot-identity"]');
    await botHeader.getByText("外部 Bot", { exact: true }).waitFor();
    await chat.getByRole("button", { name: "Bot 设置", exact: true }).waitFor();
    assert.equal(await chat.getByRole("button", { name: "推荐给朋友", exact: true }).count(), 0);
    await popover.waitFor({ state: "hidden" });
    await testBot.click();
    await popover.getByRole("button", { name: /Bot 的一条历史/ }).click();
    await chat.getByRole("button", { name: "开始语音输入", exact: true }).waitFor();
    await checkDockedComposer();
    await capture("pinory-desktop-bot.png");
    assert.equal(await chat.getAttribute("data-window-docked"), "true");
    assert.equal(await testBot.getAttribute("aria-current"), "true");
    const directoryRead = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === "/api/sessions" && url.searchParams.has("agentId");
    });
    await anotherAgent.click();
    await popover.getByRole("button", { name: /策划的独立会话/ }).waitFor();
    assert.equal(await popover.getByRole("button", { name: /另一条会话用于切换/ }).count(), 0);
    assert.equal(await testBot.getAttribute("aria-current"), "true");
    const browsedAgentId = new URL((await directoryRead).url()).searchParams.get("agentId");
    assert.equal(messageReads.filter(url => url.searchParams.get("agentId") === browsedAgentId).length, 0,
      "browsing a directory does not fetch its message history");
    await popover.getByRole("button", { name: "新建", exact: true }).press("Escape");
    await popover.waitFor({ state: "hidden" });
    assert.equal(await anotherAgent.evaluate(node => node === document.activeElement), true);
    await anotherAgent.click();
    const disposable = popover.getByRole("button", { name: /仅供桌面删除验收/ });
    await disposable.locator("..").getByRole("button", { name: "删除", exact: true }).click();
    const deleted = page.waitForResponse(response => response.request().method() === "DELETE" &&
      new URL(response.url()).pathname.startsWith("/api/sessions/"));
    await popover.locator(".workspace-inline-session-editor").getByRole("button", { name: "删除", exact: true }).click();
    const deletion = await deleted;
    assert.equal(deletion.ok(), true, `deletion returned HTTP ${deletion.status()}`);
    await disposable.waitFor({ state: "detached" });
    assert.equal(await testBot.getAttribute("aria-current"), "true");
    await popover.getByRole("button", { name: /策划的独立会话/ }).click();
    await chat.getByText("策划会话已加载", { exact: true }).waitFor();
    await defaultAgent.click();
    const sessions = popover.getByRole("group", { name: "会话列表" });
    assert.equal(await chat.getByRole("region", { name: "会话列表" }).count(), 0);
    assert.equal(await popover.getByText("管理会话", { exact: true }).count(), 0);
    const latest = sessions.getByRole("button", { name: /安全模式保留这段历史/ });
    const older = sessions.getByRole("button", { name: /另一条会话用于切换/ });
    await older.press("Enter");
    await chat.getByText("另一条会话已加载", { exact: true }).waitFor();
    await defaultAgent.click();
    assert.equal(await older.getAttribute("aria-current"), "true");
    await latest.click();
    await chat.getByText("会话数据还在", { exact: true }).waitFor();
    await defaultAgent.click();
    assert.equal(await latest.getAttribute("aria-current"), "true");
    const sessionRow = latest.locator("..");
    await older.locator("..").getByRole("button", { name: "改名", exact: true }).click();
    const rename = sessions.getByRole("textbox", { name: "会话名称" });
    await rename.fill("桌面列表改名测试");
    await rename.press("Enter");
    const renamed = sessions.getByRole("button", { name: /桌面列表改名测试/ });
    await renamed.waitFor();
    assert.equal(await latest.getAttribute("aria-current"), "true", "renaming a different conversation keeps the current one");
    await renamed.locator("..").getByRole("button", { name: "改名", exact: true }).click();
    await rename.fill("另一条会话用于切换");
    await rename.press("Enter");
    await older.waitFor();
    await older.locator("..").getByRole("button", { name: "删除", exact: true }).click();
    await sessions.getByRole("button", { name: "取消", exact: true }).click();
    await older.waitFor();
    await sessionRow.hover();
    await sessionRow.getByRole("button", { name: "固定会话", exact: true }).click();
    await sessions.locator('[data-look="session-row"]').first().getByRole("button", { name: /安全模式保留这段历史/ }).waitFor();
    await sessionRow.getByRole("button", { name: "取消固定会话", exact: true }).click();
    await sessionRow.getByRole("button", { name: "固定会话", exact: true }).waitFor();
    await capture("pinory-desktop-conversations.png");
    await page.mouse.click(600, 20);
    await popover.waitFor({ state: "hidden" });
    await capture("pinory-desktop-agent.png");
    const composer = chat.locator(".composer-draft-input, .composer-shell textarea, .composer-shell [contenteditable=true]").first();
    await composer.fill("停靠和弹出不应重建对话");
    await composer.evaluate(node => { node.dataset.draftProbe = "same-node"; });
    const stage = work.locator(".workspace-desktop-stage");
    const canvas = await stage.boundingBox();
    const handle = aux.getByRole("separator", { name: "调整辅助栏宽度" });
    const initialWidth = (await aux.boundingBox()).width;
    const gripBounds = await handle.boundingBox();
    await page.mouse.move(gripBounds.x + 2, gripBounds.y + gripBounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(gripBounds.x - 75, gripBounds.y + gripBounds.height / 2, { steps: 6 });
    await page.mouse.up();
    assert.ok((await aux.boundingBox()).width > initialWidth + 60);
    assert.ok(Math.abs((await aux.boundingBox()).width - (await chat.boundingBox()).width - 2) <= 1);
    await handle.press("ArrowRight");
    assert.ok((await aux.boundingBox()).width < initialWidth + 75);
    assert.equal(await composer.getAttribute("data-draft-probe"), "same-node");
    await capture("pinory-desktop-auxiliary.png");
    await aux.getByRole("button", { name: "弹出为窗口" }).click();
    await aux.waitFor({ state: "hidden" });
    const agentChrome = chat.locator('[data-gesture="move"]');
    const floatBeforeDock = await chat.boundingBox();
    const from = await agentChrome.boundingBox();
    await page.mouse.move(from.x + 100, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(canvas.x + canvas.width - 3, from.y + 86, { steps: 7 });
    await work.locator("[data-dock-preview] .workspace-auxiliary-drop").waitFor();
    await page.mouse.up();
    await aux.waitFor();
    assert.equal(await chat.getAttribute("data-window-docked"), "true");
    assert.equal(await composer.getAttribute("data-draft-probe"), "same-node");
    const dockedBounds = await chat.boundingBox();
    assert.ok(dockedBounds.x > canvas.width / 2);
    await capture("pinory-desktop-auxiliary.png");
    await dock.getByRole("button", { name: /最小化.*对话/ }).click();
    await aux.waitFor({ state: "hidden" });
    await dock.getByRole("button", { name: /恢复.*对话/ }).click();
    await aux.waitFor();
    const reviewTab = aux.getByRole("button", { name: "审核" });
    assert.equal(await reviewTab.count(), 0, "review is not an open tab");
    assert.equal(await aux.locator(".review-panel").count(), 0, "opening the auxiliary does not open the review panel");
    await chat.waitFor();
    await aux.getByRole("button", { name: "弹出为窗口" }).click();
    await aux.waitFor({ state: "hidden" });
    await checkCaption(chat);
    assert.deepEqual(await chat.boundingBox(), floatBeforeDock);
    assert.match(await composer.evaluate(node => node.value ?? node.textContent), /停靠和弹出不应重建对话/);
    const auxiliaryToggle = dock.getByRole("button", { name: /^(?:打开|隐藏)辅助栏$/ });
    assert.equal(await auxiliaryToggle.getAttribute("aria-expanded"), "false");
    await auxiliaryToggle.click();
    await aux.waitFor();
    assert.equal(await auxiliaryToggle.getAttribute("aria-expanded"), "true");
    await aux.getByText("无内容",{exact:true}).waitFor();
    assert.equal(await aux.locator(".right-panel-empty button").count(),0);
    assert.equal(await reviewTab.count(),0);
    await chat.getByRole("button", { name: "移入辅助栏" }).click();
    await aux.getByRole("button", { name: "弹出为窗口" }).click();
    assert.equal(await aux.isVisible(), true, "an explicitly opened auxiliary remains open");
    const panelBounds = await aux.boundingBox();
    assert.equal(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('[data-window-kind="agent"]')),
      { x: panelBounds.x + 50, y: panelBounds.y + 110 }), true, "the floating window can cover the auxiliary");
    await aux.getByRole("button", { name: "隐藏辅助栏" }).click();
    await aux.waitFor({ state: "hidden" });
    assert.equal(await auxiliaryToggle.getAttribute("aria-expanded"), "false");
    await composer.fill("");
    async function openApp(name) {
      await launcher.click();
      await dock.getByRole("searchbox").fill(name);
      await dock.getByRole("button", { name: `打开 ${name}`, exact: true }).click();
      const window = work.getByRole("article", { name: `${name}窗口`, exact: true });
      const frame = window.locator("iframe");
      await frame.waitFor();
      await frame.contentFrame().locator("body").waitFor();
      await window.locator(".app-host-status").waitFor({ state: "hidden" });
      return window;
    }
    const tasks = await openApp("任务");
    const tasksFrame = tasks.locator("iframe");
    await tasksFrame.contentFrame().locator("body").evaluate(node => {
      const input = document.createElement("input");
      input.value = "任务 App 的草稿";
      input.id = "desktop-draft";
      input.style.cssText = "position:fixed;z-index:999;left:12px;top:90px";
      node.append(input);
    });
    const draft = tasksFrame.contentFrame().locator("#desktop-draft");
    await dock.getByRole("button", { name: "设置", exact: true }).click();
    await desktopSettings.getByRole("heading", { name: "账户", exact: true, level: 1 }).waitFor();
    const files = await openApp("文件");
    assert.equal(await work.locator('[data-floating]:not([hidden])').count(), 4);
    assert.equal(await draft.inputValue(), "任务 App 的草稿", "settings and app launch must keep mounted App views");
    await dock.getByRole("button", { name: /打开.*对话/ }).click();
    await defaultAgent.click();
    await older.click();
    await popover.waitFor({ state: "hidden" });
    await defaultAgent.click();
    assert.equal(await older.getAttribute("aria-current"), "true");
    assert.equal(await desktopSettings.isVisible(), true, "selecting a session must not close the Settings window");
    await latest.click();
    await chat.getByText("会话数据还在", { exact: true }).waitFor();
    await composer.fill("工作区切换不应丢失这条草稿");
    await dock.getByRole("button", { name: /最小化.*对话/ }).click();
    await chat.waitFor({ state: "hidden" });
    await dock.getByRole("button", { name: "设置", exact: true }).click();
    await desktopSettings.getByRole("button", { name: "关闭设置", exact: true }).click();
    await dock.getByRole("button", { name: "最小化文件" }).click();
    await files.waitFor({ state: "hidden" });
    await dock.getByRole("button", { name: "恢复文件" }).click();
    await files.locator('[data-gesture="move"]').click();
    assert.equal(await files.getAttribute("data-window-front"), "true");
    assert.equal(await work.locator('[data-floating]:not([hidden])').count(), 2);
    const chrome = files.locator('[data-gesture="move"]');
    const beforeMove = await chrome.boundingBox();
    await page.mouse.move(beforeMove.x + 100, beforeMove.y + beforeMove.height / 2);
    await page.mouse.down();
    await page.mouse.move(beforeMove.x + 256, beforeMove.y + beforeMove.height / 2 + 45, { steps: 6 });
    await page.mouse.up();
    const afterMove = await chrome.boundingBox();
    assert.ok(afterMove.y > beforeMove.y + 15 || afterMove.x > beforeMove.x + 40,
      JSON.stringify({ beforeMove, afterMove, style: await files.getAttribute("style") }));
    assert.deepEqual(canvas, await work.boundingBox());
    await page.mouse.move(afterMove.x + 100, afterMove.y + afterMove.height / 2);
    await page.mouse.down();
    await page.mouse.move(canvas.x + 1, canvas.y + 2, { steps: 6 });
    await page.mouse.up();
    const left = await files.boundingBox();
    assert.equal(left.x, canvas.x, "a floating window can cover the Agent rail");
    const railBounds = await people.boundingBox();
    assert.equal(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('[data-window-app]')),
      { x: railBounds.x + 25, y: railBounds.y + 40 }), true);
    const movedChrome = await chrome.boundingBox();
    await page.mouse.move(movedChrome.x + 100, movedChrome.y + movedChrome.height / 2);
    await page.mouse.down();
    await page.mouse.move(canvas.x + canvas.width - 100, canvas.y + canvas.height - 2, { steps: 5 });
    await page.mouse.up();
    const bottom = await files.boundingBox();
    assert.ok(Math.abs(bottom.y + bottom.height - canvas.y - canvas.height) <= 1, JSON.stringify({ bottom, canvas }));
    await draft.click();
    await until(async () => await tasks.getAttribute("data-window-front") === "true", "interacting with an App frame must raise its window");
    await checkCaption(tasks);
    await tasks.getByRole("button", { name: "最大化窗口" }).click();
    assert.equal(await tasks.getAttribute("data-window-maximized"), "true");
    assert.deepEqual(await tasks.boundingBox(), canvas);
    await dock.waitFor({ state: "hidden" });
    await people.waitFor({ state: "hidden" });
    await checkCaption(tasks, true);
    await capture("pinory-desktop-maximized.png");
    await tasks.getByRole("button", { name: "还原窗口" }).click();
    await dock.waitFor();
    const grip = await tasks.locator(".workspace-window-resize").boundingBox();
    const initialSize = await tasks.boundingBox();
    await page.mouse.move(grip.x + 8, grip.y + 8);
    await page.mouse.down();
    await page.mouse.move(grip.x - 85, grip.y - 55, { steps: 6 });
    await page.mouse.up();
    assert.ok((await tasks.boundingBox()).width < initialSize.width - 40);
    await checkCaption(tasks);
    await tasks.getByRole("button", { name: "最小化窗口", exact: true }).click();
    await tasks.waitFor({ state: "hidden" });
    await dock.getByRole("button", { name: "恢复任务" }).click();
    assert.equal(await draft.inputValue(), "任务 App 的草稿");
    await draft.evaluate(node => node.remove());
    await dock.getByRole("button", { name: /恢复.*对话/ }).click();
    assert.match(await composer.evaluate(node => node.value ?? node.textContent), /不应丢失这条草稿/);
    await composer.fill("");
    await capture("pinory-desktop-windows.png");
    await aux.getByRole("button", { name: "弹出为窗口" }).click();
    await chat.getByRole("button", { name: /关闭.*窗口/ }).click();
    await chat.waitFor({ state: "hidden" });
    await defaultAgent.click();
    await latest.click();
    await chat.waitFor();
    await aux.getByRole("button", { name: "弹出为窗口" }).click();
    await launcher.click();
    await dock.getByRole("searchbox", { name: "搜索应用" }).waitFor();
    await capture("pinory-desktop-launcher.png");
    await dock.getByRole("searchbox").fill("不存在的应用");
    await dock.getByText("没有匹配的应用", { exact: true }).waitFor();
    await dock.getByRole("searchbox").press("Escape");
    assert.equal(await launcher.evaluate(node => node === document.activeElement), true);
    await launcher.click();
    assert.equal(await dock.getByRole("searchbox").inputValue(), "");
    await page.mouse.click(420, 27);
    await dock.getByRole("searchbox").waitFor({ state: "hidden" });

    await dock.getByRole("button", { name: "切换到任务" }).click();
    const taskApp = tasksFrame.contentFrame();
    await taskApp.getByRole("button", { name: "新建任务", exact: true }).click();
    const taskTitle = taskApp.getByRole("textbox", { name: "任务内容" });
    await taskTitle.fill("未保存的任务");
    await tasks.getByText("• 有未保存的修改", { exact: true }).waitFor();
    await tasks.getByRole("button", { name: "关闭任务窗口" }).click();
    const dirty = page.getByRole("dialog", { name: "应用有未保存的修改" });
    await dirty.getByRole("button", { name: "返回应用" }).click();
    assert.equal(await taskTitle.inputValue(), "未保存的任务");
    await tasks.getByRole("button", { name: "关闭任务窗口" }).click();
    await dirty.getByRole("button", { name: "放弃并关闭" }).click();
    await tasks.waitFor({ state: "detached" });

    const game = await openApp("星环弹球");
    await game.getByRole("button", { name: "浏览器全屏" }).click();
    await game.getByRole("button", { name: "退出全屏" }).waitFor();
    assert.equal(await page.evaluate(() => document.fullscreenElement?.classList.contains("app-host")), true);
    await game.getByRole("button", { name: "退出全屏" }).click();
    await game.getByRole("button", { name: "浏览器全屏" }).waitFor();
    assert.equal(await page.evaluate(() => document.fullscreenElement), null);
    await game.getByRole("button", { name: "关闭星环弹球窗口" }).click();
    await game.waitFor({ state: "detached" });

    const themes = await openThemeSettings(page);
    await themes.getByRole("button", { name: "安装主题包" }).waitFor();
    const chooser = await Promise.all([
      page.waitForEvent("filechooser"),
      themes.getByRole("button", { name: "安装主题包" }).click(),
    ]);
    await chooser[0].setFiles(resolve("docs/public/examples/workspace-themes/desktop.zip"));
    await themes.getByRole("status").filter({ hasText: "已安装" }).waitFor();
    const activeTheme = themes.locator(".workspace-theme-library-item[aria-current]");
    assert.equal(await activeTheme.locator(".workspace-theme-card-caption strong").textContent(), "元栖桌面");
    await activeTheme.getByText("使用中", { exact: true }).waitFor();
    await useWorkspaceTheme(page, "使用河畔桌面");
    await work.waitFor();
    assert.equal(await dock.getAttribute("data-dock"), "bar");
    assert.equal(await work.locator(".workspace-desktop-bar").count(), 0);
    assert.equal(await dock.locator('[data-look="dock"]').evaluate(node => getComputedStyle(node).backgroundColor), "rgb(26, 61, 57)");
    await page.reload();
    await work.locator(".workspace-desktop-dock").waitFor();
    await page.locator("[data-workspace-wallpaper]").waitFor();
    await capture("pinory-desktop-installed.png");
    await dock.getByRole("button", { name: "设置", exact: true }).click();
    await desktopSettings.getByRole("heading", { name: "账户", exact: true, level: 1 }).waitFor();
    assert.equal(await desktopSettings.locator(".workspace-window-chrome").evaluate(node => getComputedStyle(node).backgroundColor),
      "rgb(215, 238, 229)", "installed theme window styling also applies to system settings");
    await dock.getByRole("button", { name: "打开辅助栏" }).click();
    await aux.waitFor();
    await aux.getByRole("button", { name: "隐藏辅助栏" }).click();
    await useWorkspaceTheme(page, "使用pinory默认");
    const standard = page.locator('main[data-workspace-preset="standard"]');
    await standard.waitFor();
    assert.equal(await standard.getByRole("complementary", { name: "右侧面板" }).isVisible(), false,
      "the desktop auxiliary must not change the standard theme's panel visibility");
  } finally { await context.close(); }
}

async function verifyThemeDesktopCustomization(browser, api, origin, output) {
  const context = await chineseContext(browser, { viewport: { width: 1366, height: 900 } });
  const names = Array.from({ length: 53 }, (_, i) => `演示应用 ${String(i + 1).padStart(2, "0")}`);
  names[0] = "演示一个会超过桌面图标宽度的长应用名称";
  const mockKey = i => `theme-fixture:app-${i + 1}`;
  const fillPins = pinned => api(origin + "/api/apps/launcher", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId, changes: names.map((_, i) => ({ type: "pin", key: mockKey(i), pinned })) }),
  });
  try {
    await api.addBrowserSession(context);
    const page = await context.newPage();
    const catalog = url => url.pathname === "/api/apps/catalog";
    await page.route(catalog, async route => {
      const response = await route.fetch();
      const data = await response.json();
      const example = data.apps.find(app => app.enabled && app.available);
      await route.fulfill({ response, json: { ...data, apps: [...data.apps, ...names.map((label, i) =>
        ({ ...example, id: `app-${i + 1}`, key: mockKey(i), label }))
      ] } });
    });
    await page.goto(origin + homePath);
    const themeList = await openThemeSettings(page);
    for (const name of ["pinory默认", "元栖桌面"])
      await themeList.getByRole("img", { name: `${name} · 桌面预览` }).waitFor();
    assert.equal(await themeList.getByText("桌面预览", { exact: true }).count(), 0);
    const preview = "assets/preview.png";
    for (let i = 1; i <= 5; i++) {
      await themeList.locator('input[type="file"]').setInputFiles({
        name: `compact-${i}.zip`, mimeType: "application/zip",
        buffer: await themeZip({ format: "pinory-workspace-theme", schemaVersion: 3,
          id: `compact-${i}`, name: `测试主题 ${i}`, wide: { layout: {} }, previews: { wide: preview } },
        [[preview, wallpaperPng([132, 102, 160])]]),
      });
      await themeList.getByRole("listitem").filter({ hasText: `测试主题 ${i}` }).waitFor();
    }
    const cardRows = await themeList.getByRole("list", { name: "可用主题" }).evaluate(list => {
      const boxes = Array.from(list.children, card => card.getBoundingClientRect());
      const coverShare = Math.min(...[...list.children].map((card, i) =>
        card.querySelector(".workspace-theme-card-preview").getBoundingClientRect().height / boxes[i].height));
      return { largest: Math.max(...boxes.map(box => box.width)), firstRow: boxes.filter(box => box.top === boxes[0].top).length, coverShare };
    });
    assert.ok(cardRows.largest <= 165 && cardRows.firstRow >= 4 && cardRows.coverShare >= .7,
      `theme cards must give most of their height to previews: ${JSON.stringify(cardRows)}`);
    if (output) await themeList.screenshot({ path: join(output, "compact-theme-cards.png") });
    await page.getByRole("navigation", { name: "设置页面导航" }).getByRole("button", { name: "扩展", exact: true }).click();
    const extensions = page.locator(".extension-manager-sidebar");
    const market = extensions.getByRole("group", { name: "扩展操作" }).getByRole("button", { name: "扩展商城" });
    const importApp = extensions.getByRole("button", { name: "导入应用包" });
    const [side, marketBox, importBox, firstEntry] = await Promise.all([
      extensions.boundingBox(), market.boundingBox(), importApp.boundingBox(), extensions.locator(".skill-list-item").first().boundingBox(),
    ]);
    assert.ok(firstEntry.y - side.y < 24 && firstEntry.y < marketBox.y && marketBox.y < importBox.y &&
      side.y + side.height - importBox.y - importBox.height < 24, "extension entries start at the top and market and import stay at the bottom");
    await importApp.click();
    assert.equal(await importApp.getAttribute("aria-pressed"), "true");
    if (output) await page.screenshot({ path: join(output, "extension-manager.png") });
    await useWorkspaceTheme(page, "使用元栖桌面");
    const main = page.locator('main[data-workspace-preset="desktop"]');
    const shortcuts = main.getByRole("group", { name: "桌面快捷方式" });
    const dock = main.getByRole("group", { name: "桌面任务栏" });
    const search = dock.getByRole("searchbox", { name: "搜索应用" });
    const savePin = () => page.waitForResponse(response => new URL(response.url()).pathname === "/api/apps/launcher" && response.ok());
    const openLauncher = async () => { await dock.locator("summary").click(); await search.waitFor(); };
    const pinApp = async label => {
      await search.fill(label);
      const pin = dock.getByRole("button", { name: `固定 ${label}`, exact: true });
      const tile = dock.getByRole("button", { name: `打开 ${label}`, exact: true });
      const opacity = () => pin.evaluate(node => getComputedStyle(node).opacity);
      await page.mouse.move(8, 8);
      assert.equal(await opacity(), "0");
      await tile.focus();
      await page.keyboard.press("Tab");
      assert.equal(await pin.evaluate(node => node === document.activeElement), true, "the pin is in the tab order");
      assert.equal(await opacity(), "1", "keyboard focus reveals the pin on its tile");
      await search.focus();
      await tile.hover();
      assert.equal(await opacity(), "1", "hover reveals the pin on its tile");
      const [badge, iconTile] = await Promise.all([pin.boundingBox(), tile.boundingBox()]);
      assert.ok(badge.width <= 28 && Math.abs(badge.y - iconTile.y) <= 1 && Math.abs(badge.x + badge.width - iconTile.x - iconTile.width) <= 1,
        "the app pin should be a separate corner action within the app tile");
      await Promise.all([savePin(), pin.click()]);
      await dock.getByRole("button", { name: `取消固定 ${label}`, exact: true }).waitFor();
      assert.equal(await search.isVisible(), true);
    };
    const unpinApp = async label => {
      await search.fill(label);
      await dock.getByRole("button", { name: `打开 ${label}`, exact: true }).hover();
      await Promise.all([savePin(), dock.getByRole("button", { name: `取消固定 ${label}`, exact: true }).click()]);
    };
    await openLauncher();
    await dock.getByRole("button", { name: `打开 ${names.at(-1)}`, exact: true }).scrollIntoViewIfNeeded();
    assert.equal(await dock.getByRole("button", { name: "下一页", exact: true }).count(), 0);
    await pinApp("任务");
    if (output) {
      await search.fill("");
      await page.screenshot({ path: join(output, "desktop-app-library.png") });
    }
    await search.press("Escape");
    const task = shortcuts.getByRole("button", { name: "打开 任务", exact: true });
    await task.waitFor();
    const grid = shortcuts.locator('[data-look="shortcut-list"]');
    await grid.and(page.locator("[data-placement-ready]")).waitFor();
    const position = () => task.evaluate(node => [node.parentElement.offsetLeft, node.parentElement.offsetTop]);
    const themeWrite = () => page.waitForResponse(response => new URL(response.url()).pathname === themeDataPath &&
      response.request().postDataJSON()?.action === "save" && response.ok());
    const initialPosition = await position();
    const dragTo = async (button, x, y) => {
      const bounds = await button.boundingBox();
      const saved = themeWrite();
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await page.mouse.down();
      await page.mouse.move(x + bounds.width / 2, y + bounds.height / 2, { steps: 12 });
      await page.mouse.up();
      return saved;
    };
    const desk = await grid.boundingBox();
    const rail = await main.locator(".workspace-desktop-agents").boundingBox();
    const taskBounds = await task.boundingBox();
    const gap = () => grid.evaluate(node => parseInt(getComputedStyle(node).gap, 10));
    const stepX = taskBounds.width + await gap(), stepY = taskBounds.height + await gap();
    const lowerY = desk.y + Math.floor((desk.height - taskBounds.height) / stepY) * stepY;
    assert.ok(lowerY > rail.y + rail.height, "the lower-left of the desktop has room below the rail");
    const dragResponse = await dragTo(task, desk.x + 13, lowerY - 14);
    const dropped = await dragResponse.json();
    const movedPosition = await position();
    assert.deepEqual(dropped.data["shortcut-positions"]["pinory-tasks:tasks"], movedPosition);
    assert.notDeepEqual(movedPosition, initialPosition);
    const lower = await task.boundingBox();
    assert.deepEqual([lower.x, lower.y], [desk.x, lowerY], "one icon, with no neighbors, snaps on both axes below the Agent rail");
    const recent = await main.getByRole("region", { name: "最近会话", exact: true }).boundingBox();
    const widgetX = desk.x + Math.floor((recent.x - desk.x - taskBounds.width - await gap()) / stepX) * stepX;
    const widgetY = desk.y + Math.max(1, Math.round((recent.y - desk.y) / stepY)) * stepY;
    await dragTo(task, widgetX + 9, widgetY + 12);
    const clear = await task.boundingBox();
    assert.deepEqual([clear.x, clear.y], [widgetX, widgetY], "the icon settles at an aligned spot beside the recent conversations widget");
    const { "x-pinory-session": session, "x-pinory-workspace-device": workspaceDevice } = dragResponse.request().headers();
    const apiRequest = data => context.request.post(origin + themeDataPath, { data,
      headers: { "x-pinory-session": session, "x-pinory-workspace-device": workspaceDevice } });
    assert.deepEqual(await (await apiRequest({ action: "read", projectId: otherProjectId, theme: "desktop" })).json(),
      { revision: null, data: {} });
    assert.equal((await apiRequest({ action: "read", projectId: "not-registered", theme: "desktop" })).status(), 404);
    assert.equal((await apiRequest({ action: "read", projectId, theme: "standard" })).status(), 409);
    assert.equal((await apiRequest({ action: "read", projectId, theme: "desktop", userId: "someone-else" })).status(), 400);
    assert.equal((await apiRequest({ action: "save", projectId, theme: "desktop", revision: dropped.revision, data: { unknown: true } })).status(), 400);
    await task.focus();
    await task.press("Alt+ArrowLeft");
    await task.press("Escape");
    const besideWidget = await position();
    assert.notDeepEqual(besideWidget, movedPosition);
    const keyboardSave = themeWrite();
    await task.press("Alt+ArrowDown");
    await task.press("Enter");
    await keyboardSave;
    const finalPosition = await position();
    assert.ok(finalPosition[1] > besideWidget[1], "the keyboard moves the same icon without opening it");
    assert.equal(await main.locator('[data-window-kind="app"]').count(), 0, "pinning did not open the app");
    const iconSize = () => task.locator(".workspace-view-icon").evaluate(node => getComputedStyle(node).getPropertyValue("--theme-icon-size"));
    assert.equal(await iconSize(), "34px");
    await openThemeSettings(page);
    const accent = () => page.evaluate(() => document.documentElement.style.getPropertyValue("--ui-accent"));
    const began = Promise.withResolvers(), release = Promise.withResolvers();
    const isActivate = request => request.method() === "POST" && new URL(request.url()).pathname === apiPath &&
      request.postDataJSON()?.action === "activate";
    const holdFirstSave = async route => {
      if (isActivate(route.request()) && !route.request().postDataJSON().preferences?.palette) {
        began.resolve();
        await release.promise;
      }
      await route.continue();
    };
    await page.route("**" + apiPath, holdFirstSave);
    try {
      await page.getByLabel("桌面图标大小").selectOption("large");
      await began.promise;
      assert.equal(await iconSize(), "44px", "the icon size must change while the save is still blocked");
      await page.getByLabel("桌面排列").selectOption("dense");
      assert.equal(await grid.evaluate(node => getComputedStyle(node).gap), "4px");
      const wall = page.getByLabel("壁纸", { exact: true });
      assert.equal(await wall.locator("option").count(), 6);
      const oldImage = await main.evaluate(node => node.style.getPropertyValue("--workspace-wallpaper"));
      await wall.selectOption("tidal");
      await until(() => main.evaluate((node, old) => {
        const image = node.style.getPropertyValue("--workspace-wallpaper");
        return image.startsWith("url(") && image !== old;
      }, oldImage), "wallpaper did not change while the save was blocked");
      await page.getByRole("button", { name: "雾蓝晨光", exact: true }).click();
      assert.equal(await accent(), "#524ed1", "the palette must change while the save is still blocked");
      const saved = page.waitForResponse(response => isActivate(response.request()) &&
        response.request().postDataJSON().preferences?.palette === "morning");
      release.resolve();
      const response = await saved;
      assert.ok(response.ok());
      assert.deepEqual((await response.json()).preferences, {
        layout: { wide: { "icon-size": "large", "icon-spacing": "dense" } }, wallpaper: "tidal", palette: "morning",
      });
    } finally {
      release.resolve();
      await page.unroute("**" + apiPath, holdFirstSave);
    }
    const rejectSave = route => isActivate(route.request())
      ? route.fulfill({ status: 503, json: { error: "暂时无法保存主题设置" } }) : route.continue();
    await page.route("**" + apiPath, rejectSave);
    try {
      await page.getByRole("button", { name: "莓夜微光", exact: true }).click();
      await page.getByRole("status").filter({ hasText: "暂时无法保存主题设置" }).waitFor();
      assert.equal(await accent(), "#524ed1", "rejected preference must return to the saved palette");
    } finally { await page.unroute("**" + apiPath, rejectSave); }
    await page.getByRole("button", { name: "关闭设置", exact: true }).click();
    await page.reload();
    await task.waitFor();
    await grid.and(page.locator("[data-placement-ready]")).waitFor();
    const resized = await task.boundingBox();
    const pitchX = resized.width + await gap(), pitchY = resized.height + await gap();
    const resizedPosition = await position();
    assert.deepEqual(resizedPosition, [Math.round(finalPosition[0] / pitchX) * pitchX, Math.round(finalPosition[1] / pitchY) * pitchY],
      "changing the icon size still places saved icons on both axes of the new layout");
    assert.equal(await iconSize(), "44px");
    assert.equal(await grid.getAttribute("data-free-layout"), "true");
    assert.equal(await grid.evaluate(node => getComputedStyle(node).gap), "4px");
    await main.and(page.locator("[data-workspace-wallpaper]")).waitFor();
    assert.equal(await accent(), "#524ed1");
    await useWorkspaceTheme(page, "使用pinory默认");
    await useWorkspaceTheme(page, "使用元栖桌面");
    await task.waitFor();
    await grid.and(page.locator("[data-placement-ready]")).waitFor();
    assert.deepEqual(await position(), resizedPosition, "theme switch preserves the project layout");
    assert.equal(await shortcuts.getByRole("button", { name: "重置图标位置" }).count(), 0);
    assert.equal(await accent(), "#524ed1", "switching back must restore this theme's saved palette");
    assert.equal(await iconSize(), "44px");
    assert.equal(await grid.evaluate(node => getComputedStyle(node).gap), "4px");
    assert.equal(await shortcuts.getByRole("button", { name: "取消固定 任务", exact: true }).count(), 0);
    await openLauncher();
    await pinApp(names[0]);
    await search.press("Escape");
    const tile = index => shortcuts.getByRole("button", { name: `打开 ${names[index]}`, exact: true });
    const neighbor = await tile(0).boundingBox();
    const rowX = neighbor.x + 3 * pitchX;
    const actual = await task.boundingBox();
    const moves = [];
    const recordThemeSave = request => {
      if (new URL(request.url()).pathname === themeDataPath && request.postDataJSON()?.action === "save") moves.push(request);
    };
    page.on("request", recordThemeSave);
    await page.mouse.move(actual.x + actual.width / 2, actual.y + actual.height / 2);
    await page.mouse.down();
    const pointAt = offset => page.mouse.move(rowX + 18 + actual.width / 2, neighbor.y + offset + actual.height / 2, { steps: 5 });
    const previewAt = y => until(async () => {
      const box = await task.boundingBox();
      return box?.x === rowX && box.y === y;
    }, "both axes did not snap to the full cell");
    await pointAt(22);
    await previewAt(neighbor.y);
    await pointAt(pitchY - 20);
    await previewAt(neighbor.y + pitchY);
    await pointAt(22);
    await previewAt(neighbor.y);
    const snappedPreview = await task.boundingBox();
    assert.equal(moves.length, 0, "drag previews do not call the theme data API");
    const dropSave = themeWrite();
    await page.mouse.up();
    assert.deepEqual((await (await dropSave).json()).data["shortcut-positions"]["pinory-tasks:tasks"], await position());
    assert.equal(moves.length, 1, "drop uses the ordinary theme data write once");
    page.off("request", recordThemeSave);
    await page.reload();
    await grid.and(page.locator("[data-placement-ready]")).waitFor();
    assert.deepEqual(await task.boundingBox(), snappedPreview, "reloading restores the previewed landing");
    assert.equal((await task.locator(".workspace-view-icon").boundingBox()).y,
      (await tile(0).locator(".workspace-view-icon").boundingBox()).y, "long captions do not shift the icon above them");
    assert.deepEqual(await tile(0).boundingBox(), neighbor);
    const current = await task.boundingBox();
    await page.mouse.move(current.x + current.width / 2, current.y + current.height / 2);
    await page.mouse.down();
    await page.mouse.move(neighbor.x + neighbor.width / 2, neighbor.y + neighbor.height / 2, { steps: 8 });
    await page.mouse.up();
    assert.deepEqual(await task.boundingBox(), current, "dropping on an occupied cell preserves both positions");
    const columnY = neighbor.y + 2 * pitchY;
    await dragTo(task, neighbor.x + 24, columnY + 18);
    const column = await task.boundingBox();
    assert.equal(column.x, neighbor.x, "icons align vertically as well as horizontally");
    assert.equal(column.y, columnY, "vertical spacing snaps to the same grid");
    assert.deepEqual(await tile(0).boundingBox(), neighbor, "placing a shortcut beside another leaves its neighbor in place");
    await openLauncher();
    await unpinApp("任务");
    await task.waitFor({ state: "detached" });
    await dock.getByRole("button", { name: "固定 任务", exact: true }).waitFor();
    await search.press("Escape");
    assert.ok((await fillPins(true)).ok);
    await page.setViewportSize({ width: 1000, height: 540 });
    await page.reload();
    await tile(0).waitFor();
    const tileLayout = await grid.evaluate(node => {
      const tiles = [...node.querySelectorAll("[data-position-key]")];
      const rows = tiles.findIndex(tile => tile.offsetLeft !== tiles[0].offsetLeft);
      const bounds = [0, 1, rows].map(index => tiles[index].getBoundingClientRect());
      return { rows, firstX: bounds[0].x, secondX: bounds[1].x, nextX: bounds[2].x,
        firstY: bounds[0].y, secondY: bounds[1].y, nextY: bounds[2].y };
    });
    assert.ok(tileLayout.rows > 1 && tileLayout.firstX === tileLayout.secondX && tileLayout.firstY < tileLayout.secondY &&
      tileLayout.nextX > tileLayout.firstX && tileLayout.firstY === tileLayout.nextY, `tiles should fill down first: ${JSON.stringify(tileLayout)}`);
    const tail = shortcuts.getByRole("button", { name: `打开 ${names.at(-1)}`, exact: true });
    await tail.scrollIntoViewIfNeeded();
    assert.equal(await shortcuts.getByRole("button", { name: "下一页", exact: true }).count(), 0);
    assert.ok(await grid.evaluate(node => node.scrollLeft > 0 && node.scrollWidth > node.clientWidth), "the final shortcut must be reachable by scrolling the same grid");
    assert.ok(await tail.evaluate(node => {
      const tile = node.getBoundingClientRect(), viewport = node.closest("[data-free-layout]").getBoundingClientRect();
      return tile.left >= viewport.left - 1 && tile.right <= viewport.right + 1;
    }), "the final app is visible inside the grid");
    if (output) await page.screenshot({ path: join(output, "desktop-shortcuts-scroll.png") });
    await openLauncher();
    await unpinApp(names.at(-1));
    await tail.waitFor({ state: "detached" });
  } finally {
    await fillPins(false);
    await context.close();
  }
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
    assert.equal(await workbench.getAttribute("data-workspace-narrow"), "menu");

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
    const navigation = page.getByRole("navigation", { name: "Web App 导航" });
    assert.equal(await navigation.getByText("活动", { exact: true }).count(), 0);
    assert.equal(await navigation.getByText("应用", { exact: true }).count(), 0);
    const directory = navigation.getByRole("button", { name: "打开会话列表", exact: true });
    await directory.waitFor();
    await navigation.getByRole("button", { name: "打开 任务" }).waitFor();
    await navigation.getByRole("button", { name: "打开应用会话" }).click();
    assert.equal(await navigation.getByRole("button", { name: "打开应用会话" }).getAttribute("aria-expanded"), "true");
    await navigation.getByRole("button", { name: "打开应用会话" }).click();
    if (await directory.getAttribute("aria-expanded") !== "true") await directory.click();
    const apps = page.getByRole("region", { name: "常用应用", exact: true });
    const filter = apps.getByRole("button", { name: /^(全部|常用)$/ });
    await filter.waitFor();
    if (await filter.getAttribute("aria-pressed") !== "true") await filter.click();
    await apps.getByRole("button", { name: "常用", exact: true }).waitFor();
    await apps.getByRole("button", { name: "打开 任务", exact: true }).waitFor();
    await apps.getByRole("button", { name: /^(?:取消固定|固定) 任务$/ }).waitFor();
    await directory.click();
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
    await setChineseInterface(context);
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
    await app.getByRole("group", { name: "桌面任务栏" }).waitFor();
    assert.equal(await app.getByRole("navigation", { name: "Web App 导航" }).count(), 0);
    const wideViewport = await app.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await app.setViewportSize({ width: 390, height: 760 });
    const navigation = app.getByRole("navigation", { name: "Web App 导航" });
    await navigation.getByRole("button", { name: "打开会话列表" }).waitFor();
    assert.equal(await navigation.getByText("活动", { exact: true }).count(), 0);
    await assertBottomNavigationFits(app);
    await navigation.getByRole("button", { name: "打开设置" }).click();
    await app.getByRole("heading", { name: "账户", exact: true, level: 1 }).waitFor();
    await app.getByRole("combobox", { name: "界面语言" }).selectOption("en");
    await app.getByRole("heading", { name: "Account", exact: true, level: 1 }).waitFor();
    const englishNavigation = app.getByRole("navigation", { name: "Web app navigation" });
    await englishNavigation.getByRole("button", { name: "Show conversations" }).waitFor({ state: "attached" });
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
    await app.getByRole("navigation", { name: "Web App 导航" }).waitFor();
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
    const prompt = JSON.stringify(body.messages).match(/独立主题发送验收 [12]/u)?.[0];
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
        if (web) await new Promise(done => web.httpServer.close(done));
      } finally {
        db?.close();
        scheduler?.close();
        if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, "exit"); }
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    }
  });
  try {
    await until(() => fetch(backend + "/api/auth/status").then(r => r.ok).catch(() => false), "server did not start", 60_000);
    const api = await ownerClient(backend);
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
    await t.test("development mode applies built-in desktop styles and persists the selection",
      () => verifyDevelopmentActivation(browser, api, root, backend));
    const vite = { logLevel: "warn", cacheDir: join(root, "vite-cache"), build: { outDir: join(root, "dist") } };
    await build(vite);
    web = await preview({ ...vite, preview: { host: "127.0.0.1", port: 0 } });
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
        await tab.locator('main[data-workspace-preset="standard"]').waitFor();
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
    await preset("standard").waitFor();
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
    const row = () => db.prepare("SELECT * FROM workspace_presentation WHERE device_id=?").get(device);
    assert.equal(await page.locator(".workspace-system,.workspace-trial").count(), 0);
    const listStarted = Promise.withResolvers(), listRelease = Promise.withResolvers();
    const holdThemeList = async route => {
      if (route.request().postDataJSON()?.action === "list") {
        listStarted.resolve();
        await listRelease.promise;
      }
      await route.continue();
    };
    await page.route("**" + apiPath, holdThemeList);
    const systemPalettes = page.getByRole("group", { name: "配色方案" });
    try {
      const themeList = await openThemeSettings(page);
      const nav = page.getByRole("navigation", { name: "设置页面导航" });
      for (const name of ["账户", "Agent", "权限", "扩展", "模型", "项目存储", "打开方式", "主题"]) {
        await nav.getByRole("button", { name, exact: true }).click();
        await page.getByRole("heading", { name, exact: true, level: 1 }).waitFor();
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
      await systemPalettes.getByRole("button", { name: "深暮紫" }).click();
      await until(() => page.evaluate(() => document.documentElement.dataset.theme === "dark"), "default dark palette did not apply");
    } finally {
      listRelease.resolve();
      await page.unroute("**" + apiPath, holdThemeList);
    }
    await systemPalettes.getByRole("button", { name: "浅丁香" }).click();
    await until(() => page.evaluate(() => document.documentElement.dataset.theme === "light"), "default light palette did not apply");
    await page.getByRole("button", { name: "关闭设置", exact: true }).click();

    await t.test("two independent ZIPs change window interaction without rebuilding Pinory", async () => {
      try { await verifyPackOnlyInteraction(browser, api, origin); }
      catch (error) { t.diagnostic(`Model requests: ${prompts.length}\n${output.slice(-5000)}`); throw error; }
      assert.deepEqual(prompts, ["独立主题发送验收 1", "独立主题发送验收 2"]);
    });
    await t.test("desktop windows and published example package", () => verifyDesktop(browser, api, origin));
    await t.test("compact theme cards, app pin badges, scrolling shortcuts and live preferences", () => verifyThemeDesktopCustomization(browser, api, origin, screenshots));
    await t.test("declarative card navigation, movable surfaces and App lifecycle", () => verifyComposedTheme(browser, api, origin));
    await t.test("bounded program failure and stalled Worker recover without writing project theme data", () => verifyProgramRecovery(browser, api, origin));
    if (process.env.PINORY_VERIFY_WORKSPACE_WEBKIT === "1") {
      await t.test("WebKit phone viewport, keyboard and independent recovery", () => verifyWebKit(origin, normalEntry, api));
    }

    await openTasksApp(page);
    const frame = page.locator(".workspace-app-view iframe");
    await frame.contentFrame().getByRole("button", { name: "新建任务", exact: true }).waitFor();
    const appBody = frame.contentFrame().locator("body");
    await appBody.evaluate(node => {
      const input = document.createElement("input");
      input.id = "unsaved-theme-probe";
      input.value = "未保存的 App 草稿";
      node.append(input);
      window.addEventListener("message", event => {
        if (event.source === window.parent && event.data?.method === "ui/notifications/host-context-changed") {
          window.themeProbe = event.data.params;
        }
      });
    });
    const draft = frame.contentFrame().locator("#unsaved-theme-probe");
    const sheet = "styles/fixture.css", image = "assets/wall.png";
    const desktopFixture = JSON.parse(readFileSync(resolve("resources/workspace-themes/desktop/theme.json"), "utf8"));
    const design = { format: "pinory-workspace-theme", schemaVersion: 3, id: "browser-example", name: "试验主题",
      localization: desktopFixture.localization,
      wide: { layout: desktopFixture.wide.layout, ui: desktopFixture.wide.ui, density: "standard", stylesheet: sheet },
      palettes: [{ id: "mint", name: "薄荷", mode: "light", colors: { surface: "#ffead2" } },
        { id: "moon", name: "月光", mode: "dark", colors: { surface: "#264563" } },
        { id: "warm", name: "夕照", mode: "light" }],
      customization: { backgroundColor: true, wallpapers: [{ id: "hill", name: "山丘", asset: image }] } };
    const assets = [[image, wallpaperPng([21, 80, 75])], [sheet, Buffer.from("window { background-color: #123452; }")]];
    const themes = await openThemeSettings(page);
    const upload = async (contents, files = assets) => {
      const buffer = await themeZip(contents, files);
      const chooser = page.waitForEvent("filechooser");
      await themes.getByRole("button", { name: "安装主题包", exact: true }).click();
      const selected = await chooser;
      const reply = page.waitForResponse(response => new URL(response.url()).pathname === apiPath &&
        response.request().method() === "POST" && response.request().headers()["content-type"] === "application/zip");
      await selected.setFiles({ name: "theme.zip", mimeType: "application/zip", buffer });
      return reply;
    };
    const rejected = await upload({ ...design, customization: { wallpapers: [{ id: "x", name: "外链", asset: "https://invalid.example/a.png" }] } }, []);
    assert.equal(rejected.status(), 400);
    const { error: invalidAsset } = await rejected.json();
    assert.match(invalidAsset, /theme\.json.*asset/);
    await themes.getByRole("status").filter({ hasText: invalidAsset }).waitFor();
    const malformedArchive = page.waitForResponse(response => new URL(response.url()).pathname === apiPath &&
      response.request().method() === "POST" && response.request().headers()["content-type"] === "application/zip");
    const malformedChooser = page.waitForEvent("filechooser");
    await themes.getByRole("button", { name: "安装主题包", exact: true }).click();
    await (await malformedChooser).setFiles({ name: "broken.zip", mimeType: "application/zip", buffer: Buffer.from("not a ZIP") });
    const malformedResponse = await malformedArchive;
    assert.equal(malformedResponse.status(), 400);
    assert.deepEqual(await malformedResponse.json(), { error: "主题 ZIP 无效或已损坏" });
    assert.equal((await upload(design)).status(), 200);
    await themes.getByRole("status").filter({ hasText: "已安装" }).waitFor();
    await themes.getByRole("listitem").filter({ hasText: "试验主题" }).getByText("暂无界面预览").waitFor();
    await useWorkspaceTheme(page, "使用试验主题");
    await page.locator('[data-workspace-layout="desktop"]').waitFor();
    assert.equal(await draft.inputValue(), "未保存的 App 草稿");
    await openThemeSettings(page);
    const palettes = page.getByRole("group", { name: "配色方案" });
    assert.deepEqual(await palettes.getByRole("button").allTextContents(), ["薄荷", "月光", "夕照"]);
    await palettes.getByRole("button", { name: "月光" }).click();
    await until(() => page.evaluate(() => document.documentElement.dataset.theme === "dark"), "theme's dark palette did not apply");
    await until(() => appBody.evaluate(() => window.themeProbe?.theme === "dark"), "the open App did not receive the selected palette");
    await page.getByLabel("壁纸", { exact: true }).selectOption("hill");
    await until(() => JSON.parse(row().current_snapshot).preferences?.wallpaper === "hill", "wallpaper preference not persisted");
    const color = page.getByLabel("背景颜色", { exact: true });
    await color.focus();
    await color.fill("#335577");
    await until(() => page.evaluate(() => document.documentElement.style.getPropertyValue("--ui-canvas") === "#335577"), "background color did not apply");
    assert.ok(await color.evaluate(node => document.activeElement === node), "background color should update before the field loses focus");
    await page.getByRole("button", { name: "关闭设置", exact: true }).click();
    await work.locator(".workspace-desktop-dock").waitFor();
    await page.locator("[data-workspace-wallpaper]").waitFor();
    assert.equal(await draft.inputValue(), "未保存的 App 草稿");
    await page.setViewportSize({ width: 390, height: 844 });
    await until(() => page.evaluate(() => document.documentElement.dataset.theme === "light"), "an absent phone variant must use the standard palette");
    assert.equal(await page.locator("[data-workspace-wallpaper]").count(), 0);
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.locator("[data-workspace-wallpaper]").waitFor();

    const badStyle = url => url.pathname === apiPath && url.searchParams.get("asset") === sheet;
    const missing = route => route.fulfill({ status: 404, json: { error: "missing CSS (injected)" } });
    await useWorkspaceTheme(page, "使用pinory默认");
    await page.route(badStyle, missing);
    await useWorkspaceTheme(page, "使用试验主题");
    await preset("standard").waitFor();
    await until(() => row()?.current_snapshot === null, "asset failure must clear the selection");
    assert.equal(await draft.inputValue(), "未保存的 App 草稿");
    await page.unroute(badStyle, missing);

    const timedOut = page.waitForEvent("requestfailed", req => badStyle(new URL(req.url())));
    const responseHangs = () => { /* Leave the request pending until the resource timeout. */ };
    await page.route(badStyle, responseHangs);
    await useWorkspaceTheme(page, "使用试验主题");
    await timedOut;
    const preservedRevision = row().revision;
    assert.ok(row().current_snapshot, "a slow resource must not clear the theme");
    await page.unroute(badStyle, responseHangs);
    await page.reload();
    await until(() => row()?.current_snapshot && !JSON.parse(row().current_snapshot).startup, "theme loads when the connection recovers");
    assert.equal(row().revision, preservedRevision);

    const credentials = await api(backend + "/api/auth/status").then(r => r.json());
    const headers = { "Content-Type": "application/json", "X-Pinory-Session": credentials.session.id, "X-Pinory-Workspace-Device": device };
    const resetRequest = (send, changes = {}, body = { action: "reset" }) =>
      send(backend + apiPath, { method: "POST", headers: { ...headers, ...changes }, body: JSON.stringify(body) });
    assert.equal((await resetRequest(fetch)).status, 401);
    assert.equal((await resetRequest(api, { "X-Pinory-Session": "different-session" })).status, 409);
    assert.equal((await resetRequest(api, { Origin: "https://different.invalid" })).status, 403);
    assert.equal((await resetRequest(api, {}, { action: "reset", userId: "another-account" })).status, 400);
    const list = await resetRequest(api, {}, { action: "list" }).then(r => r.json());
    const installed = list.themes.find(entry => entry.theme.id === design.id);
    const resource = backend + `${apiPath}?themeKey=${installed.key}&asset=${encodeURIComponent(image)}`;
    assert.equal((await api(resource, { headers })).status, 200);
    assert.equal((await resetRequest(api, {}, { action: "activate", revision: row().revision,
      preset: "standard", themeKey: installed.key, preferences: { backgroundColor: "url(https://invalid.example/x)" } })).status, 400);

    const safety = await context.newPage();
    const requests = [];
    safety.on("request", request => requests.push(new URL(request.url()).pathname));
    await safety.goto(origin + "/safe-mode?confirm=1&projectId=" + projectId);
    await safety.getByRole("heading", { name: "Pinory 安全模式" }).waitFor();
    assert.deepEqual(requests.filter(path => path.startsWith("/api/")), ["/api/auth/status"]);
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
    await page.route("**" + apiPath, delayedActivation);
    const stale = page.waitForResponse(response => response.request().postDataJSON()?.action === "activate");
    await page.getByRole("button", { name: "使用元栖桌面" }).click();
    await arrived.promise;
    try {
      await safety.getByRole("button", { name: "恢复默认主题" }).click();
      await safety.locator('main[data-workspace-preset="standard"]').waitFor();
    } finally { release.resolve(); }
    assert.equal((await stale).status(), 409);
    await page.unroute("**" + apiPath, delayedActivation);
    await safety.close();

    // Damage the selected theme and the local personal layout at the same time.
    db.prepare("UPDATE workspace_presentation SET current_snapshot=? WHERE device_id=?").run("{", device);
    await page.evaluate(userId => localStorage.setItem(`pinory.workspace.personal.v1:${userId}:theme-recovery`, "{"), credentials.user.userId);
    await page.reload();
    await preset("standard").waitFor();
    assert.equal(row().current_snapshot, null);
    assert.deepEqual(pageErrors, []);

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
