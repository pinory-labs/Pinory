import { provisionProjects, ownerClient } from "./control-plane.mjs";
let fetch = globalThis.fetch;
// Isolated release and real browser: no user configuration, sessions or models.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build as bundle } from "esbuild";
import { build as buildUi } from "vite";
import { hostUiPlugins } from "../../scripts/host-ui-plugins.mjs";
import { chromium } from "playwright";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { verificationReport, verificationTemp, verificationBrowserExecutable } from "./context.mjs";

const source = resolve(import.meta.dirname, "../.."), root = mkdtempSync(join(verificationTemp(), "memory-settings-"));
const release = join(root, "release"), home = join(root, "home"), project = join(home, "project");
const outputArg = process.argv.indexOf("--output"), output = outputArg < 0 ? verificationReport("memory-settings.json") : resolve(process.argv[outputArg + 1]);
const checks = [], errors = [], apiCalls = [];
let child, browser, logs = "", origin;
const check = label => { checks.push(label); console.log("PASS", label); };
const json = path => JSON.parse(readFileSync(path, "utf8"));
try {
  mkdirSync(release); mkdirSync(join(home, ".pi"), { recursive: true }); mkdirSync(join(project, ".pi"), { recursive: true });
  for (const item of ["resources", "docs/public", "package.json", "README.md"]) cpSync(join(source, item), join(release, item), {
    recursive: true, filter: path => !["vendor", "node_modules", ".pi"].includes(basename(path))
  });
  symlinkSync(join(source, "node_modules"), join(release, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  const options = { bundle: true, platform: "node", target: "node22", format: "esm", packages: "external", logLevel: "warning" };
  await bundle({ ...options, entryPoints: { "control-plane": join(source, "app/core/control-plane/index.ts"), server: join(source, "app/server/server.ts"), "background-store": join(source, "app/core/extension-background-store-worker.ts") }, outdir: join(release, "build/server") });
  await bundle({ ...options, entryPoints: { "project-extension-worker": join(source, "app/core/extension-project-worker-entry.ts") }, outdir: join(release, "build/server") });
  await bundle({ ...options, entryPoints: { "security-worker": join(source, "app/core/security/worker-entry.ts") }, splitting: true,
    outExtension: { ".js": ".mjs" }, chunkNames: "worker-[name]-[hash]", outdir: join(release, "build/server") });
  await buildUi({ configFile: false, root: source, plugins: hostUiPlugins(), logLevel: "warn", build: { outDir: join(release, "dist"), emptyOutDir: true } });
  assert.equal(existsSync(join(release, "app")), false);
  const pluginEntries = Object.fromEntries(readdirSync(join(release, "resources/extensions"), { withFileTypes: true }).filter(item => item.isDirectory()).map(item => [item.name, { enabled: false }]));
  pluginEntries["pinory-memory"].config = { everyRounds: 15, idleMinutes: 7 };
  const globalFile = join(home, ".pi/settings.json"), globalText = JSON.stringify({ plugins: { entries: pluginEntries }, apps: { entries: { "pinory-tasks": { config: { maxDuePerTick: 3 } } } } });
  writeFileSync(globalFile, globalText);
  const projectFile = join(project, ".pi/settings.json");
  writeFileSync(projectFile, JSON.stringify({ pinory: { approvalMode: "trusted" }, plugins: { entries: { "pinory-memory": { config: { idleMinutes: 8 } } } } }));
  await provisionProjects(home, [{ id: "memory-test", name: "Memory test", path: project, summary: "Verification", executionMode: "host-unrestricted" }], release);
  const socket = createServer(); socket.listen(0, "127.0.0.1"); await once(socket, "listening");
  const port = socket.address().port; await new Promise(done => socket.close(done)); origin = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [join(release, "build/server/server.js")], { cwd: release, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "production", PINORY_HOME: home, PINORY_RUNTIME_HOME: join(root, "runtime-home"),
      PINORY_RUNTIME_DIR: process.env.PINORY_RUNTIME_DIR ?? dirname(dirname(process.execPath)), PINORY_CACHE_DIR: join(root, "cache"),
      PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" } });
  child.stdout.on("data", chunk => { logs += chunk; }); child.stderr.on("data", chunk => { logs += chunk; });
  const deadline = Date.now() + 30000;
  for (;;) {
    try { if ((await (await fetch(origin + "/api/auth/status", { signal: AbortSignal.timeout(1000) })).json()).required) break; } catch {}
    assert.ok(child.exitCode === null && Date.now() < deadline, logs || "Server did not start"); await delay(50);
  }
  fetch = await ownerClient(origin);
  browser = await chromium.launch({ headless: true, executablePath: verificationBrowserExecutable() });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
  await fetch.addBrowserSession(page.context());
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (request.url().endsWith("/api/plugin-api")) apiCalls.push(request.postDataJSON()); });
  await page.goto(origin); await page.locator(".sidebar-footer").getByRole("button", { name: "扩展", exact: true }).click();
  const dialog = page.locator(".extension-settings-dialog"), categories = dialog.getByRole("navigation", { name: "扩展分类" });
  await categories.getByRole("button", { name: "插件", exact: true }).click();
  await dialog.locator(".manager-list").getByRole("button", { name: "记忆", exact: true }).click();
  await dialog.getByText("启用并保存后可使用插件面板。", { exact: true }).waitFor();
  assert.equal(await dialog.locator("iframe").count(), 0); assert.equal(apiCalls.length, 0);
  assert.deepEqual(await dialog.locator(".extension-toggle-group .skill-toggle em").allTextContents(), ["后台运行", "启用"]);
  assert.equal(await dialog.locator(".extension-config-head .skill-scope-tabs").count(), 0);
  check("Disabled memory retains its form without loading a failing business panel; switch order and single project configuration are correct");
  const field = label => dialog.locator(".plugin-config-field").filter({ has: page.locator("strong", { hasText: label }) }).locator("input[type=number]");
  assert.equal(await field("每聊多少轮整理一次").inputValue(), "15");
  // Advanced fields are hidden until explicitly requested.
  await dialog.getByRole("button", { name: "显示高级配置", exact: true }).click();
  assert.equal(await field("停止聊天多久后开始整理").inputValue(), "8");
  await field("每聊多少轮整理一次").fill("20");
  let transientFailures = 0;
  await page.route("**/api/plugin-api", async route => {
    if (route.request().postDataJSON()?.action === "status" && transientFailures++ === 0) {
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Extension unavailable: plugin:pinory-memory" }) });
    } else await route.continue();
  });
  await dialog.locator(".extension-toggle-group").getByRole("button", { name: "启用", exact: true }).click();
  await dialog.locator(".settings-page-footer .dialog-save-button").click();
  const frame = page.frameLocator('iframe[title="插件配置面板"]');
  await frame.locator("#status").filter({ hasText: "Extension unavailable" }).waitFor();
  await frame.getByRole("textbox", { name: "当前 Agent 记忆", exact: true }).waitFor();
  assert.equal(await frame.locator("#status").isVisible(), false, "recovery must clear a stale connection failure without a page reload");
  assert.deepEqual(json(projectFile).plugins.entries["pinory-memory"], { enabled: true, config: { everyRounds: 20, idleMinutes: 8 } });
  assert.equal(readFileSync(globalFile, "utf8"), globalText);
  check("The real form displays layered values and saves only project differences without rewriting global defaults");
  check("A transient unavailable response recovers through the real API and clears its stale error without a browser refresh");
  const saveMemory = async scope => {
    const saved = page.waitForResponse(response => response.url().endsWith("/api/plugin-api")
      && response.request().postDataJSON()?.action === "save" && response.request().postDataJSON()?.scope === scope);
    await frame.getByRole("button", { name: "保存记忆", exact: true }).click();
    const response = await saved; assert.equal(response.status(), 200, await response.text());
    await frame.getByRole("button", { name: "保存记忆", exact: true }).waitFor();
  };
  const defaultAgent = await frame.getByRole("combobox", { name: "所属 Agent" }).inputValue();
  const agentResponse = await fetch(origin + "/api/agents?projectId=memory-test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Memory second", description: "Separate memory verification" }) });
  assert.equal(agentResponse.status, 201, await agentResponse.clone().text());
  const secondAgent = (await agentResponse.json()).agent.id;
  await frame.getByRole("textbox", { name: "当前 Agent 记忆", exact: true }).fill("甲的未保存草稿");
  await frame.getByRole("button", { name: "刷新", exact: true }).click();
  await frame.locator(`#memoryAgent option[value="${secondAgent}"]`).waitFor({ state: "attached" });
  const chooseAgent = async id => {
    const status = page.waitForResponse(response => response.url().endsWith("/api/plugin-api") && response.request().postDataJSON()?.action === "status" && response.request().postDataJSON()?.agentId === id);
    await frame.getByRole("combobox", { name: "所属 Agent" }).selectOption(id);
    assert.equal((await status).status(), 200);
    await frame.getByRole("combobox", { name: "所属 Agent" }).waitFor({ state: "visible" });
    await frame.locator('#memoryAgent:not([disabled])').waitFor();
  };
  await chooseAgent(secondAgent);
  await frame.getByRole("textbox", { name: "当前 Agent 记忆", exact: true }).fill("乙的专属事实");
  await saveMemory("agent");
  await chooseAgent(defaultAgent);
  await frame.getByRole("textbox", { name: "当前 Agent 记忆", exact: true }).filter({ hasNotText: "乙的专属事实" }).waitFor();
  await frame.locator('textarea[aria-label="当前 Agent 记忆"]').evaluate(async element => {
    const deadline = Date.now() + 5000;
    while (element.value !== "甲的未保存草稿") { if (Date.now() > deadline) throw Error("Agent draft was lost"); await new Promise(done => setTimeout(done, 20)); element = document.querySelector('textarea[aria-label="当前 Agent 记忆"]'); }
  });
  await saveMemory("agent");
  assert.equal(readFileSync(join(project, `.pi/data/plugin.pinory-memory/agents/${defaultAgent}/MEMORY.md`), "utf8"), "甲的未保存草稿\n");
  assert.equal(readFileSync(join(project, `.pi/data/plugin.pinory-memory/agents/${secondAgent}/MEMORY.md`), "utf8"), "乙的专属事实\n");
  check("Real memory panel isolates two Agents and restores unsaved Agent drafts without crossing identity");
  await frame.getByRole("combobox", { name: "记忆内容范围" }).selectOption("project");
  await frame.getByRole("textbox", { name: "当前项目记忆", exact: true }).fill("项目事实草稿");
  await frame.getByRole("combobox", { name: "记忆内容范围" }).selectOption("global");
  await frame.getByRole("textbox", { name: "本机公共记忆", exact: true }).fill("共享环境事实");
  await saveMemory("global");
  await frame.getByText("记忆已保存", { exact: true }).waitFor();
  await frame.getByRole("combobox", { name: "记忆内容范围" }).selectOption("project");
  assert.equal(await frame.getByRole("textbox", { name: "当前项目记忆", exact: true }).inputValue(), "项目事实草稿");
  await saveMemory("project");
  assert.equal(readFileSync(join(project, ".pi/data/plugin.pinory-memory/MEMORY.md"), "utf8"), "项目事实草稿\n");
  assert.equal(readFileSync(join(home, ".pi/data/plugin.pinory-memory/MEMORY.md"), "utf8"), "共享环境事实\n");
  await frame.getByRole("tab", { name: "待确认", exact: true }).click(); await frame.getByText("暂时没有需要确认的修改。", { exact: true }).waitFor();
  await frame.getByRole("tab", { name: "历史与记录", exact: true }).click(); await frame.getByRole("heading", { name: "当前 Agent 的整理记录", exact: true }).waitFor();
  check("Production memory API and Worker persist both memory files; switching content preserves drafts, pending and history stay project-bound");
  await categories.getByRole("button", { name: "应用", exact: true }).click();
  await dialog.locator(".manager-list").getByRole("button", { name: "任务", exact: true }).click();
  assert.deepEqual(await dialog.locator(".extension-toggle-group .skill-toggle em").allTextContents(), ["后台运行", "启用"]);
  assert.equal(await dialog.locator(".extension-config-head .skill-scope-tabs").count(), 0);
  await dialog.getByRole("button", { name: "显示高级配置", exact: true }).click();
  assert.equal(await field("每次最多触发任务数").inputValue(), "3");
  await field("每次最多触发任务数").fill("5");
  const appSaved = page.waitForResponse(response => response.url().endsWith("/api/apps/settings") && response.request().method() === "POST");
  await dialog.locator(".settings-page-footer .dialog-save-button").click();
  const appResponse = await appSaved; assert.equal(appResponse.status(), 200, await appResponse.text());
  assert.deepEqual(appResponse.request().postDataJSON().patches, [{ packageId: "pinory-tasks", scope: "project", config: { maxDuePerTick: 5, displayTriggeredMessages: true, dryRun: false } }]);
  assert.deepEqual(json(projectFile).apps.entries["pinory-tasks"], { config: { maxDuePerTick: 5 } });
  assert.equal(readFileSync(globalFile, "utf8"), globalText);
  check("App and plugin settings use the same switch order and layered form; both save only project differences");
  // Persist native Pi messages, then exercise the real HTTP reader, aggregation
  // and React summary. No model or fabricated server response participates.
  const manager = SessionManager.create(project, join(project, ".pi/agents", defaultAgent, "sessions"));
  const reply = (cacheStatus, input, cacheRead) => ({ role: "assistant", content: [{ type: "text", text: "Cache coverage verification" }],
    api: "openai-completions", provider: "fixture", model: "fixture", stopReason: "stop", timestamp: Date.now(),
    usage: { input, output: 2, cacheRead, cacheWrite: 0, cacheStatus, totalTokens: input + cacheRead + 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  manager.appendMessage({ role: "user", content: "Known cache usage", timestamp: Date.now() });
  manager.appendMessage(reply("reported", 20, 80));
  manager.appendMessage({ role: "user", content: "Provider omitted cache usage", timestamp: Date.now() });
  manager.appendMessage(reply("unknown", 100, 0));
  await page.reload();
  await page.locator(".topbar-token-summary").getByText("80%", { exact: true }).waitFor();
  await page.locator(".topbar-token-summary").click();
  const missing = page.locator(".topbar-token-breakdown-list > span").filter({ hasText: "缓存统计缺失" });
  assert.match(await missing.innerText(), /1 次/);
  await page.locator(".topbar-token-summary").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => matchMedia("(max-width: 980px)").matches);
  const alignment = await page.locator(".topbar-token-summary").evaluate(element => {
    const summary = element.getBoundingClientRect(), parent = element.parentElement.getBoundingClientRect();
    const next = element.parentElement.nextElementSibling?.getBoundingClientRect();
    return { rightGap: parent.right - summary.right, leftGap: summary.left - parent.left, buttonGap: next ? next.left - summary.right : null };
  });
  assert.ok(Math.abs(alignment.rightGap) < 2, JSON.stringify(alignment));
  assert.ok(alignment.buttonGap >= 8 && alignment.buttonGap <= 24, JSON.stringify(alignment));
  await page.screenshot({ path: join(dirname(output), "cache-mobile.png") });
  check("Real session cache summary retains 80% from reported usage, lists one missing record, and aligns right on mobile");
  assert.deepEqual(errors, []); assert.ok(apiCalls.some(call => call.action === "save"));
  writeFileSync(output, JSON.stringify({ passed: true, checks, errors, memoryApiCalls: apiCalls.map(({ action, scope }) => ({ action, scope })), modelCalls: 0 }, null, 2) + "\n");
} catch (error) {
  console.error(logs); throw error;
} finally {
  await browser?.close();
  if (child?.exitCode === null) { const exited = once(child, "exit"); child.kill(); await Promise.race([exited, delay(5000)]); if (child.exitCode === null) { child.kill("SIGKILL"); await exited; } }
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
