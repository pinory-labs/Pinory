// A movable package, the real App iframe/bridge, HTTP process, Host API and on-demand MCP.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build as bundle } from "esbuild";
import { build as buildHost } from "vite";
import vue from "@vitejs/plugin-vue";
import { chromium } from "playwright";
import { verificationTemp } from "./context.mjs";
import { packageApp } from "../../scripts/package-app.mjs";

const workspace = resolve(import.meta.dirname, "../..");
const root = mkdtempSync(join(verificationTemp(), "pinory-process-browser-"));
const source = join(root, "source"), output = join(root, "movable-package"), project = join(root, "project");
const installed = join(project, ".pi/apps/http-process-example");
process.env.PINORY_HOME = join(root, "home"); process.env.PINORY_CACHE_DIR = join(root, "cache");
const { handleAppApi } = await import("../../app/server/app-api.ts");
const { upgradeAppEvents } = await import("../../app/server/app-event-bridge.ts");
const { readJsonBody } = await import("../../app/server/http.ts");
const { invalidateAppConnections } = await import("../../app/core/apps/service.ts");
const { disposeExtensionModules } = await import("../../app/core/extension-module-host.ts");
const { clearSecurityRuntime } = await import("../../app/core/security/runtime.ts");
const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
writeProjectRuntimeSettings(project, { approvalMode: "trusted", executionMode: "project-isolated" });
let origin, browser, page, mcpRequests = 0;
const checks = [], errors = [], timings = {};
const check = name => { checks.push(name); console.log("PASS", name); };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, origin);
    if (url.pathname === "/api/apps/mcp") mcpRequests++;
    if (await handleAppApi({ request, response, url, findProject: id => id === "test" ? { id, path: project } : undefined,
      readBody: readJsonBody })) return;
    if (url.pathname === "/") { response.writeHead(200, { "content-type": "text/html" }).end('<div id="root"></div><script type="module" src="/host.js"></script>'); return; }
    if (url.pathname === "/host.js") { response.writeHead(200, { "content-type": "text/javascript" }).end(readFileSync(join(root, "host/host.js"))); return; }
    response.writeHead(404).end();
  } catch (error) { if (!response.headersSent) response.writeHead(500); response.end(String(error)); }
});
server.on("upgrade", (request, socket, head) => { if (!upgradeAppEvents(request, socket, head)) socket.destroy(); });
try {
  cpSync(join(workspace, "docs/examples/http-process-app"), source, { recursive: true });
  await bundle({ entryPoints: [join(workspace, "docs/examples/http-process-app/client.ts")], outfile: join(source, "client.mjs"),
    bundle: true, format: "esm", platform: "browser", minify: true, logLevel: "silent" });
  await packageApp(source, output, { skipUiBuild: true });
  mkdirSync(join(project, ".pi/apps"), { recursive: true }); renameSync(output, installed);
  rmSync(source, { recursive: true, force: true });
  assert.ok(existsSync(join(installed, "backend.py")));
  assert.equal(existsSync(join(installed, "runtime-dist")), false, "no app-written Node backend glue");
  assert.doesNotMatch(readFileSync(join(installed, "client.mjs"), "utf8"), /(?:from\s*["']|import\s*["'])\.\.\//);
  assert.equal(JSON.parse(readFileSync(join(workspace, "docs/schemas/host-api-v1.openapi.json"))).openapi, "3.1.0");
  check("The example packages and moves outside the repository without runtime glue or source imports");
  await buildHost({ configFile: false, plugins: [vue()], build: { outDir: join(root, "host"),
    rollupOptions: { input: join(workspace, "tests/fixtures/app-recovery-host.ts"), output: { entryFileNames: "host.js" } } }, logLevel: "warn" });
  await new Promise(done => server.listen(0, "127.0.0.1", done)); origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true, ...(process.env.PINORY_BROWSER_QA_EXECUTABLE ? { executablePath: process.env.PINORY_BROWSER_QA_EXECUTABLE } : {}) });
  page = await browser.newPage(); page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin); await page.waitForFunction(() => window.recoveryHost);
  const started = Date.now();
  const connection = await page.evaluate(() => window.recoveryHost.open("http-process-example:main"));
  const element = await page.locator('iframe[title="跨语言示例"]').elementHandle();
  const frame = await element.contentFrame();
  await frame.getByRole("button", { name: "计算" }).waitFor();
  // The initializer installs the handler after the official UI handshake.
  await frame.waitForFunction(() => Boolean(document.querySelector("#calculate")?.onclick));
  timings.uiReadyMs = Date.now() - started;
  const counter = join(project, ".pi/data/app.http-process-example/starts.txt");
  assert.equal(existsSync(counter), false); assert.equal(mcpRequests, 0);
  check("The packaged UI initializes through the official bridge without starting business or connecting MCP");
  let begin = Date.now();
  await frame.getByRole("button", { name: "计算" }).click(); await frame.locator("output").filter({ hasText: "300 分" }).waitFor();
  timings.firstBusinessMs = Date.now() - begin;
  assert.equal(readFileSync(counter, "utf8"), "1"); assert.equal(mcpRequests, 0);
  begin = Date.now();
  await frame.locator("#quantity").fill("4"); await frame.getByRole("button", { name: "计算" }).click();
  await frame.locator("output").filter({ hasText: "600 分" }).waitFor();
  timings.secondBusinessMs = Date.now() - begin;
  assert.equal(readFileSync(counter, "utf8"), "1");
  check("First and subsequent browser business requests use HTTP, reuse Python and make zero MCP requests");
  const result = await page.evaluate(async token => {
    const response = await fetch("/api/apps/mcp", { method: "POST", headers: { "content-type": "application/json", "x-pinory-app-connection": token },
      body: JSON.stringify({ method: "tools/call", params: { name: "calculate", arguments: { quantity: 7, unitPriceCents: 10 } } }) });
    return { status: response.status, value: await response.json() };
  }, connection.token);
  assert.equal(result.status, 200); assert.deepEqual(result.value.structuredContent, { totalCents: 70 });
  assert.equal(mcpRequests, 1); assert.equal(readFileSync(counter, "utf8"), "1");
  check("The first explicit MCP tool call connects on demand and shares the existing business instance");
  const context = await frame.evaluate(async () => {
    // Derive the bound view URL from the actual calculation request's resource timing.
    const url = performance.getEntriesByType("resource").find(item => item.name.includes("/business/calculate")).name;
    return (await fetch(url.replace(/calculate$/, "host"))).json();
  });
  assert.equal(context.extensionId, "http-process-example"); assert.equal(context.data.project, join(project, ".pi/data/app.http-process-example"));
  assert.deepEqual(errors, []);
  check("The foreign backend uses the bound Host API; browser execution reports no uncaught errors");
  const report = { passed: true, checks, timings, mcpRequests, errors, platform: process.platform, arch: process.arch };
  writeFileSync(join(workspace, "reports/polyglot-app-browser-2026-10-24.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
} finally {
  invalidateAppConnections(); await browser?.close(); await disposeExtensionModules(); clearSecurityRuntime();
  server.closeAllConnections(); if (server.listening) await new Promise(done => server.close(done));
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
