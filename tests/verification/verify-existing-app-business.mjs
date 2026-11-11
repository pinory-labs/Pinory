// Real installed UI/SDK/host and business handlers; no model calls or real checkout.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "vite";
import { hostUiPlugins } from "../../scripts/host-ui-plugins.mjs";
import { chromium } from "playwright";
import { verificationReport, verificationTemp, verificationBrowserExecutable } from "./context.mjs";

const workspace = resolve(import.meta.dirname, "../..");
const root = mkdtempSync(join(verificationTemp(), "pinory-existing-apps-")), project = join(root, "project");
process.env.PINORY_HOME = join(root, "home"); process.env.PINORY_CACHE_DIR = join(root, "cache");
mkdirSync(project, { recursive: true }); mkdirSync(process.env.PINORY_HOME);
const cashierArg = process.argv.indexOf("--cashier"), cashier = cashierArg < 0 ? undefined : resolve(process.argv[cashierArg + 1]);
if (cashier) {
  const installed = join(project, ".pi/apps/zaoan-cashier"); mkdirSync(installed, { recursive: true });
  for (const item of ["app.json", "package.json", "runtime", "ui/dist"]) cpSync(join(cashier, item), join(installed, item), { recursive: true });
}
const { handleAppApi } = await import("../../app/server/app-api.ts");
const { upgradeAppEvents } = await import("../../app/server/app-event-bridge.ts");
const { readJsonBody } = await import("../../app/server/http.ts");
const { callAppUi, listAppViews, invalidateAppConnections } = await import("../../app/core/apps/service.ts");
const { disposeExtensionModules, extensionModuleStatus } = await import("../../app/core/extension-module-host.ts");
const { clearSecurityRuntime, getSecurityRuntime } = await import("../../app/core/security/runtime.ts");
const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
const { installExtensionHostApi } = await import("../../app/core/extension-host-api.ts");
installExtensionHostApi();
const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
writeProjectRuntimeSettings(project, { approvalMode: "trusted", executionMode: "project-isolated" });
const filename = "transport-preview.txt", text = "Existing App HTTP preview 中文";
writeFileSync(join(project, filename), text);
let origin, browser, page, mcpRequests = 0, releaseCashierData;
let cashierDataGate;
const checks = [], errors = [], businessRequests = [], cashierRequests = [];
const requests = [];
const check = name => { checks.push(name); console.log("PASS", name); };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, origin);
    if (url.pathname === "/api/apps/mcp") mcpRequests++;
    if (url.pathname.includes("/_api/")) businessRequests.push(url.pathname.split("/_api/")[1]);
    if (url.pathname.includes("/_api/")) {
      const entry = { path: url.pathname, startedAt: Date.now() }; requests.push(entry);
      response.once("finish", () => Object.assign(entry, { status: response.statusCode, durationMs: Date.now() - entry.startedAt }));
    }
    if (cashier && url.pathname.endsWith("/_api/cashier")) {
      // The production handler allows the sandboxed iframe's opaque origin.
      response.setHeader("access-control-allow-origin", "*");
      response.setHeader("access-control-allow-methods", "POST, OPTIONS");
      response.setHeader("access-control-allow-headers", "content-type");
      if (request.method === "OPTIONS") { response.writeHead(204).end(); return; }
      const body = await readJsonBody(request); cashierRequests.push(body.action);
      assert.notEqual(body.action, "cashier.checkout", "verification must not submit a checkout");
      if (body.action === "cashier.options" || body.action === "cashier.sales") await cashierDataGate;
      const result = body.action === "cashier.options" ? { cashiers: [{ id: "0002", name: "测试员" }], registers: [{ id: "02", name: "测试台" }] }
        : body.action === "cashier.sales" ? { sales: [] }
        : body.action === "cashier.search" ? { products: [{ itemNo: "00123", name: "测试商品", unit: "件", retailPrice: "12.50", agentPrice: "8.00", stockQty: "10" }] }
        : undefined;
      assert.ok(result, "unexpected cashier operation");
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ result })); return;
    }
    if (await handleAppApi({ request, response, url, findProject: id => id === "test" ? { id, path: project } : undefined, readBody: readJsonBody })) return;
    if (url.pathname === "/") { response.writeHead(200, { "content-type": "text/html" }).end('<link rel="stylesheet" href="/host.css"><div id="root"></div><script type="module" src="/host.js"></script>'); return; }
    if (["/host.js", "/host.css"].includes(url.pathname)) { response.writeHead(200, { "content-type": url.pathname.endsWith(".css") ? "text/css" : "text/javascript" }).end(readFileSync(join(root, "host", url.pathname.slice(1)))); return; }
    response.writeHead(404).end();
  } catch (error) { errors.push(String(error)); if (!response.headersSent) response.writeHead(500); response.end(String(error)); }
});
server.on("upgrade", (request, socket, head) => { if (!upgradeAppEvents(request, socket, head)) socket.destroy(); });
async function open(key, label) {
  const connection = await page.evaluate(key => window.recoveryHost.open(key), key);
  const element = await page.locator(`iframe[title="${label}"]`).elementHandle();
  return { connection, frame: await element.contentFrame() };
}
async function uiTool(connection, name, args = {}) {
  const deadline = Date.now() + 10000;
  while (!listAppViews(project).find(item => item.instanceId === connection.instanceId)?.tools.some(tool => tool.name === name)) {
    assert.ok(Date.now() < deadline, `UI tool ${name} unavailable`); await new Promise(done => setTimeout(done, 25));
  }
  const result = await callAppUi(project, connection.instanceId, name, args, AbortSignal.timeout(15000));
  assert.notEqual(result.isError, true, JSON.stringify(result)); return result.structuredContent.result;
}
try {
  await build({ configFile: false, plugins: hostUiPlugins(), build: { outDir: join(root, "host"),
    rollupOptions: { input: join(workspace, "tests/fixtures/app-recovery-host.ts"), output: { entryFileNames: "host.js", assetFileNames: "host.[ext]" } } }, logLevel: "warn" });
  await new Promise(done => server.listen(0, "127.0.0.1", done)); origin = `http://127.0.0.1:${server.address().port}`;
  const executablePath = verificationBrowserExecutable();
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  page = await browser.newPage({ viewport: { width: 1280, height: 960 } }); page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin); await page.waitForFunction(() => window.recoveryHost);
  // This fixture normally stacks 360px recovery views. Business interaction
  // checks use one desktop view at a time, with room for the game controls.
  await page.addStyleTag({ content: ".workspace-app-view { height: 840px !important; }" });
  const close = key => page.evaluate(key => window.recoveryHost.close(key), key);

  const files = await open("pinory-files:files", "文件");
  await files.frame.getByText(filename, { exact: true }).first().waitFor({ timeout: 120000 });
  await uiTool(files.connection, "navigate", { path: filename, type: "file" });
  await files.frame.getByText(text, { exact: false }).first().waitFor();
  assert.equal(mcpRequests, 0); check("Files lists and previews real project data through HTTP without MCP");
  await close("pinory-files:files");

  const tasks = await open("pinory-tasks:tasks", "任务");
  await tasks.frame.locator(".task-capture input").fill("Transport verification todo");
  await tasks.frame.getByRole("button", { name: "提交", exact: true }).click();
  const row = tasks.frame.locator(".task-note-row").filter({ hasText: "Transport verification todo" }); await row.waitFor();
  assert.match(readFileSync(join(project, ".pi/data/app.pinory-tasks/custom-tasks.json"), "utf8"), /Transport verification todo/);
  await row.locator(".task-note-actions button").nth(1).click();
  await row.locator(".task-note-actions .danger").click(); await row.waitFor({ state: "hidden" });
  assert.equal(mcpRequests, 0); check("Tasks creates and deletes a persisted todo through HTTP without MCP");
  await close("pinory-tasks:tasks");

  const game = await open("pinory-starbreaker:game", "星环弹球");
  await game.frame.getByRole("button", { name: "开始游戏", exact: true }).click();
  await game.frame.waitForFunction(() => document.querySelector(".game-shell")?.dataset.phase === "playing");
  await game.frame.getByRole("button", { name: "暂停", exact: true }).click();
  await game.frame.locator('.game-shell[data-paused="true"]').waitFor();
  assert.equal(mcpRequests, 0); check("Starbreaker starts and pauses locally through the official bridge without MCP");
  await close("pinory-starbreaker:game");

  if (cashier) {
    cashierDataGate = new Promise(done => { releaseCashierData = done; });
    const view = await open("zaoan-cashier:cashier", "早安收银");
    await page.getByText("正在载入应用数据…", { exact: true }).waitFor();
    const mask = await page.locator(".app-host-status").boundingBox(), host = await page.locator(".app-host:visible").boundingBox();
    assert.ok(mask && host && Math.abs(mask.width - host.width) < 2 && Math.abs(mask.height - host.height) < 2);
    const output = process.argv.indexOf("--output");
    if (output >= 0) await page.screenshot({ path: resolve(process.argv[output + 1]).replace(/\.json$/, "-cashier-loading.png") });
    releaseCashierData();
    await page.getByText("正在载入应用数据…", { exact: true }).waitFor({ state: "detached" });
    check("Installed cashier masks initial options and sales until both are ready over the iframe notification channel");
    await view.frame.getByPlaceholder("商品编号、名称或条码").fill("00123");
    await view.frame.getByRole("button", { name: "查询", exact: true }).click();
    await view.frame.getByText("测试商品", { exact: true }).waitFor();
    await view.frame.getByRole("button", { name: "加入", exact: true }).click();
    await view.frame.locator('input[title="数量"]').waitFor();
    assert.equal(mcpRequests, 0);
    assert.ok(["cashier.options", "cashier.sales", "cashier.search"].every(action => cashierRequests.includes(action)));
    check("Installed cashier UI queries and builds a cart over HTTP with a simulated database; no checkout or MCP");
    await close("zaoan-cashier:cashier");
  }
  for (const key of ["pinory-files:files", "pinory-tasks:tasks", "pinory-starbreaker:game"]) {
    const connection = await page.evaluate(key => window.recoveryHost.open(key), key);
    const response = await fetch(origin + "/api/apps/mcp", { method: "POST", headers: { "content-type": "application/json", "x-pinory-app-connection": connection.token },
      body: JSON.stringify({ method: "tools/list", params: {} }), signal: AbortSignal.timeout(15000) });
    assert.equal(response.status, 200); assert.ok(Array.isArray((await response.json()).tools));
    await close(key);
  }
  assert.equal(mcpRequests, 3); assert.deepEqual(errors, []);
  check("All three bundled Apps establish their current-protocol MCP connection only after an explicit request");
  const report = { passed: true, checks, businessRequests, cashierRequests, mcpRequests, errors, requests };
  const output = process.argv.indexOf("--output");
  writeFileSync(output < 0 ? verificationReport("existing-apps.json") : resolve(process.argv[output + 1]), JSON.stringify(report, null, 2) + "\n");
} catch (error) {
  console.error(JSON.stringify({ checks, errors, businessRequests, requests,
    worker: extensionModuleStatus(join(workspace, "resources/apps/pinory-files"), project),
    approvals: getSecurityRuntime(project).approvals.list(), containers: projectContainers.status(),
    frames: page ? await Promise.all(page.frames().map(frame => frame.locator("body").innerText().catch(() => "detached"))) : [], failure: String(error) }, null, 2));
  throw error;
} finally {
  releaseCashierData?.();
  invalidateAppConnections(); await browser?.close(); await disposeExtensionModules(); clearSecurityRuntime();
  server.closeAllConnections(); if (server.listening) await new Promise(done => server.close(done));
  await projectContainers.removeProject(project);
  const { closeControlPlane } = await import("../../app/core/control-plane/index.ts");
  closeControlPlane();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
