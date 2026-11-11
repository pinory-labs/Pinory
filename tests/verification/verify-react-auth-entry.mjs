// Compiled server and production React entry, isolated owner/project data only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { chromium, firefox, webkit } from "playwright";
import { provisionProjects } from "./control-plane.mjs";
import { verificationBrowserExecutable, verificationTemp } from "./context.mjs";

const outputArgument = process.argv.indexOf("--output-dir");
const browserArgument = process.argv.indexOf("--browser");
const browserName = browserArgument < 0 ? "chromium" : process.argv[browserArgument + 1];
const browserType = { chromium, firefox, webkit }[browserName];
assert.ok(browserType, "--browser must be chromium, firefox or webkit");
const directory = resolve(outputArgument < 0 ? join(verificationTemp(), "react-auth-report") : process.argv[outputArgument + 1]);
mkdirSync(directory, { recursive: true });
const home = mkdtempSync(join(verificationTemp(), "pinory-react-auth-")), project = join(home, "project");
mkdirSync(join(project, ".pi"), { recursive: true });
await provisionProjects(home, [{ id: "auth-project", name: "React 验证项目", path: project,
  summary: "临时认证与应用入口验证", executionMode: "host-unrestricted" }]);
const settings = { apps: { entries: {} }, plugins: { entries: {} } };
for (const [path, manifest, kind] of [["resources/apps", "app.json", "apps"], ["resources/extensions", "plugin.json", "plugins"]]) {
  for (const entry of readdirSync(path, { withFileTypes: true }).filter(item => item.isDirectory())) {
    const id = JSON.parse(readFileSync(join(path, entry.name, manifest), "utf8")).id;
    settings[kind].entries[id] = { enabled: id === "pinory-starbreaker" };
  }
}
writeFileSync(join(project, ".pi/settings.json"), JSON.stringify(settings));
const report = { at: new Date().toISOString(), browserName, checks: [], screenshots: [], errors: [], paidRequests: 0 };
const authThemes = new Map();
const pass = label => { report.checks.push(label); console.log("PASS", label); };
const pause = ms => new Promise(done => setTimeout(done, ms));
let child, browser, page, serverOutput = "", origin;
async function capture(prefix) {
  for (const width of [1440, 390]) for (const theme of ["light", "dark"]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(theme => localStorage.setItem("pinory.theme", theme), theme);
    await page.reload();
    await page.locator(".auth-card").waitFor();
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
    const colors = await page.locator(".auth-card").evaluate(card => ({
      foreground: getComputedStyle(card).color, background: getComputedStyle(card).backgroundColor,
      label: getComputedStyle(card.querySelector("label")).color,
      input: getComputedStyle(card.querySelector("input")).backgroundColor
    }));
    (report.authThemes ??= []).push({ prefix, width, theme, ...colors,
      stylesheets: await page.locator('link[rel="stylesheet"]').evaluateAll(links => links.map(link => link.href)) });
    if (theme === "light") authThemes.set(width, colors);
    else for (const key of Object.keys(colors)) assert.notEqual(colors[key], authThemes.get(width)[key],
      `Authentication ${key} must actually change with the theme`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const name = `${prefix}-${width}-${theme}.png`;
    await page.screenshot({ path: join(directory, name) }); report.screenshots.push(name);
  }
}
async function submitTwice(username, password) {
  await page.locator('[name="username"]').fill(username);
  await page.locator('[name="password"]').fill(password);
  await page.locator("form").evaluate(form => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}
try {
  const reservation = createServer(); reservation.listen(0, "127.0.0.1"); await once(reservation, "listening");
  const port = reservation.address().port; await new Promise(done => reservation.close(done));
  origin = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["build/server/server.js"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: {
    ...process.env, PINORY_HOME: home, PINORY_RUNTIME_HOME: join(home, "runtime"), PINORY_CACHE_DIR: join(home, "cache"),
    PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1"
  } });
  child.stdout.on("data", chunk => serverOutput += chunk); child.stderr.on("data", chunk => serverOutput += chunk);
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(origin + "/api/auth/status")).ok) break; } catch {}
    assert.ok(Date.now() < deadline && child.exitCode === null, serverOutput); await pause(50);
  }
  assert.equal((await fetch(origin + "/api/bootstrap")).status, 401);
  browser = await browserType.launch(browserName === "chromium"
    ? { headless: true, executablePath: verificationBrowserExecutable() }
    : { headless: true });
  report.browser = browser.version();
  page = await browser.newPage(); page.on("pageerror", error => report.errors.push({ message: error.message, stack: error.stack, at: new Date().toISOString(), phase: report.checks.at(-1) ?? "setup" }));
  const posts = [];
  page.on("request", request => { if (request.method() === "POST" && request.url().includes("/api/auth/")) posts.push(new URL(request.url()).pathname); });
  // Delay dispatch, without mocking authentication, to expose same-tick submits.
  await page.route("**/api/auth/setup", async route => { await pause(150); await route.continue(); });
  await page.route("**/api/auth/login", async route => { await pause(150); await route.continue(); });
  await page.goto(origin);
  await page.getByText("设置本机所有者", { exact: true }).waitFor();
  await capture("setup");
  await submitTwice("react-owner", "123456");
  await page.locator("textarea").waitFor({ timeout: 20000 });
  assert.equal(posts.filter(path => path.endsWith("setup")).length, 1);
  pass("Production setup accepts six characters; same-tick duplicate submits create one owner request");

  await page.evaluate(async () => { await fetch("/api/auth/logout", { method: "POST" }); window.dispatchEvent(new Event("focus")); });
  await page.getByText("账号密码登录", { exact: true }).waitFor();
  assert.equal((await page.request.get(origin + "/api/bootstrap")).status(), 401);
  await capture("login");
  await submitTwice("react-owner", "incorrect");
  await page.getByRole("alert").filter({ hasText: "账号或密码不正确" }).waitFor();
  assert.equal(posts.filter(path => path.endsWith("login")).length, 1);
  pass("Logout revokes access; a rejected login remains usable and sends one request");
  await submitTwice("react-owner", "123456");
  await page.locator("textarea").waitFor({ timeout: 20000 });
  assert.equal(posts.filter(path => path.endsWith("login")).length, 2);
  pass("Explicit login retry succeeds without duplicate submission");

  for (const width of [1440, 390]) for (const theme of ["light", "dark"]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(theme => localStorage.setItem("pinory.theme", theme), theme);
    await page.reload(); await page.locator("textarea").waitFor();
    if (!await page.getByRole("button", { name: "打开 星环弹球", exact: true }).isVisible()) {
      const sidebar = page.getByRole("button", { name: "显示侧边栏", exact: true });
      if (await sidebar.isVisible()) await sidebar.click();
      const all = page.getByRole("button", { name: "全部", exact: true });
      if (await all.isVisible()) await all.click();
    }
    await page.getByRole("button", { name: "打开 星环弹球", exact: true }).click();
    const app = page.frameLocator('iframe[title="星环弹球"]');
    await app.getByRole("button", { name: "开始游戏", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const name = `open-app-${width}-${theme}.png`;
    await page.screenshot({ path: join(directory, name) }); report.screenshots.push(name);
  }
  pass("Full production workspace opens an independent Vue App in desktop/mobile and both themes");
  const current = await (await page.request.get(origin + "/api/auth/status")).json();
  const adminLogin = await fetch(origin + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "react-owner", password: "123456" }) });
  assert.equal(adminLogin.status, 200);
  const adminCookie = adminLogin.headers.get("set-cookie").split(";")[0];
  const revoke = await fetch(origin + "/api/auth/sessions/revoke", { method: "POST", headers: { "content-type": "application/json", cookie: adminCookie },
    body: JSON.stringify({ sessionId: current.session.id }) });
  assert.equal(revoke.status, 200);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByText("账号密码登录", { exact: true }).waitFor();
  assert.equal(await page.locator("iframe").count(), 0);
  assert.equal((await page.request.get(origin + "/api/bootstrap")).status(), 401);
  pass("Remote revocation returns to authentication and disposes the open App iframe");
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.failure = String(error); report.serverOutput = serverOutput.slice(-6000); process.exitCode = 1;
  if (page) { report.body = await page.locator("body").innerText().catch(() => "unavailable"); await page.screenshot({ path: join(directory, "failure.png") }).catch(() => {}); }
} finally {
  await browser?.close();
  if (child?.exitCode === null) { child.kill(); await once(child, "exit"); }
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  writeFileSync(join(directory, "report.json"), JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report, null, 2));
