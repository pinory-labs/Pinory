// A movable package, the real App iframe/bridge, HTTP process, Host API and on-demand MCP.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { build as bundle } from "esbuild";
import { build as buildHost } from "vite";
import { hostUiPlugins } from "../../scripts/host-ui-plugins.mjs";
import { serveAppHostAsset } from "./app-host-assets.mjs";
import { chromium } from "playwright";
import { verificationTemp, verificationReport, verificationBrowserLaunchOptions } from "./context.mjs";
import { packageApp } from "../../scripts/package-app.mjs";

const workspace = resolve(import.meta.dirname, "../..");
const root = mkdtempSync(join(verificationTemp(), "pinory-process-browser-"));
const source = join(root, "source"), output = join(root, "movable-package"), project = join(root, "project");
const installed = join(project, ".pi/apps/http-process-example");
const appKey = "http-process-example:main";
const packageId = "http-process-example";
const executionMode = process.argv.includes("--host-unrestricted") ? "host-unrestricted" : "project-isolated";
process.env.PINORY_HOME = join(root, "home"); process.env.PINORY_CACHE_DIR = join(root, "cache");
const { handleAppApi } = await import("../../app/server/app-api.ts");
const { handleResourceUninstallApi } = await import("../../app/server/resource-uninstall-api.ts");
const { upgradeAppEvents } = await import("../../app/server/app-event-bridge.ts");
const { readJsonBody } = await import("../../app/server/http.ts");
const { invalidateAppConnections } = await import("../../app/core/apps/service.ts");
const { disposeExtensionModules, extensionModuleStatus } = await import("../../app/core/extension-module-host.ts");
const { initializeExecutionLifecycle, stopExtensionResourcesForMutation, refreshExtensionAfterMutation } =
  await import("../../app/core/execution-lifecycle.ts");
const { importManagedResource } = await import("../../app/core/extension-lifecycle-coordinator.ts");
const { controlPlane, closeControlPlane } = await import("../../app/core/control-plane/index.ts");
const { SecretProviderRegistry } = await import("../../app/core/secret-provider-registry.ts");
const { configureSecretUnlocks, SecretUnlockRequests } = await import("../../app/core/secret-unlock.ts");
const { clearSecurityRuntime, getSecurityRuntime } = await import("../../app/core/security/runtime.ts");
const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
writeProjectRuntimeSettings(project, { approvalMode: "trusted", executionMode });
controlPlane().projects.create({ id: "test", name: "Cross-language App", path: project, summary: "", executionMode });
const secretProviders = new SecretProviderRegistry();
configureSecretUnlocks(new SecretUnlockRequests(secretProviders));
initializeExecutionLifecycle({ invalidateSecrets: (id, kind, projectDir) => secretProviders.invalidate(id, kind, projectDir) });
const findProject = id => id === "test" ? { id, path: project } : undefined;
const importApp = (sourcePath, overwrite = false) =>
  importManagedResource({ projectDir: project, kind: "app", scope: "project", sourcePath, overwrite });
