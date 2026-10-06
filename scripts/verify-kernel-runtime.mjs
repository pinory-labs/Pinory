import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createSocket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

// Exercise compiled extension entry points and the native worker without paid requests.
const temporaryBase = resolve(tmpdir());
const home = mkdtempSync(join(temporaryBase, "pinory-kernel-runtime-"));
const project = join(home, "project");
const runtimeHome = join(home, "runtime-home");
const cache = join(home, ".pi", "cache");
mkdirSync(join(home, ".pi"));
mkdirSync(join(project, ".pi"), { recursive: true });
const migrationFixtures = [
  [".pinory/mcp-tools/fixture.json", ".pi/cache/mcp-tools/fixture.json", "schema-cache"],
  [".pinory/mcp-plans/fixture.json", ".pi/pinory/mcp-plans/fixture.json", "runtime-plan"],
  [".pi/model-catalog-cache.json", ".pi/cache/model-catalog-cache.json", "model-catalog"],
  ["runtime-home/.cache/fixture", ".pi/cache/xdg/fixture", "xdg-cache"],
  ["runtime-home/tool-cache/npm-cache/fixture", ".pi/cache/npm-cache/fixture", "npm-cache"],
  ["runtime-home/tool-cache/npm-global/fixture", "runtime-home/npm-global/fixture", "installed-tool"],
];
for (const [source, , contents] of migrationFixtures) {
  const file = join(home, source);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}
