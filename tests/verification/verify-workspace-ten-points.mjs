// Real production host and React UI. All writable data belongs to temporary projects.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ownerClient, provisionProjects } from "./control-plane.mjs";
import { verificationBrowserLaunchOptions } from "./context.mjs";

const repo = resolve(import.meta.dirname, "../..");
const root = mkdtempSync(join(tmpdir(), "pinory-ten-points-"));
const output = resolve(process.argv[2] ?? join(root, "report"));
mkdirSync(output, { recursive: true });
const home = join(root, "home");
process.env.PINORY_HOME = home;
process.env.PINORY_RUNTIME_HOME = join(root, "runtime-home");
process.env.PINORY_CACHE_DIR = join(root, "cache");
const projects = ["host-unrestricted", "project-isolated"].map((executionMode, index) => ({
  id: "ten-points-" + index, name: "小何", summary: "", path: join(root, "project-" + index), executionMode
}));
const extraProjects = Array.from({ length: 18 }, (_, index) => ({
  id: "ten-points-extra-" + index, name: "更多项目 " + (index + 1), summary: "",
  path: join(root, "extra-project-" + index), executionMode: "host-unrestricted"
}));
const report = { at: new Date().toISOString(), passed: false, checks: [], screenshots: [], errors: [], layout: [] };
const check = name => { report.checks.push(name); console.log("PASS", name); };
const saveJson = (path, value) => { mkdirSync(resolve(path, ".."), { recursive: true }); writeFileSync(path, JSON.stringify(value)); };
const theme = JSON.parse(readFileSync(join(repo, "resources/themes/rose/theme.json"), "utf8"));
const saveTheme = (directory, name) => saveJson(join(directory, "same-id/theme.json"), { ...theme, id: "same-id", name });
let child, browser, page, logs = "", origin;
try {
  assert.ok(existsSync(join(repo, "build/server/server.js")), "Build the server before verification");
  assert.ok(existsSync(join(repo, "dist/index.html")), "Build the web client before verification");
  mkdirSync(join(home, ".pi"), { recursive: true });
  const plugins = Object.fromEntries(readdirSync(join(repo, "resources/extensions"), { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => [entry.name, { enabled: false }]));
  saveJson(join(home, ".pi/settings.json"), { plugins: { entries: plugins }, pinory: { appearance: { themeId: "same-id" } } });
  writeFileSync(join(home, ".pi/AGENTS.md"), "GLOBAL RULE");
  saveTheme(join(home, ".pi/themes"), "全局同名主题");
  for (const project of projects) {
    mkdirSync(join(project.path, ".pi/skills/path-check"), { recursive: true });
    writeFileSync(join(project.path, ".pi/AGENTS.md"), "PROJECT RULE");
    writeFileSync(join(project.path, ".pi/skills/path-check/SKILL.md"), "---\nname: path-check\ndescription: Check project-relative paths.\n---\nUse paths relative to the project.\n");
    saveTheme(join(project.path, ".pi/themes"), "项目同名主题");
    saveJson(join(project.path, ".pi/apps/path-check/app.json"), {
      id: "path-check-app", name: "路径检查", apps: [{ id: "main", label: "路径检查", entry: "index.html", connection: "page", instanceScope: "project" }]
    });
    writeFileSync(join(project.path, ".pi/apps/path-check/index.html"), "<!doctype html><p>Path check</p>");
    saveJson(join(project.path, ".pi/extensions/path-check/plugin.json"), { id: "path-check-plugin", name: "路径插件", configSchema: { type: "object", properties: {} } });
    const session = SessionManager.create(project.path, join(project.path, ".pi/sessions"));
    session.appendMessage({ role: "user", content: "检查会话布局", timestamp: Date.now() });
    session.appendMessage({ role: "assistant", content: [{ type: "text", text: "这是一条临时验收消息，用于检查会话历史与输入区域的间距。" }],
      api: "openai-completions", provider: "fixture", model: "fixture", stopReason: "stop", timestamp: Date.now(),
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  }
  for (const project of extraProjects) saveJson(join(project.path, ".pi/settings.json"), { plugins: { entries: plugins } });
  await provisionProjects(home, [...projects, ...extraProjects]);
  const socket = createServer(); socket.listen(0, "127.0.0.1"); await once(socket, "listening");
  const port = socket.address().port; await new Promise(done => socket.close(done));
  origin = "http://127.0.0.1:" + port;
  child = spawn(process.execPath, [join(repo, "build/server/server.js")], {
    cwd: repo, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "production", PINORY_HOME: home, PINORY_RUNTIME_HOME: join(root, "runtime-home"),
      PINORY_CACHE_DIR: join(root, "cache"), PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" }
  });
  child.stdout.on("data", value => { logs += value; }); child.stderr.on("data", value => { logs += value; });
  const deadline = Date.now() + 40000;
  for (;;) {
    try { if ((await fetch(origin + "/api/auth/status", { signal: AbortSignal.timeout(1000) })).ok) break; } catch {}
    assert.ok(child.exitCode === null && Date.now() < deadline, logs || "Temporary server startup timed out");
    await delay(100);
  }
  const request = await ownerClient(origin);
  const get = async path => { const response = await request(origin + path); assert.ok(response.ok, await response.clone().text()); return response.json(); };
  const patch = (path, data) => request(origin + path, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  for (const project of projects) {
    const result = await get("/api/ui-theme?catalog=1&projectId=" + project.id);
    assert.equal(result.catalog.project.filter(item => item.id === "same-id").length, 1);
    assert.equal(result.selection.theme.name, "项目同名主题");
    assert.equal(result.selection.projectThemeId, null);
    assert.equal(result.catalog.global.find(item => item.id === "same-id").name, "全局同名主题");
    const files = (await get("/api/prompt-settings?projectId=" + project.id)).files;
    const rule = files.find(file => file.scope === "project" && file.kind === "agents");
    assert.equal(rule.path, ".pi/AGENTS.md");
    const skill = (await get("/api/skills?projectId=" + project.id)).skills.find(item => item.name === "path-check");
    assert.ok(skill);
    assert.equal(skill.displayPath, ".pi/skills/path-check/SKILL.md");
    const app = (await get("/api/apps/catalog?projectId=" + project.id)).apps.find(item => item.packageId === "path-check-app");
    assert.ok(app?.available, "The temporary App manifest must be valid");
    assert.equal(app.displayPath, ".pi/apps/path-check");
    const plugin = (await get("/api/resources?projectId=" + project.id)).resources.find(item => item.pluginId === "path-check-plugin");
    assert.ok(plugin);
    assert.equal(plugin.displayPath, ".pi/extensions/path-check");
    const global = files.find(file => file.scope === "global" && file.kind === "agents");
    const response = await patch("/api/prompt-settings", { projectId: project.id, changes: [{ ...global, content: "GLOBAL RULE" }] });
    assert.equal(response.status, project.executionMode === "project-isolated" ? 403 : 200);
    const selection = await patch("/api/ui-theme", { projectId: project.id, scope: "global", themeId: "same-id" });
    assert.equal(selection.status, project.executionMode === "project-isolated" ? 403 : 200);
  }
  check("Real APIs preserve layered theme overrides, project-relative settings paths and global-write boundaries");
  browser = await chromium.launch(verificationBrowserLaunchOptions({ width: 1440, height: 1000 }));
  report.browser = browser.version();
  const screenshot = async name => {
    await page.screenshot({ path: join(output, name + ".png") }); report.screenshots.push(name + ".png");
  };
  const settings = async name => {
    if (await page.locator(".settings-page-navigation").isVisible()) {
      await page.locator(".settings-page-navigation").getByRole("button", { name, exact: true }).click();
      await page.locator(".settings-page h1").filter({ hasText: name }).waitFor();
      return;
    }
    if (!await page.locator(".sidebar-footer").isVisible()) {
      const toggle = page.getByRole("button", { name: /打开设置导航|显示侧边栏/ }).first();
      await toggle.click();
    }
    const menu = page.locator(".sidebar-footer .settings-nav");
    if (!await menu.evaluate(element => element.open)) await menu.locator("summary").click();
    await menu.getByRole("button", { name, exact: true }).click();
    await page.locator(".settings-page h1").filter({ hasText: name }).waitFor();
  };
  for (const width of [1440, 390]) for (const mode of ["light", "dark"]) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 } });
    await request.addBrowserSession(context);
    await context.addInitScript(({ id, mode }) => {
      localStorage.setItem("pinory.activeProjectId", id); localStorage.setItem("pinory.theme", mode);
    }, { id: projects[0].id, mode });
    page = await context.newPage(); page.setDefaultTimeout(15000);
    page.on("pageerror", error => report.errors.push(error.message));
    await page.goto(origin); await page.locator(".app-shell .chat-panel").waitFor();
    if (!await page.locator(".sidebar .session-item").first().isVisible()) {
      await page.getByRole("button", { name: /打开设置导航|显示侧边栏/ }).first().click();
    }
    await page.locator(".sidebar .session-item").first().click();
    await page.getByText("这是一条临时验收消息，用于检查会话历史与输入区域的间距。", { exact: true }).waitFor();
    await page.locator(".composer").waitFor();
    const checkConversationBounds = async () => {
      const dimensions = await page.evaluate(() => {
        const panel = document.querySelector(".chat-panel").getBoundingClientRect();
        const composer = document.querySelector(".composer").getBoundingClientRect();
        const list = document.querySelector(".message-list"), bounds = list.getBoundingClientRect();
        const shell = document.querySelector(".composer-shell").getBoundingClientRect();
        const content = document.querySelector(".message-list-content").getBoundingClientRect();
        const style = getComputedStyle(list);
        return { left: composer.left - panel.left, right: panel.right - composer.right,
          listLeft: bounds.left - panel.left, listRight: panel.right - bounds.right,
          joinGap: shell.top - bounds.bottom, bottom: panel.bottom - composer.bottom,
          contentWidth: content.width, availableContentWidth: list.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
          background: style.backgroundColor, image: style.backgroundImage,
          panelWidth: panel.width, viewport: innerWidth };
      });
      const outerGutter = dimensions.viewport > 980 ? 12 : 8;
      assert.ok(Math.abs(dimensions.left - outerGutter) < 1 && Math.abs(dimensions.right - outerGutter) < 1, JSON.stringify(dimensions));
      assert.ok(Math.abs(dimensions.listLeft) < 1 && Math.abs(dimensions.listRight) < 1, JSON.stringify(dimensions));
      assert.ok(Math.abs(dimensions.joinGap) < 1 && dimensions.bottom <= 9, JSON.stringify(dimensions));
      assert.ok(Math.abs(dimensions.contentWidth - dimensions.availableContentWidth) < 1, JSON.stringify(dimensions));
      assert.equal(dimensions.background, "rgba(0, 0, 0, 0)");
      assert.equal(dimensions.image, "none");
      report.layout.push({ mode, ...dimensions });
    };
    await checkConversationBounds();
    if (width === 1440) {
      await page.setViewportSize({ width: 1920, height: 1000 });
      await checkConversationBounds();
      await screenshot("workspace-1920-" + mode);
      await page.setViewportSize({ width, height: 1000 });
    }
    await screenshot("workspace-" + width + "-" + mode);
    await settings("账户");
    const label = page.locator(".account-password-label");
    const sameLine = await label.evaluate(element => {
      const title = element.querySelector("span").getBoundingClientRect(), hint = element.querySelector("small").getBoundingClientRect();
      return Math.abs(title.bottom - hint.bottom) < 5 && getComputedStyle(element).whiteSpace === "nowrap";
    });
    assert.equal(sameLine, true, "Password title and minimum length remain on the same line");
    await screenshot("account-" + width + "-" + mode);
    await settings("Agent");
    const header = await page.locator(".settings-page-title").evaluate(element => ({
      height: element.getBoundingClientRect().height, wrap: getComputedStyle(element).whiteSpace
    }));
    assert.equal(header.wrap, "nowrap"); assert.ok(header.height < 30, JSON.stringify(header));
    assert.equal(await page.getByRole("combobox", { name: "规则适用范围" }).count(), 1);
    await screenshot("agent-" + width + "-" + mode);
    await settings("外观");
    assert.equal(await page.getByRole("group", { name: "主题设置范围" }).getByRole("button", { name: "全局", exact: true }).count(), 1);
    const catalog = page.locator(".appearance-theme-grid");
    await catalog.waitFor();
    assert.equal(await catalog.count(), 1);
    assert.equal(await catalog.getByRole("button", { name: /项目同名主题/ }).count(), 1);
    for (const skin of ["default", "ember", "rose"]) {
      const response = page.waitForResponse(response => response.url().endsWith("/api/ui-theme") && response.request().method() === "PATCH");
      const names = { default: "Pinory", ember: "余烬", rose: "蔷薇" };
      const choice = catalog.getByRole("button", { name: new RegExp(names[skin]) });
      await choice.click(); assert.equal((await response).status(), 200);
      await page.waitForFunction(id => document.documentElement.style.getPropertyValue("--ui-sidebar-surface").length > 0, skin);
      const palette = JSON.parse(readFileSync(join(repo, "resources/themes", skin, "theme.json"), "utf8")).colors[mode];
      await page.waitForFunction(color => document.documentElement.style.getPropertyValue("--ui-sidebar-surface") === color, palette.sidebarSurface);
      const expected = color => "rgb(" + color.slice(1).match(/../g).map(value => parseInt(value, 16)).join(", ") + ")";
      if (width === 1440) {
        assert.equal(await page.locator(".sidebar").evaluate(element => getComputedStyle(element).backgroundColor), expected(palette.sidebarSurface));
        const app = page.locator(".sidebar .app-list-item").first();
        if (!await app.isVisible()) await page.locator(".sidebar .apps-all-button").click();
        await page.locator(".sidebar .app-list-item").first().hover();
        assert.equal(await page.locator(".sidebar .app-list-row").first().evaluate(element => getComputedStyle(element).backgroundColor), expected(palette.sidebarHover));
        assert.equal(await page.locator(".sidebar .app-list-item").first().evaluate(element => getComputedStyle(element).color), expected(palette.sidebarText));
      }
      await screenshot("appearance-" + skin + "-" + width + "-" + mode);
    }
    const bounds = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
    assert.ok(bounds.scroll <= bounds.width + 1, JSON.stringify(bounds));
    await context.close();
    check("Production React desktop/mobile layout and three skins: " + width + " " + mode);
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await request.addBrowserSession(context);
  await context.addInitScript(id => localStorage.setItem("pinory.activeProjectId", id), projects[1].id);
  page = await context.newPage(); await page.goto(origin);
  await page.locator(".composer").waitFor();
  await page.getByRole("button", { name: "项目菜单", exact: true }).click();
  const projectMenu = page.locator(".project-menu");
  assert.equal(await projectMenu.locator(".project-menu-row").count(), projects.length + extraProjects.length);
  assert.ok(!(await projectMenu.innerText()).includes(root), "Isolated project picker must not show host paths");
  const lastProject = projectMenu.getByRole("button", { name: /更多项目 18/ });
  await lastProject.scrollIntoViewIfNeeded();
  const menuBounds = await projectMenu.evaluate(menu => ({ top: menu.getBoundingClientRect().top, bottom: menu.getBoundingClientRect().bottom,
    viewport: innerHeight, scrollTop: menu.scrollTop, scrollHeight: menu.scrollHeight, clientHeight: menu.clientHeight }));
  const lastBounds = await lastProject.boundingBox();
  assert.ok(menuBounds.scrollHeight > menuBounds.clientHeight && menuBounds.scrollTop > 0, JSON.stringify(menuBounds));
  assert.ok(lastBounds && lastBounds.y + lastBounds.height <= Math.min(menuBounds.bottom, menuBounds.viewport), JSON.stringify({ lastBounds, menuBounds }));
  await screenshot("isolated-project-picker-many");
  await lastProject.click();
  await page.getByRole("button", { name: "项目菜单", exact: true }).waitFor();
  await page.getByRole("button", { name: "项目菜单", exact: true }).click();
  assert.ok((await page.locator(".project-menu-item.active").innerText()).includes(extraProjects.at(-1).name));
  await page.locator(".project-menu").getByRole("button", { name: /小何/ }).nth(1).click();
  await page.getByRole("button", { name: "项目菜单", exact: true }).click();
  await page.locator(".project-menu-item.active").getByText("项目根目录", { exact: true }).waitFor();
  await page.getByRole("button", { name: "项目菜单", exact: true }).click();
  check("Many projects remain selectable and isolated menus hide host paths");
  await settings("外观");
  assert.equal(await page.getByRole("group", { name: "主题设置范围" }).getByRole("button", { name: "全局", exact: true }).count(), 0);
  await settings("Agent");
  await page.getByRole("button", { name: "公共规则", exact: true }).click();
  const ruleScope = page.getByRole("combobox", { name: "规则适用范围" });
  assert.equal(await ruleScope.count(), 1);
  await page.getByRole("button", { name: "公共工作规则", exact: true }).click();
  assert.equal(await page.locator(".prompt-file-info code").innerText(), ".pi/AGENTS.md");
  const ruleEditor = page.getByRole("textbox", { name: "公共工作规则", exact: true });
  assert.equal(await ruleEditor.isEditable(), true);
  await screenshot("isolated-agent");
  await ruleScope.selectOption("global");
  assert.equal(await ruleEditor.inputValue(), "GLOBAL RULE");
  assert.equal(await ruleEditor.isEditable(), false);
  assert.equal(await ruleEditor.isEnabled(), true, "Global rules remain selectable and copyable");
  await ruleEditor.selectText();
  await page.getByText(/当前为隔离模式，全局规则只读。/).waitFor();
  await screenshot("isolated-agent-global-readonly");
  await ruleScope.selectOption("project");
  assert.equal(await ruleEditor.isEditable(), true);
  assert.equal(await ruleEditor.inputValue(), "PROJECT RULE");
  await settings("扩展");
  await page.getByRole("navigation", { name: "扩展分类" }).getByRole("button", { name: "Skill", exact: true }).click();
  await page.locator(".manager-list").getByRole("button", { name: "path-check", exact: true }).click();
  await page.getByText(".pi/skills/path-check/SKILL.md", { exact: true }).waitFor();
  await screenshot("isolated-skill");
  await page.setViewportSize({ width: 390, height: 600 });
  if (!await page.getByRole("button", { name: "项目菜单", exact: true }).isVisible()) {
    await page.getByRole("button", { name: /打开设置导航|显示侧边栏/ }).first().click();
  }
  await page.getByRole("button", { name: "项目菜单", exact: true }).click();
  const mobileLast = page.locator(".project-menu").getByRole("button", { name: /更多项目 18/ });
  await mobileLast.scrollIntoViewIfNeeded();
  const mobileMenu = await page.locator(".project-menu").boundingBox();
  assert.ok(mobileMenu && mobileMenu.y + mobileMenu.height <= 600, JSON.stringify(mobileMenu));
  await screenshot("isolated-project-picker-mobile");
  await mobileLast.click();
  check("Short mobile project menu scrolls and the final project is clickable");
  check("Isolated production UI keeps global rules readable and copyable, blocks editing and displays project-relative rule paths");
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.failure = error.stack ?? String(error); report.logs = logs.slice(-6000); process.exitCode = 1;
  if (page) {
    report.page = await page.locator("body").innerText().catch(() => "");
    await page.screenshot({ path: join(output, "failure.png") }).catch(() => {});
  }
} finally {
  await browser?.close();
  if (child && child.exitCode === null) { const exited = once(child, "exit"); child.kill(); await exited; }
  const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
  await projectContainers.removeProject(projects[1].path);
  writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2));
  if (!output.startsWith(root)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log(JSON.stringify(report, null, 2));
