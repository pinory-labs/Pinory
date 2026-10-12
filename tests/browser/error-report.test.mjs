import test from "node:test";
import assert from "node:assert/strict";
import { formatToolError, getToolErrorReport } from "../../resources/extensions/pinory-browser/lib/error-report.mjs";

test("runtime target handles are redacted from every structured diagnostic surface", () => {
  const handle = "targethandle:0123456789abcdef:2";
  const error = new Error(`element is detached; diagnostics={"selector":"${handle}"}`);
  error.code = "BROWSER_ACTIONABILITY";
  error.diagnostics = { selector: handle, domReplaced: true };
  error.postconditionDiagnostics = {
    action: "click",
    condition: "state",
    selector: handle
  };
  error.locatorDiagnostics = [
    { selector: handle, count: 0, visibleCount: 0 }
  ];

  const report = getToolErrorReport(error, {
    tool: "workflow_replay",
    args: { session: "shop" }
  });

  const serialized = JSON.stringify(report);
  assert.equal(report.locatorDiagnostics[0].selector, "targethandle:<redacted>");
  assert.equal(report.actionabilityDiagnostics.selector, "targethandle:<redacted>");
  assert.equal(report.postconditionDiagnostics.selector, "targethandle:<redacted>");
  assert.doesNotMatch(serialized, /0123456789abcdef/);
});

test("browser tool reports preserve phase and workflow context without sensitive state values", () => {
  const error = new Error("browser_type postcondition value was not satisfied; diagnostics={value:'secret'}");
  error.code = "BROWSER_POSTCONDITION_TIMEOUT";
  error.workflowStep = { id: "enter-password", path: "steps[3]", type: "type", phase: "postcondition", attempt: 2 };
  error.postconditionDiagnostics = {
    action: "type",
    condition: "value",
    selector: "#password",
    expected: { value: "secret-value" },
    before: { value: "old-secret", checked: false },
    last: { value: "new-secret", checked: false },
    waitedMs: 3000,
    samples: 30,
    missingSamples: 0,
    stableMs: 0
  };

  const report = getToolErrorReport(error, { tool: "browser_type", args: { session: "shop" } });
  const serialized = JSON.stringify(report);
  assert.equal(report.tool, "browser_type");
  assert.equal(report.phase, "postcondition");
  assert.equal(report.workflowStep.id, "enter-password");
  assert.doesNotMatch(serialized, /secret/);
  assert.match(formatToolError(report), /步骤：enter-password/);
  assert.match(formatToolError(report), /动作结果验证/);
});

test("Anchor failure reports retain bounded stages and redact TargetPlan source", () => {
  const error = new Error("workflow locator did not resolve to exactly one visible element; anchor \"account\" reduced candidates to zero");
  error.code = "LOCATOR_NOT_UNIQUE";
  error.locatorDiagnostics = [{
    selector: "locatorpath:{\"secret\":\"literal-secret\"}",
    count: 0,
    visibleCount: 0,
    hiddenCount: 0,
    anchorDiagnostics: {
      kind: "anchor",
      mainCandidateCount: 3,
      mainSamples: [{ tag: "input", id: "amount" }],
      anchors: [{ name: "account", beforeCandidateCount: 3, passedCandidateCount: 0, filteredCandidateCount: 3, evidenceMatchCount: 0, multipleEvidenceCandidateCount: 0 }],
      survivingMainCount: 0,
      expectedMatchCount: 0,
      finalVisibleCount: 0,
      hiddenCandidateCount: 0,
      uniqueVisible: false,
      failureAnchor: "account",
      failureAnchorIndex: 0,
      failureReason: "anchor_zero_candidates"
    }
  }];

  const report = getToolErrorReport(error, { tool: "workflow_replay", args: { session: "shop" } });
  assert.equal(report.locatorDiagnostics[0].selector, "locatorpath:<redacted-target-plan>");
  assert.equal(report.locatorDiagnostics[0].anchorDiagnostics.anchors[0].filteredCandidateCount, 3);
  assert.doesNotMatch(JSON.stringify(report), /literal-secret/);
  assert.match(formatToolError(report), /归零 Anchor：account/);
});
