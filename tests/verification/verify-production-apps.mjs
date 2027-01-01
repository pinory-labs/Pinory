import { provisionProjects, ownerClient } from "./control-plane.mjs";
let fetch = globalThis.fetch;
import { verificationReport } from "./context.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { verificationTemp as tmpdir } from "./context.mjs";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { processTreeResources, runtimeResourceProbe } from './process-resource-probe.mjs';

const reloadIndex = process.argv.indexOf('--reloads'), reportIndex = process.argv.indexOf('--resource-report');
const reloads = reloadIndex < 0 ? 1 : Number(process.argv[reloadIndex + 1]);
if (!Number.isSafeInteger(reloads) || reloads < 1 || reloads > 500) throw new Error('--reloads must be from 1 to 500');
const resourceReport = reportIndex < 0 ? undefined : resolve(process.argv[reportIndex + 1]);
if (resourceReport) mkdirSync(dirname(resourceReport), { recursive: true });
const idleIndex = process.argv.indexOf('--idle-wait-ms');
const idleWaitMs = idleIndex < 0 ? 0 : Number(process.argv[idleIndex + 1]);
if (!Number.isSafeInteger(idleWaitMs) || idleWaitMs < 0 || idleWaitMs > 900000 || idleWaitMs && !resourceReport)
  throw new Error('--idle-wait-ms requires --resource-report and must be from 0 to 900000');

