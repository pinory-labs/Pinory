import { verificationReport } from "./context.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { chromium } from "playwright";

const sessionId = process.argv[2];
assert.ok(sessionId, "Pass an existing session ID for read-only layout verification.");
const reportPath = resolve(process.argv[3] ?? verificationReport('chat-layout-verification.json'));
const origin = process.env.PINORY_VERIFY_ORIGIN ?? "http://127.0.0.1:30142";
const backendUrl = new URL(origin);
backendUrl.port = "30143";
const allowedOrigins = new Set([new URL(origin).origin, backendUrl.origin]);
const report = { verifiedAt: new Date().toISOString(), origin, sessionId, viewports: [], viewportTransitions: [], pageErrors: [],
  apiFailures: [], blockedRequests: [], paidRequests: 0, layoutChecksPassed: false, passed: false };
mkdirSync(dirname(reportPath), { recursive: true });
const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
let sessionFile;
let originalHash;
let browser;

async function requestJson(path) {
  const response = await fetch(`${origin}${path}`);
  assert.equal(response.status, 200, path);
  return await response.json();
}

async function assertContained(page, selector, label) {
  const bounds = await page.locator(selector).evaluateAll(elements => elements.map(element => {
    const rect = element.getBoundingClientRect();
    return { class: element.className, x: rect.x, y: rect.y, width: rect.width, height: rect.height,
      right: rect.right, bottom: rect.bottom, viewportWidth: innerWidth, viewportHeight: innerHeight };
  }).filter(rect => rect.width > 0 && rect.height > 0));
  assert.ok(bounds.length, `${label}: ${selector} must be visible`);
  for (const rect of bounds) {
    assert.ok(rect.x >= -1 && rect.right <= rect.viewportWidth + 1,
      `${label}: ${selector} exceeds viewport: ${JSON.stringify(rect)}`);
    assert.ok(rect.y >= -1 && rect.bottom <= rect.viewportHeight + 1,
      `${label}: ${selector} exceeds height: ${JSON.stringify(rect)}`);
  }
  return bounds;
}

