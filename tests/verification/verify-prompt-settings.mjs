import { provisionProjects, ownerClient } from "./control-plane.mjs";
let fetch = globalThis.fetch;
// Real packaged host + UI, with isolated data and no model-generation requests.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { build as bundle } from "esbuild";
import { build as buildUi } from "vite";
import { hostUiPlugins } from "../../scripts/host-ui-plugins.mjs";
import { verificationBrowserExecutable } from "./context.mjs";
import { chromium, devices } from "playwright";
import { pathKey } from "../../resources/extension-runtime/path.ts";

const source = resolve(import.meta.dirname, "../.."), root = mkdtempSync(join(tmpdir(), "pinory-prompt-browser-"));
const release = join(root, "release"), home = join(root, "home"), report = resolve(process.argv[2] ?? join(root, "report"));
mkdirSync(report, { recursive: true }); mkdirSync(release); mkdirSync(join(home, ".pi"), { recursive: true });
const runtime = join(root, "runtime"); mkdirSync(runtime);
for (const name of ["node", "python", "git", "browsers", "tools"]) if (existsSync(join(source, "runtime", name)))
  symlinkSync(join(source, "runtime", name), join(runtime, name), process.platform === "win32" ? "junction" : "dir");
const checks = [], errors = [], commands = [], updates = [], settingsReads = [];
let child, browser, page, logs = "";
const check = name => { checks.push(name); console.log("PASS", name); };
const projects = ["a", "b"].map(name => {
  const path = join(root, name); mkdirSync(join(path, ".pi"), { recursive: true });
  return { id: "project-" + createHash("sha256").update(pathKey(path)).digest("hex"), path, name: `Agent ${name}`, summary: "" };
});
const globalFile = join(home, ".pi/AGENTS.md"), projectFile = join(projects[0].path, ".pi/agents.md");
writeFileSync(globalFile, "GLOBAL_ORIGINAL"); writeFileSync(projectFile, "PROJECT_ORIGINAL");
const disabled = Object.fromEntries(readdirSync(join(source, "resources/extensions"), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => [entry.name, { enabled: false }]));
writeFileSync(join(home, ".pi/settings.json"), JSON.stringify({ plugins: { entries: disabled } }));

