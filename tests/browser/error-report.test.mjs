import test from "node:test";

test("Profile configuration errors name safe differences without probing or exposing private values", async () => {
  const error = Object.assign(new Error("Profile launch settings conflict"), { code: "BROWSER_PROFILE_CONFIGURATION_MISMATCH", launchSettingsDifferences: [
    { field: "headed", running: true, requested: false },
    { field: "viewport", running: { width: 1368, height: 872, secret: "hidden" }, requested: { width: 1920, height: 1080 } },
    { field: "proxyServer", running: "http://user:password@old", requested: "http://user:password@new" },
    { field: "arbitrary", requested: "hidden" }
  ] });
  await enrichToolError(error, { tool: "browser_launch", args: { session: "order" }, manager: { get() { assert.fail("configuration errors must not read browser pages"); } } });
  const report = getToolErrorReport(error), text = formatToolError(report);
  assert.equal(report.phase, "session_selection");
  assert.deepEqual(report.launchSettingsDifferences, [
    { field: "headed", running: true, requested: false },
    { field: "viewport", running: { width: 1368, height: 872 }, requested: { width: 1920, height: 1080 } },
    { field: "proxyServer" }
  ]);
  assert.match(text, /启动差异.*headed.*true.*false.*1368.*1920/);
  assert.match(report.suggestion, /共享一个浏览器进程/);
  assert.doesNotMatch(JSON.stringify(report), /password|hidden|arbitrary/);
});

test("Profile ownership errors never inspect unrelated pages or suggest replaying a workflow", async () => {
  let reads = 0;
  const error = Object.assign(new Error("browser Profile default is locked; 归属尚无法确认"), { code: "BROWSER_PROFILE_BUSY" });
  await enrichToolError(error, { tool: "browser_launch", args: { session: "baidu" }, manager: { get() { reads++; } } });
  const report = getToolErrorReport(error);
  assert.equal(reads, 0); assert.equal(report.phase, "profile_ownership");
  assert.match(formatToolError(report), /账号 Profile 归属/);
  assert.doesNotMatch(report.suggestion, /定位器|修正页面/);
});
import assert from "node:assert/strict";
import { enrichToolError, formatToolError, getToolErrorReport } from "../../resources/apps/pinory-browser/lib/error-report.mjs";

test("session selection failures do not inspect another identity's page", async () => {
  for (const code of ["BROWSER_SESSION_BUSY", "BROWSER_SESSION_CONFIGURATION_MISMATCH", "BROWSER_JOB_OWNER_UNAVAILABLE"]) {
    let reads = 0;
    const error = Object.assign(new Error("selection failed"), { code });
    await enrichToolError(error, { tool: "browser_open", args: { session: "existing" }, manager: { get() { reads++; } } });
    assert.equal(reads, 0);
    const report = getToolErrorReport(error);
    assert.notEqual(report.phase, "browser_runtime");
    assert.doesNotMatch(report.suggestion, /修正定位器/);
  }
});

test("browser update and extraction errors guide runtime preparation without reading a page", async () => {
  for (const error of [Object.assign(new Error("official metadata is offline"), { code: "BROWSER_UPDATE_UNAVAILABLE" }),
    Object.assign(new Error("extract permission denied"), { code: "EACCES" })]) {
    let pageReads = 0;
    await enrichToolError(error, { tool: "browser_install", args: { session: "old" }, manager: { get() { pageReads++; } } });
    const report = getToolErrorReport(error);
    assert.equal(report.phase, "browser_installation"); assert.equal(pageReads, 0);
    assert.doesNotMatch(report.suggestion, /修正定位器/);
    assert.match(report.suggestion, /无需/);
  }
});

test("account parameter and program discovery failures do not suggest page or locator retries", async () => {
  for (const [code, phase] of [["BROWSER_ACCOUNT_INVALID", "account_configuration"], ["BROWSER_PROGRAM_UNAVAILABLE", "browser_discovery"]]) {
    const error = Object.assign(new Error("fixture"), { code });
    let pageReads = 0;
    await enrichToolError(error, { args: { session: "old" }, manager: { get() { pageReads++; } } });
    const report = getToolErrorReport(error);
    assert.equal(report.phase, phase); assert.equal(pageReads, 0);
    assert.doesNotMatch(report.suggestion, /修正定位器/);
    if (code === "BROWSER_PROGRAM_UNAVAILABLE") assert.match(report.suggestion, /只有确认确实缺少才安装/);
    else assert.match(report.suggestion, /自动生成/);
  }
});

test("account lookup failures report only searched layers without inspecting an old page", async () => {
  let pageReads = 0;
  const error = Object.assign(new Error("project browser account is not configured: default"), {
    code: "BROWSER_ACCOUNT_NOT_CONFIGURED",
    accountLookup: { accountId: "default", requestedScope: "project", searchedScopes: ["project", "project", "private-path"], credentials: "must-not-appear" }
  });
  await enrichToolError(error, { tool: "browser_launch", args: { session: "old-session" }, manager: {
    get() { pageReads += 1; return null; }
  } });
  assert.equal(pageReads, 0, "account lookup must not inspect a preexisting session");
  const report = getToolErrorReport(error);
  assert.equal(report.phase, "account_resolution");
  assert.deepEqual(report.accountLookup, { accountId: "default", requestedScope: "project", searchedScopes: ["project"] });
  assert.equal(report.page, undefined);
  const text = formatToolError(report);
  assert.match(text, /阶段：账号查找/);
  assert.match(text, /请求范围：project；已查找：project/);
  assert.equal(JSON.stringify(report).includes("must-not-appear"), false);
});

