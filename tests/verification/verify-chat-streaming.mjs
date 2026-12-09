import { ownerClient } from "./control-plane.mjs";
let fetch = globalThis.fetch;
// Real provider -> compiled server -> EventSource -> production message DOM, with no paid requests.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve, relative, isAbsolute } from "node:path";
import { chromium } from "playwright";
import { grantProjectManagementScope, verificationTemp } from "./context.mjs";
import { provisionProjects } from "../fixtures/control-plane.ts";
import { verificationRelease } from "./release.mjs";

const base = resolve(verificationTemp()), home = mkdtempSync(join(base, "pinory-chat-stream-"));
const project = join(home, "project");
mkdirSync(join(home, ".pi")); mkdirSync(project);
provisionProjects(home, [{ id: "streaming-project", name: "Streaming verification", path: project,
  summary: "", executionMode: "host-unrestricted" }]);
const extensionSettings = { apps: { entries: {} }, plugins: { entries: {} } };
for (const [directory, manifestName, namespace] of [
  [resolve(import.meta.dirname, "../../resources/apps"), "app.json", "apps"],
  [resolve(import.meta.dirname, "../../resources/extensions"), "plugin.json", "plugins"]
]) {
  for (const entry of readdirSync(directory, { withFileTypes: true }).filter(item => item.isDirectory())) {
    const manifest = JSON.parse(readFileSync(join(directory, entry.name, manifestName), "utf8"));
    extensionSettings[namespace].entries[manifest.id] = { enabled: false };
  }
}
mkdirSync(join(project, ".pi"), { recursive: true });
writeFileSync(join(project, ".pi/settings.json"), JSON.stringify(extensionSettings));
const rounds = [], observations = [], baseline = process.argv.includes("--baseline");
const layout = process.argv.includes("--layout");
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
  chunk(`${layout ? "\n\n" : ""}round-${round.number}-first`); await gate();
  if (round.number === 3) for (let i = 0; i < 140; i++) { chunk(`:${i}`); await new Promise(done => setTimeout(done, 2)); }
  else {
    chunk("-middle");
    if (round.number === 1) {
      for (const character of "-token-by-token") { chunk(character); await new Promise(done => setTimeout(done, 40)); }
      for (let i = 0; i < 140; i++) { chunk(`:${i}`); await new Promise(done => setTimeout(done, 2)); }
    }
  }
  if (layout) {
    for (let index = 0; index < 32; index++) {
      chunk("\n\n"); await pause(40);
      chunk(`Paragraph ${index}: streaming text should stay attached without an extra blank row.`); await pause(40);
    }
  }
  if (process.argv.includes("--message-actions")) chunk("\n\n![test image](<Attachments/picture.png>)\n\n[test video](<Attachments/video.mp4>)");
  await gate(); chunk(`-last${layout ? "\n\n" : ""}`); chunk(null, "stop"); round.finished = true; response.end("data: [DONE]\n\n");
});
const pause = ms => new Promise(done => setTimeout(done, ms));
try {
  const releaseDirectory = await verificationRelease(join(home, "release"));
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
  child = spawn(process.execPath, [join(releaseDirectory, "build/server/server.js")], { cwd: releaseDirectory, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: {
    ...process.env, PINORY_HOME: home, PINORY_RUNTIME_HOME: join(home, "runtime"), PINORY_CACHE_DIR: join(home, "cache"),
    PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1"
  } });
  child.stdout.on("data", chunk => output += chunk); child.stderr.on("data", chunk => output += chunk);
  const deadline = Date.now() + 20000;
  for (;;) { try { if ((await (await fetch(origin + "/api/auth/status")).json()).required) break; } catch {}
    assert.ok(Date.now() < deadline && child.exitCode === null, output); await pause(50); }
  fetch = await ownerClient(origin);
  const post = async (path, body) => {
    const response = await fetch(origin + path, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    const value = await response.json(); assert.equal(response.status, 200, JSON.stringify(value)); return value;
  };
  const permissionProjectId = await grantProjectManagementScope(origin, fetch);
  const registered = await post("/api/projects", { path: project, name: "Streaming fixture", permissionProjectId });
  await post("/api/models-config/provider", { projectId: registered.project.id, scope: "project", name: "fixture",
    displayName: "Streaming fixture", baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, api: "openai-completions", apiKey: "fixture",
    models: [{ id: "fixture", api: "openai-completions", input: ["text"], contextWindow: 64000, maxTokens: 4000,
      reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });
  await post("/api/models-config/capabilities", { projectId: registered.project.id, scope: "project",
    defaultChatModel: { provider: "fixture", modelId: "fixture" }, capabilityModels: {} });
  await post("/api/workspace", { projectId: registered.project.id, action: "permission",
    source: { kind: "app", id: "pinory-files" }, category: "network", choice: "deny" });
  if (process.argv.includes("--message-actions")) {
    mkdirSync(join(project, "Attachments"));
    writeFileSync(join(project, "Attachments/picture.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aO1sAAAAASUVORK5CYII=", "base64"));
    writeFileSync(join(project, "Attachments/video.mp4"), Buffer.alloc(1024));
  }
  browser = await chromium.launch({ headless: true, executablePath: process.env.PINORY_CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe" });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, hasTouch: true });
  await fetch.addBrowserSession(page.context()); page.setDefaultTimeout(15000);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const errors = [], failedResponses = [], injectedFailureUrls = new Set(), apiReads = [], apiReadByRequest = new Map();
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error" && message.text() === "Failed to load resource: the server responded with a status of 503 (Service Unavailable)"
      && injectedFailureUrls.has(message.location().url)) return;
    if (message.type() === "error" && errors.length < 20) errors.push(message.text());
  });
  page.on("request", request => {
    const url = new URL(request.url());
    if (request.method() !== "GET" || !/^\/api\/(?:agent\/[^/]+|sessions\/[^/]+)$/.test(url.pathname)) return;
    const entry = { at: Date.now(), path: `${url.pathname}${url.search}`, status: null };
    apiReads.push(entry); apiReadByRequest.set(request, entry);
  });
  page.on("response", response => {
    if (response.status() >= 500) failedResponses.push({ status: response.status(), url: response.url(),
      injected: response.headers()["x-pinory-verification-fault"] === "recovery-once" });
    const entry = apiReadByRequest.get(response.request());
    if (entry) {
      entry.status = response.status();
      if (response.ok() && /^\/api\/sessions\//.test(new URL(response.url()).pathname)) {
        void response.json().then(body => {
          const page = body.messagePage;
          entry.messageTotal = page?.total ?? null;
          entry.messages = Array.isArray(page?.messages) ? page.messages.map(message => ({
            id: message.id, role: message.role, timestamp: message.timestamp,
            text: JSON.stringify(message.content ?? message.text ?? "").slice(0, 300)
          })) : [];
        }).catch(() => undefined);
      }
    }
  });
  await page.route("**/*", route => route.request().url().startsWith(origin) || route.request().url().startsWith("data:") ? route.continue() : route.abort());
  await page.addInitScript(({ origin, projectId }) => {
    localStorage.setItem("pinory.activeProjectId", projectId);
    window.streamFixture = { sources: [], events: [], dom: [], statuses: [] };
    const Native = window.EventSource;
    window.EventSource = class extends Native {
      constructor(url, options) {
        const target = new URL(url, location.href);
        if (target.origin !== location.origin) throw new Error(`Chat EventSource must be same-origin: ${target.href}`);
        super(url, options);
        window.streamFixture.sources.push(this);
        this.addEventListener("message", event => { const data = JSON.parse(event.data);
          const assistantEvent = data.assistantMessageEvent;
          const text = typeof assistantEvent?.delta === "string" ? assistantEvent.delta
            : JSON.stringify(data.message?.content ?? assistantEvent?.partial?.content ?? "");
          const message = data.message ?? (Array.isArray(data.messages) ? data.messages.at(-1) : null);
          const item = { at: Date.now(), type: data.type, text,
            delta: assistantEvent?.type?.endsWith("_delta") ? assistantEvent.delta : "",
            message: message && typeof message === "object" ? {
              id: message.id, entryId: message.entryId, role: message.role,
              timestamp: message.timestamp, provider: message.provider, model: message.model,
              clientMessageId: message.clientMessageId, text: JSON.stringify(message.content ?? "").slice(0, 300)
            } : null };
          window.streamFixture.events.push(item);
        });
      }
    };
    new MutationObserver(() => {
      const text = document.querySelector(".streaming-message")?.textContent ?? "";
      if (text && window.streamFixture.dom.at(-1)?.text !== text) window.streamFixture.dom.push({ at: Date.now(), text });
      const status = document.querySelector(".composer-live-status:not(.composer-submit-status) strong")?.textContent ?? "";
      if (status && window.streamFixture.statuses.at(-1)?.text !== status) window.streamFixture.statuses.push({ at: Date.now(), text: status });
    }).observe(document, { childList: true, subtree: true, characterData: true });
  }, { origin, projectId: registered.project.id });
  if (layout) await page.addInitScript(() => {
    window.layoutFrames = [];
    const measure = () => {
      const list = document.querySelector(".message-list"), article = document.querySelector(".streaming-message");
      if (list && article) {
        const text = article.querySelector(".message-text"), header = article.querySelector(".assistant-meta");
        let leadingGap = null, trailingGap = null;
        if (text?.firstChild?.nodeType === Node.TEXT_NODE && header) {
          const range = document.createRange(), value = text.firstChild.textContent;
          const first = value.search(/\S/);
          if (first >= 0) {
            range.setStart(text.firstChild, first); range.setEnd(text.firstChild, first + 1);
            leadingGap = range.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
            const last = value.trimEnd().length - 1;
            range.setStart(text.firstChild, last); range.setEnd(text.firstChild, last + 1);
            trailingGap = text.getBoundingClientRect().bottom - range.getBoundingClientRect().bottom;
          }
        }
        window.layoutFrames.push({ top: list.scrollTop, height: list.scrollHeight, client: list.clientHeight,
          distance: list.scrollHeight - list.scrollTop - list.clientHeight, leadingGap, trailingGap, textLength: text?.textContent.length ?? 0,
          following: !list.classList.contains("reading-history") });
      }
      requestAnimationFrame(measure);
    };
    requestAnimationFrame(measure);
  });
  await page.goto(origin);
  await page.locator(".send-button").waitFor().catch(async error => {
    throw new Error(JSON.stringify({ error: String(error), errors, server: output.slice(-4000) }));
  });
  await page.locator(".new-button").click();
  const draft = page.locator(".composer-body textarea");
  await draft.fill("Desktop newline"); await draft.press("Shift+Enter");
  assert.equal(await draft.inputValue(), "Desktop newline\n");
  assert.equal(rounds.length, 0, "Shift+Enter must not submit on a touch desktop");
  const roundCount = layout ? 1 : baseline ? 3 : process.argv.includes("--capabilities-only") || process.argv.includes("--message-actions") ? 1 : 5;
  for (let number = 1; number <= roundCount; number++) {
    const pendingReadDeadline = Date.now() + 3000;
    while (apiReads.some(item => item.status === null) && Date.now() < pendingReadDeadline) await pause(25);
    const apiReadOffset = apiReads.length;
    const connectionBeforeSend = await page.evaluate(() => {
      const source = window.streamFixture.sources.at(-1);
      return { count: window.streamFixture.sources.length, readyState: source?.readyState ?? EventSource.CLOSED };
    });
    const start = await page.evaluate(() => ({ dom: window.streamFixture.dom.length, events: window.streamFixture.events.length }));
    await page.locator(".composer-body textarea").fill(`stream timing round ${number}`);
    if (number === 1) await draft.press("Enter");
    else await page.locator(".send-button").evaluate(button => {
      button.form.requestSubmit(button);
      button.form.requestSubmit(button);
    });
    await page.locator(".streaming-message").filter({ hasText: `round-${number}-first` }).waitFor().catch(async error => {
      const approvals = await fetch(`${origin}/api/security/approvals?projectId=${registered.project.id}`).then(response => response.json());
      throw new Error(JSON.stringify({ error: String(error), rounds: rounds.length, errors, approvals: approvals.approvals,
        server: output.slice(-2000) }));
    });
    assert.equal(rounds[number - 1].finished, false, "first chunk must display while upstream remains unfinished");
    if (layout) await page.evaluate(() => {
      const list = document.querySelector(".message-list"), content = document.querySelector(".message-list-content");
      window.resizeFrames = [];
      window.layoutResizeObserver = new ResizeObserver(() => {
        if (!list.classList.contains("reading-history")) window.resizeFrames.push(list.scrollHeight - list.scrollTop - list.clientHeight);
      });
      window.layoutResizeObserver.observe(content);
    });
    if (number === 1) {
      const status = page.locator(".composer-live-status:not(.composer-submit-status) strong");
      assert.equal(await status.innerText(), "正在生成");
      await pause(2100);
      assert.equal(await status.innerText(), "正在生成", "a quiet interval must not invent a different PiAgent phase");
    }
    const connectionAfterFirstDelta = await page.evaluate(() => ({ count: window.streamFixture.sources.length }));
    if (connectionBeforeSend.readyState !== 2) {
      assert.equal(connectionAfterFirstDelta.count, connectionBeforeSend.count,
        "sending another prompt must reuse the live session event stream");
    }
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
    while (!release || ((number === 1 || number === 3) && round.chunks.length < (number === 1 ? 142 : 141))) await pause(10);
    if (number === 1) {
      const tokenProgress = await page.evaluate(start => window.streamFixture.dom.slice(start.dom).map(item => item.text), start);
      const tokenText = "-token-by-token";
      for (let index = 1; index <= tokenText.length; index++) {
        const prefix = `round-${number}-first-middle${tokenText.slice(0, index)}`;
        assert.ok(tokenProgress.some(text => text.includes(prefix)), `streaming DOM missed partial token prefix: ${prefix}`);
      }
      const streamMetrics = await page.evaluate(start => {
        const events = window.streamFixture.events.slice(start.events);
        return {
          deltaEvents: events.filter(item => item.type === "message_update" && typeof item.delta === "string" && item.delta.length > 0).length,
          renderedUpdates: window.streamFixture.dom.length - start.dom,
          status: window.streamFixture.statuses.at(-1)?.text ?? ""
        };
      }, start);
      observations.at(-1).deltaEvents = streamMetrics.deltaEvents;
      observations.at(-1).renderedUpdates = streamMetrics.renderedUpdates;
      observations.at(-1).liveStatus = streamMetrics.status;
      assert.ok(streamMetrics.deltaEvents >= 100, `expected a dense stream, saw ${streamMetrics.deltaEvents} deltas`);
      assert.equal(streamMetrics.status, "正在生成");
    }
    if (layout) {
      // Reading an older paragraph must remain stable while the response ends.
      await page.locator(".message-list").evaluate(list => { list.scrollTop = 160; });
      await page.locator(".conversation-jump-button").waitFor();
      observations.at(-1).readingTop = await page.locator(".message-list").evaluate(list => list.scrollTop);
    }
    const completionSentAt = Date.now();
    let recoveryFailures = 0, recoveryRequests = 0;
    const failedRequest = url => (number === 4 ? /^\/api\/sessions\/[^/]+$/ : /^\/api\/agent\/[^/]+$/).test(url.pathname);
    const failRecoveryOnce = async route => {
      if (route.request().method() !== "GET") return route.continue();
      recoveryRequests++;
      if (recoveryFailures) return route.continue();
      recoveryFailures++;
      injectedFailureUrls.add(route.request().url());
      await route.fulfill({ status: 503, contentType: "application/json", headers: { "x-pinory-verification-fault": "recovery-once" },
        body: JSON.stringify({ error: "temporary recovery failure" }) });
    };
    if (number >= 4) await page.route(failedRequest, failRecoveryOnce);
    release(); release = undefined;
    if (number >= 4) {
      const deadline = Date.now() + 35000;
      while (!recoveryFailures && Date.now() < deadline) await pause(50);
      assert.equal(recoveryFailures, 1, "recovery must attempt a state/history request even on a half-open stream");
      await page.waitForFunction(number => {
        const button = document.querySelector(".send-button");
        const replies = [...document.querySelectorAll("article.assistant-message")]
          .filter(article => article.textContent?.includes(`round-${number}-first`));
        return button instanceof HTMLButtonElement && !button.disabled && replies.length === 1
          && replies[0].textContent?.includes("-last");
      }, number, { timeout: 16000 });
      const recovered = await page.locator("article.assistant-message").filter({ hasText: `round-${number}-first` })
        .evaluateAll(articles => articles.map(article => ({ id: article.getAttribute("data-message-id"), text: article.innerText })));
      const eventTrail = await page.evaluate(number => window.streamFixture.events
        .filter(item => ["message_end", "agent_end", "agent_settled"].includes(item.type)
          && (item.text.includes(`round-${number}-first`) || item.message?.text.includes(`round-${number}-first`)))
        .map(({ type, message }) => ({ type, message })) , number);
      assert.equal(recovered.length, 1, `recovery must not leave duplicate or partial replies: ${JSON.stringify({ recovered, eventTrail, apiReads })}`);
      assert.ok(recovered[0].text.includes("-last"), "a failed reconciliation read must not lose the completed streamed reply");
      observations.at(-1).completedReplyPreservedAfterRecoveryFailure = true;
    }
    let settled = true;
    try {
      await page.waitForFunction(number => {
        const button = document.querySelector(".send-button");
        const replies = [...document.querySelectorAll("article.assistant-message")]
          .filter(article => article.textContent?.includes(`round-${number}-first`));
        return button instanceof HTMLButtonElement && !button.disabled && replies.length === 1
          && replies[0].textContent?.includes("-last");
      }, number, { timeout: 40000 });
    } catch { settled = false; }
    observations.at(-1).settledWithoutReload = settled;
    observations.at(-1).completionToIdleMs = settled ? Date.now() - completionSentAt : null;
    observations.at(-1).stateAndHistoryReads = apiReads.slice(apiReadOffset).map(({ at, path, status }) => ({
      afterCompletionMs: at - completionSentAt, path, status
    }));
    if (number === 1) {
      const refreshDeadline = Date.now() + 5000;
      while (Date.now() < refreshDeadline && (apiReads.slice(apiReadOffset).filter(item => /^\/api\/sessions\//.test(item.path)).length === 0
        || apiReads.slice(apiReadOffset).some(item => item.status === null))) await pause(25);
      observations.at(-1).stateAndHistoryReads = apiReads.slice(apiReadOffset).map(({ at, path, status }) => ({
        afterCompletionMs: at - completionSentAt, path, status
      }));
      const stateReads = observations.at(-1).stateAndHistoryReads.filter(item => /^\/api\/agent\//.test(item.path));
      const historyReads = observations.at(-1).stateAndHistoryReads.filter(item => /^\/api\/sessions\//.test(item.path));
      assert.equal(stateReads.length, 1, `a normal turn should refresh runtime state once: ${JSON.stringify(stateReads)}`);
      assert.equal(historyReads.length, 1, `a normal turn should refresh history once: ${JSON.stringify(historyReads)}`);
    }
    if (number === 2) assert.ok(observations.at(-1).completionToIdleMs < 10000, `closed EventSource recovery took ${observations.at(-1).completionToIdleMs}ms`);
    if (number >= 4) assert.ok(observations.at(-1).completionToIdleMs < 9000,
      `half-open EventSource recovery took ${observations.at(-1).completionToIdleMs}ms`);
    if (number >= 4) {
      await page.unroute(failedRequest, failRecoveryOnce);
      observations.at(-1).failedRecoveryRequests = recoveryFailures;
      observations.at(-1).totalRecoveryRequests = recoveryRequests;
      observations.at(-1).failureType = number === 4 ? "history-503" : "runtime-503";
      assert.ok(recoveryRequests <= 3, `recovery issued ${recoveryRequests} status reads after a transient failure`);
      // Restore CLOSED so the next turn opens a real channel.
      await page.evaluate(() => { const source = window.streamFixture.sources.at(-1); delete source.readyState; });
    }
    if (!settled && baseline) { await page.reload(); await page.locator(".send-button").waitFor(); }
    else if (!settled) throw new Error(JSON.stringify({
      error: "silently lost completion did not recover without reloading",
      round: number,
      recoveryFailures,
      finishedUpstream: round.finished,
      eventTypes: await page.evaluate(() => window.streamFixture.events.slice(-20).map(item => item.type)),
      recovery: await page.evaluate(number => ({
        sendDisabled: document.querySelector(".send-button")?.disabled,
        replies: [...document.querySelectorAll("article.assistant-message")]
          .filter(article => article.textContent?.includes(`round-${number}-first`))
          .map(article => ({ id: article.getAttribute("data-message-id"), text: article.innerText })),
        events: window.streamFixture.events.filter(item => ["message_end", "agent_end", "agent_settled"].includes(item.type)
          && (item.text.includes(`round-${number}-first`) || item.message?.text.includes(`round-${number}-first`)))
          .map(({ type, message }) => ({ type, message }))
      }), number),
      apiReads,
      visible: (await page.locator("main").innerText()).slice(-2500),
      server: output.slice(-2000)
    }));
    assert.equal(await page.locator("article.assistant-message").filter({ hasText: `round-${number}-first` }).count(), 1,
      "a completed PiAgent turn must render once after reconciliation");
    if (layout) {
      const frames = await page.evaluate(() => window.layoutFrames);
      const gaps = frames.map(frame => frame.leadingGap).filter(value => value !== null);
      const trailingGaps = frames.map(frame => frame.trailingGap).filter(value => value !== null);
      const resizeDistances = await page.evaluate(() => window.resizeFrames);
      observations.at(-1).layout = { frames: frames.length, maxLeadingGap: Math.max(...gaps),
        maxTrailingGap: Math.max(...trailingGaps), maxResizeFollowDistance: Math.max(...resizeDistances),
        automaticUpwardJumps: frames.slice(1).flatMap((frame, index) => frame.following && frame.top < frames[index].top - 1 && frame.height >= frames[index].height
          ? [{ previous: frames[index], next: frame }] : []) };
      const reportPath = process.argv.find(arg => arg.endsWith(".json"));
      if (reportPath) writeFileSync(resolve(reportPath), JSON.stringify(observations, null, 2) + "\n");
      assert.ok(Math.max(...gaps) < 24, `Streaming inserts blank lines above the answer: ${Math.max(...gaps)}px`);
      assert.ok(Math.max(...trailingGaps) < 24, "Chunk-ending whitespace must not add temporary lines below the answer");
      assert.ok(Math.max(...resizeDistances) <= 1, `Following must catch content resize before paint: ${Math.max(...resizeDistances)}px`);
      assert.deepEqual(observations.at(-1).layout.automaticUpwardJumps, [], "Growing text must not pull a following viewport upwards");
      assert.equal(await page.locator(".message-list").evaluate(list => list.scrollTop), observations.at(-1).readingTop,
        "Finishing a reply must not pull the reader away from older content");
      await page.locator(".conversation-jump-button").click();
      await page.waitForFunction(() => {
        const list = document.querySelector(".message-list");
        return list.scrollHeight - list.scrollTop - list.clientHeight <= 1;
      });
      observations.at(-1).layout.readingPositionPreserved = true;
      observations.at(-1).layout.jumpToBottomWorks = true;
    }
  }
  const capabilities = { desktopEnterSends: true, touchDesktopShiftEnterNewline: true };
  const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1" });
  await fetch.addBrowserSession(mobileContext);
  const mobile = await mobileContext.newPage();
  await mobile.goto(origin); await mobile.locator("textarea").waitFor();
  await mobile.locator("textarea").fill("Mobile newline");
  await mobile.locator("textarea").press("Enter");
  assert.equal(await mobile.locator("textarea").inputValue(), "Mobile newline\n");
  await pause(250); assert.equal(rounds.length, roundCount, "Mobile Return must never send");
  capabilities.mobileEnterNewline = true;
  await mobileContext.close();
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
    const edit = page.locator('article.user-message button[title="从这里编辑"]').first();
    await edit.waitFor();
    assert.equal(await edit.isEnabled(), true, "editing is available after completion without refreshing");
    const requestCount = rounds.length;
    const navigate = page.waitForResponse(response => response.request().method() === "POST" && response.url().includes("/api/agent/")
      && response.request().postDataJSON()?.type === "navigate_tree");
    const originalText = await edit.locator("xpath=ancestor::article").locator(".user-bubble-content").innerText();
    await edit.click();
    const navigation = await navigate;
    assert.equal(navigation.status(), 200, await navigation.text());
    await page.waitForFunction(text => document.querySelector("textarea")?.value.includes(text), originalText.trim());
    assert.equal(rounds.length, requestCount, "editing only restores the draft and must not invoke a model");
    capabilities.editAvailableWithoutReload = true;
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
  const screenshotDir = process.env.PINORY_WORKSPACE_SCREENSHOT_DIR;
  if (screenshotDir) {
    mkdirSync(screenshotDir, { recursive: true });
    const requestCount = rounds.length;
    await page.locator("textarea").evaluate(input => {
      input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, isComposing: true }));
      input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    });
    assert.equal(rounds.length, requestCount, "IME confirmation must not submit a prompt");
    for (const width of [1440, 390]) for (const theme of ["light", "dark"]) {
      await page.setViewportSize({ width, height: width < 737 ? 844 : 1000 });
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate(theme => localStorage.setItem("pinory.theme", theme), theme);
      await page.reload();
      await page.locator("textarea").waitFor();
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
      await page.locator("article.assistant-message").filter({ hasText: `round-${roundCount}-first` }).waitFor();
      await page.screenshot({ path: join(screenshotDir, `workspace-${width}-${theme}.png`) });
      if (width < 737) await page.getByRole("button", { name: "显示侧边栏", exact: true }).click();
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("button", { name: "通用", exact: true }).click();
      await page.locator(".settings-page").waitFor();
      await page.screenshot({ path: join(screenshotDir, `settings-${width}-${theme}.png`) });
      await page.getByRole("button", { name: "关闭", exact: true }).click();
      assert.equal(rounds.length, requestCount, "theme, navigation and screenshots must not invoke a model");
    }
    capabilities.imeDoesNotSubmit = true;
  }
  assert.deepEqual(errors, [], JSON.stringify({ failedResponses }));
  assert.deepEqual(failedResponses.filter(response => !response.injected), [], "Only deliberately injected recovery failures are allowed");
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
