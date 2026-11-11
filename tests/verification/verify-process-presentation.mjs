// Native Pi tool loop -> production server -> React, including a mid-turn reload.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve, relative, isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { ownerClient, provisionProjects } from "./control-plane.mjs";
import { verificationTemp, verificationBrowserExecutable } from "./context.mjs";
import { verificationRelease } from "./release.mjs";

const base = verificationTemp(), root = mkdtempSync(join(base, "pinory-process-view-"));
const home = join(root, "home"), project = join(home, "project");
const output = resolve(process.argv[2] ?? "docs/research/verification/assets/runtime-audit-2026-11-10/current-process.json");
const cooperation = process.argv.includes("--cooperation");
const observations = [], gates = [], errors = [];
let child, browser, page, logs = "", calls = 0;
const upstream = createServer(async (request, response) => {
  for await (const _ of request) {}
  const number = ++calls;
  response.writeHead(200, { "content-type": "text/event-stream" });
  const chunk = (delta, finish_reason = null) => response.write(`data: ${JSON.stringify({ id: `process-${number}`, object: "chat.completion.chunk", model: "fixture", created: 1,
    choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
  if (cooperation) {
    if (number === 1) {
      chunk({ role: "assistant", content: "COOP-SOURCE" });
      chunk({ tool_calls: [{ index: 0, id: "coop-check", type: "function", function: { name: "collaborate", arguments: JSON.stringify({ action: "dispatch", assignments: [{ key: "verify", instruction: "核对并回复结果" }] }) } }] });
      chunk({}, "tool_calls");
    } else if (number === 2) {
      chunk({ role: "assistant", content: "COOP-WORK" });
      await new Promise(done => gates.push(done));
      chunk({ content: "-DONE" }); chunk({}, "stop");
    } else { chunk({ role: "assistant", content: "COOP-FINAL" }); chunk({}, "stop"); }
  } else if (number === 1) {
    chunk({ role: "assistant", content: "PROCESS-BEFORE" });
    await new Promise(done => gates.push(done));
    chunk({ tool_calls: [{ index: 0, id: "read-check", type: "function", function: { name: "read", arguments: JSON.stringify({ path: "check.txt" }) } }] });
    chunk({}, "tool_calls");
  } else if (number === 2) {
    chunk({ role: "assistant", reasoning_content: "PROCESS-CHECKING" });
    await new Promise(done => gates.push(done));
    chunk({ content: "PROCESS-DONE" }); chunk({}, "stop");
  } else chunk({ content: "UNEXPECTED EXTRA REQUEST" }, "stop");
  response.end("data: [DONE]\n\n");
});
try {
  mkdirSync(join(home, ".pi"), { recursive: true }); mkdirSync(join(project, ".pi"), { recursive: true });
  writeFileSync(join(project, "check.txt"), "fixture-file");
  const release = await verificationRelease(join(root, "release"));
  await provisionProjects(home, [{ id: "process-project", name: "Process fixture", path: project, summary: "", executionMode: "host-unrestricted" }], release);
  upstream.listen(0, "127.0.0.1"); await once(upstream, "listening");
  writeFileSync(join(home, ".pi/models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions", baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, apiKey: "fixture",
    models: [{ id: "fixture", reasoning: true, input: ["text"], contextWindow: 64000, maxTokens: 4000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
  const settings = { defaultProvider: "fixture", defaultModel: "fixture", plugins: { entries: Object.fromEntries(["pinory-memory", "pi-channels", "pi-knowledge", "pi-vault"].map(id => [id, { enabled: false }])) } };
  writeFileSync(join(home, ".pi/settings.json"), JSON.stringify(settings));
  const socket = createServer(); socket.listen(0, "127.0.0.1"); await once(socket, "listening"); const port = socket.address().port; await new Promise(done => socket.close(done));
  const origin = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [join(release, "build/server/server.js")], { cwd: release, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: {
    ...process.env, PINORY_HOME: home, PINORY_RUNTIME_HOME: join(root, "runtime"), PINORY_CACHE_DIR: join(root, "cache"), PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1"
  } });
  child.stdout.on("data", data => logs += data); child.stderr.on("data", data => logs += data);
  const deadline = Date.now() + 30000;
  for (;;) { try { if ((await (await fetch(origin + "/api/auth/status")).json()).required) break; } catch {} assert.ok(Date.now() < deadline && child.exitCode === null, logs); await delay(50); }
  const request = await ownerClient(origin);
  for (const [path, body] of [
    ["/api/models-config/provider", { projectId: "process-project", scope: "project", name: "fixture", displayName: "Fixture", api: "openai-completions", baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, apiKey: "fixture", models: [{ id: "fixture", api: "openai-completions", reasoning: true, input: ["text"], contextWindow: 64000, maxTokens: 4000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] }],
    ["/api/models-config/capabilities", { projectId: "process-project", scope: "project", defaultChatModel: { provider: "fixture", modelId: "fixture" }, capabilityModels: {} }]
  ]) { const response = await request(origin + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); assert.equal(response.status, 200, await response.text()); }
  browser = await chromium.launch({ headless: true, executablePath: verificationBrowserExecutable() });
  page = await browser.newPage({ viewport: { width: 1200, height: 900 } }); await request.addBrowserSession(page.context());
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("pinory.activeProjectId", "process-project"));
  await page.goto(origin); await page.locator(".new-button").click();
  await page.locator("textarea").fill("Read check.txt, then confirm completion."); await page.locator("textarea").press("Enter");
  if (cooperation) {
    const summary = page.getByLabel("正在分工处理", { exact: true });
    await summary.waitFor();
    assert.equal(await summary.locator("xpath=ancestor::div[contains(@class,'composer-shell')]").count(), 1, "progress belongs beside the composer");
    assert.equal(await page.locator(".collaboration-select").count(), 0);
    await summary.getByRole("button").click();
    const dialog = page.getByRole("dialog", { name: "工作会话详情", exact: true });
    await dialog.getByRole("button", { name: "查看工作过程", exact: true }).click();
    const transcript = dialog.getByLabel("工作过程", { exact: true });
    await transcript.getByText("核对并回复结果", { exact: false }).waitFor();
    const before = calls;
    await transcript.getByRole("button", { name: "刷新工作过程", exact: true }).click();
    await delay(100); assert.equal(calls, before, "reading work sessions does not make model requests");
    await page.screenshot({ path: join(resolve(output, ".."), "cooperation-active.png") });
    gates.shift()();
    await page.waitForFunction(() => document.querySelector(".message-list")?.textContent.includes("COOP-FINAL"));
    await summary.waitFor({ state: "detached" });
    await dialog.getByRole("button", { name: "查看结果", exact: true }).count().catch(()=>0);
    await transcript.getByRole("button", { name: "刷新工作过程", exact: true }).click();
    await transcript.getByText("COOP-WORK-DONE", { exact: true }).waitFor();
    assert.equal(calls, 3, "one parent request, one child request, one parent continuation");
    observations.push({ cooperation: "direct self dispatch, active status, real transcript, no manual selector, automatic status removal", requests: calls });
  } else {
  await page.locator(".streaming-message").filter({ hasText: "PROCESS-BEFORE" }).waitFor();
  gates.shift()();
  await page.locator(".streaming-message").filter({ hasText: "PROCESS-CHECKING" }).waitFor();
  const capture = async name => {
    const messages = page.locator("article.assistant-message").filter({ hasText: "PROCESS-BEFORE" });
    assert.equal(await messages.count(), 1, name);
    assert.equal(await page.locator("article.assistant-message").filter({ hasText: "PROCESS-CHECKING" }).count(), 1, `${name}: partial shown once`);
    const position = await messages.evaluate(element => {
      const text = element.querySelector(".message-text"), group = element.querySelector(".assistant-process");
      return { id: element.dataset.messageId, textBottom: text?.getBoundingClientRect().bottom, groupTop: group?.getBoundingClientRect().top,
        toolCount: element.querySelectorAll(".tool-activity-item").length };
    });
    observations.push({ name, ...position });
    assert.equal(position.toolCount, 1, `${name}: exactly one read tool`);
    assert.ok(Number.isFinite(position.groupTop) && Number.isFinite(position.textBottom), "measure actual process and body elements");
    assert.ok(position.groupTop - position.textBottom < 32, JSON.stringify(position));
    await page.screenshot({ path: join(resolve(output, ".."), `process-${name}.png`) });
  };
  await capture("live");
  await page.reload(); await page.locator(".streaming-message").filter({ hasText: "PROCESS-CHECKING" }).waitFor();
  await capture("reloaded");
  gates.shift()();
  await page.waitForFunction(() => !document.querySelector(".streaming-message") && document.querySelector(".message-list")?.textContent.includes("PROCESS-DONE"));
  assert.equal(await page.locator("article.assistant-message").count(), 1, "the completed tool loop keeps one bubble");
  assert.equal(calls, 2, "read executes once; reload does not invoke a model"); assert.deepEqual(errors, []);
  }
  assert.deepEqual(errors, []);
  writeFileSync(output, JSON.stringify({ passed: true, observations, modelCalls: calls, paidRequests: 0, errors }, null, 2));
  console.log("PASS", JSON.stringify(observations));
} catch (error) { console.error(logs.slice(-4000)); console.error(JSON.stringify({calls, errors, body: await page?.locator("body").innerText().catch(()=>"")})); throw error; }
finally {
  for (const done of gates) done(); await browser?.close();
  if (child?.exitCode === null) { const exited = once(child, "exit"); child.kill(); await exited; }
  upstream.closeAllConnections(); if (upstream.listening) await new Promise(done => upstream.close(done));
  const target = relative(base, root); if (!target || isAbsolute(target) || target.startsWith("..") || !target.startsWith("pinory-process-view-")) throw Error("Unexpected cleanup target");
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