test("workflow timeouts expose bounded wait observations and the page feedback captured at failure", () => {
  const report = getToolErrorReport(Object.assign(new Error("save confirmation timed out"), {
    code: "BROWSER_WAIT_TIMEOUT", waitDiagnostics: { type: "waitForText", samples: 6, waitedMs: 500, lastMatched: false },
    workflowPage: { url: "https://example.test/save?token=private#secret", title: "Settings",
      feedback: ["Validation failed", "x".repeat(1000), "third", "fourth"], body: "must not be included" }
  }));
  const text = formatToolError(report);
  assert.match(text, /观察 6 次/);
  assert.match(text, /Validation failed/);
  assert.equal(report.page.feedback.length, 3);
  assert.equal(report.page.feedback[1].length, 160);
  assert.equal(report.page.url, "https://example.test/save");
  assert.equal(report.page.body, undefined);
  assert.equal(text.includes("private"), false);
});

test("renderer crashes are reported as browser runtime failures rather than workflow or timeout errors", () => {
  const error = Object.assign(new Error("Browser page renderer crashed: Runtime.evaluate"), {
    code: "BROWSER_PAGE_CRASHED", method: "Runtime.evaluate",
    workflowStep: { id: "read-page", type: "assertUrl", phase: "action" }
  });
  const report = getToolErrorReport(error, { tool: "browser_state", args: { session: "first" } });
  assert.equal(report.phase, "browser_runtime");
  assert.equal(report.cdpMethod, "Runtime.evaluate");
  assert.match(report.suggestion, /渲染进程已崩溃/);
  assert.match(report.suggestion, /不会自动刷新/);
  assert.doesNotMatch(report.suggestion, /增加超时/);
});

test("CDP transport failures are reported as browser runtime failures with bounded network diagnostics", () => {
  const error = Object.assign(new Error("CDP HTTP GET /json/list failed (ECONNREFUSED)"), {
    code: "CDP_HTTP_REQUEST_FAILED", cdpPath: "/json/list", networkCode: "ECONNREFUSED"
  });
  const report = getToolErrorReport(error, { tool: "workflow_replay", args: { session: "shop" } });
  assert.equal(report.phase, "browser_runtime");
  assert.equal(report.cdpPath, "/json/list");
  assert.equal(report.networkCode, "ECONNREFUSED");
  assert.match(report.suggestion, /浏览器连接问题/);
  assert.match(formatToolError(report), /CDP HTTP GET \/json\/list failed/);
  const unsafe = getToolErrorReport(Object.assign(new Error("failure"), {
    code: "CDP_HTTP_REQUEST_FAILED", cdpPath: "C:\\private\\path", networkCode: "secret value"
  }));
  assert.equal(unsafe.cdpPath, undefined);
  assert.equal(unsafe.networkCode, undefined);
});

test("page script errors and CDP connection errors are distinct runtime failures", () => {
  const page = getToolErrorReport(Object.assign(new Error("Browser page script hit a failed network request (TypeError) during Runtime.evaluate"), {
    code: "BROWSER_PAGE_EVALUATION_FAILED", method: "Runtime.evaluate", operationMayHaveCompleted: true,
    workflowStep: { id: "ready", type: "waitForSelector", phase: "action" }
  }));
  assert.equal(page.phase, "browser_runtime");
  assert.match(page.suggestion, /不是定位器未命中/);
  assert.equal(page.cdpMethod, "Runtime.evaluate");
  assert.equal(page.operationMayHaveCompleted, true);
  assert.match(formatToolError(page), /此前动作可能已经生效/);
  const connection = getToolErrorReport(Object.assign(new Error("CDP connection failed"), {
    code: "CDP_CONNECTION_FAILED", method: "Runtime.evaluate"
  }));
  assert.equal(connection.phase, "browser_runtime");
  assert.match(connection.suggestion, /CDP 连接失败/);
});

test("uncertain browser actions retain their receipt warning", () => {
  const report = getToolErrorReport(Object.assign(new Error("CDP command timed out: Input.dispatchMouseEvent"), {
    code: "CDP_COMMAND_TIMEOUT", method: "Input.dispatchMouseEvent", operationMayHaveCompleted: true
  }));
  assert.equal(report.operationMayHaveCompleted, true);
  assert.match(formatToolError(report), /此前动作可能已经生效/);
});

test("cancellation reports retain run progress and distinguish cancellation from timeout", () => {
  const error = Object.assign(new Error("workflow execution was cancelled"), {
    code: "WORKFLOW_CANCELLED", cancellationSource: "timeout", runId: "0123456789abcdef0123456789abcdef",
    completedSteps: 13, totalSteps: 41,
    workflowStep: { id: "close-page", path: "steps[12]", type: "closePage", phase: "cancellation" }
  });
  const report = getToolErrorReport(error, { tool: "workflow_replay" });
  assert.equal(report.phase, "cancellation"); assert.equal(report.cancellationSource, "timeout");
  assert.equal(report.runId, error.runId); assert.equal(report.completedSteps, 13); assert.equal(report.totalSteps, 41);
  assert.match(formatToolError(report), /运行编号：0123456789abcdef0123456789abcdef/);
  assert.match(formatToolError(report), /已完成步骤：13\/41/);
  assert.match(formatToolError(report), /阶段：取消/);
  const invalid = getToolErrorReport(Object.assign(new Error("failure"), {
    runId: "secret-value", completedSteps: -1, totalSteps: NaN, cancellationSource: "secret-value"
  }));
  assert.equal(invalid.runId, undefined); assert.equal(invalid.completedSteps, undefined);
  assert.equal(invalid.totalSteps, undefined); assert.equal(invalid.cancellationSource, undefined);
  assert.doesNotMatch(JSON.stringify(invalid), /secret-value/);
});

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
