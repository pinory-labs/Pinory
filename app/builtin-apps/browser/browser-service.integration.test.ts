import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { extensionDataPath } from "../../../resources/extension-runtime/extension-data.ts";
import { verificationBrowserExecutable } from "../../../tests/verification/context.mjs";

test("App Worker replays a local workflow and resumes manual handoff without duplicate steps", { skip: process.env.PINORY_BROWSER_E2E !== "1", timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-e2e-")), saved: any[] = [];
  const dataRoot = extensionDataPath(root, "pinory-browser", "app");
  const previousHome = process.env.PINORY_HOME;
  process.env.PINORY_HOME = join(root, "home");
  const { browserCall, browserMcpConnection, browserPanelCall, stopBrowserServices } = await import("./service.ts");
  const { writeProjectRuntimeSettings } = await import("../../core/project-settings.ts");
  const { listMcpRuntimes } = await import("../../core/mcp-runtime-registry.ts");
  const { getSecurityRuntime } = await import("../../core/security/runtime.ts");
  const { withSecurityContext } = await import("../../core/security/context.ts");
  const { browserRoot } = await import("./plan.ts");
  const { handleBrowserPanelRequest } = await import(pathToFileURL(join(browserRoot, "lib", "browser-panel.mjs")).href);
  const server = createServer(async (req, res) => {
    if (req.url === "/save" && req.method === "POST") {
      let data = ""; for await (const chunk of req) data += chunk; saved.push(JSON.parse(data)); res.end("{}"); return;
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html><html><body><input id="value"><button id="save">Save</button><div id="done"></div><script>document.querySelector('#save').onclick=async()=>{const value=document.querySelector('#value').value;await fetch('/save',{method:'POST',body:JSON.stringify({value})});document.querySelector('#done').textContent=value;};</script></body></html>`);
  });
  server.listen(0, "127.0.0.1"); await new Promise<void>(r => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await browserCall(root, name, args); if (result.isError) throw new Error(JSON.stringify(result.structuredContent)); return result.structuredContent as any;
  };
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "off", executionMode: "host-unrestricted" });
    await call("account_save", { accountId: "default", mode: "chrome", browserPath: verificationBrowserExecutable(), allowedDomains: ["127.0.0.1"], interactionMode: "direct", confirm: true });
    const launched = await call("browser_launch", { session: "local-fixture", accountId: "default", headed: false, url: `${base}/fixture`, confirm: true });
    assert.equal(launched.mode, "chrome");
    const reused = await call("browser_launch", { session: "local-fixture", accountId: "default", headed: false, url: `${base}/fixture`, confirm: true });
    assert.equal(reused.reused, true);
    assert.equal(reused.target.id, launched.target.id);
    const connection = browserMcpConnection(root); await connection.connect(); assert.equal((await connection.listTools()).length, 59); await connection.close();
    assert.equal(listMcpRuntimes({ cwd: root }).filter(r => r.pluginId === "pinory-browser").length, 1);
    const view = await browserPanelCall(root, "fixture-viewer", "bootstrap"); assert.ok(view.view.image.startsWith("data:image/jpeg"));
    // Core returns images inline. The extension panel's file response must use its own private data root too.
    const media = await handleBrowserPanelRequest({ projectDir: root, sessionId: "media-fixture", action: "bootstrap" });
    const mediaDir = join(dataRoot, "ui-panels", "browser", "media-fixture");
    assert.ok(existsSync(join(mediaDir, media.view.mediaPath)));
    await handleBrowserPanelRequest({ projectDir: root, sessionId: "media-fixture", action: "close_panel" });
    assert.equal(existsSync(join(root, ".pi", "data", "pinory-browser")), false);
    await new Promise(r => setTimeout(r, 1600));
    await browserPanelCall(root, "fixture-viewer", "take_control");
    const denied = await browserCall(root, "browser_state", { session: "local-fixture" }); assert.equal(denied.isError, true);
    await browserPanelCall(root, "fixture-viewer", "release_control");
    await call("workflow_save", { confirm: true, workflow: { version: 1, name: "local-fixture", parameters: { value: { type: "string", required: true } }, steps: [
      { id: "fill", type: "type", selector: "#value", value: { $param: "value" } },
      { id: "save", type: "click", selector: "#save" },
      { id: "done", type: "waitForState", locator: "#done", property: "text", expected: { $param: "value" } }
    ] } });
    const run = await call("workflow_replay", { session: "local-fixture", name: "local-fixture", parameters: { value: "local-fixture-value" }, confirmSensitive: true });
    assert.equal(run.status, "completed");
    assert.deepEqual(saved, [{ value: "local-fixture-value" }]);
    const disk = JSON.parse(readFileSync(join(dataRoot, "workflow-runs", `${run.runId}.json`), "utf8"));
    assert.equal(disk.status, "completed");
    await call("browser_stop", { session: "local-fixture", confirm: true });
    const registry = JSON.parse(readFileSync(join(dataRoot, "runtimes.json"), "utf8")); assert.equal(Object.keys(registry.runtimes).length, 0);
    // Pause in the middle of an already-running workflow, then resume the same
    // run without repeating its first click. All writes remain local fixtures.
    await call("browser_launch", { session: "handoff", accountId: "default", headed: false, url: `${base}/fixture`, confirm: true });
    await call("workflow_save", { confirm: true, workflow: { version: 1, name: "handoff", steps: [
      { id: "before", type: "click", selector: "input" }, { id: "pause", type: "wait", milliseconds: 10000 }, { id: "after", type: "assertExists", selector: "input" }
    ] } });
    const original = call("workflow_replay", { session: "handoff", name: "handoff", confirmSensitive: true });
    // Teardown cancels this call if an intermediate assertion fails.
    void original.catch(() => {});
    const runDir = join(dataRoot, "workflow-runs"), deadline = Date.now() + 10000;
    while (!readdirSync(runDir).filter(file => file.endsWith(".json")).some(file => {
      const record = JSON.parse(readFileSync(join(runDir, file), "utf8"));
      return record.workflow === "handoff" && record.status === "running" && record.completedSteps >= 1;
    })) {
      assert.ok(Date.now() < deadline, "handoff workflow reaches its first completed step");
      await new Promise(r => setTimeout(r, 50));
    }
    await browserPanelCall(root, "pause-viewer", "bootstrap");
    await browserPanelCall(root, "pause-viewer", "take_control", { waitForIdle: true });
    const waiting = await original; assert.equal(waiting.status, "waiting_for_user");
    assert.ok(waiting.completedSteps >= 1);
    await browserPanelCall(root, "pause-viewer", "release_control");
    const resumed = await call("workflow_resume", { session: "handoff", runId: waiting.runId, action: "retry", confirm: true, confirmSensitive: true });
    assert.equal(resumed.runId, waiting.runId); assert.equal(resumed.status, "completed");
    const resumedRecord = JSON.parse(readFileSync(join(dataRoot, "workflow-runs", `${resumed.runId}.json`), "utf8"));
    assert.equal(resumedRecord.steps.filter((s: any) => s.id === "before").length, 1);
    const broker = getSecurityRuntime(root).broker;
    const grant = broker.addGrant({ effect: "allow", scope: "project", capability: "browser.control", principalId: "*", projectId: root });
    const running = browserCall(root, "browser_wait", { session: "handoff", milliseconds: 10000 });
    const cancelled = assert.rejects(running, /取消/); await new Promise(r => setTimeout(r, 300)); broker.revokeGrant(grant.id); await cancelled;
    await assert.rejects(withSecurityContext({ projectDir: root, constraints: { timeoutMs: 100 } },
      () => call("browser_wait", { session: "handoff", milliseconds: 10000 })), { name: "ExecutionTimeoutError" });
    assert.ok(await call("browser_state", { session: "handoff" }));
    await call("browser_stop", { session: "handoff", confirm: true });
  } finally {
    await stopBrowserServices(root); await new Promise<void>(r => server.close(() => r()));
    await (await import("../../core/security/audit.ts")).flushSecurityAuditLogs();
    (await import("../../core/agent-state.ts")).closeAgentStates();
    (await import("../../core/control-plane/index.ts")).closeControlPlane();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    if (previousHome === undefined) delete process.env.PINORY_HOME; else process.env.PINORY_HOME = previousHome;
  }
});

test("strict Browser Worker inspects a Skill inside the shared project boundary", { skip: process.env.PINORY_BROWSER_E2E !== "1", timeout: 60000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-skill-boundary-"));
  const skill = join(root, ".pi", "skills", "sandbox-source", "references");
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, "workflow.json"), JSON.stringify({
    version: 1, name: "sandbox-source", parameters: {}, steps: [], outputs: {}
  }));
  const previousHome = process.env.PINORY_HOME;
  const previousRuntimeDir = process.env.PINORY_RUNTIME_DIR;
  const runnerEnvironment = ["PINORY_CONTAINER_RUNTIME", "PINORY_CONTAINER_IMAGE"] as const;
  const previousRunnerEnvironment = Object.fromEntries(runnerEnvironment.map(name => [name, process.env[name]]));
  process.env.PINORY_HOME = join(root, "home");
  process.env.PINORY_RUNTIME_DIR = join(process.cwd(), "runtime");
  process.env.PINORY_CONTAINER_RUNTIME = "docker";
  process.env.PINORY_CONTAINER_IMAGE = process.env.PINORY_TEST_SUPERVISOR_IMAGE ?? "pinory-security-runner:supervisor-v6";
  const { browserCall, stopBrowserServices } = await import("./service.ts");
  const { writeProjectRuntimeSettings } = await import("../../core/project-settings.ts");
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "off", executionMode: "project-isolated" });
    const result = await browserCall(root, "workflow_skill_inspect", {
      skill: "sandbox-source",
      skillScope: "project",
      workflowFile: "references/workflow.json"
    });
    assert.equal(result.isError, false, JSON.stringify(result.structuredContent));
    assert.equal((result.structuredContent as any).valid, true);
    assert.equal((result.structuredContent as any).skill, "sandbox-source");
    assert.equal((result.structuredContent as any).skillScope, "project");
  } finally {
    await stopBrowserServices(root);
    await (await import("../../core/security/sandbox/project-containers.ts")).projectContainers.removeProject(root);
    await (await import("../../core/security/audit.ts")).flushSecurityAuditLogs();
    (await import("../../core/agent-state.ts")).closeAgentStates();
    (await import("../../core/control-plane/index.ts")).closeControlPlane();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    if (previousHome === undefined) delete process.env.PINORY_HOME; else process.env.PINORY_HOME = previousHome;
    if (previousRuntimeDir === undefined) delete process.env.PINORY_RUNTIME_DIR; else process.env.PINORY_RUNTIME_DIR = previousRuntimeDir;
    for (const name of runnerEnvironment) {
      const value = previousRunnerEnvironment[name];
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});
