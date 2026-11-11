import { ownerClient } from "./control-plane.mjs";
let fetch = globalThis.fetch;
// Shipped UI smoke test, using only disposable local accounts and about:blank.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, symlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { isolatedEnvironment } from "./context.mjs";

const root = mkdtempSync(join(tmpdir(), "pinory-browser-ui-"));
const runtime = join(root, "runtime"); mkdirSync(runtime);
for (const name of ["node", "python", "git", "browsers", "tools"]) if (existsSync(resolve("runtime", name)))
  symlinkSync(resolve("runtime", name), join(runtime, name), "junction");
const env = isolatedEnvironment(root, { ...process.env, PINORY_RUNTIME_DIR: runtime });
let child, browser, logs = "", origin, control;
let stage = "server startup";
const errors = [];
const api = async (path, body, headers) => {
  const response = await fetch(origin + path, { signal: AbortSignal.timeout(60000), ...(body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }) });
  const value = await response.json(); assert.equal(response.status, 200, JSON.stringify(value)); return value;
};
const tool = async (name, args = {}) => {
  const result = await api(`/api/apps/view/${control.instanceId}/_api/browser`, { action: "tool", name, arguments: args });
  assert.equal(Boolean(result.isError), false, JSON.stringify(result)); return result;
};
const progress = value => { stage = value; console.log(`Stage: ${stage}`); };
try {
  const portSocket = createServer(); portSocket.listen(0, "127.0.0.1"); await once(portSocket, "listening");
  const port = portSocket.address().port; await new Promise(done => portSocket.close(done));
  origin = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["build/server/server.js"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...env, PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" } });
  child.stdout.on("data", data => { logs += data; }); child.stderr.on("data", data => { logs += data; });
  const deadline = Date.now() + 60000;
  for (;;) {
    try { await api("/api/auth/status"); break; }
    catch (error) { if (child.exitCode !== null || Date.now() > deadline) throw new Error(logs + "\n" + error); await delay(100); }
  }
  fetch = await ownerClient(origin);
  const projects = await api("/api/projects"), project = (projects.projects ?? projects)[0];
  progress("configure disposable project");
  const settingsResponse = await fetch(origin + "/api/project-runtime-settings", { method: "PATCH", signal: AbortSignal.timeout(30000), headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId: project.id, approvalMode: "off", executionMode: "project-isolated" }) });
  assert.equal(settingsResponse.status, 200, await settingsResponse.text());
  const catalog = await api(`/api/apps/catalog?projectId=${project.id}`), app = catalog.apps.find(value => value.packageId === "pinory-browser");
  assert.equal(app.label, "浏览器");
  control = await api("/api/apps/open", { projectId: project.id, key: app.key });
  progress("verify project-only caller cannot install shared programs");
  for (const name of ["fingerprint_install", "browser_install"]) {
    const response = await fetch(origin + `/api/apps/view/${control.instanceId}/_api/browser`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "tool", name, arguments: { confirm: true } })
    });
    const text = await response.text();
    assert.ok(response.status >= 400 || /"isError":true/.test(text), text);
    assert.match(text, /范围/);
  }
  progress("launch local browser fixture");
  await tool("account_save", { accountId: "default", mode: "chrome", confirm: true });
  await tool("browser_launch", { session: "ui-fixture", accountId: "default", headed: false, url: "about:blank", confirm: true });
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1365, height: 900 } });
  await fetch.addBrowserSession(page.context());
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(id => { if (window === window.top) localStorage.setItem("pinory.activeProjectId", id); }, project.id);
  progress("open main UI and Browser App");
  await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.locator(".apps-section").waitFor();
  if (!(await page.getByRole("button", { name: "打开 浏览器", exact: true }).isVisible())) await page.locator(".apps-all-button").click();
  await page.getByRole("button", { name: "打开 浏览器", exact: true }).click();
  const frame = await (await page.locator('iframe[title="浏览器"]').elementHandle()).contentFrame();
  progress("wait for live browser image");
  await frame.locator(".browser-screen-canvas img").waitFor({ timeout: 30000 });
  progress("take and release control");
  await frame.getByRole("button", { name: "接管", exact: true }).click();
  await frame.getByText("你正在操作 · Agent 已暂停").waitFor();
  await frame.getByRole("button", { name: "交还 Agent", exact: true }).click();
  await frame.getByText("正在观看 · Agent 可以继续").waitFor();
  progress("open account settings");
  await frame.getByTitle("浏览器与账号设置").click();
  await frame.locator(".browser-screen-settings").waitFor();
  progress("verify browser uses the common App permission category");
  if (!(await page.locator(".settings-nav").isVisible())) await page.getByRole("button", { name: "显示侧边栏", exact: true }).first().click();
  await page.locator(".settings-nav summary").click();
  await page.getByRole("button", { name: "权限" }).click();
  await page.locator('.privacy-category[data-permission="external-tools"]').waitFor();
  assert.equal(await page.locator('.privacy-category[data-permission="browser"]').count(), 0);
  assert.match(await page.locator('.privacy-category[data-permission="external-tools"]').innerText(), /调用应用与工具/);
  assert.equal(await page.getByLabel("访问范围").inputValue(), "project");
  assert.equal(await page.locator('.right-panel-tabs button').filter({ hasText: "浏览器" }).count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS: project-only Browser App launches installed Chrome, rejects installation, renders live image, takes/releases control; common App permissions, no fixed Core browser tab or JS errors");
} catch (error) {
  console.error(`FAIL during ${stage}:`, error);
  console.error(logs.slice(-16000));
  process.exitCode = 1;
} finally {
  if (control) {
    for (let attempt = 0; attempt < 10; attempt++) {
      try { await tool("browser_stop", { session: "ui-fixture", confirm: true }); break; }
      catch (error) {
        if (attempt === 9) { console.error("Browser cleanup:", error.message); process.exitCode = 1; }
        else await delay(300);
      }
    }
  }
  if (control) await api("/api/apps/close", {}, { "x-pinory-app-connection": control.token }).catch(() => {});
  await browser?.close().catch(error => console.error("UI cleanup:", error.message));
  if (child?.exitCode === null) {
    // On Windows terminate the disposable server's descendants as well as the
    // parent: TerminateProcess does not deliver Node's SIGTERM handler.
    if (process.platform === "win32") {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" });
      await once(killer, "exit");
    } else child.kill("SIGTERM");
    if (child.exitCode === null) await once(child, "exit");
  }
  try { rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }); }
  catch (error) { console.error(`Temporary fixture cleanup failed (${root}):`, error); process.exitCode = 1; }
}
