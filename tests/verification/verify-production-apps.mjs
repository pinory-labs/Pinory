import { verificationReport } from "./context.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { verificationTemp as tmpdir } from "./context.mjs";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Use an isolated release layout locally, or the final image filesystem during Docker build.
const temporary = mkdtempSync(join(tmpdir(), "pinory-production-apps-"));
const argument = process.argv.indexOf("--runtime-root");
const runtime = argument < 0 ? join(temporary, "release") : resolve(process.argv[argument + 1]);
const home = join(temporary, "home"), projectDir = join(home, "project");
// A Node-only release must not borrow a system interpreter or download one
// while opening its first App. Register the bootstrap distribution explicitly.
const nodeRuntimeDirectory = join(temporary, "runtime", "node", "22.21.1", `${process.platform}-${process.arch}`);
mkdirSync(dirname(nodeRuntimeDirectory), { recursive: true });
symlinkSync(process.platform === "win32" ? dirname(process.execPath) : dirname(dirname(process.execPath)),
  nodeRuntimeDirectory, process.platform === "win32" ? "junction" : "dir");
let child, output = "";
const verifyUi = process.argv.includes("--verify-ui");
try {
  if (argument < 0) {
    const source = resolve(import.meta.dirname, "../..");
    mkdirSync(runtime);
    for (const item of ["build", "dist", "resources", "docs", "package.json", "README.md"]) {
      cpSync(join(source, item), join(runtime, item), { recursive: true,
        filter: path => !["vendor", "node_modules", ".pi"].includes(basename(path)) });
    }
    symlinkSync(join(source, "node_modules"), join(runtime, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  }
  assert.equal(existsSync(join(runtime, "app")), false, "Verification requires a release without app/ source");
  assert.ok(existsSync(join(runtime, "build/server/server.js")), "Build Pinory first");
  mkdirSync(join(home, ".pi"), { recursive: true });
  mkdirSync(join(projectDir, ".pi"), { recursive: true });
  const plugins = Object.fromEntries(readdirSync(join(runtime, "resources/extensions"), { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => [entry.name, { enabled: false }]));
  writeFileSync(join(home, ".pi/settings.json"), JSON.stringify({ plugins: { entries: plugins } }));
  writeFileSync(join(home, ".pi/web-auth.json"), JSON.stringify({ mode: "none" }));
  writeFileSync(join(projectDir, ".pi/settings.json"), JSON.stringify({ pinory: { approvalMode: "trusted" } }));
  writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: [{ id: "release-test", name: "Release verification", path: projectDir, summary: "Test", executionMode: "host-unrestricted" }] }));
  const text = "Production preview 中文", filename = "release-preview.txt";
  writeFileSync(join(projectDir, filename), text);
  const socket = createServer(); socket.listen(0, "127.0.0.1"); await once(socket, "listening");
  const port = socket.address().port; await new Promise(done => socket.close(done));
  const origin = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [join(runtime, "build/server/server.js")], { cwd: runtime, windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NODE_ENV: "production", PINORY_HOME: home,
      PINORY_RUNTIME_HOME: join(temporary, "runtime-home"), PINORY_RUNTIME_DIR: join(temporary, "runtime"), PINORY_CACHE_DIR: join(temporary, "cache"),
      PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" } });
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  child.on("error", error => { output += String(error); });
  const deadline = Date.now() + 30000;
  for (;;) {
    try { if ((await (await fetch(origin + "/api/health", { signal: AbortSignal.timeout(1000) })).json()).ok) break; } catch {}
    assert.ok(child.exitCode === null && Date.now() < deadline, output || "Server did not become healthy");
    await delay(50);
  }
  // The shipped launcher must work without the source files excluded from releases.
  const readiness = spawn(process.execPath, [join(runtime, "build/server/readiness-check.js"), origin + "/api/health", "5000"], {
    cwd: runtime, env: { ...process.env, PINORY_HOME: home }, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  let readinessError = "";
  readiness.stderr.on("data", chunk => { readinessError += chunk; });
  const [readinessCode] = await once(readiness, "exit");
  assert.equal(readinessCode, 0, readinessError || "Packaged readiness check failed");
  const projects = await (await fetch(origin + "/api/projects")).json();
  const project = projects.projects.find(item => item.path === projectDir);
  assert.ok(project, JSON.stringify(projects));
  const post = async (path, body, token) => {
    const response = await fetch(origin + path, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { "x-pinory-app-connection": token } : {}) },
      body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    const data = await response.json(); assert.equal(response.status, 200, JSON.stringify(data)); return data;
  };
  for (const [id, view, tool] of [["pinory-files", "files", "files.list"], ["pinory-tasks", "tasks", "tasks.read"]]) {
    let connection = await post("/api/apps/open", { projectId: project.id, key: `${id}:${view}` });
    const mcp = (method, params) => post("/api/apps/mcp", { method, params }, connection.token);
    try {
      const tools = await mcp("tools/list", {}); assert.ok(tools.tools.some(item => item.name === tool));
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
      const before = await post("/api/apps/diagnostics", {}, connection.token);
      await post("/api/apps/reload", {}, connection.token);
      connection = await post("/api/apps/open", { projectId: project.id, key: `${id}:${view}` });
      const retained = await mcp("tools/call", { name: tool, arguments: {} });
      assert.notEqual(retained.isError, true, JSON.stringify(retained));
      if (id === "pinory-files") assert.ok(retained.structuredContent.entries.some(entry => entry.name === filename));
      else assert.ok(retained.structuredContent.tasks.some(task => task.title === "Release verification todo"));
      const after = await post("/api/apps/diagnostics", {}, connection.token);
      assert.ok(before.runtimes.length && after.runtimes.length);
      assert.notEqual(after.runtimes[0].id, before.runtimes[0].id, "Full reload must replace the module graph");
      console.log(`PASS ${id}: release MCP, business operations and data persistence after full module reload`);
    } finally { await post("/api/apps/close", {}, connection.token); }
  }
  if (verifyUi) {
    const scenarioFile = join(temporary, "tasks-scenario.json");
    const row = ".task-note-row:has-text('UI verification todo')";
    writeFileSync(scenarioFile, JSON.stringify({ viewport: { width: 390, height: 844 }, steps: [
      { action: "fill", target: { css: ".task-capture input" }, value: "UI verification todo" },
      { action: "click", target: { role: "button", name: "提交" } },
      { action: "visible", target: { text: "UI verification todo" } },
      { action: "click", target: { css: `${row} .task-note-actions button`, index: 1 } },
      { action: "visible", target: { text: "确认删除？" } },
      { action: "click", target: { css: `${row} .task-note-actions button`, index: 1 } },
      { action: "visible", target: { text: "UI verification todo" } },
      { action: "click", target: { css: `${row} .task-note-actions button`, index: 1 } },
      { action: "click", target: { css: `${row} .task-note-actions .danger` } },
      { action: "hidden", target: { text: "UI verification todo" } },
    ] }));
    const verifier = spawn(process.execPath, [resolve(import.meta.dirname, "verify-installed-app.mjs"), "--url", origin,
      "--project", project.id, "--key", "pinory-tasks:tasks", "--scenario", scenarioFile,
      "--output", verificationReport('app-runtime-ui-verification')], { stdio: "inherit", windowsHide: true });
    const [code] = await once(verifier, "exit"); assert.equal(code, 0, "Installed App UI scenario failed");
  }
} catch (error) {
  console.error(output); throw error;
} finally {
  if (child && child.exitCode === null) {
    const exited = once(child, "exit"); child.kill();
    await Promise.race([exited, delay(5000)]);
    if (child.exitCode === null) { child.kill("SIGKILL"); await exited; }
  }
  rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
