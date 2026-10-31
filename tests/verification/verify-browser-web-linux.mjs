// Full shipped web UI -> noVNC -> App WebSocket -> project Worker -> real Linux Xvnc.
// Run only against a disposable acceptance server; no business Profile or site is used.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { grantProjectManagementScope } from "./context.mjs";
const base = process.env.PINORY_BROWSER_WEB_URL;
if (!base || process.env.PINORY_BROWSER_WEB_FIXTURE !== "1") throw new Error("Set PINORY_BROWSER_WEB_URL and PINORY_BROWSER_WEB_FIXTURE=1 for a disposable server");
const output = process.env.PINORY_BROWSER_QA_DIR;
if (!output) throw new Error("Set an explicit screenshot output directory");
mkdirSync(output, { recursive: true });
async function api(path, body, method = "POST") {
  const response = await fetch(new URL(path, base), { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const result = await response.json();
  if (!response.ok) throw new Error(`${path}: ${response.status} ${JSON.stringify(result)}`);
  return result;
}
const permissionProjectId = await grantProjectManagementScope(base);
const { project } = await api("/api/projects", { path: "/data/browser-web-fixture", name: "Linux browser acceptance", permissionProjectId });
await api("/api/project-runtime-settings", { projectId: project.id, approvalMode: "off", executionMode: "host-unrestricted" }, "PATCH");
const catalog = await api(`/api/apps/catalog?projectId=${project.id}`, undefined, "GET");
const browserApp = catalog.apps.find(app => app.packageId === "pinory-browser");
const control = await api("/api/apps/open", { projectId: project.id, key: browserApp.key });
async function tool(name, args = {}, errorAllowed = false) {
  const result = await api(`/api/apps/view/${control.instanceId}/_api/browser`, { action: "tool", name, arguments: args });
  if (!errorAllowed) assert.equal(Boolean(result.isError), false, JSON.stringify(result));
  return result;
}
let browser;
const errors = [], sockets = [], inputs = [], pages = [];
try {
  await tool("browser_stop", { session: "web-acceptance", confirm: true }, true);
  const environment = (await tool("browser_environment")).structuredContent;
  assert.equal(environment.platform, "linux");
  assert.equal(environment.fingerprintChromium.version, "150.0.7871.186");
  await tool("account_save", { accountId: "default", mode: "fingerprint", fingerprintSeed: 2048069166, viewport: { width: 800, height: 600 }, allowedDomains: ["127.0.0.1"], confirm: true });
  await tool("browser_launch", { session: "web-acceptance", accountId: "default", headed: true, url: "http://127.0.0.1:30144/", confirm: true });
  await tool("workflow_save", { confirm: true, overwrite: true, workflow: { version: 1, name: "focus-web-input", steps: [{ id: "focus", type: "click", selector: "#typing" }] } });
  await tool("workflow_replay", { session: "web-acceptance", name: "focus-web-input", confirmSensitive: true });
  browser = await chromium.launch({ executablePath: process.env.PINORY_BROWSER_QA_EXECUTABLE, headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(id => localStorage.setItem("pinory.activeProjectId", id), project.id);
  async function openPanel() {
    const page = await context.newPage();
    pages.push(page);
    page.on("response", async response => {
      if (new URL(response.url()).pathname.endsWith("/_api/browser")) {
        const request = response.request(); const action = request.postDataJSON()?.action;
        if (["observe", "take_control", "renew_control", "release_control"].includes(action)) console.log(JSON.stringify({ action, lease: (await response.json()).lease }));
      }
    });
    page.on("pageerror", e => errors.push(e.message));
    page.on("websocket", ws => { if (ws.url().includes("/_api/browser/display")) { const entry = { received: 0, sent: 0 }; sockets.push(entry); ws.on("framereceived", frame => entry.received += frame.payload.length); ws.on("framesent", frame => entry.sent += frame.payload.length); ws.on("close", () => console.log(JSON.stringify({ socketClosed: entry }))); } });
    await page.goto(base, { waitUntil: "domcontentloaded", timeout: 60000 });
    if (!(await page.getByRole("button", { name: "打开 浏览器", exact: true }).isVisible())) await page.locator(".apps-all-button").click();
    await page.getByRole("button", { name: "打开 浏览器", exact: true }).click();
    const element = await page.locator('iframe[title="浏览器"]').elementHandle();
    page.browserFrame = await element.contentFrame();
    await page.browserFrame.locator(".browser-screen-status").filter({ hasText: /正在观看|另一个窗口正在操作/ }).waitFor({ timeout: 30000 });
    await page.browserFrame.waitForFunction(() => {
      const canvas = document.querySelector(".browser-screen-canvas canvas");
      if (!canvas || canvas.width < 100) return false;
      return canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data.some((b, i) => i % 4 !== 3 && b > 32);
    }, null, { timeout: 30000 });
    await page.browserFrame.waitForFunction(() => {
      const host = document.querySelector('.browser-screen-canvas').getBoundingClientRect();
      const canvas = document.querySelector('.browser-screen-canvas canvas').getBoundingClientRect();
      const panel = document.querySelector('.browser-screen-panel').getBoundingClientRect();
      const toolbar = document.querySelector('.browser-screen-toolbar').getBoundingClientRect();
      return canvas.width > 100 && canvas.width <= host.width + 1 && canvas.left >= host.left - 1
        && canvas.right <= host.right + 1 && toolbar.right <= panel.right + 1;
    }, null, { timeout: 10000 });
    console.log(JSON.stringify({viewportFits:await page.browserFrame.locator('.browser-screen-canvas canvas').evaluate(el=>({desktop:[el.width,el.height],visible:[el.getBoundingClientRect().width,el.getBoundingClientRect().height]}))}));
    return page;
  }
  const first = await openPanel();
  await first.screenshot({ path: join(output, "linux-web-watching.png") });
  await first.browserFrame.getByRole("button", { name: "接管", exact: true }).click();
  await first.browserFrame.getByText("你正在操作 · Agent 已暂停").waitFor();
  const blocked = await tool("browser_state", { session: "web-acceptance" }, true); assert.equal(blocked.isError, true);
  await first.browserFrame.locator(".browser-screen-canvas canvas").focus();
  await first.keyboard.type("alpha", { delay: 30 }); inputs.push("alpha");
  await first.waitForTimeout(600);
  // Ticket lifetime is 30s; the live stream must continue while refresh renews the viewer.
  await first.waitForTimeout(31000);
  const second = await openPanel();
  await second.browserFrame.getByRole("button", { name: "接管", exact: true }).click();
  await second.browserFrame.getByText("你正在操作 · Agent 已暂停").waitFor();
  await first.bringToFront();
  await first.browserFrame.locator(".browser-screen-status").filter({ hasText: "另一个窗口正在操作" }).waitFor({ timeout: 12000 });
  await first.browserFrame.waitForFunction(() => document.querySelector(".browser-screen-canvas canvas")?.width > 100, null, { timeout: 12000 });
  await second.browserFrame.locator(".browser-screen-canvas canvas").focus();
  await second.keyboard.type("beta", { delay: 30 }); inputs.push("beta");
  await second.waitForTimeout(500);
  await second.screenshot({ path: join(output, "linux-web-second-controller.png") });
  await second.browserFrame.getByRole("button", { name: "交还 Agent", exact: true }).click();
  await second.browserFrame.getByText("正在观看 · Agent 可以继续").waitFor();
  await tool("workflow_save", { confirm: true, overwrite: true, workflow: { version: 1, name: "verify-web-input", steps: [{ id: "both-controller-inputs", type: "assertValue", selector: "#typing", expected: "alphabeta" }] } });
  assert.equal((await tool("workflow_replay", { session: "web-acceptance", name: "verify-web-input", confirmSensitive: true })).structuredContent.status, "completed");
  assert.ok(sockets.length >= 3, "Evicted controller reconnects as watcher");
  assert.ok(sockets.every(s => s.received > 100), JSON.stringify(sockets));
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ shippedWebUI: true, noVNC: true, realXvnc: true, fingerprintVersion: environment.fingerprintChromium.version, inputs, sockets, errors }));
  console.log("PASS: Linux shipped webpage displays real pixels, controller input, >30s connection, second-window eviction and watch reconnect, handback restores Agent");
} catch (e) {
  for (let i = 0; i < pages.length; i++) await pages[i].screenshot({ path: join(output, `failure-${i}.png`) }).catch(() => {});
  console.error(JSON.stringify({ errors, sockets, statuses: await Promise.all(pages.map(p => p.browserFrame.locator(".browser-screen-status").textContent().catch(() => "unavailable"))) }));
  throw e;
} finally {
  for (const page of pages) if (!page.isClosed()) await page.browserFrame.getByRole("button", { name: "交还 Agent", exact: true }).click({ timeout: 2000 }).catch(() => {});
  await new Promise(r => setTimeout(r, 500));
  await browser?.close();
  await tool("browser_stop", { session: "web-acceptance", confirm: true }).catch(e => console.error("Fixture cleanup:", e.message));
  await fetch(new URL("/api/apps/close", base), { method: "POST", headers: { "x-pinory-app-connection": control.token, "content-type": "application/json" }, body: "{}" });
}
