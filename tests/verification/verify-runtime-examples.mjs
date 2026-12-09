// Independently built distributions in the production React AppHost and API.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, extname, relative, isAbsolute } from "node:path";
import { build } from "vite";
import { hostUiPlugins } from "../../scripts/host-ui-plugins.mjs";
import { chromium, firefox, webkit } from "playwright";
import { setTimeout as delay } from "node:timers/promises";
import { packageApp } from "../../scripts/package-app.mjs";
import { verificationBrowserLaunchOptions, verificationTemp } from "./context.mjs";

const workspace = resolve(import.meta.dirname, "../..");
const sources = resolve(process.env.PINORY_EXAMPLE_BUILD_ROOT ?? join(workspace, "docs/public/examples"));
const temporary = mkdtempSync(join(verificationTemp(), "pinory-runtime-examples-"));
const reportDirectory = resolve(process.env.PINORY_EXAMPLE_REPORT_DIR ?? join(temporary, "report"));
mkdirSync(reportDirectory, { recursive: true });
const projects = new Map(["a", "b"].map(id => [id, join(temporary, id)]));
const isolated = process.argv.includes("--isolated");
const backend = process.argv.includes("--native") ? "native" : "python";
const browserArgument = process.argv.indexOf("--browser");
const browserName = browserArgument < 0 ? "chromium" : process.argv[browserArgument + 1];
const browserType = { chromium, firefox, webkit }[browserName];
assert.ok(browserType, "--browser must be chromium, firefox or webkit");
const reopenArgument = process.argv.indexOf("--reopen-cycles");
const reopenCycles = reopenArgument < 0 ? 3 : Number(process.argv[reopenArgument + 1]);
assert.ok(Number.isInteger(reopenCycles) && reopenCycles >= 1 && reopenCycles <= 10, "--reopen-cycles must be an integer from 1 to 10");
process.env.PINORY_HOME = join(temporary, "home");
process.env.PINORY_CACHE_DIR = join(temporary, "cache");
mkdirSync(process.env.PINORY_HOME, { recursive: true });
const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
const { handleAppApi } = await import("../../app/server/app-api.ts");
const { upgradeAppEvents } = await import("../../app/server/app-event-bridge.ts");
const { readJsonBody } = await import("../../app/server/http.ts");
const { installExtensionHostApi } = await import("../../app/core/extension-host-api.ts");
const { appDiagnostics, invalidateAppConnections } = await import("../../app/core/apps/service.ts");
const { disposeExtensionModules, extensionModuleStatus } = await import("../../app/core/extension-module-host.ts");
const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
const { stopExtensionBackground } = await import("../../app/core/extension-background.ts");
const { setSourcePermission } = await import("../../app/core/security/permission-settings.ts");
installExtensionHostApi();
const report = { at: new Date().toISOString(), isolated, backend, browserName, browser: "", results: [], errors: [] };
let browser, page, origin, activeCalculation;
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, origin);
    if (await handleAppApi({ request, response, url, readBody: readJsonBody,
      findProject: id => projects.has(id) ? { id, path: projects.get(id) } : undefined })) return;
    if (url.pathname === "/") {
      response.writeHead(200, { "content-type": "text/html" }).end('<link rel="stylesheet" href="/host/host.css"><div id="root"></div><script type="module" src="/host/host.js"></script>');
      return;
    }
    const independent = url.pathname.startsWith("/independent/");
    const base = independent ? join(sources, "standalone-web-app/standalone-dist") : join(temporary, "host");
    const path = resolve(base, decodeURIComponent(url.pathname.slice(independent ? 13 : 6)) || "index.html");
    const within = relative(base, path);
    if ((!independent && !url.pathname.startsWith("/host/")) || within.startsWith("..") || isAbsolute(within) || !existsSync(path)) {
      response.writeHead(404).end(); return;
    }
    response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" }).end(readFileSync(path));
  } catch (error) { response.writeHead(500).end(String(error)); }
});
server.on("upgrade", (request, socket, head) => { if (!upgradeAppEvents(request, socket, head)) socket.destroy(); });
const passed = text => { report.results.push(text); console.log("PASS " + text); };