const childConfig = join(runtimeHome, ".config", "fixture", "certificate.pem");
mkdirSync(dirname(childConfig), { recursive: true });
writeFileSync(childConfig, "persistent-child-config");
writeFileSync(join(project, "inside.txt"), "compiled-read-ok");
const outside = join(home, "outside.txt");
writeFileSync(outside, "must-not-be-read");
writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ pinory: { codemodeEnabled: true, directoryRestriction: "project" } }));
const code = `text(await tools.read({path:"inside.txt"}));
text(await tools.powershell({command:"Write-Output 'native-shell-ok'"}));
try { await tools.powershell({command:${JSON.stringify(`Get-Content '${outside}'`)}}); }
catch (error) { text(String(error)); }`;
const requests = [];
const verifyUi = process.argv.includes("--ui");
let releaseUiReply;
const upstream = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  assert.equal(request.url, "/v1/chat/completions");
  requests.push(body);
  const textContent = message => typeof message.content === "string" ? message.content :
    Array.isArray(message.content) ? message.content.filter(block => block.type === "text").map(block => block.text).join("\n") : "";
  const scripted = body.messages.some(message => message.role === "user" && textContent(message).includes("run compiled script"));
  const uiReply = textContent(body.messages.findLast(message => message.role === "user") ?? {}).includes("streaming fixture");
  const toolCall = scripted && !body.messages.some(message => message.role === "tool");
  const delta = toolCall ? { role: "assistant", tool_calls: [{ index: 0, id: "compiled-call", type: "function",
    function: { name: "codemode", arguments: JSON.stringify({ code }) } }] } :
    { role: "assistant", content: uiReply ? "ui-stream-start" : "compiled-chat-ok" };
  response.writeHead(200, { "content-type": "text/event-stream" });
  const writeChunk = (change, finish) => {
    response.write(`data: ${JSON.stringify({ id: "compiled", object: "chat.completion.chunk", created: 1,
      model: "fixture", choices: [{ index: 0, delta: change, finish_reason: finish }],
      ...(finish ? { usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } } : {}) })}\n\n`);
  };
  writeChunk(delta, null);
  if (uiReply) {
    await new Promise(done => { releaseUiReply = done; });
    releaseUiReply = undefined;
    writeChunk({ content: "-done" }, null);
  }
  writeChunk({}, toolCall ? "tool_calls" : "stop");
  response.end("data: [DONE]\n\n");
});
let child;
let browser;
let output = "";
try {
  upstream.listen(0, "127.0.0.1"); await once(upstream, "listening");
  const baseUrl = `http://127.0.0.1:${upstream.address().port}/v1`;
  writeFileSync(join(home, ".pi", "models.json"), JSON.stringify({ providers: {
    fixture: { api: "openai-completions", baseUrl, apiKey: "fixture-only", models: [{ id: "fixture", reasoning: false,
      input: ["text"], contextWindow: 64000, maxTokens: 4000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] }
  } }));
  writeFileSync(join(home, ".pi", "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "fixture" }));
  const socket = createSocket(); socket.listen(0, "127.0.0.1"); await once(socket, "listening");
  const port = socket.address().port; await new Promise(done => socket.close(done));
  const origin = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["build/server/server.js"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PINORY_HOME: home, PINORY_RUNTIME_HOME: runtimeHome, PINORY_CACHE_DIR: cache,
      PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" } });
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await (await fetch(origin + "/api/health")).json()).ok) break; } catch {}
    assert.ok(Date.now() < deadline && child.exitCode === null, output);
    await new Promise(done => setTimeout(done, 50));
  }
  for (const [source, destination, contents] of migrationFixtures) {
    assert.equal(existsSync(join(home, source)), false, source);
    assert.equal(readFileSync(join(home, destination), "utf8"), contents, destination);
  }
  for (const legacy of [".pinory", "runtime-home/.cache", "runtime-home/tool-cache"]) {
    assert.equal(existsSync(join(home, legacy)), false, legacy);
  }
  assert.equal(readFileSync(childConfig, "utf8"), "persistent-child-config");
  const post = async (path, body) => {
    const response = await fetch(origin + path, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    const value = await response.json(); assert.equal(response.status, 200, JSON.stringify(value)); return value;
  };
  const create = options => post("/api/agent/new", { cwd: project, provider: "fixture", modelId: "fixture", createOnly: true, ...options });
  const session = await create({});
  assert.equal(requests.length, 0);
  const command = body => post(`/api/agent/${session.sessionId}`, body);
  await command({ type: "set_tools", toolNames: ["read", "powershell", "codemode", "turn_plan"] });
  await command({ type: "prompt", message: "run compiled script" });
  const waitSettled = async id => {
    const limit = Date.now() + 20000;
    for (;;) {
      const state = (await post(`/api/agent/${id}`, { type: "get_state" })).data;
      if (!state.isStreaming && state.pendingMessageCount === 0) return state;
      assert.ok(Date.now() < limit, output); await new Promise(done => setTimeout(done, 50));
    }
  };
  await waitSettled(session.sessionId);
  const rawHistory = (await command({ type: "get_messages" })).data.messages;
  const internalMessages = rawHistory.filter(message => message.role === "system");
  assert.ok(internalMessages.length > 0);
  assert.ok(internalMessages.some(message => Object.keys(message.sections ?? {}).length > 0));
  assert.ok(internalMessages.some(message => message.toolsAdded?.length > 0));
  const state = (await command({ type: "get_state" })).data;
  assert.equal(state.messageCount, rawHistory.length);
  assert.equal(state.internalMessageCount, internalMessages.length);
  assert.ok(state.systemPrompt.length > 0);
  const tools = (await command({ type: "get_tools" })).data.tools;
  assert.ok(tools.some(tool => tool.name === "codemode" && tool.active));
  const projectedHistory = await (await fetch(origin + `/api/sessions/${session.sessionId}`)).json();
  assert.ok(projectedHistory.messagePage.messages.every(message => message.role !== "system"));
  assert.ok(projectedHistory.messagePage.messages.some(message => message.role === "user"));
  assert.ok(projectedHistory.messagePage.messages.some(message => message.role === "assistant"));
  const history = JSON.stringify(rawHistory);
  assert.match(history, /compiled-read-ok/);
  assert.match(history, /native-shell-ok/);
  assert.match(history, /项目目录/);
  assert.doesNotMatch(history, /must-not-be-read/);
  assert.match(history, /nestedCalls/);
  assert.equal(requests.length, 2);
  const events = await fetch(origin + `/api/agent/${session.sessionId}/events`, { signal: AbortSignal.timeout(3000) });
  const reader = events.body.getReader(); let replay = "";
  while (!replay.includes('"type":"agent_settled"')) {
    const chunk = await reader.read(); assert.equal(chunk.done, false); replay += new TextDecoder().decode(chunk.value);
  }
  await reader.cancel();
  assert.match(replay, /message_update/);
  assert.match(replay, /assistantMessageEvent/);
  const noTools = await create({ toolNames: [] });
  await post(`/api/agent/${noTools.sessionId}`, { type: "prompt", message: "plain fixture" });
  await waitSettled(noTools.sessionId);
  assert.equal(requests.length, 3);
  assert.ok(requests[2].messages.filter(message => message.role === "system").every(message =>
    message.content === "" || (Array.isArray(message.content) && message.content.every(block => block.type === "text" && block.text === ""))));
  assert.equal(requests[2].tools, undefined);
  if (verifyUi) {
    const { chromium } = await import("playwright");
    const registered = await post("/api/projects", { path: project, name: "Internal message fixture" });
    let uiSession;
    const chromePath = process.env.PINORY_CHROME_PATH;
    browser = await chromium.launch({ headless: true, ...(chromePath ? { executablePath: chromePath } : {}) });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => route.request().url().startsWith(origin) ||
      route.request().url().startsWith("data:") ? route.continue() : route.abort());
    // The app's dev-port fallback must stay inside this isolated fixture.
    await page.addInitScript(({ origin, projectId }) => {
      localStorage.setItem("pinory.activeProjectId", projectId);
      window.fixtureInternalEvents = [];
      const NativeEventSource = window.EventSource;
      window.EventSource = class extends NativeEventSource {
        constructor(url, options) {
          const target = new URL(url, location.href);
          super(origin + target.pathname + target.search, options);
          this.addEventListener("message", event => {
            const payload = JSON.parse(event.data);
            if (payload.message?.role === "system") window.fixtureInternalEvents.push(payload.type);
          });
        }
      };
    }, { origin, projectId: registered.project.id });
    const chat = page.locator(".message-list");
    const internalRows = chat.locator(".system-message:not(.compact-marker-message)");
    const screenshots = process.argv[2] && !process.argv[2].startsWith("--") ? join(dirname(resolve(process.argv[2])), "screenshots") : undefined;
    const screenshot = async name => {
      if (screenshots) { mkdirSync(screenshots, { recursive: true }); await page.screenshot({ path: join(screenshots, name + ".png") }); }
    };
    await page.goto(origin);
    await page.locator(".send-button").waitFor();
    await page.locator(".new-button").click();
    await page.locator('.composer-tool-button[title="工具预设"]').click();
    await page.locator(".tool-preset-option").filter({ hasText: "完整" }).click();
    const expectedUsers = [];
    for (let turn = 1; turn <= 2; turn++) {
      if (turn === 2) await post(`/api/agent/${uiSession.sessionId}`, { type: "set_tools", toolNames: ["read", "powershell", "turn_plan"] });
      const userText = `streaming fixture ${turn}`;
      expectedUsers.push(userText);
      await page.locator(".composer-body textarea").fill(userText);
      const created = turn === 1 ? page.waitForResponse(response => new URL(response.url()).pathname === "/api/agent/new" &&
        response.request().method() === "POST") : undefined;
      await page.locator(".send-button").click();
      if (created) uiSession = await (await created).json();
      await chat.locator(".streaming-message").filter({ hasText: "ui-stream-start" }).waitFor();
      assert.equal(await internalRows.count(), 0);
      assert.equal(await page.locator(".stop-inline-button").count(), 1);
      if (turn === 1) {
        await screenshot("system-message-streaming");
        await page.reload();
        await chat.locator(".streaming-message").filter({ hasText: "ui-stream-start" }).waitFor();
        assert.equal(await internalRows.count(), 0);
        assert.equal(await page.locator(".stop-inline-button").count(), 1);
      }
      assert.equal(typeof releaseUiReply, "function");
      releaseUiReply();
      await waitSettled(uiSession.sessionId);
      await page.locator(".send-button").waitFor();
      await page.waitForFunction(expected => {
        const messages = [...document.querySelectorAll(".message-list article.message")];
        return messages.length === expected.length * 2 && messages.every((message, index) =>
          message.classList.contains(index % 2 ? "assistant-message" : "user-message") &&
          message.textContent.includes(index % 2 ? "ui-stream-start-done" : expected[index / 2]));
      }, expectedUsers);
      assert.equal(await internalRows.count(), 0);
    }
    const internalEvents = await page.evaluate(() => window.fixtureInternalEvents);
    assert.ok(internalEvents.includes("message_start"), JSON.stringify(internalEvents));
    assert.ok(internalEvents.includes("message_end"), JSON.stringify(internalEvents));
    const uiRaw = (await post(`/api/agent/${uiSession.sessionId}`, { type: "get_messages" })).data.messages;
    assert.ok(uiRaw.filter(message => message.role === "system").length >= 2);
    const beforeReload = await chat.locator("article.message").evaluateAll(messages => messages.map(message =>
      [...message.querySelectorAll(".message-text")].map(block => block.textContent).join("\n")));
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll(".message-list article.message").length === 4);
    assert.deepEqual(await chat.locator("article.message").evaluateAll(messages => messages.map(message =>
      [...message.querySelectorAll(".message-text")].map(block => block.textContent).join("\n"))), beforeReload);
    assert.equal(await internalRows.count(), 0);
    await page.locator('.topbar-text-button[title="提示词"]').click();
    await page.locator(".system-prompt-panel pre").waitFor();
    assert.ok((await page.locator(".system-prompt-panel pre").innerText()).length > 0);
    await screenshot("system-message-refreshed");
    await page.locator('.topbar-text-button[title="提示词"]').click();
    await page.locator('.composer-tool-button[title="工具预设"]').click();
    await page.locator(".tool-preset-desc").waitFor();
    assert.match(await page.locator(".tool-preset-desc").innerText(), /read/);
    await page.locator('.composer-tool-button[title="工具预设"]').click();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await internalRows.count(), 0);
    const mobileMessages = await chat.locator("article.message").evaluateAll(messages => messages.map(message =>
      ({ id: message.dataset.messageId, className: message.className, text: message.textContent })));
    assert.equal(mobileMessages.length, 4, JSON.stringify({ mobileMessages, localModelRequests: requests.length,
      raw: (await post(`/api/agent/${uiSession.sessionId}`, { type: "get_messages" })).data.messages.map(message =>
        ({ role: message.role, timestamp: message.timestamp, entryId: message.entryId, content: message.content })) }));
    await screenshot("system-message-mobile");
    assert.deepEqual(errors, []);
    assert.equal(requests.length, 5);
    await browser.close(); browser = undefined;
  }
  const persisted = readFileSync(session.sessionPath, "utf8");
  assert.match(persisted, /nestedCalls/);
  const report = { piVersion: "1.0.0", compiled: true, nativeWorker: true, powerShellExecuted: true,
    runtimeLayoutMigrated: true, childHomeConfigPreserved: true, installedGlobalToolsPreserved: true,
    directoryGuard: true, sdkMessageUpdate: true, nestedCallsPersisted: true, noToolsSuppressed: true,
    internalSystemMessagesPreserved: true, chatProjectionOmitsSystemMessages: true, piPromptAndToolsReadable: true,
    ...(verifyUi ? { uiStreamingAndReload: true, uiReloadDuringStreaming: true, uiPromptAndToolsReadable: true, uiDesktopAndMobile: true } : {}),
    localModelRequests: requests.length, paidRequests: 0 };
  if (process.argv[2]) writeFileSync(resolve(process.argv[2]), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
} finally {
  releaseUiReply?.();
  if (browser) await browser.close();
  if (child?.exitCode === null) { const exited = once(child, "exit"); child.kill(); await exited; }
  upstream.closeAllConnections(); if (upstream.listening) await new Promise(done => upstream.close(done));
  const target = relative(temporaryBase, home);
  if (!target || target.startsWith("..") || isAbsolute(target) || !target.startsWith("pinory-kernel-runtime-")) throw new Error("Unexpected cleanup path");
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
