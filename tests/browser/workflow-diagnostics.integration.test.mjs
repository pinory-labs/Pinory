import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stopRuntime } from "./stop-runtime.mjs";

const root = mkdtempSync(join(tmpdir(), "pinory-workflow-diagnostics-"));
process.env.PINORY_AGENT_DIR = join(root, "home", ".pi");
process.env.PINORY_PROJECT_DIR = root;
const { BrowserManager, discoverChrome } = await import("../../resources/apps/pinory-browser/lib/browser-manager.mjs");
const { executeWorkflow, workflowRunResult } = await import("../../resources/apps/pinory-browser/lib/workflow-runner.mjs");
const { getToolErrorReport, formatToolError } = await import("../../resources/apps/pinory-browser/lib/error-report.mjs");

test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

test("real browser keeps save dispatch, confirmation timeout and visible failure feedback distinct", {
  timeout: 45000, skip: !discoverChrome()
}, async () => {
  const secret = "private-fixture-value";
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>Save fixture</title>
      <button id="save" onclick="window.saves++;document.querySelector('[role=alert]').textContent='Validation failed ${secret}'">Save</button>
      <div role="alert"></div><div style="display:none" role="status">hidden message</div>
      <div>unrelated body must not be collected</div><script>window.saves=0</script>`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const manager = new BrowserManager();
  try {
    await manager.launch({ session: "fixture", mode: "chrome", url: `http://127.0.0.1:${server.address().port}/`, headed: false, interactionMode: "direct" });
    const workflow = { version: 1, name: "Save diagnostics fixture",
      parameters: { credential: { type: "string", required: true, sensitive: true } }, outputs: {}, steps: [
        { id: "save", type: "click", locator: "#save", sensitive: true, maxAttempts: 1 },
        { id: "confirmation", type: "waitForText", expected: "Saved successfully", match: "contains", timeoutMs: 400, maxAttempts: 1 }
      ] };
    await assert.rejects(executeWorkflow(manager, workflow, { session: "fixture", confirmSensitive: true,
      allowPlaintextSensitive: true, parameters: { credential: secret } }), error => {
      assert.equal(error.code, "BROWSER_WAIT_TIMEOUT");
      assert.equal(error.workflowStep.phase, "wait");
      assert.ok(error.waitDiagnostics.samples > 0);
      assert.ok(error.waitDiagnostics.waitedMs >= 350 && error.waitDiagnostics.waitedMs < 2000);
      assert.equal(error.waitDiagnostics.lastMatched, false);
      const run = workflowRunResult(error.runId);
      assert.equal(run.completedSteps, 1);
      assert.deepEqual(run.steps[0].summary, { ok: true, actionDispatched: true });
      assert.deepEqual(run.error.page.feedback, ["Validation failed [REDACTED]"]);
      assert.equal(JSON.stringify(run).includes(secret), false);
      assert.equal(JSON.stringify(run).includes("unrelated body"), false);
      const report = formatToolError(getToolErrorReport(error, { tool: "workflow_replay", args: { session: "fixture" } }));
      assert.match(report, /页面提示：Validation failed \[REDACTED\]/);
      assert.match(report, /等待诊断/);
      return true;
    });
    const result = await manager.get("fixture").connection.send("Runtime.evaluate", { expression: "window.saves", returnByValue: true });
    assert.equal(result.result.value, 1, "failure diagnosis must not retry a save");
  } finally {
    if (manager.sessions.has("fixture")) await stopRuntime(manager, "fixture");
    await manager.shutdown();
    await new Promise(resolve => server.close(resolve));
  }
});

for (const [scenario, interactionMode] of [["short-lived confirmation", "direct"], ["confirmation beyond 50000 characters", "direct"], ["short-lived confirmation", "humanized"]]) {
  test(`workflow detects ${scenario} in ${interactionMode} mode without repeating its save`, { timeout: 45000, skip: !discoverChrome() }, async () => {
    const expected = "Fixture operation confirmed";
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>Confirmation fixture</title>
        <button id="save" onclick="window.saves++;document.querySelector('[role=status]').textContent='${expected}';
          ${scenario.startsWith("short") ? "setTimeout(()=>document.querySelector('[role=status]').textContent='',500)" : ""}">Save</button>
        <p>${scenario.startsWith("short") ? "" : "fixture filler ".repeat(5000)}</p>
        <div role="status"></div><script>window.saves=0</script>`);
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const manager = new BrowserManager();
    try {
      await manager.launch({ session: "fixture", mode: "chrome", url: `http://127.0.0.1:${server.address().port}/`, headed: false, interactionMode });
      const workflow = { version: 1, name: "Confirmation timing fixture", parameters: {}, outputs: {}, steps: [
        { id: "save", type: "click", locator: "#save", sensitive: true, maxAttempts: 1 },
        { id: "confirmation", type: "waitForText", expected, match: "contains", timeoutMs: 800, maxAttempts: 1 }
      ] };
      const run = await executeWorkflow(manager, workflow, { session: "fixture", confirmSensitive: true });
      assert.equal(run.status, "completed");
      assert.equal(run.completedSteps, 2);
      const result = await manager.get("fixture").connection.send("Runtime.evaluate", { expression: "window.saves", returnByValue: true });
      assert.equal(result.result.value, 1, "confirmation handling must never repeat the save");
    } finally {
      if (manager.sessions.has("fixture")) await stopRuntime(manager, "fixture");
      await manager.shutdown();
      await new Promise(resolve => server.close(resolve));
    }
  });
}

test("a click followed by an explicit wait observes a replacement document", { timeout: 45000, skip: !discoverChrome() }, async () => {
  let navigations = 0;
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (request.url === "/result") {
      navigations += 1;
      setTimeout(() => response.end("<!doctype html><title>Result</title><p>Replacement document ready</p>"), 250);
    } else {
      response.end('<!doctype html><title>Start</title><button id="go" onclick="location.href=\'/result\'">Go</button>');
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const manager = new BrowserManager();
  try {
    await manager.launch({ session: "fixture", mode: "chrome", url: `http://127.0.0.1:${server.address().port}/`, headed: false, interactionMode: "direct" });
    const workflow = { version: 1, name: "Navigation handoff fixture", parameters: {}, outputs: {}, steps: [
      { id: "navigate", type: "click", locator: "#go", maxAttempts: 1 },
      { id: "ready", type: "waitForText", expected: "Replacement document ready", match: "contains", timeoutMs: 5000, maxAttempts: 1 }
    ] };
    const run = await executeWorkflow(manager, workflow, { session: "fixture" });
    assert.equal(run.status, "completed");
    assert.equal(navigations, 1, "navigation must not replay the click");
  } finally {
    if (manager.sessions.has("fixture")) await stopRuntime(manager, "fixture");
    await manager.shutdown();
    await new Promise(resolve => server.close(resolve));
  }
});
