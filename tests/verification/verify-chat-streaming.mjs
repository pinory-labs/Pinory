import { ownerClient, saveVerificationLanguage } from "./control-plane.mjs";
let fetch = globalThis.fetch;
// Real provider -> compiled server -> EventSource -> production message DOM, with no paid requests.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, mkdtempSync, mkdirSync, readdirSync, statSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve, relative, isAbsolute } from "node:path";
import { chromium } from "playwright";
import { grantProjectManagementScope, verificationBrowserLaunchOptions, verificationTemp } from "./context.mjs";
import { provisionProjects } from "../fixtures/control-plane.ts";
import { verificationRelease } from "./release.mjs";

const base = resolve(verificationTemp()), home = mkdtempSync(join(base, "pinory-chat-stream-"));
const project = join(home, "project");
const switchProject = process.argv.includes("--switch-project");
const second = { id: "streaming-second-project", name: "Streaming second project", path: join(home, "second-project"),
  summary: "", executionMode: "host-unrestricted" };
mkdirSync(join(home, ".pi")); mkdirSync(project);
provisionProjects(home, [{ id: "streaming-project", name: "Streaming verification", path: project,
  summary: "", executionMode: "host-unrestricted" }, ...(switchProject ? [second] : [])]);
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
if (switchProject) {
  mkdirSync(join(second.path, ".pi"), { recursive: true });
  writeFileSync(join(second.path, ".pi/settings.json"), JSON.stringify(extensionSettings));
}
const rounds = [], observations = [], baseline = process.argv.includes("--baseline");
const layout = process.argv.includes("--layout");
const toolActivity = process.argv.includes("--tool-activity");
const responses = toolActivity || process.argv.includes("--responses");
const switchSession = process.argv.includes("--switch-session");
const idleHistory = process.argv.includes("--idle-history");
const messageActions = process.argv.includes("--message-actions");
const api = responses ? "openai-responses" : "openai-completions";
let child, browser, output = "", release;
let continueAfterTool;
const afterTool = new Promise(done => { continueAfterTool = done; });
if (toolActivity) writeFileSync(join(project, "fast-tool-fixture.txt"), "Fixture read completed");
async function streamResponses(response, round) {
  const emit = event => response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  if (toolActivity && round.number === 1) {
    const item = { type: "function_call", id: "fc_fixture", call_id: "call_fixture", name: "read",
      arguments: JSON.stringify({ path: "fast-tool-fixture.txt" }), status: "completed" };
    emit({ type: "response.output_item.added", output_index: 0, item: { ...item, arguments: "" } });
    emit({ type: "response.output_item.done", output_index: 0, item });
    emit({ type: "response.completed", response: { id: "resp_tool", status: "completed", model: "fixture",
      output: [item], usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 } } });
    response.end("data: [DONE]\n\n");
    return;
  }
  if (toolActivity) await afterTool;
  const thought = { id: "rs_fixture", type: "reasoning", summary: [] };
  const message = { id: "msg_fixture", type: "message", role: "assistant", phase: "final_answer", content: [] };
  emit({ type: "response.created", response: { id: "resp_fixture", status: "in_progress", output: [] } });
  emit({ type: "response.output_item.added", output_index: 0, item: thought });
  const thinking = "正在整理测试材料。".repeat(190);
  for (let offset = 0; offset < thinking.length; offset += 12) {
    for (const delta of thinking.slice(offset, offset + 12)) {
      emit({ type: "response.reasoning_summary_text.delta", output_index: 0, summary_index: 0, delta });
    }
    await pause(24);
  }
  thought.summary.push({ type: "summary_text", text: thinking });
  emit({ type: "response.output_item.done", output_index: 0, item: thought });
  emit({ type: "response.output_item.added", output_index: 1, item: message });
  round.answer = "第一段正文。" + "正在持续输出一段**测试内容**。\n\n".repeat(25);
  round.firstTextAt = Date.now();
  for (let offset = 0; offset < round.answer.length; offset += 8) {
    for (const delta of round.answer.slice(offset, offset + 8)) {
      emit({ type: "response.output_text.delta", output_index: 1, content_index: 0, delta });
    }
    await pause(28);
  }
  round.lastTextAt = Date.now();
  await new Promise(done => { release = done; });
  round.answer += "尾段。";
  emit({ type: "response.output_text.delta", output_index: 1, content_index: 0, delta: "尾段。" });
  message.content.push({ type: "output_text", text: round.answer, annotations: [] });
  emit({ type: "response.output_item.done", output_index: 1, item: message });
  emit({ type: "response.completed", response: { id: "resp_fixture", status: "completed", model: "fixture",
    output: [thought, message], usage: { input_tokens: 20, output_tokens: 2200, total_tokens: 2220 } } });
  response.end("data: [DONE]\n\n");
}
const upstream = createServer(async (request, response) => {
  if (request.headers.authorization !== "Bearer fixture") {
    response.writeHead(401).end("Incorrect fixture credential");
    return;
  }
  const body = [];
  for await (const chunk of request) body.push(chunk);
  if (request.url.endsWith("/input_tokens")) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"input_tokens":20}');
    return;
  }
  const model = JSON.parse(Buffer.concat(body).toString()).model;
  const round = { number: rounds.length + 1, chunks: [], finished: false, model }; rounds.push(round);
  response.writeHead(200, { "content-type": "text/event-stream" });
  if (responses) return streamResponses(response, round);
  const chunk = (content, finish = null) => {
    if (content) round.chunks.push({ text: content, at: Date.now() });
    response.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model,
      choices: [{ index: 0, delta: content ? { role: "assistant", content } : {}, finish_reason: finish }],
      ...(finish ? { usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } } : {}) })}\n\n`);
  };
  const gate = () => new Promise(done => { if (switchProject) round.release = done; else release = done; });
  chunk(`${layout ? "\n\n" : ""}round-${round.number}-first`); await gate();
  if (switchProject) {
    chunk("-last"); chunk(null, "stop"); round.finished = true; response.end("data: [DONE]\n\n");
    return;
  }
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
  if (process.argv.includes("--message-actions")) chunk("\n\n![test image](<Attachments/picture.png>)\n\n![test video](<Attachments/video.mp4>)\n\n");
  await gate(); chunk(`-last${layout ? "\n\n" : ""}`); chunk(null, "stop"); round.finished = true; response.end("data: [DONE]\n\n");
});
const pause = ms => new Promise(done => setTimeout(done, ms));
try {
  const releaseDirectory = await verificationRelease(join(home, "release"));
  upstream.listen(0, "127.0.0.1"); await once(upstream, "listening");
  writeFileSync(join(home, ".pi/models.json"), JSON.stringify({ providers: { fixture: {
    api, baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, apiKey: "fixture",
    models: [{ id: "fixture", reasoning: responses, input: ["text"], contextWindow: 64000, maxTokens: 4000,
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
  await saveVerificationLanguage(origin, fetch, "zh-CN");
  const post = async (path, body) => {
    const response = await fetch(origin + path, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    const value = await response.json(); assert.equal(response.status, 200, JSON.stringify(value)); return value;
  };
  const permissionProjectId = await grantProjectManagementScope(origin, fetch);
  const registered = await post("/api/projects", { path: project, name: "Streaming fixture", permissionProjectId });
  const fixtureChatModel = { api, input: ["text"], contextWindow: 64000, maxTokens: 4000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  await post("/api/models-config/provider", { projectId: registered.project.id, scope: "project", switchScope: true, name: "fixture",
    displayName: "Streaming fixture", baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, api, apiKey: "fixture",
    models: [{ ...fixtureChatModel, id: "fixture", reasoning: responses },
      ...(messageActions ? ["fixture-edit-before", "fixture-edit-send"].map(id => ({ ...fixtureChatModel, id, reasoning: true })) : [])] });
  await post("/api/models-config/capabilities", { projectId: registered.project.id, scope: "project",
    defaultChatModel: { provider: "fixture", modelId: "fixture" }, capabilityModels: {} });
  if (process.argv.includes("--model-auth")) {
    await post("/api/models-config/provider", { projectId: registered.project.id, scope: "project", name: "missing-key",
      baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, api, apiKey: "",
      models: [{ ...fixtureChatModel, id: "fixture" }] });
    const agentUrl = `/api/agent/new?projectId=${encodeURIComponent(registered.project.id)}`;
    const expectUnavailable = async (url, body) => {
      const response = await fetch(origin + url, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
      assert.equal(response.status, 409, await response.clone().text());
      assert.match((await response.json()).error, /模型未配置可用的凭据/);
    };
    const started = await post(agentUrl, { cwd: project, provider: "fixture", modelId: "fixture", createOnly: true });
    await expectUnavailable(agentUrl, { cwd: project, type: "prompt", message: "missing key in a new conversation",
      provider: "missing-key", modelId: "fixture" });
    await expectUnavailable(`/api/agent/${started.sessionId}?projectId=${encodeURIComponent(registered.project.id)}`,
      { type: "prompt", message: "missing key when switching models", promptProvider: "missing-key", promptModelId: "fixture" });
    assert.equal(rounds.length, 0, "Neither failed selection may reach the provider");
    console.log("PASS missing credentials: new and existing conversations return HTTP 409 before a model request");
  }
  await post("/api/workspace", { projectId: registered.project.id, action: "permission",
    source: { kind: "app", id: "pinory-files" }, category: "network", choice: "deny" });
  if (responses || idleHistory) {
    const { SessionManager } = await import("@earendil-works/pi-coding-agent");
    const { agents } = await (await fetch(`${origin}/api/agents?projectId=${registered.project.id}`)).json();
    const session = SessionManager.create(project, join(project, ".pi/agents", agents[0].id, "sessions"));
    const appendAssistant = (content, timestamp, stopReason = "stop") => session.appendMessage({ role: "assistant", content,
      api, provider: "fixture", model: "fixture", stopReason, timestamp,
      usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
    const appendTurn = i => {
      const timestamp = Date.now() - 100000 + i * 1000;
      session.appendMessage({ role: "user", content: [{ type: "text", text: `Earlier question ${i}` }], timestamp });
      appendAssistant([{ type: "thinking", thinking: "Earlier thought" },
        { type: "text", text: `Earlier response ${i}. ` + "A **test** paragraph.\n\n".repeat(8) }], timestamp + 500);
    };
    for (let i = 0; i < (idleHistory ? 120 : 40); i++) appendTurn(i);
    if (idleHistory) {
      const timestamp = Date.now();
      appendAssistant([{ type: "toolCall", id: "history-boundary-tool", name: "read", arguments: {} }], timestamp, "toolUse");
      appendAssistant([{ type: "text", text: "History boundary continuation." }], timestamp + 500);
      for (let i = 120; i < 179; i++) appendTurn(i);
      appendAssistant([{ type: "text", text: "End of history fixture." }], Date.now());
    }
  }
  if (messageActions) {
    mkdirSync(join(project, "Attachments"));
    writeFileSync(join(project, "Attachments/picture.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aO1sAAAAASUVORK5CYII=", "base64"));
    writeFileSync(join(project, "Attachments/video.mp4"), Buffer.alloc(1024));
  }
  const viewport = { width: 1440, height: 1000 };
  browser = await chromium.launch(verificationBrowserLaunchOptions(viewport));
  const page = await browser.newPage({ viewport, hasTouch: true, locale: "zh-CN" });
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
        if (!/^\/api\/agent\/[^/]+\/events$/.test(target.pathname)) return;
        window.streamFixture.sources.push(this);
        this.addEventListener("message", event => { const data = JSON.parse(event.data);
          if (data.type === "agent_settled") window.streamFixture.settled = true;
          const assistantEvent = data.assistantMessageEvent;
          const text = assistantEvent?.block?.text ?? assistantEvent?.delta
            ?? JSON.stringify(data.message?.content ?? assistantEvent?.partial?.content ?? "");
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
  const theme = page.frameLocator("iframe.workspace-frontend").frameLocator("iframe");
  await page.locator(".send-button").waitFor().catch(async error => {
    throw new Error(JSON.stringify({ error: String(error), errors, server: output.slice(-4000) }));
  });
  if (switchProject) {
    await verifyConcurrentProjects(page, origin, registered.project, errors);
  } else {
  if (idleHistory) {
    const list = page.locator(".message-list");
    const oldest = list.getByText("Earlier question 0", { exact: true });
    await list.getByText("End of history fixture.", { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector(".message-history-gate button") &&
      document.querySelector(".message-list").scrollTop > 1 && window.streamFixture.sources.length > 0);
    assert.equal(await oldest.count(), 0, "the first page must not mount the entire transcript");
    const readPosition = () => list.evaluate(el => {
      const top = el.getBoundingClientRect().top;
      const row = [...el.querySelectorAll("[data-message-id]")].find(item => item.getBoundingClientRect().bottom > top);
      return { id: row?.getAttribute("data-message-id"), offset: Math.round((row?.getBoundingClientRect().top ?? top) - top) };
    });
    const isEarlier = url => url.pathname.endsWith("/context") && url.searchParams.has("cursor");
    const nextEarlierRead = () => page.waitForResponse(response => isEarlier(new URL(response.url())));
    const scrollUp = async () => {
      const top = await list.evaluate(el => el.scrollTop);
      await page.mouse.wheel(0, -Math.max(top + 100, 100));
    };
    const earlierRead = nextEarlierRead();
    const boundary = await list.evaluate(el => {
      el.scrollTop = 0;
      const row = el.querySelector("[data-message-id]");
      const offset = anchor => {
        const current = [...el.querySelectorAll("[data-message-id]")].find(item => item.dataset.messageId === anchor.id);
        return current ? Math.round(current.getBoundingClientRect().top - el.getBoundingClientRect().top) : null;
      };
      const anchors = [...el.querySelectorAll("[data-message-id]")].filter(item => {
        const rect = item.getBoundingClientRect();
        return rect.height > 0 && rect.bottom > el.getBoundingClientRect().top && rect.top < el.getBoundingClientRect().bottom;
      }).map(item => ({ id: item.dataset.messageId, offset: Math.round(item.getBoundingClientRect().top - el.getBoundingClientRect().top) }));
      const observer = new MutationObserver(() => {
        if (el.querySelector("[data-message-id]") === row || el.querySelector(".message-history-gate button:disabled")) return;
        observer.disconnect();
        requestAnimationFrame(() => {
          const anchor = anchors.find(candidate => offset(candidate) !== null);
          window.historyPrependFrame = { id: anchor?.id, offset: anchor ? offset(anchor) : null, scrollTop: el.scrollTop };
        });
      });
      observer.observe(el, { childList: true, subtree: true, attributes: true });
      return { id: row.dataset.messageId, anchors };
    });
    assert.equal((await earlierRead).status(), 200);
    const firstFrame = await (await page.waitForFunction(() => window.historyPrependFrame)).jsonValue();
    const retainedAnchor = boundary.anchors.find(anchor => anchor.id === firstFrame.id);
    assert.notEqual(firstFrame.id, boundary.id, "fixture must merge the original anchor out of the transcript");
    assert.ok(retainedAnchor && firstFrame.offset != null && Math.abs(firstFrame.offset - retainedAnchor.offset) <= 2,
      `history boundary jumped in the first frame: ${JSON.stringify({ boundary, firstFrame })}`);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
    const afterPrepend = await list.evaluate((el, id) => {
      const row = el.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
      return { offset: row && Math.round(row.getBoundingClientRect().top - el.getBoundingClientRect().top), scrollTop: el.scrollTop };
    }, retainedAnchor.id);
    assert.ok(afterPrepend.offset != null && Math.abs(afterPrepend.offset - retainedAnchor.offset) <= 2,
      `history boundary moved: ${JSON.stringify({ boundary, afterPrepend })}`);
    assert.ok(afterPrepend.scrollTop > 1, "a prepended page must leave room to continue scrolling toward older history");
    assert.equal(await oldest.count(), 0, "the first older page must not load the entire transcript");
    await list.hover();
    // A failed page leaves the reader at scrollTop 0. Another ordinary upward
    // wheel input must retry it without first moving away from the boundary.
    await page.route(isEarlier, route => route.fulfill({ json: {} }), { times: 1 });
    const interruptedRead = nextEarlierRead();
    await scrollUp();
    const interrupted = await interruptedRead;
    await page.locator(".message-history-gate button:enabled").waitFor();
    assert.ok(await list.evaluate(el => el.scrollTop <= 1), "failed request must leave the reader at the top");
    const retry = nextEarlierRead();
    await scrollUp();
    const retried = await retry;
    assert.equal(retried.url(), interrupted.url(), "upward input at scrollTop 0 must retry the same page");
    await page.waitForFunction(() => document.querySelector(".message-list").scrollTop > 1);
    const lastRead = nextEarlierRead();
    await scrollUp();
    assert.equal((await lastRead).status(), 200);
    await oldest.waitFor({ state: "attached" });
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const before = await readPosition();
    assert.ok(before.id, "the reader must have a visible history row");
    const latestRead = page.waitForResponse(url => /^\/api\/sessions\/[^/]+$/.test(new URL(url.url()).pathname));
    await page.evaluate(() => window.streamFixture.sources.at(-1).dispatchEvent(new MessageEvent("message", {
      data: JSON.stringify({ type: "connected", eventStreamId: "verification-reconnected", replayReset: true }),
    })));
    assert.equal((await latestRead.catch(error => {
      throw new Error(JSON.stringify({ error: String(error), apiReads: apiReads.map(({ path, status }) => ({ path, status })), server: output.slice(-2500) }));
    })).status(), 200);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
    assert.equal(await oldest.count(), 1, "an idle reconnect must keep the loaded earlier page");
    assert.deepEqual(await readPosition(), before, "refreshing the latest page must preserve the reading position");
    assert.equal(rounds.length, 0, "history recovery must not call the model");
    assert.deepEqual(errors, []);
    console.log("Multi-page history preserves the boundary through merged rows, retries while already at the top, and survives idle reconnect.");
    process.exitCode = 0;
  } else {
  if (responses) await page.locator(".assistant-message").filter({ hasText: "Earlier response 39." }).waitFor();
  else await theme.locator(".new-button").click();
  const draft = page.locator(".composer-body textarea");
  await draft.fill("Desktop newline"); await draft.press("Shift+Enter");
  assert.equal(await draft.inputValue(), "Desktop newline\n");
  assert.equal(rounds.length, 0, "Shift+Enter must not submit on a touch desktop");
  if (responses) {
    await page.evaluate(() => {
      const frames = window.streamFixture.frames = [];
      const paint = () => {
        const text = document.querySelector(".streaming-message .chat-markdown");
        if (text?.getBoundingClientRect().height && frames.at(-1)?.length !== text.textContent.length)
          frames.push({ at: Date.now(), length: text.textContent.length });
        if (!window.streamFixture.settled) requestAnimationFrame(paint);
      };
      requestAnimationFrame(paint);
    });
    await draft.fill("长思考和连续正文测试");
    await draft.press("Enter");
    const recentTool = page.locator(".assistant-process.recent-tool .tool-activity-group.recent .tool-activity-item[data-state=completed]")
      .filter({ hasText: "fast-tool-fixture.txt" });
    if (toolActivity) {
      await recentTool.waitFor();
      assert.match(await recentTool.innerText(), /已完成/);
      assert.equal(await page.evaluate(() => window.streamFixture.events.filter(event => event.type === "tool_execution_end").length), 1);
      const deadline = Date.now() + 5000;
      while (rounds.length < 2) { assert.ok(Date.now() < deadline, "tool continuation did not start"); await pause(10); }
      assert.equal(await recentTool.isVisible(), true, "the latest tool stays visible while waiting for the continuation");
      continueAfterTool();
    }
    const answer = page.locator(".assistant-message").filter({ hasText: "第一段正文" });
    await answer.waitFor({ timeout: 60000 });
    if (toolActivity) assert.equal(await recentTool.isVisible(), true, "streaming the answer does not fold the recent tool away");
    const deadline = Date.now() + 12000;
    while (!release) { assert.ok(Date.now() < deadline, "missing last text fragment"); await pause(10); }
    const stats = await page.evaluate(() => {
      const { events, dom, frames } = window.streamFixture;
      return { firstEvent: events.find(item => item.type === "message_update" && item.text.startsWith("第"))?.at,
        firstDom: dom.find(item => item.text.includes("第"))?.at, frames, updates: dom.length };
    });
    const round = rounds.at(-1);
    const paints = stats.frames.filter(frame => frame.at < round.lastTextAt);
    const metrics = { api, duration: round.lastTextAt - round.firstTextAt, firstEventMs: stats.firstEvent - round.firstTextAt,
      firstDomMs: stats.firstDom - round.firstTextAt, firstFrameMs: paints[0]?.at - round.firstTextAt,
      updates: stats.updates, liveFrames: paints.length };
    observations.push(metrics);
    assert.ok(paints.length >= 4, `Expected distinct frames before the provider finishes: ${JSON.stringify(metrics)}`);
    // A fresh view must be able to receive the current answer before its history page.
    let resumeHistory;
    const holdHistory = new Promise(done => { resumeHistory = done; });
    await page.route(url => url.pathname.startsWith("/api/sessions/") && url.searchParams.get("view") === "chat",
      async route => { await holdHistory; await route.continue(); }, { times: 1 });
    try {
      await page.reload({ waitUntil: "domcontentloaded" });
      await answer.locator(".chat-markdown").waitFor();
    } finally { resumeHistory(); }
    await page.locator(".assistant-message").filter({ hasText: "Earlier response 39." }).waitFor({ timeout: 5000 });
    assert.equal((await answer.locator(".chat-markdown").textContent()).replace(/\s/g, ""), round.answer.replaceAll("**", "").replace(/\s/g, ""));
    release(); release = undefined;
    await answer.locator(".assistant-footer").waitFor();
    if (toolActivity) {
      await recentTool.waitFor({ state: "hidden" });
      await answer.locator(".assistant-completed-process").click();
      await answer.locator('.assistant-process-row[aria-expanded="false"]').click();
      await answer.locator('.tool-activity-item[data-state="completed"]').filter({ hasText: "fast-tool-fixture.txt" }).waitFor();
    }
    assert.equal(await answer.count(), 1);
    assert.equal((await answer.locator(".chat-markdown").textContent()).replace(/\s/g, ""), round.answer.replaceAll("**", "").replace(/\s/g, ""));
  }
  const roundCount = toolActivity ? 2 : layout || responses || switchSession ? 1 : baseline ? 3 : process.argv.includes("--capabilities-only") || process.argv.includes("--message-actions") ? 1 : 5;
  for (let number = 1; !responses && number <= roundCount; number++) {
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
      const trace = await page.evaluate(() => ({ events: window.streamFixture.events.slice(-12), dom: window.streamFixture.dom.slice(-3),
        text: document.querySelector(".chat-panel")?.innerText.slice(-500) }));
      throw new Error(JSON.stringify({ error: String(error), rounds: rounds.length, trace, errors, approvals: approvals.approvals,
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
    if (switchSession) {
      await theme.locator(".new-button").click();
      await page.locator(".streaming-message").waitFor({ state: "hidden" });
      await theme.locator(".session-main").filter({ hasText: "stream timing round" }).click();
      await page.locator(".streaming-message").filter({ hasText: "round-1-first" }).waitFor({ timeout: 4000 });
      assert.equal(round.finished, false);
    }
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
    if (number === 1 && !switchSession) {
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
    const selectModel = async id => {
      await page.locator(".composer-model-chip").click();
      await page.locator(".composer-menu-item").getByText(id, { exact: true }).click();
    };
    const thinking = page.locator('button[title="切换思考等级"]');
    const selectThinking = async label => {
      await thinking.click();
      await page.locator(".composer-menu-item").getByText(label, { exact: true }).click();
    };
    await selectModel("fixture-edit-before");
    await selectThinking("中");
    const requestCount = rounds.length;
    const navigate = page.waitForResponse(response => response.request().method() === "POST" && response.url().includes("/api/agent/")
      && response.request().postDataJSON()?.type === "navigate_tree");
    const originalText = await edit.locator("xpath=ancestor::article").locator(".user-bubble-content").innerText();
    await edit.click();
    const navigation = await navigate;
    assert.equal(navigation.status(), 200, await navigation.text());
    await page.waitForFunction(text => {
      const composer = document.querySelector(".composer-body textarea");
      return composer?.value.includes(text) && document.activeElement === composer;
    }, originalText.trim());
    assert.equal(rounds.length, requestCount, "editing only restores the draft and must not invoke a model");
    assert.match(await page.locator(".composer-model-chip").innerText(), /fixture-edit-before/);
    assert.equal(await thinking.innerText(), "中");
    const refreshed = page.waitForResponse(response => new URL(response.url()).pathname.endsWith("/context"));
    await page.evaluate(() => window.streamFixture.sources.at(-1).dispatchEvent(new MessageEvent("message", {
      data: JSON.stringify({ type: "connected", eventStreamId: "edit-reconnect", replayReset: true }),
    })));
    assert.equal((await refreshed).status(), 200);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.match(await page.locator(".composer-model-chip").innerText(), /fixture-edit-before/);
    assert.equal(await thinking.innerText(), "中");
    await selectModel("fixture-edit-send");
    await selectThinking("高");
    await draft.fill("branch uses the selected configuration");
    const sent = page.waitForRequest(request => request.method() === "POST" && request.url().includes("/api/agent/")
      && request.postDataJSON()?.type === "prompt");
    await page.locator(".send-button").click();
    const command = (await sent).postDataJSON();
    assert.deepEqual([command.promptProvider, command.promptModelId, command.promptThinkingLevel], ["fixture", "fixture-edit-send", "high"]);
    await page.locator(".streaming-message").filter({ hasText: `round-${requestCount + 1}-first` }).waitFor();
    assert.equal(rounds.at(-1).model, "fixture-edit-send");
    release(); release = undefined;
    await page.locator(".streaming-message").filter({ hasText: `round-${requestCount + 1}-first-middle` }).waitFor();
    release(); release = undefined;
    await page.locator(".send-button").waitFor();
    capabilities.editAvailableWithoutReload = true;
    capabilities.editUsesCurrentModelAndThinking = true;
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
    await page.locator("article.assistant-message").filter({ hasText: `round-${roundCount + Number(messageActions)}-first` }).waitFor();
    capabilities.jsonlImport = true;

    assert.equal(rounds.length, roundCount + Number(messageActions), "Session file operations must not invoke a model");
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
      await page.locator("article.assistant-message").filter({ hasText: `round-${roundCount + Number(messageActions)}-first` }).waitFor();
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
  const history = process.argv.includes("--large-history") ? await verifyLargeHistory(origin, registered.project.id) : undefined;
  const report = { baseline, rounds: observations, capabilities, localModelRequests: rounds.length, paidRequests: 0, history };
  const reportPath = process.argv.find(arg => arg.endsWith(".json"));
  if (reportPath) writeFileSync(resolve(reportPath), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
  }
  }
} finally {
  continueAfterTool();
  if (switchProject) for (const round of rounds) round.release?.();
  release?.(); await browser?.close();
  if (child?.exitCode === null) { const exited = once(child, "exit"); child.kill(); await exited; }
  upstream.closeAllConnections(); if (upstream.listening) await new Promise(done => upstream.close(done));
  const target = relative(base, home);
  if (!target || target.startsWith("..") || isAbsolute(target) || !target.startsWith("pinory-chat-stream-")) throw new Error("Unexpected cleanup path");
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

async function verifyConcurrentProjects(page, origin, first, errors) {
  const theme = page.frameLocator("iframe.workspace-frontend").frameLocator("iframe");
  const switchTo = async ({ id, name }) => {
    await theme.getByRole("button", { name: "项目菜单", exact: true }).click();
    const selected = page.waitForResponse(response => response.url() === `${origin}/api/active-project`
      && response.ok() && response.request().postDataJSON()?.projectId === id);
    await page.locator(".project-menu-item").filter({ has: page.getByText(name, { exact: true }) }).click();
    await selected;
  };
  const send = async ({ id }, number) => {
    const prompt = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.searchParams.get("projectId") === id && /^\/api\/agent\/[^/]+$/.test(url.pathname)
        && response.request().method() === "POST" && response.request().postDataJSON()?.type === "prompt";
    });
    const draft = page.locator(".composer-body textarea");
    await draft.fill(`Concurrent task ${number}`);
    await draft.press("Enter");
    await page.locator(".streaming-message").filter({ hasText: `round-${number}-first` }).waitFor();
    const accepted = await prompt;
    assert.ok(accepted.ok(), await accepted.text());
    return new URL(accepted.url());
  };
  const streaming = async url => {
    const response = await fetch(url.href, { signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200);
    return (await response.json()).state?.isStreaming;
  };
  const finished = number => page.locator("article.assistant-message:not(.streaming-message)")
    .filter({ hasText: `round-${number}-first-last` });
  const a = await send(first, 1);
  await switchTo(second);
  const b = await send(second, 2);
  assert.notEqual(a.searchParams.get("agentId"), b.searchParams.get("agentId"));
  assert.deepEqual(await Promise.all([streaming(a), streaming(b)]), [true, true]);
  await switchTo(first);
  await page.locator(".streaming-message").filter({ hasText: "round-1-first" }).waitFor();
  assert.equal(await streaming(b), true, "B remains active after leaving its page");
  rounds[0].release(); rounds[1].release();
  await finished(1).waitFor();
  await switchTo(second);
  await finished(2).waitFor();
  assert.equal(await finished(1).count(), 0);
  assert.equal(rounds.length, 2);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ concurrentProjects: true, restoredLiveOutput: true, restoredBackgroundCompletion: true, paidRequests: 0 }));
}

async function verifyLargeHistory(origin, projectId) {
  const { DatabaseSync } = await import("node:sqlite");
  const query = `projectId=${encodeURIComponent(projectId)}`;
  const { agents } = await (await fetch(`${origin}/api/agents?${query}`)).json();
  const directory = join(project, ".pi", "agents", agents[0].id, "sessions");
  mkdirSync(directory, { recursive: true });
  const id = "verification-large-history", filename = `${id}.jsonl`, file = join(directory, filename);
  const timestamp = new Date().toISOString(), total = 20_000;
  const encode = row => JSON.stringify(row) + "\n";
  const message = (id, parentId, content) => encode({ type: "message", id, parentId, timestamp,
    message: { role: "user", timestamp: Date.parse(timestamp), content } });
  writeFileSync(file, encode({ type: "session", version: 3, id, cwd: project, timestamp }));
  const text = "0123456789".repeat(455);
  for (let first = 0; first < total; first += 200) {
    const batch = Array.from({ length: Math.min(200, total - first) }, (_, offset) => {
      const i = first + offset;
      return message(`entry-${i}`, i ? `entry-${i - 1}` : null, `${i} ${text}`);
    });
    appendFileSync(file, batch.join(""));
  }
  const endpoint = `${origin}/api/sessions/${id}`;
  const timings = {};
  const get = async (label, url) => {
    const start = performance.now();
    const response = await fetch(url, { signal: AbortSignal.timeout(45_000) });
    if (response.status !== 200) assert.fail(`HTTP ${response.status}: ${(await response.text()).slice(0, 1000)}`);
    const body = await response.json();
    timings[label] = Math.round(performance.now() - start);
    return body;
  };
  const url = `${endpoint}?${query}&view=chat&tree=0&limit=20`;
  const cold = await get("firstPageMs", url);
  assert.equal(cold.tree, undefined);
  assert.equal(cold.messagePage.total, total);
  assert.equal(cold.messagePage.messages.length, 20);
  assert.equal(cold.leafId, `entry-${total - 1}`);
  const indexedFiles = () => {
    const db = new DatabaseSync(join(project, ".pi", "pinory", "agent-state.sqlite"), { readOnly: true });
    try { return db.prepare("SELECT bytes FROM transcript_files WHERE file=?").get(filename)?.bytes; }
    finally { db.close(); }
  };
  assert.equal(indexedFiles(), statSync(file).size, "the compiled Worker indexed the source rather than falling back to Pi's full loader");
  const warm = await get("warmPageMs", url);
  assert.deepEqual(warm.messagePage, cold.messagePage);
  const branch = await get("branchPageMs", `${endpoint}/context?${query}&view=chat&limit=20&leafId=entry-9999`);
  assert.equal(branch.messagePage.total, 10000);
  assert.equal(branch.messagePage.messages.at(-1).entryId, "entry-9999");
  const older = await get("olderPageMs", `${endpoint}/context?${query}&view=chat&limit=20&leafId=${cold.leafId}&cursor=${cold.messagePage.nextCursor}`);
  assert.equal(older.messagePage.messages.at(-1).entryId, `entry-${total - 21}`);
  appendFileSync(file, message("appended-branch", "entry-4999", "external append"));
  const appended = await get("appendPageMs", url);
  assert.equal(appended.leafId, "appended-branch");
  assert.equal(appended.messagePage.total, 5001);
  const bytes = statSync(file).size;
  assert.equal(indexedFiles(), bytes);
  const removed = await fetch(`${endpoint}?${query}`, { method: "DELETE" });
  assert.equal(removed.status, 200, await removed.text());
  assert.equal(indexedFiles(), undefined);
  return { entries: total, bytes, ...timings };
}
