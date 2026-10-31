// Real provider -> compiled server -> EventSource -> Vue DOM, with no paid requests.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve, relative, isAbsolute } from "node:path";
import { chromium } from "playwright";
import { grantProjectManagementScope, verificationTemp } from "./context.mjs";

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
  if (process.argv.includes("--message-actions")) chunk("\n\n![test image](<Attachments/picture.png>)\n\n[test video](<Attachments/video.mp4>)");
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
  const permissionProjectId = await grantProjectManagementScope(origin);
  const registered = await post("/api/projects", { path: project, name: "Streaming fixture", permissionProjectId });
  if (process.argv.includes("--message-actions")) {
    mkdirSync(join(project, "Attachments"));
    writeFileSync(join(project, "Attachments/picture.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aO1sAAAAASUVORK5CYII=", "base64"));
    writeFileSync(join(project, "Attachments/video.mp4"), Buffer.alloc(1024));
  }
  browser = await chromium.launch({ headless: true, executablePath: process.env.PINORY_CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe" });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); page.setDefaultTimeout(15000);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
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
  const roundCount = baseline ? 3 : process.argv.includes("--capabilities-only") || process.argv.includes("--message-actions") ? 1 : 5;
  for (let number = 1; number <= roundCount; number++) {
    await page.locator(".composer-body textarea").fill(`stream timing round ${number}`);
    await page.locator(".send-button").click();
    await page.locator(".streaming-message").filter({ hasText: `round-${number}-first` }).waitFor().catch(async error => {
      throw new Error(JSON.stringify({ error: String(error), rounds: rounds.length, errors, server: output.slice(-2000), visible: (await page.locator("main").innerText()).slice(-3000) }));
    });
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
    const failedRequest = url => (number === 4 ? /^\/api\/sessions\/[^/]+$/ : /^\/api\/agent\/[^/]+$/).test(url.pathname);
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
  if (process.argv.includes("--message-actions")) {
    const message = page.locator("article.assistant-message").filter({ hasText: "round-1-first" });
    // Make the Clipboard API reject: copying must still put text on the real clipboard.
    await page.evaluate(() => {
      window.originalClipboardWrite = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = () => Promise.reject(new DOMException("fixture denial", "NotAllowedError"));
    });
    await message.locator('button[title="复制最终回复"]').click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(copied.includes("round-1-first-middle"), copied);
    assert.ok(copied.includes("-last"), copied);
    capabilities.messageClipboardFallback = true;
    await page.evaluate(() => { navigator.clipboard.writeText = window.originalClipboardWrite; });
    await page.waitForFunction(() => [...document.querySelectorAll("img.message-image")].some(img => img.complete && img.naturalWidth > 0)).catch(async error => {
      throw new Error(JSON.stringify({ error: String(error), images: await page.locator("img.message-image").evaluateAll(images => images.map(img => ({ src: img.src, complete: img.complete, width: img.naturalWidth }))), message: await message.innerText() }));
    });
    const imageSrc = await message.locator("img.message-image").getAttribute("src");
    assert.equal(new URL(imageSrc, origin).searchParams.get("path"), "Attachments/picture.png");
    const videoSrc = await message.locator("video.message-video").getAttribute("src");
    assert.equal(new URL(videoSrc, origin).searchParams.get("path"), "Attachments/video.mp4");
    const video = await page.request.get(origin + videoSrc, { headers: { Range: "bytes=0-1" } });
    assert.equal(video.status(), 206);
    assert.equal((await video.body()).length, 2);
    capabilities.imageDecoded = true;
    capabilities.videoRange = true;
    // Repeat the clipboard fallback in an iPhone-sized layout without Clipboard API.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined }); });
    await message.locator('button[title="复制最终回复"]').click();
    await message.getByRole("button", { name: "已复制", exact: true }).waitFor();
    await page.evaluate(() => { delete navigator.clipboard; });
    assert.ok((await page.evaluate(() => navigator.clipboard.readText())).includes("round-1-first-middle"));
    capabilities.mobileClipboardFallback = true;
  }
  if (process.argv.includes("--capabilities") || process.argv.includes("--capabilities-only")) {
    await page.getByRole("button", { name: "导入 / 导出", exact: true }).click();
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出 JSONL · 当前分支", exact: true }).click();
    const download = await downloadPromise, exported = join(home, "exported.jsonl");
    await download.saveAs(exported);
    const text = readFileSync(exported, "utf8"), lines = text.trim().split("\n").map(line => JSON.parse(line));
    assert.equal(lines[0].type, "session");
    capabilities.jsonlExport = true;
    await page.getByRole("button", { name: "导入 / 导出", exact: true }).click();
    const importedResponse = page.waitForResponse(response => response.url() === origin + "/api/sessions/import" && response.request().method() === "POST");
    await page.locator('input[type="file"][accept=".jsonl,application/x-ndjson"]').setInputFiles(exported);
    const imported = await importedResponse;
    assert.equal(imported.status(), 200, await imported.text());
    assert.notEqual((await imported.json()).sessionId, lines[0].id);
    await page.locator("article.assistant-message").filter({ hasText: `round-${roundCount}-first` }).waitFor();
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
