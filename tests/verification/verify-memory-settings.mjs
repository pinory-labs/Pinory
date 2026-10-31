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
import vue from "@vitejs/plugin-vue";
import { chromium } from "playwright";
import { verificationReport, verificationTemp } from "./context.mjs";

const source = resolve(import.meta.dirname, "../.."), root = mkdtempSync(join(verificationTemp(), "memory-settings-"));
const release = join(root, "release"), home = join(root, "home"), project = join(home, "project");
const outputArg = process.argv.indexOf("--output"), output = outputArg < 0 ? verificationReport("memory-settings.json") : resolve(process.argv[outputArg + 1]);
const checks = [], errors = [], apiCalls = [];
let child, browser, logs = "", origin;
const check = label => { checks.push(label); console.log("PASS", label); };
const json = path => JSON.parse(readFileSync(path, "utf8"));
try {
  mkdirSync(release); mkdirSync(join(home, ".pi"), { recursive: true }); mkdirSync(join(project, ".pi"), { recursive: true });
  for (const item of ["resources", "docs", "package.json", "README.md"]) cpSync(join(source, item), join(release, item), {
    recursive: true, filter: path => !["vendor", "node_modules", ".pi"].includes(basename(path))
  });
  symlinkSync(join(source, "node_modules"), join(release, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  const options = { bundle: true, platform: "node", target: "node22", format: "esm", packages: "external", logLevel: "warning" };
  await bundle({ ...options, entryPoints: { server: join(source, "app/server/server.ts"), "background-store": join(source, "app/core/extension-background-store-worker.ts") }, outdir: join(release, "build/server") });
  await bundle({ ...options, entryPoints: { "security-worker": join(source, "app/core/security/worker-entry.ts") }, splitting: true,
    chunkNames: "worker-[name]-[hash]", outdir: join(release, "build/server") });
  await buildUi({ configFile: false, root: source, plugins: [vue()], logLevel: "warn", build: { outDir: join(release, "dist"), emptyOutDir: true } });
  assert.equal(existsSync(join(release, "app")), false);
  const pluginEntries = Object.fromEntries(readdirSync(join(release, "resources/extensions"), { withFileTypes: true }).filter(item => item.isDirectory()).map(item => [item.name, { enabled: false }]));
  pluginEntries["pinory-memory"].config = { everyRounds: 15, idleMinutes: 7 };
  const globalFile = join(home, ".pi/settings.json"), globalText = JSON.stringify({ plugins: { entries: pluginEntries }, apps: { entries: { "pinory-tasks": { config: { maxDuePerTick: 3 } } } } });
  writeFileSync(globalFile, globalText);
  writeFileSync(join(home, ".pi/web-auth.json"), JSON.stringify({ mode: "none" }));
  const projectFile = join(project, ".pi/settings.json");
  writeFileSync(projectFile, JSON.stringify({ pinory: { approvalMode: "trusted" }, plugins: { entries: { "pinory-memory": { config: { idleMinutes: 8 } } } } }));
  writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: [{ id: "memory-test", name: "Memory test", path: project, summary: "Verification" }] }));
  const socket = createServer(); socket.listen(0, "127.0.0.1"); await once(socket, "listening");
  const port = socket.address().port; await new Promise(done => socket.close(done)); origin = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [join(release, "build/server/server.js")], { cwd: release, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "production", PINORY_HOME: home, PINORY_RUNTIME_HOME: join(root, "runtime-home"),
      PINORY_RUNTIME_DIR: process.env.PINORY_RUNTIME_DIR ?? dirname(dirname(process.execPath)), PINORY_CACHE_DIR: join(root, "cache"),
      PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" } });
  child.stdout.on("data", chunk => { logs += chunk; }); child.stderr.on("data", chunk => { logs += chunk; });
  const deadline = Date.now() + 30000;
  for (;;) {
    try { if ((await (await fetch(origin + "/api/health", { signal: AbortSignal.timeout(1000) })).json()).ok) break; } catch {}
    assert.ok(child.exitCode === null && Date.now() < deadline, logs || "Server did not start"); await delay(50);
  }
  browser = await chromium.launch({ headless: true, ...(process.env.PINORY_BROWSER_QA_EXECUTABLE ? { executablePath: process.env.PINORY_BROWSER_QA_EXECUTABLE } : {}) });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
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
  await frame.getByRole("textbox", { name: "当前项目记忆", exact: true }).waitFor();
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
  await frame.getByRole("textbox", { name: "当前项目记忆", exact: true }).fill("项目事实草稿");
  await frame.getByRole("combobox", { name: "记忆内容范围" }).selectOption("global");
  await frame.getByRole("textbox", { name: "跨项目共享记忆", exact: true }).fill("共享环境事实");
  await saveMemory("global");
  await frame.getByText("记忆已保存", { exact: true }).waitFor();
  await frame.getByRole("combobox", { name: "记忆内容范围" }).selectOption("project");
  assert.equal(await frame.getByRole("textbox", { name: "当前项目记忆", exact: true }).inputValue(), "项目事实草稿");
  await saveMemory("project");
  assert.equal(readFileSync(join(project, ".pi/data/plugin.pinory-memory/MEMORY.md"), "utf8"), "项目事实草稿\n");
  assert.equal(readFileSync(join(home, ".pi/data/plugin.pinory-memory/MEMORY.md"), "utf8"), "共享环境事实\n");
  await frame.getByRole("tab", { name: "待确认", exact: true }).click(); await frame.getByText("暂时没有需要确认的修改。", { exact: true }).waitFor();
  await frame.getByRole("tab", { name: "历史与记录", exact: true }).click(); await frame.getByRole("heading", { name: "当前项目的整理记录", exact: true }).waitFor();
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
  assert.deepEqual(errors, []); assert.ok(apiCalls.some(call => call.action === "save"));
  writeFileSync(output, JSON.stringify({ passed: true, checks, errors, memoryApiCalls: apiCalls.map(({ action, scope }) => ({ action, scope })), modelCalls: 0 }, null, 2) + "\n");
} catch (error) {
  console.error(logs); throw error;
} finally {
  await browser?.close();
  if (child?.exitCode === null) { const exited = once(child, "exit"); child.kill(); await Promise.race([exited, delay(5000)]); if (child.exitCode === null) { child.kill("SIGKILL"); await exited; } }
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