let origin;
try {
  for (const item of ["resources", "docs/public", "package.json", "README.md"]) cpSync(join(source, item), join(release, item), {
    recursive: true, filter: path => !["vendor", "node_modules", ".pi"].includes(basename(path))
  });
  symlinkSync(join(source, "node_modules"), join(release, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  const bundleOptions = { bundle: true, platform: "node", target: "node22", format: "esm", packages: "external", logLevel: "warning" };
  await bundle({ ...bundleOptions, entryPoints: { "control-plane": join(source, "app/core/control-plane/index.ts"), server: join(source, "app/server/server.ts"), "background-store": join(source, "app/core/extension-background-store-worker.ts") }, outdir: join(release, "build/server") });
  await bundle({ ...bundleOptions, entryPoints: { "security-worker": join(source, "app/core/security/worker-entry.ts") }, splitting: true, chunkNames: "worker-[name]-[hash]", outdir: join(release, "build/server") });
  await buildUi({ configFile: false, root: source, plugins: hostUiPlugins(), logLevel: "warn", build: { outDir: join(release, "dist"), emptyOutDir: true } });
  check("Production frontend and server build successfully");
  await provisionProjects(home, projects.map(project => ({ ...project, executionMode: "host-unrestricted" })), release);
  const socket = createServer(); socket.listen(0, "127.0.0.1"); await once(socket, "listening");
  const port = socket.address().port; await new Promise(done => socket.close(done)); origin = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [join(release, "build/server/server.js")], { cwd: release, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "production", PINORY_HOME: home, PINORY_RUNTIME_HOME: join(root, "runtime-home"), PINORY_CACHE_DIR: join(root, "cache"),
      PINORY_RUNTIME_DIR: runtime, PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" } });
  child.stdout.on("data", data => { logs += data; }); child.stderr.on("data", data => { logs += data; });
  const deadline = Date.now() + 40000;
  for (;;) {
    try { if ((await fetch(origin + "/api/auth/status", { signal: AbortSignal.timeout(1000) })).ok) break; } catch {}
    assert.ok(child.exitCode === null && Date.now() < deadline, logs || "Host startup timed out"); await delay(100);
  }
  fetch = await ownerClient(origin);
  browser = await chromium.launch({ headless: true, executablePath: verificationBrowserExecutable() });
  async function visit(options = {}, mobile = false) {
    const context = await browser.newContext({ ...options, locale: "zh-CN" });
  await fetch.addBrowserSession(context);
    page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      if (request.method() === "POST" && request.url().includes("/command")) commands.push(request.postDataJSON());
      if (request.method() === "PATCH" && request.url().endsWith("/api/prompt-settings")) updates.push(request.postDataJSON());
      if (request.method() === "GET" && request.url().includes("/api/prompt-settings?")) settingsReads.push(request.url());
    });
    await page.addInitScript(({ id, mobile }) => {
      localStorage.setItem("pinory.activeProjectId", id);
      if (mobile) Object.defineProperty(navigator, "standalone", { configurable: true, get: () => true });
    }, { id: projects[0].id, mobile });
    const readCount = settingsReads.length;
    await page.goto(origin);
    if (mobile) await page.getByRole("button", { name: "打开设置导航", exact: true }).click();
    await page.locator(".sidebar-footer").getByRole("button", { name: "设置", exact: true }).click();
    assert.equal(settingsReads.length, readCount, "prompt editing must not add requests to workspace startup");
    await page.locator(".sidebar-footer").getByRole("button", { name: "Agent", exact: true }).click();
    await page.getByRole("button", { name: "公共规则", exact: true }).click();
    await page.getByRole("button", { name: "公共工作规则", exact: true }).waitFor();
    return page;
  }
  page = await visit({ viewport: { width: 1440, height: 1000 } });
  const dialog = page.locator(".settings-page"), editor = dialog.getByRole("textbox", { name: "公共工作规则", exact: true });
  const scope = dialog.getByRole("combobox", { name: "规则适用范围", exact: true });
  assert.deepEqual(await scope.locator("option").allTextContents(), ["当前项目", "全局"]);
  assert.equal(await dialog.locator("textarea").count(), 0);
  assert.equal(await dialog.locator(".prompt-settings > .prompt-note").count(), 0);
  assert.equal(await dialog.locator('.prompt-row[aria-expanded="true"]').count(), 0);
  assert.equal(await dialog.locator(".prompt-row").count(), 3);
  assert.equal(await dialog.getByRole("button", { name: "规则预览", exact: true }).count(), 0);
  assert.equal(await dialog.locator(".prompt-back").count(), 0);
  const overviewBox = await dialog.boundingBox(); assert.ok(overviewBox.height > 760, "Settings fill the workspace instead of a fixed dialog");
  const footerBox = await dialog.locator(".settings-page-footer").boundingBox();
  async function stableDialog() {
    const current = await dialog.boundingBox();
    for (const key of ["x", "y", "width", "height"]) assert.ok(Math.abs(current[key] - overviewBox[key]) < 1, JSON.stringify({ before: overviewBox, current }));
    const footer = await dialog.locator(".settings-page-footer").boundingBox();
    assert.ok(Math.abs(footer.y - footerBox.y) < 1, JSON.stringify({ before: footerBox, current: footer }));
  }
  await page.screenshot({ path: join(report, "desktop-default.png") });
  check("Settings label scope as Global and use a workspace page with collapsed rows");
  async function editRule(kind) {
    const toggle = dialog.getByRole("button", { name: kind, exact: true });
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    await dialog.getByRole("textbox", { name: kind, exact: true }).waitFor();
    assert.equal(await dialog.locator("textarea").count(), 1);
    assert.equal(await dialog.locator('.prompt-row[aria-expanded="true"]').count(), 1);
    assert.equal(await dialog.locator(".prompt-preview-content").count(), 0);
    await stableDialog();
  }
  await editRule("公共工作规则");
  assert.equal(await dialog.locator(".prompt-editor-title .prompt-note").count(), 0);
  assert.ok((await dialog.locator(".prompt-panel > p.prompt-note").innerText()).includes("只编辑当前范围"));
  assert.ok((await dialog.getByRole("button", { name: "公共工作规则", exact: true }).innerText()).includes("当前项目"));
  assert.equal((await dialog.locator(".prompt-settings").innerText()).includes("删除"), false);
  assert.equal(await dialog.locator(".prompt-file-info > code").isVisible(), true);
  assert.equal(await dialog.locator(".prompt-file-info > code").innerText(), ".pi/AGENTS.md");
  assert.equal(await dialog.locator(".prompt-file-info > summary").count(), 0);
  await page.screenshot({ path: join(report, "desktop.png") });
  assert.equal(await editor.inputValue(), "PROJECT_ORIGINAL");
  assert.equal(await dialog.getByRole("button", { name: "保存设置", exact: true }).count(), 1);
  await editor.fill("PROJECT_DRAFT");
  await dialog.getByRole("button", { name: "公共工作规则", exact: true }).click();
  assert.equal(await dialog.locator("textarea").count(), 0);
  await stableDialog();
  await editRule("基础系统规则");
  await editRule("公共工作规则");
  assert.equal(await editor.inputValue(), "PROJECT_DRAFT");
  await scope.selectOption("global");
  assert.ok((await dialog.locator(".prompt-panel > p.prompt-note").innerText()).includes("只编辑当前范围"));
  assert.equal(await editor.inputValue(), "GLOBAL_ORIGINAL"); await editor.fill("GLOBAL_DRAFT");
  await dialog.getByRole("navigation", { name: "设置页面导航" }).getByRole("button", { name: "权限", exact: true }).click(); await dialog.getByRole("navigation", { name: "设置页面导航" }).getByRole("button", { name: "Agent", exact: true }).click();
  assert.equal(await scope.inputValue(), "global"); assert.equal(await editor.inputValue(), "GLOBAL_DRAFT");
  await scope.selectOption("project");
  assert.equal(await editor.inputValue(), "PROJECT_DRAFT");
  assert.equal(updates.length, 0);
  check("Inline collapse, switching sections and project/global or permissions pages retain drafts without saving");
  const save = async () => {
    const saved = page.waitForResponse(response => response.request().method() === "PATCH" && response.url().endsWith("/api/prompt-settings"));
    await dialog.getByRole("button", { name: "保存设置", exact: true }).click();
    const response = await saved; assert.equal(response.status(), 200, await response.text());
    await dialog.getByText("已保存，下一轮回答生效。", { exact: true }).waitFor();
  };
  await save(); assert.equal(updates[0].changes.length, 2);
  assert.equal(readFileSync(projectFile, "utf8"), "PROJECT_DRAFT"); assert.equal(readFileSync(globalFile, "utf8"), "GLOBAL_DRAFT");
  check("One footer Save writes both scopes through the host and preserves lowercase files");
  await editor.fill("");
  assert.equal(await editor.inputValue(), "");
  assert.ok((await dialog.getByRole("button", { name: "公共工作规则", exact: true }).innerText()).includes("保存后留空"));
  await save(); assert.equal(existsSync(projectFile), false);
  assert.equal(await editor.inputValue(), "");
  assert.ok((await dialog.getByRole("button", { name: "公共工作规则", exact: true }).innerText()).includes("本层未设置"));
  await dialog.getByText("查看上层规则（只读）", { exact: true }).click();
  assert.ok((await dialog.locator("details pre").innerText()).includes("GLOBAL_DRAFT"));
  await page.screenshot({ path: join(report, "desktop-inherited.png") });
  const savesBeforeViewing = updates.length;
  await dialog.getByRole("button", { name: "公共工作规则", exact: true }).click();
  await editRule("公共工作规则");
  await editor.fill("");
  assert.equal(await editor.inputValue(), "");
  assert.equal(await dialog.getByRole("button", { name: "保存设置", exact: true }).isDisabled(), true);
  await page.waitForFunction(() => document.querySelector(".prompt-panel textarea")?.value === "");
  assert.equal(updates.length, savesBeforeViewing);
  assert.equal(existsSync(projectFile), false);
  assert.equal(await editor.inputValue(), "");
  check("Cleared layers stay empty; readonly upper-layer previews and no-op Save never copy rules");
  await editor.fill("PROJECT_ADDITION"); await save();
  assert.equal(readFileSync(projectFile, "utf8"), "PROJECT_ADDITION");
  assert.equal(updates.at(-1).changes.length, 1);
  assert.equal(updates.at(-1).changes[0].scope, "project");
  assert.equal(readFileSync(globalFile, "utf8"), "GLOBAL_DRAFT");
  await editor.fill(""); await save();
  check("Editing a project layer saves only its own addition and preserves global rules");
  await scope.selectOption("global"); await editor.fill(" \n\t"); await save();
  assert.equal(existsSync(globalFile), false);
  assert.equal(await editor.inputValue(), "");
  assert.ok((await dialog.getByRole("button", { name: "公共工作规则", exact: true }).innerText()).includes("未设置"));
  check("Whitespace global save deletes its file; builtin public rules are also empty");
  await scope.selectOption("project"); await editRule("基础系统规则");
  await dialog.getByRole("textbox", { name: "基础系统规则", exact: true }).fill("SYSTEM_REPLACEMENT");
  await editRule("补充系统规则");
  await dialog.getByRole("textbox", { name: "补充系统规则", exact: true }).fill("APPEND_ADDITION");
  await save();
  assert.equal(readFileSync(join(projects[0].path, ".pi/SYSTEM.md"), "utf8"), "SYSTEM_REPLACEMENT");
  assert.equal(readFileSync(join(projects[0].path, ".pi/APPEND_SYSTEM.md"), "utf8"), "APPEND_ADDITION");
  assert.equal(existsSync(join(projects[1].path, ".pi/SYSTEM.md")), false);
  await editRule("基础系统规则");
  assert.equal(await dialog.getByRole("textbox", { name: "基础系统规则", exact: true }).inputValue(), "SYSTEM_REPLACEMENT");
  await stableDialog();
  check("Saved system rules appear directly in the editor; all rules share Save without moving the page or footer");
  await editRule("公共工作规则");
  await editor.fill("UNSAVED_DRAFT");
  writeFileSync(projectFile, "EXTERNAL_CHANGE");
  const rejected = page.waitForResponse(response => response.request().method() === "PATCH" && response.url().endsWith("/api/prompt-settings"));
  await dialog.getByRole("button", { name: "保存设置", exact: true }).click();
  assert.equal((await rejected).status(), 409); await dialog.getByRole("alert").filter({ hasText: "其它位置修改" }).waitFor();
  assert.equal(await editor.inputValue(), "UNSAVED_DRAFT"); assert.equal(readFileSync(projectFile, "utf8"), "EXTERNAL_CHANGE");
  check("Concurrent external edits are protected; failed saves retain the user's draft");
  const files = (await (await page.request.get(origin + "/api/prompt-settings?projectId=" + projects[0].id)).json()).files;
  const malicious = await page.request.patch(origin + "/api/prompt-settings", { data: { projectId: projects[0].id, changes: [{ ...files[0], content: "replace builtin" }] } });
  assert.equal(malicious.status(), 400);
  const absent = await page.request.get(origin + "/api/prompt-settings?projectId=missing"); assert.equal(absent.status(), 404);
  check("Host rejects builtin edits and unknown projects");
  await page.context().close();
  page = await visit({ ...devices["iPhone 13"], viewport: { width: 390, height: 844 } }, true);
  const phoneDialog = page.locator(".settings-page");
  const phoneBounds = await phoneDialog.boundingBox();
  const overflow = await phoneDialog.evaluate(node => ({ width: node.clientWidth, scroll: node.scrollWidth })); assert.ok(overflow.scroll <= overflow.width + 1, JSON.stringify(overflow));
  assert.equal(await phoneDialog.getByRole("button", { name: "保存设置", exact: true }).isVisible(), true);
  await page.screenshot({ path: join(report, "iphone-default.png") });
  const phoneToggle = phoneDialog.getByRole("button", { name: "公共工作规则", exact: true });
  await phoneToggle.click();
  assert.equal(await phoneDialog.getByRole("textbox", { name: "公共工作规则", exact: true }).inputValue(), "EXTERNAL_CHANGE");
  const expandedOverflow = await phoneDialog.evaluate(node => ({ width: node.clientWidth, scroll: node.scrollWidth })); assert.ok(expandedOverflow.scroll <= expandedOverflow.width + 1, JSON.stringify(expandedOverflow));
  const phoneFooter = await phoneDialog.getByRole("button", { name: "保存设置", exact: true }).boundingBox();
  assert.ok(phoneFooter.y >= 0 && phoneFooter.y + phoneFooter.height <= 844, JSON.stringify(phoneFooter));
  assert.deepEqual(await phoneDialog.boundingBox(), phoneBounds);
  await page.screenshot({ path: join(report, "iphone.png") });
  await phoneToggle.click();
  assert.equal(await phoneToggle.getAttribute("aria-expanded"), "false");
  assert.equal(await phoneDialog.locator("textarea").count(), 0);
  assert.deepEqual(await phoneDialog.boundingBox(), phoneBounds);
  assert.deepEqual(await phoneDialog.getByRole("button", { name: "保存设置", exact: true }).boundingBox(), phoneFooter);
  check("iPhone Web App simulation keeps page bounds and Save stable through inline expand/collapse");
  assert.equal(commands.some(command => ["prompt", "steer", "follow_up", "compact"].includes(command.type)), false);
  assert.deepEqual(errors, []);
  check("Settings interactions produce no frontend errors or model-generation requests");
  writeFileSync(join(report, "result.json"), JSON.stringify({ passed: true, checks, errors, modelGenerationRequests: 0, saveRequests: updates.length }, null, 2));
} catch (error) {
  await page?.screenshot({ path: join(report, "failure.png") }).catch(() => {});
  writeFileSync(join(report, "result.json"), JSON.stringify({ passed: false, checks, errors, error: String(error), page: await page?.locator("body").innerText().catch(() => ""), logs: logs.slice(-6000) }, null, 2));
  throw error;
} finally {
  await browser?.close();
  if (child && child.exitCode === null) { const exit = once(child, "exit"); child.kill(); await exit; }
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
