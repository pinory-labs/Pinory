import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium } from "playwright";

const sessionId = process.argv[2];
assert.ok(sessionId, "Pass the existing session ID to inspect.");
const reportPath = resolve(process.argv[3] ?? "reports/live-chat-routing.json");
const machineName = hostname().toLowerCase();
const origin = `http://${machineName}:30142`;
const report = { verifiedAt: new Date().toISOString(), sessionId, origin, hosts: [], endpoints: [], viewports: [],
  pageErrors: [], apiFailures: [], blockedRequests: [], paidRequests: 0,
  chatAndHostChecksPassed: false, allApiChecksPassed: false, passed: false };
mkdirSync(dirname(reportPath), { recursive: true });

// Fetch ignores a custom Host header; node:http exercises Vite's real host check.
async function requestHost(host, path) {
  return new Promise((done, reject) => {
    const request = get({ hostname: "127.0.0.1", port: 30142, path, headers: { host } }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => done({ status: response.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    request.setTimeout(15000, () => request.destroy(new Error("Host check timed out")));
    request.on("error", reject);
  });
}

let browser;
let sessionFile;
let originalHash;
const hashFile = path => createHash("sha256").update(readFileSync(path)).digest("hex");
try {
  for (const host of [machineName, "localhost", "pinory.invalid"]) {
    const response = await requestHost(host, "/");
    report.hosts.push({ host, status: response.status });
    assert.equal(response.status, host === "pinory.invalid" ? 403 : 200);
  }
  let expectedRoles;
  let expectedIds;
  for (const port of [30142, 30143]) {
    const response = await fetch(`http://127.0.0.1:${port}/api/sessions/${encodeURIComponent(sessionId)}`);
    assert.equal(response.status, 200);
    const session = await response.json();
    sessionFile = session.filePath;
    const messages = session.messagePage.messages;
    assert.equal(messages.filter(message => message.role === "system" && !message.id.startsWith("compaction-")).length, 0);
    const roles = messages.map(message => message.role);
    const ids = messages.map(message => message.id);
    report.endpoints.push({ port, total: session.messagePage.total, roles });
    if (expectedRoles) assert.deepEqual(roles, expectedRoles);
    if (expectedIds) assert.deepEqual(ids, expectedIds);
    expectedRoles = roles;
    expectedIds = ids;
  }
  originalHash = hashFile(sessionFile);
  const rawEntries = readFileSync(sessionFile, "utf8").trim().split(/\r?\n/).map(line => JSON.parse(line));
  report.internalMessagesPreserved = rawEntries.some(entry => entry.message?.role === "system");
  assert.equal(report.internalMessagesPreserved, true);
  const bootstrap = await (await fetch("http://127.0.0.1:30142/api/bootstrap")).json();
  let projectId;
  for (const project of bootstrap.projects) {
    const sessions = await (await fetch(`http://127.0.0.1:30142/api/sessions?projectId=${encodeURIComponent(project.id)}`)).json();
    if (sessions.sessions.some(session => session.id === sessionId)) projectId = project.id;
  }
  assert.ok(projectId, "Existing session must belong to a project.");
  const chromePath = process.env.PINORY_CHROME_PATH ?? [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
  ].find(existsSync);
  browser = await chromium.launch({ headless: true, ...(chromePath ? { executablePath: chromePath } : {}),
    args: [`--host-resolver-rules=MAP ${machineName} 127.0.0.1`, "--no-proxy-server"] });
  for (const [label, width, height] of [["desktop", 1440, 1000], ["mobile", 390, 844]]) {
    const context = await browser.newContext({ viewport: { width, height } });
    await context.addInitScript(id => localStorage.setItem("pinory.activeProjectId", id), projectId);
    await context.route("**/*", async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (!request.url().startsWith(origin + "/")) {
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
      await route.continue();
    });
    const page = await context.newPage();
    page.on("pageerror", error => report.pageErrors.push({ label, error: error.message }));
    page.on("response", response => {
      if (response.status() >= 400) report.apiFailures.push({ label, path: new URL(response.url()).pathname, status: response.status() });
    });
    const isTargetSessionResponse = response => new URL(response.url()).pathname === `/api/sessions/${sessionId}` && response.status() === 200;
    const initialSessionResponse = page.waitForResponse(isTargetSessionResponse);
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await initialSessionResponse;
    const chat = page.locator(".message-list");
    await page.waitForFunction(count => document.querySelectorAll(".message-list article.message").length === count, expectedRoles.length);
    const readRoles = () => chat.locator("article.message").evaluateAll(elements => elements.map(element => {
      if (element.classList.contains("user-message")) return "user";
      if (element.classList.contains("assistant-message")) return "assistant";
      if (element.classList.contains("system-message")) return "system";
      return "tool";
    }));
    assert.deepEqual(await readRoles(), expectedRoles);
    assert.deepEqual(await chat.locator("article.message").evaluateAll(elements => elements.map(element => element.dataset.messageId)), expectedIds);
    assert.equal(await chat.locator(".system-message:not(.compact-marker-message)").count(), 0);
    const reloadedSessionResponse = page.waitForResponse(isTargetSessionResponse);
    await page.reload({ waitUntil: "domcontentloaded" });
    await reloadedSessionResponse;
    await page.waitForFunction(count => document.querySelectorAll(".message-list article.message").length === count, expectedRoles.length);
    assert.deepEqual(await readRoles(), expectedRoles);
    assert.deepEqual(await chat.locator("article.message").evaluateAll(elements => elements.map(element => element.dataset.messageId)), expectedIds);
    await page.waitForTimeout(500);
    const screenshot = join(dirname(reportPath), "screenshots", `live-chat-routing-${label}.png`);
    mkdirSync(dirname(screenshot), { recursive: true });
    await page.screenshot({ path: screenshot });
    report.viewports.push({ label, width, height, roles: await readRoles(), ids: expectedIds, internalRows: 0, reloadPassed: true, screenshot });
    await context.close();
  }
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.blockedRequests, []);
  report.chatAndHostChecksPassed = true;
  report.allApiChecksPassed = report.apiFailures.length === 0;
  assert.deepEqual(report.apiFailures, []);
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (sessionFile && originalHash) {
    report.sessionHashBefore = originalHash;
    report.sessionHashAfter = hashFile(sessionFile);
    report.sessionFileUnchanged = report.sessionHashBefore === report.sessionHashAfter;
    if (!report.sessionFileUnchanged) { report.chatAndHostChecksPassed = false; process.exitCode = 1; }
  }
  report.passed = report.chatAndHostChecksPassed && report.allApiChecksPassed;
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report));
