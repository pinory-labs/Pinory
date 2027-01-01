// Native Pi tool loop -> production server -> React, including a mid-turn reload.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { ownerClient, provisionProjects, saveVerificationLanguage } from "./control-plane.mjs";
import { verificationTemp, verificationBrowserExecutable } from "./context.mjs";
import { verificationRelease } from "./release.mjs";

const base = verificationTemp(), root = mkdtempSync(join(base, "pinory-process-view-"));
const home = join(root, "home"), project = join(home, "project");
const output = resolve(process.argv[2] ?? "reports/verification/process-presentation.json");
const cooperation = process.argv.includes("--cooperation");
const cancelCooperation = process.argv.includes("--cancel-cooperation");
const workTools = process.argv.includes("--work-tools");
const manualProcess = process.argv.includes("--manual-process");
const compactionHistory = process.argv.includes("--compaction-history");
const modelFailureHistory = process.argv.includes("--model-failure-history");
const modelRetry = process.argv.includes("--model-retry");
const observations = [], gates = [], errors = [];
let child, browser, page, logs = "", calls = 0, parentCalls = 0, workerCalls = 0;
const upstream = createServer(async (request, response) => {
  const buffers = []; for await (const part of request) buffers.push(part);
  const body = JSON.parse(Buffer.concat(buffers).toString());
  const number = ++calls;
  if (modelRetry && (number === 1 || number === 3)) {
    const code = number === 1 ? "service_unavailable" : "insufficient_user_quota";
    response.writeHead(number === 1 ? 503 : 403, { "content-type": "application/json" });
    return response.end(JSON.stringify({ error: { code, message: `${code} (request id: live-${number})` } }));
  }
  response.writeHead(200, { "content-type": "text/event-stream" });
  const chunk = (delta, finish_reason = null) => response.write(`data: ${JSON.stringify({ id: `process-${number}`, object: "chat.completion.chunk", model: "fixture", created: 1,
    choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
  if (modelRetry) {
    await new Promise(done => gates.push(done));
    chunk({ role: "assistant", content: "RETRY-FINAL" }); chunk({}, "stop");
  } else if (cooperation) {
    const user = body.messages.filter(message => message.role === "user").at(-1);
    const isWork = JSON.stringify(user?.content).includes("[项目内合作]");
    const phase = isWork ? ++workerCalls : ++parentCalls;
    if (!isWork && phase === 1) {
      chunk({ role: "assistant", content: "COOP-SOURCE" });
      chunk({ tool_calls: [{ index: 0, id: "coop-check", type: "function", function: { name: "collaborate", arguments: JSON.stringify({ action: "dispatch", assignments: [{ key: "verify", instruction: "核对并回复结果" }] }) } }] });
      chunk({}, "tool_calls");
    } else if (isWork && phase === 1) {
      chunk({ role: "assistant", content: "COOP-WORK" });
      await new Promise(done => gates.push(done));
      if (workTools) {
        chunk({ tool_calls: [{ index: 0, id: "work-read", type: "function", function: { name: "read", arguments: JSON.stringify({ path: "check.txt" }) } }] });
        chunk({}, "tool_calls");
      } else { chunk({ content: "-DONE" }); chunk({}, "stop"); }
    } else if (isWork) {
      chunk({ role: "assistant", content: "COOP-WORK-DONE" }); chunk({}, "stop");
    } else if (phase === 2) {
      chunk({ role: "assistant", content: "COOP-INDEPENDENT" });
      chunk({ tool_calls: [{ index: 0, id: "parent-read", type: "function", function: { name: "read", arguments: JSON.stringify({ path: "check.txt" }) } }] });
      chunk({}, "tool_calls");
    } else if (phase === 3) {
      assert.match(JSON.stringify(body.messages), /fixture-file/, "parent finishes an independent tool before child release");
      chunk({ role: "assistant", content: "COOP-WAITING" }); chunk({}, "stop");
    } else {
      assert.equal(phase, 4, "completion is delivered once");
      assert.match(JSON.stringify(body.messages), /COOP-WORK-DONE/, "native continuation receives the bounded work result");
      chunk({ role: "assistant", content: "COOP-FINAL" }); chunk({}, "stop");
    }
  } else if (number === 1) {
    chunk({ role: "assistant", content: "PROCESS-BEFORE" });
    chunk({ reasoning_content: "PROCESS-PLAN" });
    await new Promise(done => gates.push(done));
    chunk({ reasoning_content: "NING" });
    await new Promise(done => gates.push(done));
    chunk({ tool_calls: [{ index: 0, id: "read-check", type: "function", function: { name: "read", arguments: JSON.stringify({ path: "check.txt" }) } }] });
    chunk({}, "tool_calls");
  } else if (number === 2) {
    await new Promise(done => gates.push(done));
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
  await saveVerificationLanguage(origin, request, "zh-CN");
  for (const [path, body] of [
    ["/api/models-config/provider", { projectId: "process-project", scope: "project", switchScope: true, name: "fixture", displayName: "Fixture", api: "openai-completions", baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, apiKey: "fixture", models: [{ id: "fixture", api: "openai-completions", reasoning: true, input: ["text"], contextWindow: 64000, maxTokens: 4000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] }],
    ["/api/models-config/capabilities", { projectId: "process-project", scope: "project", defaultChatModel: { provider: "fixture", modelId: "fixture" }, capabilityModels: {} }]
  ]) { const response = await request(origin + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); assert.equal(response.status, 200, await response.text()); }
  browser = await chromium.launch({ headless: true, executablePath: verificationBrowserExecutable() });
  page = await browser.newPage({ viewport: { width: 1200, height: 900 } }); await request.addBrowserSession(page.context());
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("pinory.activeProjectId", "process-project");
  });
  if (compactionHistory || modelFailureHistory) {
    const timestamp = new Date().toISOString();
    const saved = [{ type: "session", version: 3, id: "compaction-fixture", timestamp, cwd: project }];
    const append = (id, entry) => saved.push({ id, parentId: saved.length > 1 ? saved.at(-1).id : null, timestamp, ...entry });
    const message = (id, role, content, extra = {}) => append(id, { type: "message", message: { role, content, timestamp: Date.parse(timestamp), ...extra } });
    message("user", "user", "Read two files.");
    for (const [id, toolName, args, tokensBefore] of [
      ["first", "read", { path: "check.txt" }, 1100],
      ["second", "bash", { command: "pwd" }, 2200],
    ]) {
      message(`call-${id}`, "assistant", [{ type: "toolCall", id, name: toolName, arguments: args }], { provider: "fixture", model: "fixture", stopReason: "toolUse" });
      message(`result-${id}`, "toolResult", [{ type: "text", text: "ok" }], { toolCallId: id, toolName, isError: false });
      append(`summary-${id}`, { type: "compaction", firstKeptEntryId: "user", tokensBefore, summary: "Do not display this summary body." });
      if (modelFailureHistory && id === "first") message("retry", "assistant", [],
        { provider: "fixture", model: "fixture", stopReason: "error", errorMessage: "Model stream idle timeout: 120 (request id: recovered-test)" });
    }
    message("final", "assistant", [{ type: "text", text: "COMPACTION-FINAL", phase: "final_answer" }], { stopReason: "stop" });
    if (modelFailureHistory) {
      message("next-user", "user", "Run a final check.");
      message("call-third", "assistant", [{ type: "toolCall", id: "third", name: "read", arguments: { path: "check.txt" } }],
        { provider: "fixture", model: "fixture", stopReason: "toolUse" });
      message("result-third", "toolResult", [{ type: "text", text: "SAVED-COMPLETED-RESULT" }], { toolCallId: "third", toolName: "read", isError: false });
      message("error-first", "assistant", [], { provider: "fixture", model: "fixture", stopReason: "error", errorMessage: "invalid_prompt (request id: failed-first)" });
      message("error-last", "assistant", [], { provider: "fixture", model: "fixture", stopReason: "error", errorMessage: "insufficient_user_quota (request id: failed-last)" });
    }
    const response = await request(origin + "/api/sessions/import", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: "process-project", content: saved.map(entry => JSON.stringify(entry)).join("\n") }) });
    assert.equal(response.status, 200, await response.text());
    await page.goto(origin);
    const chat = page.locator(".message-list");
    const final = chat.getByText("COMPACTION-FINAL", { exact: true });
    const completed = chat.locator(".assistant-completed-process");
    const process = chat.locator(".assistant-process-row").first();
    const summaries = chat.locator(".assistant-process-summary");
    const recovered = chat.locator(".assistant-process-recovery");
    const failure = chat.locator(".assistant-error-block");
    for (const restored of [false, true]) {
      if (restored) await page.reload();
      await final.waitFor();
      assert.equal(await chat.locator("article.assistant-message").count(), modelFailureHistory ? 3 : 1, "timeline events do not split the tool loop");
      assert.equal(await summaries.count(), 0, "collapsed process hides every summary");
      assert.equal(await recovered.count(), 0, "collapsed process hides recovered errors");
      if (modelFailureHistory) {
        assert.equal(await failure.count(), 1, "a failed turn shows one error disclosure");
        assert.match(await failure.locator("summary").innerText(), /本轮未完成：模型额度不足/);
        await failure.locator("summary").click();
        assert.equal(await failure.locator("li").count(), 2);
        for (const id of ["failed-first", "failed-last"]) await failure.getByText(new RegExp(id)).waitFor();
        await chat.locator(".assistant-process-row").last().click();
        const lastTool = chat.locator(".tool-activity-row").last();
        await lastTool.click();
        await chat.getByText("SAVED-COMPLETED-RESULT", { exact: true }).waitFor();
        await chat.locator(".assistant-process-row").last().click();
      }
      await completed.click();
      await process.click();
      await summaries.nth(1).waitFor();
      const entries = await chat.locator(".assistant-process-details").first().evaluate(details =>
        [...details.children].map(entry => entry.matches(".assistant-process-summary, .assistant-process-recovery") ? entry.innerText : "tool"));
      assert.equal(entries.length, modelFailureHistory ? 5 : 4);
      assert.equal(entries[0], "tool");
      assert.match(entries[1], /1,100/);
      if (modelFailureHistory) {
        assert.match(entries[2], /已恢复/);
        await recovered.locator("summary").click();
        await recovered.getByText(/recovered-test/).waitFor();
      }
      assert.equal(entries.at(-2), "tool");
      assert.match(entries.at(-1), /2,200/);
      assert.equal(await chat.getByText("Do not display this summary body.", { exact: true }).count(), 0);
      await completed.click();
      await summaries.nth(1).waitFor({ state: "hidden" });
      assert.equal(await final.isVisible(), true);
    }
    assert.equal(calls, 0, "viewing summary history never invokes a model");
    observations.push({ compactionHistory: "two summaries folded into one ordered process after import and reload",
      modelFailureHistory: modelFailureHistory ? "recovery stayed in sequence; terminal attempts and completed tool result survived reload" : undefined });
  } else if (modelRetry) {
    await page.goto(origin);
    await page.locator(".composer-footer").filter({ hasText: "fixture" }).waitFor();
    const draft = page.locator(".composer-body textarea");
    const chat = page.locator(".message-list");
    const failure = chat.locator(".assistant-error-block");
    const recovered = chat.locator(".assistant-process-recovery");
    await draft.fill("Retry after one temporary error."); await draft.press("Enter");
    await page.getByText(/重试.*1/).first().waitFor();
    assert.equal(await failure.count(), 0);
    await expectGate();
    assert.equal(await failure.count(), 0, "undecided retries stay out of chat");
    gates.shift()();
    await chat.getByText("RETRY-FINAL", { exact: true }).waitFor();
    assert.equal(await recovered.count(), 0, "settled recovery is collapsed by default");
    await chat.locator(".assistant-completed-process").click();
    await recovered.getByText("已恢复", { exact: true }).waitFor();
    await recovered.locator("summary").click();
    await recovered.getByText(/live-1/).waitFor();
    await draft.fill("Report the failure."); await draft.press("Enter");
    await failure.locator("summary").waitFor();
    await failure.locator("summary").click();
    await failure.getByText(/live-3/).waitFor();
    assert.equal(await failure.locator("li").count(), 1, "the final event does not duplicate the failed attempt");
    assert.equal(calls, 3);
    observations.push({ modelRetry: "live retry stayed out of chat, recovered in process, and final failure appeared once" });
  } else {
  await page.goto(origin);
  await page.locator(".new-button").click();
  await page.locator(".composer-footer").filter({ hasText: "fixture" }).waitFor();
  const draft = page.locator(".composer-body textarea");
  await draft.fill("Read check.txt, then confirm completion."); await draft.press("Enter");
  if (cooperation) {
    const row = page.locator('.collaboration-activity .tool-activity-row');
    await row.waitFor();
    assert.equal(await page.locator('.collaboration-summary,.work-sessions-link').count(), 0, "no project-wide collaboration UI");
    const workerDeadline = Date.now() + 10000;
    while (!gates.length || parentCalls < 3) { assert.ok(Date.now() < workerDeadline, "worker and independent parent steps run before completion"); await delay(10); }
    await page.reload();
    await page.getByText('COOP-WAITING', { exact: false }).waitFor();
    const liveProcess = page.locator('.assistant-process-row').first();
    if (await liveProcess.getAttribute('aria-expanded') !== 'true') await liveProcess.click();
    const beforeDetails = calls;
    await row.click();
    const detail = page.getByLabel("分工详情", { exact: true });
    const transcript = detail.getByLabel("工作过程", { exact: true });
    await transcript.getByRole("button", { name: "刷新工作过程", exact: true }).waitFor();
    await page.waitForFunction(() => !document.querySelector('.collaboration-note[role="status"]'));
    assert.equal(calls, beforeDetails, "opening details never invokes a model");
    assert.equal(await page.getByRole('dialog').count(), 0, "details expand in the tool record");
    const before = calls;
    await transcript.getByRole("button", { name: "刷新工作过程", exact: true }).click();
    await delay(100); assert.equal(calls, before, "reading work sessions does not make model requests");
    await page.screenshot({ path: join(resolve(output, ".."), "cooperation-active.png") });
    if (cancelCooperation) {
      await page.locator('button[title="停止生成"]').click();
      await page.locator('button[title="停止生成"]').waitFor({ state: 'hidden' });
      const listed = await (await request(origin + '/api/sessions?projectId=process-project')).json();
      const source = listed.sessions[0]; assert.ok(source?.id);
      const url = origin + '/api/workspace/tasks?projectId=process-project&sessionId=' + encodeURIComponent(source.id);
      const deadline = Date.now() + 10000; let tasks;
      do { tasks = (await (await request(url)).json()).tasks; if (tasks[0]?.status === 'cancelled') break; await delay(25); } while (Date.now() < deadline);
      assert.equal(tasks[0]?.status, 'cancelled');
      const detail = await (await request(origin + '/api/workspace/tasks?projectId=process-project&id=' + tasks[0].id)).json();
      assert.ok(detail.task.branches.every(branch => branch.status === 'cancelled'));
      const deleted = await request(origin + '/api/sessions/' + source.id + '?projectId=process-project', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: '{}' });
      assert.equal(deleted.status, 200, await deleted.text());
      assert.equal((await (await request(url)).json()).tasks.length, 0);
      assert.equal(calls, 4, "stop neither replays work nor starts a completion model request");
      observations.push({ cooperation: "cancel source at native settlement, stop child, delete owned work", requests: calls, paidRequests: 0 });
    } else {
    gates.shift()();
    await page.waitForFunction(() => document.querySelector(".message-list")?.textContent.includes("COOP-FINAL"));
    // The enclosing process keeps the normal completed-turn disclosure behavior.
    const completed = page.locator('.assistant-completed-process');
    if (await completed.getAttribute('aria-expanded') !== 'true') await completed.click();
    const process = page.locator('.assistant-process-row').first();
    if (await process.getAttribute('aria-expanded') !== 'true') await process.click();
    if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
    await transcript.getByRole("button", { name: "刷新工作过程", exact: true }).click();
    await transcript.getByText("COOP-WORK-DONE", { exact: true }).waitFor();
    assert.equal(await detail.locator('.collaboration-step-row').count(), 0, "one assignment has no repeated Agent header");
    assert.equal(await transcript.getByText('[项目内合作]', { exact: false }).count(), 0, "internal instructions stay out of the displayed work");
    const expectedCalls = workTools ? 6 : 5;
    assert.equal(calls, expectedCalls, "only the expected parent and child tool loop requests");
    if (workTools) {
      const tool = transcript.locator('.work-session-tool');
      await tool.getByText('read', { exact: true }).waitFor();
      await tool.locator('summary').click();
      await tool.getByText('fixture-file', { exact: true }).waitFor();
    }
    for (const width of [1200, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: join(resolve(output, '..'), `cooperation-${width}.png`) });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "no page overflow");
      await page.locator('.chat-topbar button[title="切换夜间模式"]').click();
      await page.locator('.app-shell.dark').waitFor();
      await page.screenshot({ path: join(resolve(output, '..'), `cooperation-${width}-night.png`) });
      await page.locator('.chat-topbar button[title="切换日间模式"]').click();
      await page.locator('.app-shell.dark').waitFor({ state: 'detached' });
    }
    // Refresh/reopen the actual history without submitting or restoring a model runtime.
    await page.reload();
    await page.getByText('COOP-FINAL', { exact: false }).waitFor();
    const restoredCompleted = page.locator('.assistant-completed-process'); await restoredCompleted.click();
    const restoredProcess = page.locator('.assistant-process-row').first();
    if (await restoredProcess.getAttribute('aria-expanded') !== 'true') await restoredProcess.click();
    await page.locator('.collaboration-activity .tool-activity-row').click();
    await page.getByLabel('工作过程', { exact: true }).getByText('COOP-WORK-DONE', { exact: true }).waitFor();
    assert.equal(calls, expectedCalls, "reload, detail reads and layout changes add no model calls");
    const listed = await (await request(origin + '/api/sessions?projectId=process-project')).json();
    const sourceSession = listed.sessions[0]; assert.ok(sourceSession?.id);
    const taskList = await (await request(origin + '/api/workspace/tasks?projectId=process-project&sessionId=' + encodeURIComponent(sourceSession.id))).json();
    assert.equal(taskList.tasks.length, 1);
    const taskDetail = await (await request(origin + '/api/workspace/tasks?projectId=process-project&id=' + taskList.tasks[0].id)).json();
    const work = taskDetail.task.branches[0];
    const deleted = await request(origin + '/api/sessions/' + sourceSession.id + '?projectId=process-project', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(deleted.status, 200, await deleted.text());
    const remaining = await (await request(origin + '/api/workspace/tasks?projectId=process-project')).json();
    assert.equal(remaining.tasks.length, 0, "deleting the source chat removes task records");
    const workResponse = await request(origin + '/api/sessions/' + work.sessionId + '?projectId=process-project&agentId=' + work.agentId);
    assert.equal(workResponse.status, 404, "owned work history is no longer accessible");
    observations.push({ cooperation: "asynchronous dispatch, parent independent tool before child completion, native boundary result once, mid-run reconnect, inline detail, restored history, source-owned deletion", workTools, requests: calls, parentCalls, workerCalls, paidRequests: 0, widths: [1200, 390], modes: ['day', 'night'] });
    }
  } else {
  await page.locator(".streaming-message").filter({ hasText: "PROCESS-BEFORE" }).waitFor();
  const process = page.locator(".assistant-process-row");
  const liveThought = page.locator(".thinking-block.active .thinking-content pre");
  await liveThought.getByText("PROCESS-PLAN", { exact: true }).waitFor();
  assert.equal(await liveThought.innerText(), "PROCESS-PLAN", "the first reasoning fragment is visible while the model request is still open");
  if (manualProcess) {
    await process.click(); await process.click();
    assert.equal(await process.getAttribute("aria-expanded"), "true");
  }
  gates.shift()();
  await liveThought.getByText("PROCESS-PLANNING", { exact: true }).waitFor();
  assert.equal(await process.getAttribute("aria-expanded"), "true", "reasoning stays visible while the model is still producing it");
  const toolDeadline = Date.now() + 10000;
  while (!gates.length) { assert.ok(Date.now() < toolDeadline, "read completes and the next model request starts"); await delay(10); }
  gates.shift()();
  await page.waitForFunction(expected => document.querySelector(".assistant-process-row")?.getAttribute("aria-expanded") === String(expected), manualProcess);
  if (manualProcess) await page.getByText("读取文件", { exact: true }).waitFor();
  assert.equal(await process.getAttribute("aria-expanded"), String(manualProcess), "new tool entries respect the manual choice; automatic previews still collapse");
  const checkDeadline = Date.now() + 10000;
  while (!gates.length) { assert.ok(Date.now() < checkDeadline, "the next model request starts"); await delay(10); }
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
  let releaseReloadHistory;
  if (manualProcess) await page.route(url => url.pathname.startsWith('/api/sessions/') && url.searchParams.get('view') === 'chat', async route => {
    await new Promise(done => { releaseReloadHistory = done; });
    await route.continue();
  }, { times: 1 });
  await page.reload(); await page.locator(".streaming-message").filter({ hasText: "PROCESS-CHECKING" }).waitFor();
  await capture("reloaded");
  if (manualProcess) {
    await process.click(); await process.click();
    assert.equal(await process.getAttribute("aria-expanded"), "true");
    const reloadPage = page.waitForResponse(response => response.url().includes("view=chat"));
    releaseReloadHistory?.();
    await (await reloadPage).json();
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.equal(await process.getAttribute("aria-expanded"), "true", "a manual choice made before history arrives survives restoring that history");
  }
  const settledPage = page.waitForResponse(response => response.url().includes("view=chat"));
  gates.shift()();
  await page.waitForFunction(() => !document.querySelector(".streaming-message") && document.querySelector(".message-list")?.textContent.includes("PROCESS-DONE"));
  await (await settledPage).json();
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await page.locator("article.assistant-message").count(), 1, "the completed tool loop keeps one bubble");
  const completed = page.locator(".assistant-completed-process");
  assert.equal(await completed.getAttribute("aria-expanded"), String(manualProcess), "final replies keep manually opened process content visible");
  assert.equal(await process.getAttribute("aria-expanded"), String(manualProcess));
  if (manualProcess) {
    await page.getByText("PROCESS-DONE", { exact: false }).waitFor();
    await page.getByText("读取文件", { exact: true }).waitFor();
    await completed.click(); await process.waitFor({ state: "hidden" });
    await completed.click(); await process.waitFor({ state: "visible" });
    assert.equal(await process.getAttribute("aria-expanded"), "true", "manual expansion survives hiding and restoring the whole turn");
    await process.click(); await page.locator('.assistant-process-row[aria-expanded="false"]').waitFor();
  }
  observations.push({ manualProcess, completedExpanded: await completed.getAttribute("aria-expanded"), groupExpanded: await process.getAttribute("aria-expanded") });
  assert.equal(calls, 2, "read executes once; reload does not invoke a model"); assert.deepEqual(errors, []);
  }
  }
  assert.deepEqual(errors, []);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify({ passed: true, observations, modelCalls: calls, paidRequests: 0, errors }, null, 2));
  console.log("PASS", JSON.stringify(observations));
} catch (error) { console.error(logs.slice(-4000)); console.error(JSON.stringify({calls, errors, observations, body: await page?.locator("body").innerText().catch(()=>"")})); throw error; }
finally {
  for (const done of gates) done(); await browser?.close();
  if (child?.exitCode === null) { const exited = once(child, "exit"); child.kill(); await exited; }
  upstream.closeAllConnections(); if (upstream.listening) await new Promise(done => upstream.close(done));
  const target = relative(base, root); if (!target || isAbsolute(target) || target.startsWith("..") || !target.startsWith("pinory-process-view-")) throw Error("Unexpected cleanup target");
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

async function expectGate() {
  const deadline = Date.now() + 10000;
  while (!gates.length) { assert.ok(Date.now() < deadline, "model retry reached the second call"); await delay(10); }
}
