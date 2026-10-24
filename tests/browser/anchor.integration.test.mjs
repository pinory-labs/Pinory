import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stopRuntime } from "./stop-runtime.mjs";

const root = mkdtempSync(join(tmpdir(), "pi-browser-anchor-probe-"));
process.env.PINORY_AGENT_DIR = join(root, "userdata", ".pi");
process.env.PINORY_PROJECT_DIR = root;
const { BrowserManager, discoverChrome } = await import(`../../resources/extensions/pinory-browser/lib/browser-manager.mjs?anchor=${Date.now()}`);
const { probeWorkflowLocator } = await import(`../../resources/extensions/pinory-browser/lib/workflow-runner.mjs?anchor=${Date.now()}`);
const { replayWorkflow, workflowRun, workflowSave } = await import(`../../resources/extensions/pinory-browser/lib/workflow.mjs?anchor=${Date.now()}`);

test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test("Anchor probe audits main-first AND filtering and remains read-only", { timeout: 120000, skip: !discoverChrome() }, async () => {
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (request.url === "/frame") {
      response.end("<!doctype html><title>Anchor Frame</title><p>Frame content</p>");
      return;
    }
    response.end(`<!doctype html><title>Anchor Probe</title>
      <section class="record hidden-record" style="display:none"><h3>SKU Alpha</h3><div class="tier-card"><b>VIP</b><div class="field-row"><label>Amount</label><input class="amount"></div></div></section>
      <section class="record"><h3>SKU Alpha</h3><div class="tier-card"><b>Basic</b><div class="field-row"><label>Amount</label><input class="amount"></div></div><div class="tier-card"><b>VIP</b><div class="field-row"><label>Amount</label><input class="amount"></div></div></section>
      <section class="record"><h3>SKU Beta</h3><div class="tier-card"><b>VIP</b><div class="field-row"><label>Amount</label><input class="amount"></div></div></section>
      <section id="single-record"><strong>Single Target</strong><label>Amount <input class="single-amount"></label></section>
      <div id="visual-left"><span>Visual Alpha</span></div><div id="visual-right"><input id="cross-container-target"></div>
      <button id="replace-target" onclick="Array.from(document.querySelectorAll('input.amount')).find((element) => element.getClientRects().length)?.remove()">Replace target</button>
      <iframe id="anchor-frame" src="/frame"></iframe>`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const manager = new BrowserManager();
  const baseLocator = (anchors, filterVisible = true) => ({
    version: 1,
    candidates: [{
      strategy: "anchor",
      main: { selector: { strategy: "selector", value: "input.amount" }, kind: "input", ...(filterVisible ? { filters: { visible: true } } : {}) },
      anchors
    }]
  });
  const anchorsFor = (product, includeTier = true) => [
    { name: "product", formula: `$(this).closest('.record').find("*:contains('${product}')")` },
    ...(includeTier ? [{ name: "tier", formula: "$(this).closest('.tier-card').find(\"*:contains('VIP')\")" }] : []),
    { name: "field", formula: "$(this).closest('.field-row').find(\"label:contains('Amount')\")" }
  ];
  try {
    await manager.launch({ session: "probe", mode: "chrome", url: `http://127.0.0.1:${address.port}`, headed: false, interactionMode: "direct" });
    const before = await manager.get("probe").connection.send("Runtime.evaluate", { expression: "document.body.dataset.touched || ''", returnByValue: true });

    const singleMain = await probeWorkflowLocator(manager, {
      session: "probe",
      locator: {
        version: 1,
        candidates: [{
          strategy: "anchor",
          main: { selector: { strategy: "selector", value: "input.single-amount" }, kind: "input", filters: { visible: true } },
          anchors: [
            { name: "record", formula: "$(this).closest('#single-record').find(\"*:contains('Single Target')\")" },
            { name: "field", formula: "$(this).parent('label').filter(\"label:contains('Amount')\")" }
          ]
        }]
      }
    });
    assert.equal(singleMain.mainCandidateCount, 1);
    assert.equal(singleMain.uniqueVisible, true);
    assert.deepEqual(singleMain.anchors.map((anchor) => [anchor.beforeCandidateCount, anchor.passedCandidateCount]), [[1, 1], [1, 1]]);

    const unique = await probeWorkflowLocator(manager, { session: "probe", locator: baseLocator(anchorsFor("SKU Beta")) });
    assert.equal(unique.readOnly, true);
    assert.equal(unique.mainCandidateCount, 3);
    assert.equal(unique.finalVisibleCount, 1);
    assert.equal(unique.uniqueVisible, true);
    assert.deepEqual(unique.anchors.map((anchor) => [anchor.name, anchor.beforeCandidateCount, anchor.passedCandidateCount, anchor.filteredCandidateCount]), [
      ["product", 3, 1, 2], ["tier", 1, 1, 0], ["field", 1, 1, 0]
    ]);

    const progressive = await probeWorkflowLocator(manager, { session: "probe", locator: baseLocator(anchorsFor("SKU Alpha")) });
    assert.equal(progressive.mainCandidateCount, 3);
    assert.equal(progressive.finalVisibleCount, 1);
    assert.deepEqual(progressive.anchors.map((anchor) => [anchor.beforeCandidateCount, anchor.passedCandidateCount, anchor.filteredCandidateCount]), [
      [3, 2, 1], [2, 1, 1], [1, 1, 0]
    ]);

    const zero = await probeWorkflowLocator(manager, { session: "probe", locator: baseLocator(anchorsFor("SKU Gamma", false)) });
    assert.equal(zero.failureAnchor, "product");
    assert.equal(zero.failureReason, "anchor_zero_candidates");
    assert.deepEqual([zero.anchors[0].beforeCandidateCount, zero.anchors[0].passedCandidateCount, zero.anchors[0].filteredCandidateCount], [3, 0, 3]);

    const multiple = await probeWorkflowLocator(manager, {
      session: "probe",
      locator: baseLocator([
        { name: "product", formula: "$(this).closest('.record').find(\"*:contains('SKU Alpha')\")" },
        { name: "multiple-evidence", formula: "$(this).closest('.record').find('*')" },
        { name: "field", formula: "$(this).closest('.field-row').find(\"label:contains('Amount')\")" }
      ])
    });
    assert.equal(multiple.finalVisibleCount, 2);
    assert.equal(multiple.uniqueVisible, false);
    assert.equal(multiple.failureReason, "multiple_visible_candidates");
    assert.ok(multiple.anchors[1].multipleEvidenceCandidateCount > 0);

    const hidden = await probeWorkflowLocator(manager, { session: "probe", locator: baseLocator(anchorsFor("SKU Alpha"), false) });
    assert.equal(hidden.finalVisibleCount, 1);
    assert.equal(hidden.candidates[0].anchorDiagnostics.hiddenCandidateCount, 1);

    const batch = workflowSave({ workflow: {
      version: 1,
      name: "Anchor Target Set Batch",
      parameters: {},
      targets: { rows: "input.amount" },
      steps: [{
        id: "process-rows",
        type: "foreachTarget",
        targetRef: "rows",
        as: "row",
        maxIterations: 3,
        collectAs: "classes",
        result: { className: { $var: "row-class" } },
        steps: [
          { id: "scroll-row", type: "scrollIntoView", locator: { $target: "row" } },
          { id: "read-class", type: "extractAttribute", locator: { $target: "row" }, attribute: "class", saveAs: "row-class" }
        ]
      }],
      outputs: { classes: { $var: "classes" } }
    } });
    const batchRun = await replayWorkflow(manager, { session: "probe", name: batch.name });
    assert.equal(batchRun.status, "completed");
    assert.deepEqual(batchRun.outputs.classes, [{ className: "amount" }, { className: "amount" }, { className: "amount" }]);
    assert.equal(JSON.stringify(workflowRun(batchRun.runId)).includes("targethandle:"), false);
    assert.equal(JSON.stringify(manager.trace("probe").actions).includes("targethandle:"), false);
    const handlesAfterBatch = await manager.get("probe").connection.send("Runtime.evaluate", {
      expression: "globalThis.__piBrowserAutomationTargetHandles?.size || 0",
      returnByValue: true
    });
    assert.equal(handlesAfterBatch.result.value, 0);

    const empty = workflowSave({ workflow: {
      version: 1,
      name: "Empty Target Set",
      parameters: {},
      targets: { missing: "#does-not-exist" },
      steps: [{ id: "empty", type: "foreachTarget", targetRef: "missing", as: "item", steps: [] }],
      outputs: {}
    } });
    await assert.rejects(
      () => replayWorkflow(manager, { session: "probe", name: empty.name }),
      (error) => error?.code === "TARGET_SET_EMPTY" && error?.locatorDiagnostics?.[0]?.count === 0
    );

    const bounded = workflowSave({ workflow: {
      version: 1,
      name: "Bounded Target Set",
      parameters: {},
      targets: { rows: "input.amount" },
      steps: [{ id: "bounded", type: "foreachTarget", targetRef: "rows", as: "item", maxIterations: 2, steps: [] }],
      outputs: {}
    } });
    await assert.rejects(
      () => replayWorkflow(manager, { session: "probe", name: bounded.name }),
      (error) => error?.code === "TARGET_SET_LIMIT" && /maxIterations is 2/.test(error.message)
    );

    const ambiguous = workflowSave({ workflow: {
      version: 1,
      name: "Ambiguous Ordinary Action",
      parameters: {},
      steps: [{ id: "must-not-click-many", type: "click", locator: "input.amount" }],
      outputs: {}
    } });
    await assert.rejects(
      () => replayWorkflow(manager, { session: "probe", name: ambiguous.name }),
      (error) => error?.code === "LOCATOR_NOT_UNIQUE" && /exactly one visible/.test(error.message)
    );

    const crossContainer = await probeWorkflowLocator(manager, {
      session: "probe",
      locator: {
        version: 1,
        candidates: [{
          strategy: "anchor",
          main: { selector: { strategy: "selector", value: "#cross-container-target" }, kind: "input" },
          anchors: [{ name: "visual-label", formula: "$(this).closest('#visual-left').find(\"*:contains('Visual Alpha')\")" }]
        }]
      }
    });
    assert.equal(crossContainer.mainCandidateCount, 1);
    assert.equal(crossContainer.failureAnchor, "visual-label");
    assert.equal(crossContainer.failureReason, "anchor_zero_candidates");
    assert.equal(crossContainer.finalVisibleCount, 0);

    const failingWorkflow = workflowSave({ workflow: {
      version: 1,
      name: "Cross Container Anchor Failure",
      parameters: {},
      targets: {
        cross: {
          version: 1,
          candidates: [{
            strategy: "anchor",
            main: { selector: { strategy: "selector", value: "#cross-container-target" }, kind: "input" },
            anchors: [{ name: "visual-label", formula: "$(this).closest('#visual-left').find(\"*:contains('Visual Alpha')\")" }]
          }]
        }
      },
      steps: [{ id: "must-not-click", type: "click", targetRef: "cross" }],
      outputs: {}
    } });
    let workflowFailure;
    try {
      await replayWorkflow(manager, { session: "probe", name: failingWorkflow.name });
    } catch (error) {
      workflowFailure = error;
    }
    assert.equal(workflowFailure?.code, "LOCATOR_NOT_UNIQUE");
    assert.match(workflowFailure.message, /anchor "visual-label" reduced candidates to zero/);
    assert.equal(workflowFailure.locatorDiagnostics[0].anchorDiagnostics.failureAnchor, "visual-label");
    const persistedFailure = workflowRun(workflowFailure.runId);
    assert.equal(persistedFailure.error.locatorDiagnostics[0].selector, "locatorpath:<redacted-target-plan>");
    assert.equal(persistedFailure.error.locatorDiagnostics[0].anchorDiagnostics.failureReason, "anchor_zero_candidates");

    const staleHandle = workflowSave({ workflow: {
      version: 1,
      name: "Stale Target Handle",
      parameters: {},
      targets: { rows: "input.amount" },
      steps: [{
        id: "replace-and-process",
        type: "foreachTarget",
        targetRef: "rows",
        as: "row",
        maxIterations: 3,
        steps: [
          { id: "replace", type: "click", locator: "#replace-target" },
          { id: "use-stale-target", type: "click", locator: { $target: "row" } }
        ]
      }],
      outputs: {}
    } });
    await assert.rejects(
      () => replayWorkflow(manager, { session: "probe", name: staleHandle.name }),
      (error) => error?.code === "TARGET_HANDLE_STALE"
    );

    const frames = await manager.frames("probe");
    const frame = frames.find((item) => item.url?.endsWith("/frame") && item.attached);
    assert.ok(frame);
    await manager.switchFrame("probe", frame.id);
    const frameLocator = manager.get("probe").activeFrameLocator;
    await manager.switchFrame("probe");
    const frameHandle = workflowSave({ workflow: {
      version: 1,
      name: "Frame Changed Target Handle",
      parameters: {},
      targets: { rows: "input.amount" },
      steps: [{
        id: "frame-and-process",
        type: "foreachTarget",
        targetRef: "rows",
        as: "row",
        maxIterations: 3,
        steps: [
          { id: "switch-frame", type: "wait", milliseconds: 0, frame: frameLocator },
          { id: "use-frame-stale-target", type: "click", locator: { $target: "row" } }
        ]
      }],
      outputs: {}
    } });
    await assert.rejects(
      () => replayWorkflow(manager, { session: "probe", name: frameHandle.name }),
      (error) => error?.code === "TARGET_HANDLE_CONTEXT_CHANGED"
    );

    const after = await manager.get("probe").connection.send("Runtime.evaluate", { expression: "document.body.dataset.touched || ''", returnByValue: true });
    assert.equal(after.result.value, before.result.value);
  } finally {
    try {
      await Promise.all([...manager.sessions.keys()].map(session => stopRuntime(manager, session)));
      assert.equal(manager.sessions.size, 0, "Test browser must stop before deleting its profile");
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }
});