// Use an isolated release layout locally, or the final image filesystem during Docker build.
const temporary = mkdtempSync(join(tmpdir(), "pinory-production-apps-"));
const argument = process.argv.indexOf("--runtime-root");
const runtime = argument < 0 ? join(temporary, "release") : resolve(process.argv[argument + 1]);
const home = join(temporary, "home"), projectDir = join(home, "project");
const executionMode = process.argv.includes("--isolated") ? "project-isolated" : "host-unrestricted";
const temporaryRuntime = join(temporary, "runtime");
// A Node-only release must not borrow a system interpreter or download one
// while opening its first App. Register the bootstrap distribution explicitly.
const { seedNodeRuntime } = await import("../../scripts/seed-node-runtime.mjs");
let child, probe, cleanupProject, output = "";
const samples = [], knownChildren = new Set();
let observedAppProcessesAfterIdle;
const idleDiagnostics = [];
const samplingErrors = [];
let forcedHostKill = false;
let shutdownSignalsSent = 0;
let runFailure;
const sample = async stage => {
  if (!probe) return;
  const [core, tree] = await Promise.all([probe.snapshot(), processTreeResources(child.pid)]);
  for (const entry of tree) if (entry.pid !== child.pid) knownChildren.add(entry.pid);
  samples.push({ stage, timestamp: new Date().toISOString(), core, tree, treeRssBytes: tree.reduce((sum, entry) => sum + entry.rssBytes, 0) });
};
const verifyUi = process.argv.includes("--verify-ui");
const reportStartup = process.argv.includes("--startup-timing");
console.log(`Runtime: ${process.version} ${process.platform}-${process.arch}, ${executionMode}`);
try {
  seedNodeRuntime(temporaryRuntime);
  if (executionMode === "project-isolated" && process.platform === "win32") {
    const { resolveRuntimeInstallation, resolveRuntimeLayout } = await import("../../resources/extension-runtime/runtime-environment.mjs");
    const sourceRuntime = resolveRuntimeLayout(resolve(import.meta.dirname, "../..")).runtime;
    const linuxNode = resolveRuntimeInstallation(sourceRuntime, "node", "linux", process.arch);
    assert.ok(linuxNode, "Prepare Linux Node in PINORY_RUNTIME_DIR before Windows isolated verification");
    cpSync(linuxNode.directory, join(temporaryRuntime, "node", linuxNode.version, `linux-${process.arch}`), { recursive: true });
  }
  if (argument < 0) {
    const source = resolve(import.meta.dirname, "../..");
    mkdirSync(runtime);
    for (const item of ["build", "dist", "resources", "docs/public", "package.json", "README.md"]) {
      cpSync(join(source, item), join(runtime, item), { recursive: true,
        filter: path => !["vendor", "node_modules", ".pi"].includes(basename(path)) });
    }
    symlinkSync(join(source, "node_modules"), join(runtime, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  }
  assert.equal(existsSync(join(runtime, "app")), false, "Verification requires a release without app/ source");
  assert.ok(existsSync(join(runtime, "docs", "public", "README.md")), "A release must ship its public documentation");
  for (const name of ["commercial", "planning"])
    assert.equal(existsSync(join(runtime, "docs", name)), false, `A release must not ship docs/${name}`);
  assert.ok(existsSync(join(runtime, "build/server/server.js")), "Build Pinory first");
  mkdirSync(join(home, ".pi"), { recursive: true });
  mkdirSync(join(projectDir, ".pi"), { recursive: true });
  const plugins = Object.fromEntries(readdirSync(join(runtime, "resources/extensions"), { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => [entry.name, { enabled: false }]));
  writeFileSync(join(home, ".pi/settings.json"), JSON.stringify({ plugins: { entries: plugins } }));
  writeFileSync(join(projectDir, ".pi/settings.json"), JSON.stringify({ pinory: { approvalMode: "trusted" } }));
  await provisionProjects(home, [{ id: "release-test", name: "Release verification", path: projectDir, summary: "Test", executionMode }], runtime);
  const text = "Production preview 中文", filename = "release-preview.txt";
  writeFileSync(join(projectDir, filename), text);
  const socket = createServer(); socket.listen(0, "127.0.0.1"); await once(socket, "listening");
  const port = socket.address().port; await new Promise(done => socket.close(done));
  const origin = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [...(resourceReport ? ['--inspect=127.0.0.1:0'] : []), join(runtime, "build/server/server.js")], { cwd: runtime, windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NODE_ENV: "production", PINORY_HOME: home,
      PINORY_RUNTIME_HOME: join(temporary, "runtime-home"), PINORY_RUNTIME_DIR: temporaryRuntime, PINORY_CACHE_DIR: join(temporary, "cache"),
      PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" } });
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  child.on("error", error => { output += String(error); });
  const deadline = Date.now() + 30000;
  for (;;) {
    try { if ((await (await fetch(origin + "/api/auth/status", { signal: AbortSignal.timeout(1000) })).json()).required) break; } catch {}
    assert.ok(child.exitCode === null && Date.now() < deadline, output || "Server did not become healthy");
    await delay(50);
  }
  fetch = await ownerClient(origin);
  if (resourceReport) {
    const inspector = output.split('Debugger listening on ')[1]?.split(String.fromCharCode(10))[0].trim();
    assert.ok(inspector?.startsWith('ws://127.0.0.1:'), 'Verification inspector did not start on loopback');
    probe = await runtimeResourceProbe(inspector); await sample('host-ready');
  }
  // The shipped launcher must work without the source files excluded from releases.
  const readiness = spawn(process.execPath, [join(runtime, "build/server/readiness-check.js"), origin + "/api/auth/status", "5000"], {
    cwd: runtime, env: { ...process.env, PINORY_HOME: home }, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  let readinessError = "";
  readiness.stderr.on("data", chunk => { readinessError += chunk; });
  const [readinessCode] = await once(readiness, "exit");
  assert.equal(readinessCode, 0, readinessError || "Packaged readiness check failed");
  const projects = await (await fetch(origin + "/api/projects")).json();
  const project = projects.projects.find(item => item.path === projectDir);
  assert.ok(project, JSON.stringify(projects));
  const post = async (path, body, token, signal = AbortSignal.timeout(15000)) => {
    const response = await fetch(origin + path, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { "x-pinory-app-connection": token } : {}) },
      body: JSON.stringify(body), signal });
    const data = await response.json(); assert.equal(response.status, 200, JSON.stringify(data)); return data;
  };
  if (executionMode === "project-isolated") {
    cleanupProject = () => post("/api/project-delete", { projectId: project.id, permissionProjectId: project.id, mode: "keepData" },
      undefined, AbortSignal.timeout(60_000));
  }
  // A fresh dependency store can prompt even in trusted mode. Act as the owner
  // of this temporary project and approve only the shipped App's preparation.
  const withPreparationApproval = async (appId, perform) => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]);
    let outcome;
    const request = perform(signal)
      .then(value => { outcome = { value }; }, error => { outcome = { error }; });
    try {
      const handled = new Set();
      while (!outcome) {
        const response = await fetch(`${origin}/api/security/approvals?projectId=${encodeURIComponent(project.id)}`, { signal });
        assert.equal(response.status, 200);
        const { approvals } = await response.json();
        for (const { id, request } of approvals) {
          if (handled.has(id)) continue;
          assert.ok(request.principal.chain.some(item => item.kind === "app" && item.id === appId),
            "Only the App under verification may request approval");
          assert.ok(["extension.dependencies.prepare", "extension.dependencies.install"].includes(request.operation),
            `Unexpected release App approval: ${request.operation}`);
          await post(`/api/security/approvals/${encodeURIComponent(id)}`, { projectId: project.id, action: "approve", scope: "once" }, undefined, signal);
          handled.add(id);
        }
        if (!outcome) await delay(200);
      }
      if (outcome.error) throw outcome.error;
      return outcome.value;
    } finally {
      controller.abort();
      await request;
    }
  };
  for (const [id, view, tool] of [["pinory-files", "files", "files.list"], ["pinory-tasks", "tasks", "tasks.read"]]) {
    const openStarted = performance.now();
    let connection = await post("/api/apps/open", { projectId: project.id, key: `${id}:${view}` });
    const openMs = Math.round(performance.now() - openStarted);
    const mcp = (method, params) => post("/api/apps/mcp", { method, params }, connection.token);
    try {
      // Exercise the page's initial business request before MCP can warm its module.
      const readPageData = async signal => {
        const http = origin + `/api/apps/view/${connection.instanceId}/_api/${view}`;
        const response = id === "pinory-files"
          ? await fetch(http + "?" + new URLSearchParams({ operation: "directory", path: ".", projectId: project.id, limit: "120" }), { signal })
          : await fetch(http, { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "read-config" }), signal });
        const body = await response.text();
        assert.equal(response.status, 200, `${id} page data: HTTP ${response.status}: ${body}`);
        const data = JSON.parse(body);
        if (id === "pinory-files") assert.ok(data.entries.some(entry => entry.name === filename));
        else assert.ok(Array.isArray(data.result?.tasks), "Tasks page did not receive its project task list");
      };
      const coldStarted = performance.now();
      await withPreparationApproval(id, readPageData);
      const coldMs = Math.round(performance.now() - coldStarted);
      const warmStarted = performance.now();
      await readPageData(AbortSignal.timeout(15000));
      console.log(`PASS ${id}: page open ${openMs} ms, first data ${coldMs} ms, warm data ${Math.round(performance.now() - warmStarted)} ms`);
      if (reportStartup) {
        const diagnostics = await post("/api/apps/diagnostics", {}, connection.token);
        console.log(`${id} cold worker: ${JSON.stringify(diagnostics.runtimes.map(item => item.startup))}`);
      }
      const tools = await withPreparationApproval(id, signal =>
        post("/api/apps/mcp", { method: "tools/list", params: {} }, connection.token, signal));
      assert.ok(tools.tools.some(item => item.name === tool));
      const resource = await mcp("resources/read", { uri: `ui://${id}/main.html` }); assert.match(resource.contents[0].text, /<html/i);
      const result = await mcp("tools/call", { name: tool, arguments: {} }); assert.notEqual(result.isError, true, JSON.stringify(result));
      if (id === "pinory-files") {
        assert.ok(result.structuredContent.entries.some(entry => entry.name === filename));
        const http = origin + `/api/apps/view/${connection.instanceId}/_api/files`;
        const preview = await fetch(http + `?operation=preview&path=${filename}`); assert.equal(preview.status, 200);
        assert.match(JSON.stringify(await preview.json()), /Production preview 中文/);
        const download = await fetch(http + `?operation=download&path=${filename}`); assert.equal(download.status, 200);
        assert.equal(await download.text(), text);
      } else {
        const created = await mcp("tools/call", { name: "tasks.manage", arguments: { action: "create-todo", text: "Release verification todo" } });
        assert.notEqual(created.isError, true, JSON.stringify(created));
        assert.ok(created.structuredContent.tasks.some(task => task.title === "Release verification todo"));
        assert.ok(readFileSync(join(projectDir, ".pi/data/app.pinory-tasks/custom-tasks.json"), "utf8").includes("Release verification todo"));
      }
      for (let cycle = 1; cycle <= reloads; cycle++) {
        const before = await post("/api/apps/diagnostics", {}, connection.token);
        await post("/api/apps/reload", {}, connection.token);
        connection = await post("/api/apps/open", { projectId: project.id, key: `${id}:${view}` });
        if (cycle === 1 || executionMode === "project-isolated") {
          const restartStarted = performance.now();
          await readPageData(AbortSignal.timeout(90_000));
          console.log(`PASS ${id}: first page data after reload ${cycle} with prepared dependencies ${Math.round(performance.now() - restartStarted)} ms`);
        }
        const retained = await mcp("tools/call", { name: tool, arguments: {} });
        assert.notEqual(retained.isError, true, JSON.stringify(retained));
        if (id === "pinory-files") assert.ok(retained.structuredContent.entries.some(entry => entry.name === filename));
        else assert.ok(retained.structuredContent.tasks.some(task => task.title === "Release verification todo"));
        const after = await post("/api/apps/diagnostics", {}, connection.token);
        if (reportStartup && cycle === 1) console.log(`${id} prepared worker: ${JSON.stringify(after.runtimes.map(item => item.startup))}`);
        assert.ok(before.runtimes.length && after.runtimes.length);
        assert.notEqual(after.runtimes[0].id, before.runtimes[0].id, "Full reload must replace the module graph");
        if (cycle === 1 || cycle % 8 === 0 || cycle === reloads) await sample(id + '/reload-' + cycle);
      }
      console.log(`PASS ${id}: release MCP, business operations and data persistence after full module reload`);
    } finally { await post("/api/apps/close", {}, connection.token); await sample(id + '/view-closed'); }
  }
  if (idleWaitMs) {
    const started = Date.now();
    while (Date.now() - started < idleWaitMs) {
      await delay(Math.min(30000, idleWaitMs - (Date.now() - started)));
      await sample('idle/' + Math.round((Date.now() - started) / 1000) + 's');
    }
    const baseline = new Set(samples[0].tree.map(entry => entry.pid));
    observedAppProcessesAfterIdle = samples.at(-1).tree.filter(entry => !baseline.has(entry.pid)).map(entry => entry.pid);
    // Opening a view and reading diagnostics must not start MCP or a Worker.
    // Preserve ownership evidence before cleanup when the idle assertion fails.
    if (observedAppProcessesAfterIdle.length) {
      for (const key of ['pinory-files:files', 'pinory-tasks:tasks']) {
        const view = await post('/api/apps/open', { projectId: project.id, key });
        try { idleDiagnostics.push({ key, value: await post('/api/apps/diagnostics', {}, view.token) }); }
        finally { await post('/api/apps/close', {}, view.token); }
      }
      console.error('Idle ownership diagnostics:', JSON.stringify(idleDiagnostics));
    }
    assert.deepEqual(observedAppProcessesAfterIdle, [], 'App descendants must retire while their host remains alive after the natural idle period');
    console.log('PASS natural idle expiry: App descendants exited while the host stays alive; no timer override or forced GC');
  }
  if (verifyUi) {
    const runScenario = async (key, scenario) => {
      const name = key.split(":")[1];
      const scenarioFile = join(temporary, `${name}-scenario.json`);
      writeFileSync(scenarioFile, JSON.stringify(scenario));
      const verifier = spawn(process.execPath, [resolve(import.meta.dirname, "verify-installed-app.mjs"), "--url", origin,
        "--project", project.id, "--key", key, "--scenario", scenarioFile,
        "--output", verificationReport(`${name}-runtime-ui-verification`)], { stdio: "inherit", windowsHide: true, env: { ...process.env, PINORY_VERIFY_COOKIE: fetch.cookie } });
      const [code] = await once(verifier, "exit"); assert.equal(code, 0, `Installed ${name} UI scenario failed`);
    };
    await runScenario("pinory-files:files", {
      initialData: { api: "files", operation: "directory", pendingSelector: ".file-list-pane[aria-busy='true'] .file-workspace-status[role='status']" },
      steps: [{ action: "visible", target: { text: filename } }],
    });
    const row = ".task-note-row:has-text('UI verification todo')";
    await runScenario("pinory-tasks:tasks", { viewport: { width: 390, height: 844 }, steps: [
      { action: "fill", target: { css: ".task-capture input" }, value: "UI verification todo" },
      { action: "click", target: { css: ".task-capture button[type='submit']" } },
      { action: "visible", target: { text: "UI verification todo" } },
      { action: "click", target: { css: `${row} .task-note-actions button`, index: 1 } },
      { action: "visible", target: { css: `${row} .task-delete-text` } },
      { action: "click", target: { css: `${row} .task-note-actions button`, index: 1 } },
      { action: "visible", target: { text: "UI verification todo" } },
      { action: "click", target: { css: `${row} .task-note-actions button`, index: 1 } },
      { action: "click", target: { css: `${row} .task-note-actions .danger` } },
      { action: "hidden", target: { text: "UI verification todo" } },
    ] });
  }
} catch (error) {
  runFailure = String(error);
  console.error(output); throw error;
} finally {
  probe?.close();
  let projectCleanupError;
  if (cleanupProject) {
    try { await cleanupProject(); }
    catch (error) {
      projectCleanupError = error;
      console.error("Could not remove the disposable project's execution environment:", error);
    }
  }
  // Windows terminates the host before the project process handles pipe EOF.
  // Track this verification's descendants before losing their parent identity,
  // then wait for actual exit in every run, not only resource-report runs.
  if (child?.pid && child.exitCode === null) {
    try { for (const entry of await processTreeResources(child.pid)) if (entry.pid !== child.pid) knownChildren.add(entry.pid); }
    catch (error) { samplingErrors.push(String(error)); console.error('Could not sample verification descendants before shutdown; continuing owner cleanup:', error); }
  }
  if (child && child.exitCode === null) {
    const exited = once(child, "exit"); if (child.kill()) shutdownSignalsSent++;
    // Exercise repeated service-stop signals against the real release.
    const repeated = process.platform === 'win32' ? undefined : setTimeout(() => {
      if (child.exitCode === null && child.kill()) shutdownSignalsSent++;
    }, 10);
    let timer;
    try { await Promise.race([exited, new Promise(resolve => { timer = setTimeout(resolve, 10000); })]); }
    finally { clearTimeout(timer); clearTimeout(repeated); }
    if (child.exitCode === null) { forcedHostKill = true; child.kill("SIGKILL"); await exited; }
  }
  try {
    const deadline = Date.now() + 10000;
    const alive = () => [...knownChildren].filter(pid => { try { process.kill(pid, 0); return true; } catch { return false; } });
    let survivors = alive(); while (survivors.length && Date.now() < deadline) { await delay(100); survivors = alive(); }
    if (resourceReport) {
      writeFileSync(resourceReport, JSON.stringify({ passed: !runFailure && !projectCleanupError && !samplingErrors.length && !survivors.length && (process.platform === 'win32' || !forcedHostKill && child?.exitCode === 0),
        ...(runFailure ? { failure: runFailure } : {}), ...(projectCleanupError ? { projectCleanupError: String(projectCleanupError) } : {}),
        platform: process.platform, node: process.version, executionMode, reloadsPerApp: reloads, idleWaitMs, observedAppProcessesAfterIdle,
        hostExit: { code: child?.exitCode, signal: child?.signalCode, forced: forcedHostKill, shutdownSignalsSent }, idleDiagnostics, samplingErrors,
        scope: 'Temporary independent release; Core and real child-process snapshots, no forced GC; not a long-duration or remote-I/O proof', samples, survivingObservedChildren: survivors }, null, 2));
    }
    assert.deepEqual(survivors, [], 'Observed App processes must exit after their verification host');
    assert.deepEqual(samplingErrors, [], 'Resource sampling failures must be reported, even when process cleanup succeeds');
    if (process.platform !== 'win32' && child) {
      assert.equal(forcedHostKill, false, 'The release must shut down on SIGTERM without a forced kill');
      assert.equal(child.exitCode, 0, 'The release must finish every shutdown phase successfully');
    }
    if (projectCleanupError) {
      if (!runFailure) throw projectCleanupError;
      console.error(`Verification cleanup incomplete; retained temporary directory: ${temporary}`);
    } else rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (error) { console.error(`Verification cleanup incomplete; retained temporary directory: ${temporary}`); throw error; }
}
