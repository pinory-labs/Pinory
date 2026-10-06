import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const origin = process.env.PINORY_VERIFY_URL ?? "http://127.0.0.1:30143";
const reportDir = resolve(process.env.PINORY_VERIFY_REPORT_DIR ?? "reports/pinory-kernel-plan-2026-10-03");
const chromePath = process.env.PINORY_CHROME_PATH ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
].find(existsSync);
const result = { health: false, piVersion: null, catalog: {}, viewports: [], commands: [],
  apiFailures: [], blockedRequests: [], pageErrors: [], requestFailures: [], verifiedAt: new Date().toISOString() };
const responseChecks = [];
const screenshots = join(reportDir, "screenshots");
mkdirSync(screenshots, { recursive: true });
const get = async path => {
  const response = await fetch(origin + path, { signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200, path);
  return response.json();
};
const health = await get("/api/health");
result.health = health.ok;
result.piVersion = health.piVersion;
assert.equal(health.ok, true);
assert.equal(health.piVersion, "1.0.0");
const bootstrap = await get("/api/bootstrap");
assert.ok(bootstrap.projects.length > 0);
for (const route of ["resources", "skills"]) {
  const value = await get(`/api/${route}?projectId=${encodeURIComponent(bootstrap.projects[0].id)}`);
  result.catalog[route] = { status: 200, count: value[route].length };
}
const browser = await chromium.launch({ headless: true, ...(chromePath ? { executablePath: chromePath } : {}) });
try {
  for (const [label, width, height] of [["desktop", 1440, 1000], ["narrow", 820, 1000], ["mobile", 390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(20000);
    const pending = new Set();
    const endpoint = request => new URL(request.url()).pathname.replace(/\/api\/agent\/[^/]+/, "/api/agent/:session");
    await page.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== new URL(origin).origin) {
        result.blockedRequests.push({ viewport: label, method: request.method(), path: url.pathname, reason: "external" });
        return route.abort();
      }
      if (!["GET", "HEAD"].includes(request.method())) {
        let body = {};
        try { body = request.postDataJSON() ?? {}; } catch {}
        const command = typeof body.type === "string" ? body.type : typeof body.action === "string" ? body.action : "unknown";
        result.commands.push({ viewport: label, path: endpoint(request), command });
        const readOnly = /^\/api\/agent\/[^/]+$/.test(url.pathname) && ["get_tools", "get_state", "get_commands"].includes(command)
          || url.pathname === "/api/plugin-api" && ["read-config", "read-state", "list-runs"].includes(command);
        if (!readOnly) {
          result.blockedRequests.push({ viewport: label, method: request.method(), path: endpoint(request), reason: command });
          return route.abort();
        }
      }
      await route.continue();
    });
    page.on("request", request => {
      if (new URL(request.url()).pathname.startsWith("/api/") && !request.url().includes("/events")) pending.add(request);
    });
    page.on("requestfinished", request => pending.delete(request));
    page.on("requestfailed", request => {
      pending.delete(request);
      if (!request.url().includes("/events")) result.requestFailures.push({ viewport: label, path: endpoint(request), error: request.failure()?.errorText });
    });
    page.on("response", response => {
      if (response.status() < 400) return;
      responseChecks.push((async () => {
        const url = new URL(response.url());
        const failure = { viewport: label, path: endpoint(response.request()), status: response.status(),
          projectIdPresent: Boolean(url.searchParams.get("projectId")) };
        try { failure.error = (await response.json()).error; } catch {}
        const project = bootstrap.projects.find(project => project.id === url.searchParams.get("projectId"));
        const filePath = url.searchParams.get("path");
        if (project && url.pathname === "/api/file-download" && filePath) {
          failure.relativePath = filePath;
          failure.sourceExists = existsSync(resolve(project.path, filePath));
        }
        result.apiFailures.push(failure);
      })());
    });
    page.on("pageerror", error => result.pageErrors.push({ viewport: label, error: error.message }));
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await page.locator(".workspace").waitFor({ state: "visible" });
    await page.waitForTimeout(1500);
    const deadline = Date.now() + 30000;
    while (pending.size) {
      assert.ok(Date.now() < deadline, `Pending requests: ${[...pending].map(endpoint).join(", ")}`);
      await page.waitForTimeout(100);
    }
    assert.equal(await page.title(), "Pinory｜元栖");
    const frame = await page.evaluate(() => ({ viewport: innerWidth, scroll: document.documentElement.scrollWidth,
      workspace: document.querySelector(".workspace").getBoundingClientRect().width,
      composer: Boolean(document.querySelector(".composer")) }));
    assert.ok(frame.workspace > 0);
    assert.ok(frame.scroll <= frame.viewport + 1, `Horizontal overflow at ${width}`);
    const screenshot = `pinory-live-workspace-${label}.png`;
    await page.screenshot({ path: join(screenshots, screenshot), fullPage: true });
    result.viewports.push({ label, width, height, ...frame, screenshot });
    await page.close();
  }
  assert.deepEqual(result.blockedRequests, []);
  await Promise.all(responseChecks);
  assert.deepEqual(result.pageErrors, []);
  assert.deepEqual(result.requestFailures, []);
  result.layoutAndScriptChecksPassed = true;
  result.allApiChecksPassed = result.apiFailures.length === 0;
  result.passed = result.allApiChecksPassed;
} finally {
  await browser.close();
  writeFileSync(join(reportDir, "live-verification.json"), JSON.stringify(result, null, 2) + "\n");
}
console.log(JSON.stringify(result));
if (!result.passed) process.exitCode = 1;