try {
  for (const [id, project] of projects) {
    mkdirSync(join(project, ".pi/apps"), { recursive: true });
    writeProjectRuntimeSettings(project, { approvalMode: "trusted", executionMode: isolated ? "project-isolated" : "host-unrestricted" });
    writeFileSync(join(project, ".pi/settings.json"), JSON.stringify({
      apps: { entries: { "pinory-polyglot-example": { enabled: true, backgroundEnabled: true, config: { backend } } } }
    }));
    // Scheduled work cannot open an approval dialog. Grant only this temporary
    // sample's child-command capability, as an owner would before enabling it.
    setSourcePermission(project, { kind: "app", id: "pinory-polyglot-example" }, "execution", "allow");
    setSourcePermission(project, { kind: "app", id: "pinory-polyglot-example" }, "network", "allow");
    for (const name of ["standalone-web-app", "wasm-worker-app", "polyglot-app"]) {
      const output = join(temporary, `distribution-${id}-${name}`);
      await packageApp(join(sources, name), output, { skipUiBuild: true, withDependencies: name === "polyglot-app" });
      const manifest = JSON.parse(readFileSync(join(output, "app.json")));
      if (name !== "polyglot-app") assert.equal(existsSync(join(output, "node_modules")), false, "Bundled Web Apps need no runtime npm installation");
      cpSync(output, join(project, ".pi/apps", manifest.id), { recursive: true });
    }
  }
  await build({ configFile: false, plugins: hostUiPlugins(), build: { outDir: join(temporary, "host"),
    rollupOptions: { input: join(workspace, "tests/fixtures/app-host-react.tsx"),
      output: { entryFileNames: "host.js", assetFileNames: "host.[ext]" } } }, logLevel: "warn" });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${server.address().port}`;
  const viewport = { width: 1280, height: 1700 };
  browser = await browserType.launch(browserName === "chromium" ? verificationBrowserLaunchOptions(viewport) : { headless: true });
  report.browser = browser.version();
  page = await browser.newPage({ viewport });
  page.on("pageerror", error => report.errors.push(error.message));

  await page.goto(origin + "/independent/index.html");
  await page.getByLabel("事项", { exact: true }).fill("独立运行验收");
  await page.getByRole("button", { name: "添加", exact: true }).click();
  await page.getByText("独立运行验收", { exact: true }).waitFor();
  await page.getByRole("link", { name: "统计", exact: true }).click();
  await page.getByRole("heading", { name: "统计", exact: true }).waitFor();
  await page.reload();
  await page.getByRole("heading", { name: "统计", exact: true }).waitFor();
  assert.match(await page.locator("main").innerText(), /共 1 项/);
  passed("S1 independent SPA form, lazy chunk, hash routing and reload persistence");

  await page.goto(origin);
  await page.waitForFunction(() => window.fixture);
  const open = (id, key) => page.evaluate(([id, key, project]) => window.fixture.open(id, key, project), [id, key, projects.get(id)]);
  const close = id => page.evaluate(id => window.fixture.close(id), id);
  const frame = label => page.frameLocator(`iframe[title="${label}"]`);
  const waitUntilReady = async (appFrame, text) => {
    const status = appFrame.locator("output");
    await status.filter({ hasText: new RegExp(`^(?:${text}|Error:)`) }).waitFor({ timeout: 120000 });
    assert.equal((await status.innerText()).trim(), text, `App initialization failed: ${await status.innerText()}`);
  };

  let list = await open("a", "pinory-standalone-web-example:list");
  const listFrame = frame("轻清单");
  await listFrame.getByText("已就绪", { exact: true }).waitFor({ timeout: 120000 });
  await listFrame.getByLabel("事项", { exact: true }).fill("安装后持久化验收");
  await listFrame.getByRole("button", { name: "添加", exact: true }).click();
  await listFrame.getByText("已保存", { exact: true }).waitFor();
  assert.equal(await listFrame.getByRole("listitem").count(), 1);
  await listFrame.getByRole("checkbox").click();
  await listFrame.locator('input[type="checkbox"]:checked').waitFor();
  const documentStartedAt = await listFrame.locator("body").evaluate(() => performance.timeOrigin);
  await listFrame.getByRole("link", { name: "统计", exact: true }).click();
  await listFrame.getByRole("heading", { name: "统计", exact: true }).waitFor();
  assert.equal(await listFrame.locator("body").evaluate(() => performance.timeOrigin), documentStartedAt,
    "A fragment route must not reload the App iframe or reset its in-memory state");
  assert.match(await listFrame.locator("main").innerText(), /共 1 项，已完成 1 项/);
  await page.screenshot({ path: join(reportDirectory, "s1-installed.png") });
  await close(list.instanceId);
  await disposeExtensionModules();
  list = await open("a", "pinory-standalone-web-example:list");
  await listFrame.getByText("已就绪", { exact: true }).waitFor({ timeout: 120000 });
  assert.equal(await listFrame.getByRole("checkbox").isChecked(), true);
  const saved = JSON.parse(readFileSync(join(projects.get("a"), ".pi/data/app.pinory-standalone-web-example/items.json")));
  assert.equal(saved[0].title, "安装后持久化验收");
  await close(list.instanceId);
  const other = await open("b", "pinory-standalone-web-example:list");
  await listFrame.getByText("已就绪", { exact: true }).waitFor({ timeout: 120000 });
  assert.equal(await listFrame.getByRole("listitem").count(), 0);
  await close(other.instanceId);
  passed("S1 distributable React App: HTTP save, lazy route, Worker restart and two-project data isolation");

  const hash = await open("a", "pinory-wasm-worker-example:hash");
  const hashFrame = frame("SHA-256 校验");
  await hashFrame.getByText("可以计算", { exact: true }).waitFor();
  await hashFrame.getByRole("button", { name: "计算 SHA-256", exact: true }).click();
  const expected = createHash("sha256").update("abc").digest("hex");
  await hashFrame.getByText(expected, { exact: true }).waitFor();
  assert.equal(await hashFrame.locator("output").getAttribute("data-wasm"), "true");
  assert.equal(await hashFrame.locator("output").getAttribute("data-worker"), "true");
  await hashFrame.locator('input[type="file"]').setInputFiles({ name: "sample.txt", mimeType: "text/plain", buffer: Buffer.from("file digest") });
  await hashFrame.getByText(createHash("sha256").update("file digest").digest("hex"), { exact: true }).waitFor();
  assert.equal(await page.locator("iframe").getAttribute("sandbox"), "allow-scripts allow-forms allow-downloads");
  await page.screenshot({ path: join(reportDirectory, "s2-installed.png") });
  await close(hash.instanceId);
  assert.equal(await page.locator("iframe").count(), 0);
  assert.deepEqual(report.errors, []);
  passed("S2 vendored hash-wasm: real Wasm in Blob Dedicated Worker, text/file digest and unchanged iframe sandbox");

  let calculation = await open("a", "pinory-polyglot-example:calculate");
  activeCalculation = calculation;
  const calculationFrame = frame("多语言示例");
  await waitUntilReady(calculationFrame, "可以计算");
  await calculationFrame.getByRole("button", { name: "计算", exact: true }).click();
  await calculationFrame.getByRole("status").filter({ hasText: /2500 分|Error:/ }).waitFor({ timeout: 120000 });
  assert.match(await calculationFrame.getByRole("status").innerText(), new RegExp(`2500 分 · ${backend}`));
  const callTool = (connection, name, input = {}) => page.evaluate(async ([token, name, input]) => {
    const response = await fetch("/api/apps/mcp", { method: "POST", headers: {
      "content-type": "application/json", "x-pinory-app-connection": token
    }, body: JSON.stringify({ method: "tools/call", params: { name, arguments: input } }) });
    const data = await response.json();
    if (!response.ok || data.isError) throw Error(JSON.stringify(data));
    return data.structuredContent;
  }, [connection.token, name, input]);
  let calculationHistory = await callTool(calculation, "history");
  assert.equal(calculationHistory.results[0].totalCents, 2500, "Agent tool observes the UI's saved business result");
  const agentResult = await callTool(calculation, "calculate", { quantity: 3, unitPriceCents: 1250 });
  assert.equal(agentResult.totalCents, 3750);
  assert.equal(agentResult.backend, backend, "The requested language backend must actually run");
  await calculationFrame.getByRole("button", { name: "刷新历史", exact: true }).click();
  await calculationFrame.getByRole("listitem").filter({ hasText: `3750 分 · ${backend}` }).waitFor();
  await calculationFrame.getByRole("button", { name: "5 秒后后台计算", exact: true }).click();
  await calculationFrame.getByRole("status").filter({ hasText: "已登记，关闭页面后仍将计算" }).waitFor();
  await close(calculation.instanceId);
  const dataFile = join(projects.get("a"), ".pi/data/app.pinory-polyglot-example/calculations.json");
  const deadline = Date.now() + 120000;
  while (!JSON.parse(readFileSync(dataFile)).jobs.some(job => job.status === "completed")) {
    assert.ok(Date.now() < deadline, "The scheduled calculation must complete without an App view");
    await delay(100);
  }
  report.reopenCycles = [];
  for (let cycle = 1; cycle <= reopenCycles; cycle++) {
    const started = performance.now();
    await disposeExtensionModules();
    calculation = await open("a", "pinory-polyglot-example:calculate");
    activeCalculation = calculation;
    await waitUntilReady(calculationFrame, "可以计算");
    calculationHistory = await callTool(calculation, "history");
    assert.equal(calculationHistory.results.length, 3, `Reopen ${cycle} must not duplicate a calculation`);
    assert.equal(calculationHistory.jobs[0].status, "completed");
    report.reopenCycles.push({ cycle, durationMs: Math.round(performance.now() - started) });
    if (cycle < reopenCycles) await close(calculation.instanceId);
  }
  await page.screenshot({ path: join(reportDirectory, "s3-installed.png") });
  await close(calculation.instanceId);
  const otherCalculation = await open("b", "pinory-polyglot-example:calculate");
  await waitUntilReady(calculationFrame, "可以计算");
  assert.deepEqual(await callTool(otherCalculation, "history"), { results: [], jobs: [] });
  await close(otherCalculation.instanceId);
  assert.deepEqual(report.errors, []);
  passed(`S3 real ${backend}: UI and Agent shared persistence, background completion after view close, business Worker restart and project isolation`);
  report.ok = true;
} catch (error) {
  report.failure = String(error);
  report.views = await page?.evaluate(() => window.fixture?.state.views.map(({ error, details }) => ({ error, details }))).catch(() => []);
  report.sampleStatus = await page?.frameLocator("iframe").locator("output").allTextContents().catch(() => []);
  if (activeCalculation) {
    report.appDiagnostic = (() => {
      try { return appDiagnostics(projects.get("a"), activeCalculation.instanceId); }
      catch (diagnosticError) { return { unavailable: String(diagnosticError) }; }
    })();
    report.workerDiagnostic = extensionModuleStatus(join(projects.get("a"), ".pi/apps/pinory-polyglot-example"), projects.get("a"));
  }
  // Read-only diagnostics preserve the original failure without replaying a
  // calculation or changing the saved business results.
  if (activeCalculation) report.backendFailure = await page.evaluate(async token => {
    const response = await fetch("/api/apps/mcp", { method: "POST", headers: {
      "content-type": "application/json", "x-pinory-app-connection": token
    }, body: JSON.stringify({ method: "tools/call", params: { name: "history", arguments: {} } }) });
    return { status: response.status, result: await response.json() };
  }, activeCalculation.token).catch(value => String(value));
  await page?.screenshot({ path: join(reportDirectory, "failure.png") }).catch(() => {});
  throw error;
} finally {
  await browser?.close(); invalidateAppConnections(); server.closeAllConnections();
  await stopExtensionBackground();
  await disposeExtensionModules();
  if (server.listening) await new Promise(done => server.close(done));
  if (isolated) for (const project of projects.values()) await projectContainers.removeProject(project).catch(error => {
    report.errors.push("Cleanup: " + String(error));
  });
  const { closeControlPlane } = await import("../../app/core/control-plane/index.ts");
  closeControlPlane();
  writeFileSync(join(reportDirectory, "report.json"), JSON.stringify(report, null, 2));
  console.log("Report: " + join(reportDirectory, "report.json"));
  if (!reportDirectory.startsWith(temporary)) {
    try { rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
    catch (error) { console.warn("Could not remove temporary example directory: " + temporary + ": " + error.message); }
  }
}