try {
  const session = await requestJson(`/api/sessions/${sessionId}`);
  sessionFile = session.filePath;
  originalHash = hash(sessionFile);
  const bootstrap = await requestJson("/api/bootstrap");
  let projectId;
  for (const project of bootstrap.projects) {
    const list = await requestJson(`/api/sessions?projectId=${encodeURIComponent(project.id)}`);
    if (list.sessions.some(item => item.id === sessionId)) projectId = project.id;
  }
  assert.ok(projectId, "Session must belong to a registered project.");
  const executablePath = process.env.PINORY_CHROME_PATH ?? [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
  ].find(existsSync);
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  for (const [width, height] of [[320, 568], [360, 800], [390, 844], [430, 932], [720, 900],
    [820, 1180], [844, 390], [980, 720], [1024, 768], [1440, 1000]]) {
    const label = `${width}x${height}`;
    const context = await browser.newContext({ viewport: { width, height }, isMobile: width <= 980, hasTouch: width <= 980 });
    await context.addInitScript(id => localStorage.setItem("pinory.activeProjectId", id), projectId);
    await context.route("**/*", async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (!allowedOrigins.has(new URL(request.url()).origin)) {
        report.blockedRequests.push({ label, path, reason: "external" });
        return route.abort();
      }
      if (!["GET", "HEAD"].includes(request.method())) {
        let body;
        try { body = request.postDataJSON(); } catch {}
        const readOnly = /^\/api\/agent\/[^/]+$/.test(path) && ["get_tools", "get_state", "get_commands"].includes(body?.type)
          || path === "/api/plugin-api" && ["read-config", "read-state", "list-runs"].includes(body?.action);
        if (!readOnly) {
          report.blockedRequests.push({ label, path, reason: body?.type ?? body?.action ?? request.method() });
          return route.abort();
        }
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.on("pageerror", error => report.pageErrors.push({ label, error: error.message }));
    page.on("response", response => {
      if (response.status() >= 400 && new URL(response.url()).pathname.startsWith("/api/")) {
        report.apiFailures.push({ label, path: new URL(response.url()).pathname, status: response.status() });
      }
    });
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(count => document.querySelectorAll(".message-list article.message").length === count,
      session.messagePage.messages.length);
    await page.waitForTimeout(150);
    const metrics = await assertContained(page, ".chat-panel,.chat-topbar,.message-list,.composer,.composer-submit-row", label);
    await assertContained(page, ".chat-topbar button,.topbar-token-summary,.composer-footer,.tool-strip-viewport", label);
    await page.locator(".topbar-token-summary").click();
    await assertContained(page, ".topbar-token-breakdown", label);
    assert.equal(await page.locator(".topbar-token-breakdown-list").first().locator("span").count(), 5);
    await page.locator(".topbar-token-summary").click();
    // Stress only the rendered DOM; no provider/config/session changes are submitted.
    await page.locator(".composer-model-chip span").evaluate(element => {
      element.textContent = "very-long-provider-model-name-".repeat(6);
    });
    await assertContained(page, ".composer-footer,.tool-strip-viewport", `${label}: long model`);
    await page.locator(".message-list-content").evaluate(element => {
      const article = document.createElement("article");
      article.className = "message assistant-message";
      const paragraph = document.createElement("p");
      paragraph.className = "message-text";
      paragraph.textContent = "long_unbroken_file_name_".repeat(30);
      const code = document.createElement("div");
      code.className = "message-code";
      const pre = document.createElement("pre");
      pre.className = "message-code-body";
      pre.textContent = "const veryLongLine = " + "x".repeat(500);
      code.append(pre);
      article.append(paragraph, code);
      element.append(article);
    });
    const contentWidth = await page.locator(".message-list").evaluate(element => ({ client: element.clientWidth, scroll: element.scrollWidth }));
    assert.ok(contentWidth.scroll <= contentWidth.client + 1, `${label}: long content must not widen conversation`);
    const codeScroll = await page.locator(".message-code-body").last().evaluate(element => {
      element.scrollLeft = element.scrollWidth;
      return { client: element.clientWidth, scroll: element.scrollWidth, left: element.scrollLeft };
    });
    assert.ok(codeScroll.left > 0, `${label}: long code must remain locally scrollable`);
    await assertContained(page, ".composer,.composer-footer,.tool-strip-viewport", `${label}: long content`);
    if (width <= 980) {
      await page.getByRole("button", { name: "显示侧边栏", exact: true }).click();
      await assertContained(page, ".sidebar", `${label}: left drawer`);
      await page.locator(".sidebar-close-button").click();
      await page.getByRole("button", { name: "显示右侧栏", exact: true }).click();
      await assertContained(page, ".right-panel", `${label}: right drawer`);
      await page.getByRole("button", { name: "关闭右侧栏", exact: true }).click();
    }
    if ([390, 844, 1440].includes(width)) {
      // Reload to capture real messages and model labels, without the DOM stress fixture.
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(count => document.querySelectorAll(".message-list article.message").length === count,
        session.messagePage.messages.length);
      await page.waitForTimeout(150);
      const screenshot = join(dirname(reportPath), "screenshots", `chat-layout-${label}.png`);
      mkdirSync(dirname(screenshot), { recursive: true });
      await page.screenshot({ path: screenshot });
    }
    if (width === 1440) {
      for (const [nextWidth, nextHeight] of [[390, 844], [844, 390], [1440, 1000]]) {
        await page.setViewportSize({ width: nextWidth, height: nextHeight });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await assertContained(page, ".chat-panel,.chat-topbar,.message-list,.composer,.composer-footer,.tool-strip-viewport",
          `resize ${nextWidth}x${nextHeight}`);
        report.viewportTransitions.push({ width: nextWidth, height: nextHeight, passed: true });
      }
    }
    report.viewports.push({ width, height, metrics, contentWidth, codeScroll, controlsContained: true,
      statisticsAccessible: true, drawersChecked: width <= 980 });
    await context.close();
  }
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.blockedRequests, []);
  report.layoutChecksPassed = true;
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (sessionFile && originalHash) {
    report.sessionHashBefore = originalHash;
    report.sessionHashAfter = hash(sessionFile);
    report.sessionFileUnchanged = report.sessionHashBefore === report.sessionHashAfter;
    if (!report.sessionFileUnchanged) { report.layoutChecksPassed = false; process.exitCode = 1; }
  }
  report.passed = report.layoutChecksPassed && report.sessionFileUnchanged;
  report.allApiChecksPassed = report.apiFailures.length === 0;
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report));
