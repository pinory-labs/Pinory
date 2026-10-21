// Real provider -> compiled server -> EventSource -> Vue DOM, with no paid requests.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve, relative, isAbsolute } from "node:path";
import { chromium } from "playwright";
import { verificationTemp } from "./context.mjs";

const base = resolve(verificationTemp()), home = mkdtempSync(join(base, "pinory-chat-stream-"));
const project = join(home, "project");
mkdirSync(join(home, ".pi")); mkdirSync(project);
const rounds = [], observations = [], baseline = process.argv.includes("--baseline");
let child, browser, output = "", release;
const upstream = createServer(async (request, response) => {
  for await (const _ of request) { /* consume request */ }
  const round = { number: rounds.length + 1, chunks: [], finished: false }; rounds.push(round);
  response.writeHead(200, { "content-type": "text/event-stream" });
  const chunk = (content, finish = null) => {
    if (content) round.chunks.push({ text: content, at: Date.now() });
    response.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture",
      choices: [{ index: 0, delta: content ? { role: "assistant", content } : {}, finish_reason: finish }],
      ...(finish ? { usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } } : {}) })}\n\n`);
  };
  const gate = () => new Promise(done => { release = done; });
  chunk(`round-${round.number}-first`); await gate();
  if (round.number === 3) for (let i = 0; i < 140; i++) { chunk(`:${i}`); await new Promise(done => setTimeout(done, 2)); }
  else chunk("-middle");
  await gate(); chunk("-last"); chunk(null, "stop"); round.finished = true; response.end("data: [DONE]\n\n");
});
const pause = ms => new Promise(done => setTimeout(done, ms));
try {
  upstream.listen(0, "127.0.0.1"); await once(upstream, "listening");
  writeFileSync(join(home, ".pi/models.json"), JSON.stringify({ providers: { fixture: {
    api: "openai-completions", baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, apiKey: "fixture",
    models: [{ id: "fixture", reasoning: false, input: ["text"], contextWindow: 64000, maxTokens: 4000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }]
  } } }));
  writeFileSync(join(home, ".pi/settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "fixture" }));
  const reservation = createServer(); reservation.listen(0, "127.0.0.1"); await once(reservation, "listening");
  const port = reservation.address().port; await new Promise(done => reservation.close(done));
  const origin = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["build/server/server.js"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: {
    ...process.env, PINORY_HOME: home, PINORY_RUNTIME_HOME: join(home, "runtime"), PINORY_CACHE_DIR: join(home, "cache"),
    PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1"
  } });
  child.stdout.on("data", chunk => output += chunk); child.stderr.on("data", chunk => output += chunk);
  const deadline = Date.now() + 20000;
  for (;;) { try { if ((await (await fetch(origin + "/api/health")).json()).ok) break; } catch {}
    assert.ok(Date.now() < deadline && child.exitCode === null, output); await pause(50); }
  const post = async (path, body) => {
    const response = await fetch(origin + path, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    const value = await response.json(); assert.equal(response.status, 200, JSON.stringify(value)); return value;
  };
  const registered = await post("/api/projects", { path: project, name: "Streaming fixture" });
  browser = await chromium.launch({ headless: true, executablePath: process.env.PINORY_CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe" });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); page.setDefaultTimeout(15000);
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => route.request().url().startsWith(origin) || route.request().url().startsWith("data:") ? route.continue() : route.abort());
  await page.addInitScript(({ origin, projectId }) => {
    localStorage.setItem("pinory.activeProjectId", projectId);
    window.streamFixture = { sources: [], events: [], dom: [] };
    const Native = window.EventSource;
    window.EventSource = class extends Native {
      constructor(url, options) {
        const target = new URL(url, location.href); super(origin + target.pathname + target.search, options);
        window.streamFixture.sources.push(this);
        this.addEventListener("message", event => { const data = JSON.parse(event.data);
          window.streamFixture.events.push({ at: Date.now(), type: data.type, text: JSON.stringify(data.message?.content ?? "") }); });
      }
    };
    new MutationObserver(() => {
      const text = document.querySelector(".streaming-message")?.textContent ?? "";
      if (text && window.streamFixture.dom.at(-1)?.text !== text) window.streamFixture.dom.push({ at: Date.now(), text });
    }).observe(document, { childList: true, subtree: true, characterData: true });
  }, { origin, projectId: registered.project.id });
  await page.goto(origin); await page.locator(".send-button").waitFor(); await page.locator(".new-button").click();
  const roundCount = baseline ? 3 : process.argv.includes("--capabilities-only") ? 1 : 5;
  for (let number = 1; number <= roundCount; number++) {
    await page.locator(".composer-body textarea").fill(`stream timing round ${number}`);
    await page.locator(".send-button").click();
    await page.locator(".streaming-message").filter({ hasText: `round-${number}-first` }).waitFor();
    assert.equal(rounds[number - 1].finished, false, "first chunk must display while upstream remains unfinished");
    const times = await page.evaluate(number => ({
      event: window.streamFixture.events.find(item => item.type === "message_update" && item.text.includes(`round-${number}-first`))?.at,
      dom: window.streamFixture.dom.find(item => item.text.includes(`round-${number}-first`))?.at
    }), number);
    const round = rounds[number - 1];
    observations.push({ round: number, upstreamToBrowserMs: times.event - round.chunks[0].at, upstreamToDomMs: times.dom - round.chunks[0].at });
    if (number === 2) {
      // A silently dead channel has no error callback; finishing must still reconcile from runtime/history.
      await page.evaluate(() => window.streamFixture.sources.at(-1).close());
    } else if (number === 3) {
      // More events than the replay ring can hold arrive during a real disconnect.
      await page.evaluate(() => { const source = window.streamFixture.sources.at(-1); source.close(); source.dispatchEvent(new Event("error")); });
    } else if (number >= 4) {
      // Half-open channels can look OPEN without delivering data or an error.
      // Keep this appearance until the heartbeat deadline; recovery must use HTTP.
      await page.evaluate(() => {
        const source = window.streamFixture.sources.at(-1); source.close();
        Object.defineProperty(source, "readyState", { value: EventSource.OPEN });
      });
    }
    const next = release; release = undefined; next();
    if (number === 1) {
      await page.locator(".streaming-message").filter({ hasText: "-middle" }).waitFor();
      assert.equal(round.finished, false, "middle chunk must display before upstream completion");
    } else if (number === 3) {
      await pause(1800);
      const expected = round.chunks.map(chunk => chunk.text).join("");
      const visible = await page.locator(".streaming-message").innerText();
      observations.at(-1).replayRestoredCompleteText = visible.includes(expected);
      if (!baseline) assert.ok(visible.includes(expected), "replay beyond 100 events must restore the whole partial reply");
    }
    while (!release || (number === 3 && round.chunks.length < 141)) await pause(10);
    const completionSentAt = Date.now();
    let recoveryFailures = 0;
    const failedRequest = number === 4 ? /\/api\/sessions\/[^/?]+$/ : /\/api\/agent\/[^/?]+$/;
    const failRecoveryOnce = async route => {
      if (route.request().method() !== "GET" || recoveryFailures) return route.continue();
      recoveryFailures++;
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "temporary recovery failure" }) });
    };
    if (number >= 4) await page.route(failedRequest, failRecoveryOnce);
    release(); release = undefined;
    if (number >= 4) {
      const deadline = Date.now() + 18000;
      while (!recoveryFailures && Date.now() < deadline) await pause(50);
      assert.equal(recoveryFailures, 1, "recovery must attempt a state/history request even on a half-open stream");
      await pause(200);
      assert.ok(await page.locator(".streaming-message").innerText().then(text => text.includes(`round-${number}-first`)),
        "temporary recovery failure must preserve the visible partial reply");
      assert.equal(await page.locator(".send-button").count(), 0, "a failed recovery must not end the turn");
      observations.at(-1).partialPreservedOnRecoveryFailure = true;
    }
    let settled = true;
    try { await page.locator(".send-button").waitFor({ timeout: 16000 }); } catch { settled = false; }
    observations.at(-1).settledWithoutReload = settled;
    observations.at(-1).completionToIdleMs = settled ? Date.now() - completionSentAt : null;
    if (number >= 4) {
      await page.unroute(failedRequest, failRecoveryOnce);
      observations.at(-1).failedRecoveryRequests = recoveryFailures;
      observations.at(-1).failureType = number === 4 ? "history-503" : "runtime-503";
      // Restore CLOSED so the next turn opens a real channel.
      await page.evaluate(() => { const source = window.streamFixture.sources.at(-1); delete source.readyState; });
    }
    if (!settled && baseline) { await page.reload(); await page.locator(".send-button").waitFor(); }
    else assert.equal(settled, true, "silently lost completion must recover without reloading");
    await page.locator("article.assistant-message").filter({ hasText: `round-${number}-first` }).filter({ hasText: "-last" }).waitFor();
  }
  const capabilities = {};
  if (process.argv.includes("--capabilities") || process.argv.includes("--capabilities-only")) {
    const actions = page.locator("article.assistant-message .history-actions > button").first();
    await actions.click();
    await page.getByLabel("书签名称").fill("Fixture decision");
    await page.getByRole("button", { name: "保存书签", exact: true }).click();
    await actions.filter({ hasText: "Fixture decision" }).waitFor();
    capabilities.bookmark = true;
    await actions.click();
    await page.getByRole("button", { name: "后续不再发送此消息", exact: true }).click();
    await page.locator("article.assistant-message .history-note").first().waitFor();
    capabilities.omit = true;
    await actions.click();
    await page.getByRole("button", { name: "恢复发送原文", exact: true }).click();
    await page.locator("article.assistant-message .history-note").waitFor({ state: "detached" });
    capabilities.restore = true;

    await page.getByRole("button", { name: "导入 / 导出", exact: true }).click();
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出 JSONL · 当前分支", exact: true }).click();
    const download = await downloadPromise, exported = join(home, "exported.jsonl");
    await download.saveAs(exported);
    const text = readFileSync(exported, "utf8"), lines = text.trim().split("\n").map(line => JSON.parse(line));
    assert.equal(lines[0].type, "session");
    assert.ok(lines.some(entry => entry.type === "label" && entry.label === "Fixture decision"));
    capabilities.jsonlExport = true;
    await page.getByRole("button", { name: "导入 / 导出", exact: true }).click();
    const importedResponse = page.waitForResponse(response => response.url() === origin + "/api/sessions/import" && response.request().method() === "POST");
    await page.locator('input[type="file"][accept=".jsonl,application/x-ndjson"]').setInputFiles(exported);
    const imported = await importedResponse;
    assert.equal(imported.status(), 200, await imported.text());
    assert.notEqual((await imported.json()).sessionId, lines[0].id);
    await page.locator("article.assistant-message").filter({ hasText: `round-${roundCount}-first` }).waitFor();
    await page.locator(".history-actions > button").filter({ hasText: "Fixture decision" }).waitFor();
    capabilities.jsonlImport = true;

    assert.equal(rounds.length, roundCount, "Session file operations must not invoke a model");
  }
  assert.deepEqual(errors, []);
  const report = { baseline, rounds: observations, capabilities, localModelRequests: rounds.length, paidRequests: 0 };
  const reportPath = process.argv.find(arg => arg.endsWith(".json"));
  if (reportPath) writeFileSync(resolve(reportPath), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
} finally {
  release?.(); await browser?.close();
  if (child?.exitCode === null) { const exited = once(child, "exit"); child.kill(); await exited; }
  upstream.closeAllConnections(); if (upstream.listening) await new Promise(done => upstream.close(done));
  const target = relative(base, home);
  if (!target || target.startsWith("..") || isAbsolute(target) || !target.startsWith("pinory-chat-stream-")) throw new Error("Unexpected cleanup path");
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
