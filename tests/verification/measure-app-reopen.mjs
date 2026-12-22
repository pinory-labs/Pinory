// Compare a retained Files window with an explicit close and reopen. Use the
// built desktop UI, real App routes and an empty disposable project.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { isolatedEnvironment, verificationBrowserLaunchOptions, verificationReport } from "./context.mjs";
import { ownerClient, provisionProjects, saveVerificationLanguage } from "./control-plane.mjs";

const root = verificationReport("app-reopen"), project = join(root, "project");
const env = isolatedEnvironment(root), projectId = "reopen-test";
mkdirSync(project);
writeFileSync(join(project, "visible-marker.txt"), "test");
await provisionProjects(env.PINORY_HOME, [{ id: projectId, path: project, name: "Reopen", summary: "", executionMode: "host-unrestricted" }]);
const listener = createServer();
listener.listen(0, "127.0.0.1"); await once(listener, "listening");
const port = listener.address().port, origin = `http://127.0.0.1:${port}`;
await new Promise(done => listener.close(done));
const child = spawn(process.execPath, ["app/server/server.ts"], {
  windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  env: { ...env, PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" },
});
let browser, log = "";
for (const stream of [child.stdout, child.stderr]) stream.on("data", c => { log = (log + c).slice(-2000); });
try {
  const deadline = Date.now() + 25_000;
  while (!await fetch(origin + "/api/auth/status").then(r => r.ok).catch(() => false)) {
    assert.ok(Date.now() < deadline && child.exitCode === null, log); await delay(70);
  }
  const api = await ownerClient(origin);
  await saveVerificationLanguage(origin, api, "en");
  const policy = await api(origin + "/api/project-runtime-settings", { method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId, approvalMode: "trusted" }) });
  assert.ok(policy.ok);
  const viewport = { width: 1440, height: 960 };
  browser = await chromium.launch(verificationBrowserLaunchOptions(viewport));
  const context = await browser.newContext({ viewport, locale: "en-US" });
  await api.addBrowserSession(context);
  await context.addInitScript(id => {
    if (window === window.top) {
      localStorage.setItem("pinory.activeProjectId", id);
    }
  }, projectId);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const requests = [], runtimeIds = [];
  let token;
  page.on("request", r => {
    const u = new URL(r.url());
    if (!u.pathname.startsWith("/api/apps/")) return;
    const row = { route: u.searchParams.get("operation") ?? (u.pathname.startsWith("/api/apps/assets/") ? "asset" : u.pathname.split("/").pop()), at: performance.now() };
    requests.push(row);
    r.response().then(async response => {
      if (!response) return;
      row.headersMs = Math.round(performance.now() - row.at);
      if (u.pathname === "/api/apps/open" && r.postDataJSON()?.key === "pinory-files:files") token = (await response.json()).token;
    }).catch(() => {});
  });
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  const sidebar = page.locator(".sidebar"), all = sidebar.locator(".apps-all-button");
  async function launcher(name) {
    if (!await sidebar.isVisible()) {
      const show = page.getByRole("button", { name: "Show sidebar", exact: true }).first();
      if (await show.isVisible()) await show.click();
    }
    const toggle = sidebar.locator(".apps-section-toggle");
    await toggle.waitFor();
    if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
    if (await all.getAttribute("aria-pressed") === "false") await all.click();
    const item = sidebar.getByRole("button", { name: `Open ${name}`, exact: true });
    await item.waitFor();
    return item;
  }
  const marker = page.frameLocator('iframe[title="Files"]').getByText("visible-marker.txt", { exact: true }).first();
  async function sample(name) {
    const item = await launcher("Files"), offset = requests.length, start = performance.now();
    await item.evaluate(e => e.click());
    await marker.waitFor({ state: "visible" });
    const elapsedMs = Math.round(performance.now() - start);
    const frameId = await marker.evaluate(() => window.__reopenMarker ??= crypto.randomUUID());
    const rows = requests.slice(offset);
    console.log(JSON.stringify({ name, elapsedMs, requests: rows.map(({ route, headersMs }) => ({ route, headersMs })) }));
    assert.equal(rows.filter(r => r.route === "open").length, name === "switch" ? 0 : 1);
    assert.ok(token);
    const response = await api(origin + "/api/apps/diagnostics", { method: "POST", headers: { "content-type": "application/json", "x-pinory-app-connection": token }, body: "{}" });
    assert.ok(response.ok);
    const ids = (await response.json()).runtimes.map(r => r.id);
    assert.ok(ids.length > 0);
    runtimeIds.push(ids);
    return frameId;
  }
  let frameId = await sample("first");
  const auxiliary = await launcher("Starbreaker");
  await auxiliary.evaluate(e => e.click());
  await page.locator('iframe[title="Starbreaker"]').waitFor();
  await marker.waitFor({ state: "hidden" });
  assert.equal(await sample("switch"), frameId);
  for (let i = 1; i <= 3; i++) {
    await page.getByRole("button", { name: "Close Files", exact: true }).evaluate(e => e.click());
    await page.locator('iframe[title="Files"]').waitFor({ state: "detached" });
    const next = await sample(`reopen-${i}`);
    assert.notEqual(next, frameId); frameId = next;
  }
  assert.ok(runtimeIds[0].some(id => runtimeIds.every(ids => ids.includes(id))), "one Files worker survives all closes");
  console.log("PASS: same backend across all samples; switch kept the document, all three reopens created a new one.");
} finally {
  try { await browser?.close(); } finally {
    if (child.exitCode === null && child.signalCode === null) { const exit = once(child, "exit"); child.kill(); await exit; }
  }
}