let origin, browser, page, mcpRequests = 0;
const checks = [], errors = [], timings = {}, approvedRuntimeOperations = [];
const failedResponses = [], businessRequests = [];
const check = name => { checks.push(name); console.log("PASS", name); };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, origin);
    if (url.pathname === "/api/apps/mcp") mcpRequests++;
    if (url.pathname.includes("/_api/business/")) {
      const call = { method: request.method, path: url.pathname.split("/_api/")[1] };
      businessRequests.push(call);
      response.once("finish", () => { call.status = response.statusCode; });
    }
    if (await handleAppApi({ request, response, url, findProject, readBody: readJsonBody,
      onAppStopping: change => stopExtensionResourcesForMutation(project, change.scope, change.packageId, change.path, "app"),
      onAppsChanged: change => refreshExtensionAfterMutation(project, change.scope, change.packageId, change.path, false, "app"),
    })) return;
    if (await handleResourceUninstallApi({ request, response, url, findProject, readBody: readJsonBody,
      listProjects: () => [{ path: project }], async onChanged() {} })) return;
    if (url.pathname === "/") { response.writeHead(200, { "content-type": "text/html" }).end('<link rel="stylesheet" href="/host.css"><div id="root"></div><script type="module" src="/host.js"></script>'); return; }
    serveAppHostAsset(response, join(root, "host"), url.pathname);
  } catch (error) {
    failedResponses.push({ url: request.url, failure: String(error) });
    if (!response.headersSent) response.writeHead(500); response.end(String(error));
  }
});
server.on("upgrade", (request, socket, head) => { if (!upgradeAppEvents(request, socket, head)) socket.destroy(); });
const approveRuntimeDownload = process.argv.includes("--approve-runtime-download");
const approvalCheck = approveRuntimeDownload ? setInterval(() => {
  const queue = getSecurityRuntime(project).approvals;
  for (const { id, request } of queue.list()) {
    if (request.operation !== "runtime.download" || request.capability !== "net.connect" || request.principal.projectId !== "test"
        || !request.principal.chain.some(entry => entry.kind === "app" && entry.id === packageId)) continue;
    queue.approve(id, "once", "Test fixture: fetch the pinned project App runtime");
    approvedRuntimeOperations.push(request.operation);
  }
}, 150) : undefined;
approvalCheck?.unref();
try {
  cpSync(join(workspace, "docs/public/examples/http-process-app"), source, { recursive: true });
  await bundle({ entryPoints: [join(workspace, "docs/public/examples/http-process-app/client.ts")], outfile: join(source, "client.mjs"),
    bundle: true, format: "esm", platform: "browser", minify: true, logLevel: "silent" });
  const backendPath = join(source, "backend.py");
  const original = readFileSync(backendPath, "utf8");
  // An isolated launch can reuse a namespace PID; identify the process by a marker created at startup.
  const withInstance = original.replace('class Handler(BaseHTTPRequestHandler):',
    'instance = os.urandom(16).hex()\n\n\nclass Handler(BaseHTTPRequestHandler):')
    .replace('"cwd": os.getcwd()', '"cwd": os.getcwd(), "instance": instance');
  assert.notEqual(withInstance, original);
  writeFileSync(backendPath, withInstance);
  await packageApp(source, output, { skipUiBuild: true });
  const manifest = JSON.parse(readFileSync(join(source, "app.json"), "utf8"));
  manifest.version = "1.1.0";
  writeFileSync(join(source, "app.json"), JSON.stringify(manifest));
  const updated = withInstance.replace('"cwd": os.getcwd()', '"cwd": os.getcwd(), "release": "1.1.0"');
  writeFileSync(backendPath, updated);
  const updatePackage = join(root, "update-package");
  await packageApp(source, updatePackage, { skipUiBuild: true });
  rmSync(source, { recursive: true, force: true });
  await importApp(output);
  assert.ok(existsSync(join(installed, "backend.py")));
  assert.equal(existsSync(join(installed, "runtime-dist")), false, "no app-written Node backend glue");
  assert.doesNotMatch(readFileSync(join(installed, "client.mjs"), "utf8"), /(?:from\s*["']|import\s*["'])\.\.\//);
  assert.equal(JSON.parse(readFileSync(join(workspace, "docs/public/schemas/host-api-v1.openapi.json"))).openapi, "3.1.0");
  check("The example packages and moves outside the repository without runtime glue or source imports");
  await buildHost({ configFile: false, plugins: hostUiPlugins(), build: { outDir: join(root, "host"),
    rollupOptions: { input: join(workspace, "tests/fixtures/app-recovery-host.ts"), output: { entryFileNames: "host.js", assetFileNames: "host.[ext]" } } }, logLevel: "warn" });
  await new Promise(done => server.listen(0, "127.0.0.1", done)); origin = `http://127.0.0.1:${server.address().port}`;
  const viewport = { width: 1200, height: 800 };
  browser = await chromium.launch(verificationBrowserLaunchOptions(viewport));
  page = await browser.newPage({ viewport }); page.on("pageerror", error => errors.push(error.message));
  page.on("requestfailed", request => failedResponses.push({ url: request.url(), failure: request.failure()?.errorText }));
  page.on("response", async response => {
    if (response.status() >= 400) failedResponses.push({ status: response.status(), url: response.url(), body: await response.text().catch(() => "") });
  });
  await page.goto(origin); await page.waitForFunction(() => window.recoveryHost);
  const started = Date.now();
  const connection = await page.evaluate(key => window.recoveryHost.open(key), appKey);
  const element = await page.locator('iframe[title="跨语言示例"]').elementHandle();
  const frame = await element.contentFrame();
  await frame.getByRole("button", { name: "计算" }).waitFor();
  // The initializer installs the handler after the official UI handshake.
  await frame.waitForFunction(() => Boolean(document.querySelector("#calculate")?.onclick));
  timings.uiReadyMs = Date.now() - started;
  const counter = join(project, ".pi/data/app.http-process-example/starts.txt");
  assert.equal(existsSync(counter), false); assert.equal(mcpRequests, 0);
  check("The packaged UI initializes through the official bridge without starting business or connecting MCP");
  await frame.evaluate(() => {
    const request = window.fetch;
    window.fetch = async (...args) => {
      const response = await request(...args);
      if (!response.ok) window.__failedHttp = { status: response.status, body: await response.clone().text() };
      return response;
    };
  });
  let begin = Date.now();
  const calculate = frame.getByRole("button", { name: "计算" });
  const [firstBusiness] = await Promise.all([
    page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/business/calculate"),
      { timeout: approveRuntimeDownload ? 750_000 : 120_000 }),
    calculate.press("Enter")
  ]);
  timings.firstBusinessHttpMs = Date.now() - begin;
  assert.ok(firstBusiness.ok(), `first business request returned HTTP ${firstBusiness.status()}`);
  await frame.locator("output").filter({ hasText: "300 分" }).waitFor();
  timings.firstBusinessMs = Date.now() - begin;
  const businessState = await frame.evaluate(async () => {
    const request = performance.getEntriesByType("resource").find(item => item.name.includes("/business/calculate"));
    return (await fetch(request.name.replace(/calculate$/, "state"))).json();
  });
  const executionRoot = executionMode === "project-isolated" ? "/workspace" : project;
  const normalizePath = value => process.platform === "win32" && executionMode === "host-unrestricted"
    ? resolve(value).toLowerCase() : value;
  assert.equal(normalizePath(businessState.cwd), normalizePath(executionRoot), "The foreign process inherits the execution project's root");
  assert.equal(readFileSync(counter, "utf8"), "1"); assert.equal(mcpRequests, 0);
  begin = Date.now();
  await frame.locator("#quantity").fill("4"); await calculate.press("Enter");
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
  assert.equal(context.extensionId, "http-process-example");
  assert.equal(normalizePath(context.data.project), normalizePath(executionRoot + "/.pi/data/app.http-process-example"));
  assert.deepEqual(errors, []);
  check("The foreign backend uses the bound Host API; browser execution reports no uncaught errors");

  async function post(path, body) {
    const response = await fetch(origin + path, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: "test", ...body }) });
    assert.ok(response.ok, `${path}: ${response.status} ${await response.clone().text()}`);
    return response.json();
  }
  const stateUrl = connection => new URL("_api/business/state", origin + connection.sourceUrl);
  function assertStopped(pid) {
    const state = extensionModuleStatus(installed, project);
    assert.equal(state.instances.length, 0);
    assert.equal(state.retiring, 0);
    if (executionMode === "host-unrestricted") assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  }
  await importApp(updatePackage, true);
  assertStopped(businessState.pid);
  assert.equal(readFileSync(counter, "utf8"), "1");
  await page.evaluate(key => window.recoveryHost.close(key), appKey);
  const reopened = await page.evaluate(key => window.recoveryHost.open(key), appKey);
  const upgraded = await fetch(stateUrl(reopened)).then(response => response.json());
  assert.equal(upgraded.release, "1.1.0");
  assert.match(businessState.instance, /^[a-f0-9]{32}$/);
  assert.match(upgraded.instance, /^[a-f0-9]{32}$/);
  assert.notEqual(upgraded.instance, businessState.instance);
  assert.equal(upgraded.starts, 2);
  check("Importing the update replaces the live Python instance and preserves project data");

  const availability = enabled => post("/api/apps/availability", { key: appKey, scope: "project", enabled });
  await availability(false);
  assertStopped(upgraded.pid);
  assert.equal((await fetch(stateUrl(reopened))).status, 410);
  assert.equal(readFileSync(counter, "utf8"), "2");
  await availability(true);
  const reenabled = await post("/api/apps/open", { key: appKey });
  const restarted = await fetch(stateUrl(reenabled)).then(response => response.json());
  assert.equal(restarted.release, "1.1.0");
  assert.equal(restarted.starts, 3);

  const uninstall = { kind: "app", packageId };
  const { plan } = await post("/api/resources/uninstall-plan", uninstall);
  assert.deepEqual(plan.dataDirectories.map(item => item.path), [dirname(counter)]);
  const uninstallRequest = { ...uninstall, resourceId: plan.resourceId, scope: plan.scope };
  await post("/api/resources/uninstall", uninstallRequest);
  assertStopped(restarted.pid);
  assert.equal((await fetch(stateUrl(reenabled))).status, 410);
  assert.equal(existsSync(installed), false);
  assert.equal(readFileSync(counter, "utf8"), "3");
  await importApp(updatePackage);
  await post("/api/resources/uninstall", { ...uninstallRequest, deleteDataPaths: plan.dataDirectories.map(item => item.path) });
  assert.equal(existsSync(installed), false);
  assert.equal(existsSync(counter), false);
  check("Disabling and uninstalling reject stale connections, stop the process and remove data only when selected");
  const report = { passed: true, executionMode, checks, timings, mcpRequests, errors, platform: process.platform, arch: process.arch,
    approvedRuntimeOperations };
  const outputArg = process.argv.indexOf("--output");
  writeFileSync(outputArg < 0 ? verificationReport("process-backend.json") : resolve(process.argv[outputArg + 1]), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  const outputArg = process.argv.indexOf("--output");
  const failure = { passed: false, executionMode, checks, timings, errors, approvedRuntimeOperations,
    failure: error.stack ?? String(error), failedResponses, businessRequests,
    frames: await Promise.all((page?.frames() ?? []).map(async frame => ({
      body: await frame.locator("body").innerText().catch(() => ""),
      failedHttp: await frame.evaluate(() => window.__failedHttp).catch(() => undefined)
    }))) };
  writeFileSync(outputArg < 0 ? verificationReport("process-backend.json") : resolve(process.argv[outputArg + 1]), JSON.stringify(failure, null, 2) + "\n");
  throw error;
} finally {
  clearInterval(approvalCheck);
  invalidateAppConnections(); await browser?.close(); await disposeExtensionModules(); clearSecurityRuntime();
  server.closeAllConnections(); if (server.listening) await new Promise(done => server.close(done));
  const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
  await projectContainers.removeProject(project);
  closeControlPlane();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
