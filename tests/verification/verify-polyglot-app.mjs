import { provisionProjects, ownerClient } from "./control-plane.mjs";
let fetch = globalThis.fetch;
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { resolveVersionedRuntimeDirectory } from "../../resources/extension-runtime/runtime-environment.mjs";
import { setTimeout as delay } from "node:timers/promises";
import { executeProcess } from "../../resources/extension-runtime/runtime-manager.mjs";
import { isolatedEnvironment, verificationReport, verificationTemp } from "./context.mjs";
import { packageApp } from "../../scripts/package-app.mjs";
const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");

// Exercise a distributable package through the production host, without installing
// demonstration Apps or changing settings in the user's real projects.
const installation = resolve(import.meta.dirname, "../..");
const temporary = mkdtempSync(join(verificationTemp(), "pinory-polyglot-"));
const source = join(temporary, "independent-source"), distribution = join(temporary, "distribution");
const release = join(temporary, "release"), home = join(temporary, "external-userdata"), project = join(home, "work");
const env = isolatedEnvironment(join(temporary, "build-environment"));
const native = process.argv.includes("--native");
const hostUnrestricted = process.argv.includes("--host-unrestricted");
const report = { native, executionMode: hostUnrestricted ? "host-unrestricted" : "project-isolated", results: [] };
let child, output = "";
try {
  cpSync(join(installation, "docs/public/examples/polyglot-app"), source, { recursive: true,
    filter: file => !["node_modules", "client.js"].includes(file.split(/[\\/]/).at(-1)) });
  const nodeRuntime = resolveVersionedRuntimeDirectory(join(installation, "runtime"), "node");
  const node = nodeRuntime
    ? join(nodeRuntime, process.platform === "win32" ? "node.exe" : "bin/node")
    : process.execPath;
  const npm = join(dirname(node), process.platform === "win32" ? "node_modules/npm/bin/npm-cli.js" : "../lib/node_modules/npm/bin/npm-cli.js");
  assert.ok(existsSync(npm), `Node runtime must include its npm CLI: ${npm}`);
  const install = await executeProcess(node, [npm, "install", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: source, env, timeoutMs: 300000 });
  assert.equal(install.code, 0, install.stderr);
  const goRuntime = resolveVersionedRuntimeDirectory(join(installation, "runtime"), "go");
  const go = process.env.PINORY_GO ?? join(goRuntime ?? join(installation, "runtime", "go", "1.27.2", `${process.platform}-${process.arch}`), "bin", process.platform === "win32" ? "go.exe" : "go");
  const built = await executeProcess(process.execPath, ["build.mjs", ...(native ? ["--native"] : [])], {
    cwd: source, env: { ...env, ...(native ? { PINORY_GO: go } : {}) }, timeoutMs: 300000 });
  assert.equal(built.code, 0, built.stderr);
  await packageApp(source, distribution, { installLocal: true });
  const production = JSON.parse(readFileSync(join(distribution, "package-lock.json"))).packages;
  const original = JSON.parse(readFileSync(join(source, "package-lock.json"))).packages;
  assert.deepEqual(production[""].dependencies, original[""].dependencies);
  assert.equal(production[""].devDependencies, undefined);
  for (const [key, entry] of Object.entries(production)) if (key) assert.deepEqual(entry, original[key]);
  assert.ok(!production["node_modules/esbuild"] && !production["node_modules/@modelcontextprotocol/ext-apps"]);
  // Keep the reproducible lock in the report; source example lock is maintained separately.
  cpSync(join(source, "package-lock.json"), verificationReport("polyglot-example-package-lock.json"));

  mkdirSync(release);
  for (const item of ["build", "dist", "resources", "docs/public", "package.json", "README.md"]) {
    cpSync(join(installation, item), join(release, item), { recursive: true,
      filter: file => !["vendor", "node_modules", ".pi"].includes(basename(file)) });
  }
  symlinkSync(join(installation, "node_modules"), join(release, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  mkdirSync(join(home, ".pi"), { recursive: true });
  mkdirSync(join(project, ".pi"), { recursive: true });
  const settings = backend => ({ pinory: { approvalMode: "trusted" }, apps: { entries: { "pinory-polyglot-example": { config: { backend } } } } });
  writeFileSync(join(project, ".pi/settings.json"), JSON.stringify(settings("python")));
  await provisionProjects(home, [{ id: "polyglot", name: "Polyglot verification", path: project, summary: "Test",
    executionMode: hostUnrestricted ? "host-unrestricted" : "project-isolated" }], release);
  if (hostUnrestricted) writeProjectRuntimeSettings(project, { approvalMode: "trusted" });
  const socket = createServer(); socket.listen(0, "127.0.0.1"); await once(socket, "listening");
  const port = socket.address().port; await new Promise(done => socket.close(done));
  const origin = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [join(release, "build/server/server.js")], { cwd: release, windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"], env: { ...env, NODE_ENV: "production", PINORY_HOME: home,
      PINORY_RUNTIME_DIR: join(installation, "runtime"), PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port) } });
  child.stdout.on("data", value => { output += value; });
  child.stderr.on("data", value => { output += value; });
  child.on("error", error => { output += String(error); });
  const deadline = Date.now() + 60000;
  for (;;) {
    try { if ((await (await fetch(origin + "/api/auth/status", { signal: AbortSignal.timeout(1000) })).json()).required) break; } catch {}
    assert.ok(child.exitCode === null && Date.now() < deadline, output || "Server did not become healthy");
    await delay(100);
  }
  fetch = await ownerClient(origin);
  const projects = await (await fetch(origin + "/api/projects")).json();
  const registered = projects.projects.find(item => item.path === project);
  assert.ok(registered, JSON.stringify(projects));
  assert.equal(registered.executionMode, report.executionMode, "The project control plane must use the requested execution mode");
  const post = async (path, body, token) => {
    const response = await fetch(origin + path, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { "x-pinory-app-connection": token } : {}) },
      body: JSON.stringify(body), signal: AbortSignal.timeout(120000) });
    const data = await response.json(); assert.equal(response.status, 200, JSON.stringify(data)); return data;
  };
  for (const [scope, directory] of [["system", join(release, "resources/apps")], ["global", join(home, ".pi/apps")], ["project", join(project, ".pi/apps")]]) {
    const installed = join(directory, "pinory-polyglot-example");
    cpSync(distribution, installed, { recursive: true });
    try {
      for (const backend of native ? ["python", "native"] : ["python"]) {
        writeFileSync(join(project, ".pi/settings.json"), JSON.stringify(settings(backend)));
        let connection = await post("/api/apps/open", { projectId: registered.id, key: "pinory-polyglot-example:calculate" });
        try {
          await post("/api/apps/reload", {}, connection.token);
          connection = await post("/api/apps/open", { projectId: registered.id, key: "pinory-polyglot-example:calculate" });
          const tools = await post("/api/apps/mcp", { method: "tools/list", params: {} }, connection.token);
          assert.ok(tools.tools.some(tool => tool.name === "calculate"));
          const resource = await post("/api/apps/mcp", { method: "resources/read", params: { uri: "ui://pinory-polyglot-example/main.html" } }, connection.token);
          assert.match(resource.contents[0].text, /<html/i);
          const result = await post("/api/apps/mcp", { method: "tools/call", params: { name: "calculate", arguments: { quantity: 3, unitPriceCents: 1250 } } }, connection.token);
          assert.notEqual(result.isError, true, JSON.stringify(result));
          assert.equal(result.structuredContent.totalCents, 3750, JSON.stringify(result));
          assert.equal(result.structuredContent.backend, backend, "The configured backend must actually execute");
          report.results.push({ scope, backend, totalCents: result.structuredContent.totalCents });
          console.log(`PASS ${scope} / ${backend}: independent package, modern MCP, UI resource and real business process`);
        } finally { await post("/api/apps/close", {}, connection.token); }
      }
    } finally { rmSync(installed, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  }
  report.ok = true;
} catch (error) {
  console.error(output); throw error;
} finally {
  if (child && child.exitCode === null) {
    const exited = once(child, "exit"); child.kill();
    await Promise.race([exited, delay(5000)]);
    if (child.exitCode === null) { child.kill("SIGKILL"); await exited; }
  }
  writeFileSync(verificationReport("polyglot-app-verification.json"), JSON.stringify(report, null, 2));
  rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
