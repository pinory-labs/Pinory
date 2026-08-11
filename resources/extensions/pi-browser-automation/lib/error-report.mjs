import { evaluate } from "./cdp.mjs";

const MAX_TEXT = 500;
const MAX_SELECTOR = 500;

export async function enrichToolError(error, { tool, args = {}, manager } = {}) {
  const report = await buildToolErrorReport(error, { tool, args, manager });
  if (error && typeof error === "object") error.toolReport = report;
  return error;
}

export function getToolErrorReport(error, context = {}) {
  if (error?.toolReport && typeof error.toolReport === "object") return error.toolReport;
  return buildToolErrorReportSync(error, context);
}

export function formatToolError(report) {
  if (report.code === "WORKFLOW_SKILL_HASH_MISMATCH") {
    return [
      `${report.tool || "workflow_replay"} failed`,
      `code: ${report.code}`,
      `message: ${report.message}`,
      `suppliedHash: ${report.suppliedHash}`,
      `actualHash: ${report.actualHash}`,
      `hashAlgorithm: ${report.hashAlgorithm}`,
      `skill: ${report.skill}`,
      `skillScope: ${report.skillScope}`,
      `workflowFile: ${report.workflowFile}`,
      `recoveryHint: ${report.recoveryHint}`
    ].join("\n");
  }
  const lines = [
    `${report.tool ? `${report.tool} ` : "浏览器工具 "}失败`,
    `原因：${report.message}`,
    `阶段：${phaseLabel(report.phase)}`
  ];
  if (report.session) lines.push(`会话：${report.session}`);
  if (report.workflowStep) {
    const step = report.workflowStep;
    lines.push(`步骤：${step.id} (${step.type})，路径 ${step.path}${step.attempt ? `，第 ${step.attempt} 次尝试` : ""}`);
  }
  if (report.page?.url) lines.push(`页面：${report.page.url}${report.page.title ? `，标题：${report.page.title}` : ""}`);
  if (report.locatorDiagnostics?.length) {
    lines.push("定位器诊断：");
    for (const [index, item] of report.locatorDiagnostics.slice(0, 6).entries()) {
      lines.push(`- 候选 ${index + 1}: 匹配 ${item.count} 个，可见 ${item.visibleCount} 个${item.hiddenCount === undefined ? "" : `，隐藏 ${item.hiddenCount} 个`}`);
      if (item.matches?.length) lines.push(`  目标：${item.matches.map(formatElement).join("；")}`);
      if (item.anchorDiagnostics) {
        const anchor = item.anchorDiagnostics;
        lines.push(`  Anchor 审计：main ${anchor.mainCandidateCount} 个，最终可见 ${anchor.finalVisibleCount ?? 0} 个`);
        for (const stage of anchor.anchors) lines.push(`  - ${stage.name}: ${stage.beforeCandidateCount} -> ${stage.passedCandidateCount}，筛除 ${stage.filteredCandidateCount}`);
        if (anchor.failureAnchor) lines.push(`  - 归零 Anchor：${anchor.failureAnchor} (${anchor.failureReason})`);
      }
      lines.push(`  选择器：${item.selector}`);
    }
  }
  const actionability = report.actionabilityDiagnostics;
  if (actionability?.elementFromPoint) {
    lines.push(`命中检查：目标中心点实际命中 ${formatElement(actionability.elementFromPoint)}。`);
  }
  if (report.evidence?.screenshot) lines.push(`失败截图：${report.evidence.screenshot}`);
  if (report.suggestion) lines.push(`建议：${report.suggestion}`);
  return lines.join("\n");
}

async function buildToolErrorReport(error, { tool, args = {}, manager } = {}) {
  const report = buildToolErrorReportSync(error, { tool, args });
  const page = await readPageContext(manager, args?.session);
  if (page) report.page = page;
  return report;
}

function buildToolErrorReportSync(error, { tool, args = {} } = {}) {
  const message = cleanMessage(error?.message ?? error);
  const code = String(error?.code ?? error?.name ?? "BROWSER_TOOL_FAILED").slice(0, 100);
  const workflowHashMismatch = sanitizeWorkflowHashMismatch(error, code);
  const report = {
    kind: "browser_tool_failure",
    tool: safeIdentifier(tool),
    session: safeIdentifier(args?.session),
    code,
    phase: inferPhase(error, code),
    message,
    error: message,
    ...(workflowHashMismatch ?? {}),
    ...(error?.workflowStep ? { workflowStep: sanitizeWorkflowStep(error.workflowStep) } : {}),
    ...(Array.isArray(error?.locatorDiagnostics) ? { locatorDiagnostics: sanitizeLocatorDiagnostics(error.locatorDiagnostics) } : {}),
    ...(error?.diagnostics ? { actionabilityDiagnostics: sanitizeActionability(error.diagnostics) } : {}),
    ...(error?.postconditionDiagnostics ? { postconditionDiagnostics: sanitizePostcondition(error.postconditionDiagnostics) } : {}),
    ...(error?.waitDiagnostics ? { waitDiagnostics: sanitizeWait(error.waitDiagnostics) } : {})
  };
  report.suggestion = failureSuggestion(report);
  return report;
}

function sanitizeWorkflowHashMismatch(error, code) {
  if (code !== "WORKFLOW_SKILL_HASH_MISMATCH") return null;
  return {
    suppliedHash: cleanText(error?.suppliedHash, 128),
    actualHash: cleanText(error?.actualHash, 128),
    hashAlgorithm: cleanText(error?.hashAlgorithm, 80),
    skill: safeIdentifier(error?.skill),
    skillScope: ["global", "project"].includes(error?.skillScope) ? error.skillScope : undefined,
    workflowFile: cleanText(error?.workflowFile, 200),
    recoveryHint: cleanText(error?.recoveryHint, 400)
  };
}

async function readPageContext(manager, session) {
  if (!manager || !session) return null;
  let runtime;
  try {
    runtime = manager.get(session);
  } catch {
    return null;
  }
  if (!runtime) return null;
  const page = {
    targetId: safeIdentifier(runtime.target?.id),
    url: safeUrl(runtime.target?.url),
    title: cleanText(runtime.target?.title, 200),
    frame: runtime.activeFrameLocator ? cleanText(JSON.stringify(runtime.activeFrameLocator), 300) : "main"
  };
  if (runtime.connection) {
    try {
      const current = await withTimeout(evaluate(runtime.connection, "({ url: location.href, title: document.title })"), 500);
      if (current?.url) page.url = safeUrl(current.url);
      if (current?.title !== undefined) page.title = cleanText(current.title, 200);
    } catch {
      // The browser may have disconnected while the failure was being reported.
    }
  }
  return Object.fromEntries(Object.entries(page).filter(([, value]) => value));
}

function inferPhase(error, code) {
  if (error?.workflowStep?.phase) return error.workflowStep.phase;
  if (code === "LOCATOR_NOT_UNIQUE" || Array.isArray(error?.locatorDiagnostics)) return "resolve_locator";
  if (code === "BROWSER_ACTIONABILITY") return "actionability";
  if (code === "BROWSER_WAIT_TIMEOUT") return "wait";
  if (code === "BROWSER_POSTCONDITION_TIMEOUT") return "postcondition";
  if (code === "WORKFLOW_CANCELLED" || code.includes("TIMEOUT") || /timed out|timeout/i.test(String(error?.message ?? ""))) return "timeout";
  if (/navigation|target|page|browser/i.test(String(error?.message ?? ""))) return "browser_runtime";
  return "action";
}

function failureSuggestion(report) {
  if (report.code === "LOCATOR_NOT_UNIQUE") return "工作流定位器没有得到唯一可见目标。检查页面是否完成加载、是否有重复元素，或更新该步骤的定位器。";
  if (report.code === "BROWSER_ACTIONABILITY") {
    return report.actionabilityDiagnostics?.elementFromPoint
      ? "目标已找到但当前点击点被其它元素覆盖；先处理覆盖层，或让目标滚到固定栏之外，再重新观察页面。"
      : "目标已找到但尚未满足可交互条件；重新获取页面状态后再尝试。";
  }
  if (report.code === "BROWSER_WAIT_TIMEOUT") return "等待条件在限定时间内没有成立；检查页面是否仍在加载、条件是否写错，或是否需要等待另一个前置状态。";
  if (report.code === "BROWSER_POSTCONDITION_TIMEOUT") return "动作已执行，但结果状态没有达到预期；检查页面反馈、网络请求或后置条件本身。";
  if (report.code === "WORKFLOW_CANCELLED") return "操作由用户或上层请求取消，不能据此判断页面动作是否已回滚。";
  if (/unknown session/i.test(report.message)) return "浏览器会话不存在或已经关闭；先查看浏览器会话状态，再重新启动或连接。";
  if (report.phase === "timeout") return "操作等待超时；先查看当前页面和浏览器事件，再决定是否重试，避免重复提交业务动作。";
  return "查看当前页面状态和浏览器事件后，再决定是重试、修正定位器还是处理页面本身的错误。";
}

function sanitizeWorkflowStep(value) {
  if (!value || typeof value !== "object") return undefined;
  return {
    id: safeIdentifier(value.id),
    path: cleanText(value.path, 300),
    type: safeIdentifier(value.type),
    phase: safeIdentifier(value.phase),
    attempt: positiveInteger(value.attempt),
    ...(value.targetRef ? { targetRef: safeIdentifier(value.targetRef) } : {})
  };
}

function sanitizeLocatorDiagnostics(value) {
  return value.slice(0, 12).map((item) => ({
    selector: sanitizeDiagnosticSelector(item?.selector),
    count: nonNegativeInteger(item?.count),
    visibleCount: nonNegativeInteger(item?.visibleCount),
    ...(item?.hiddenCount !== undefined ? { hiddenCount: nonNegativeInteger(item.hiddenCount) } : {}),
    ...(Array.isArray(item?.matches) ? { matches: item.matches.slice(0, 5).map(sanitizeElement) } : {}),
    ...(item?.anchorDiagnostics ? { anchorDiagnostics: sanitizeAnchorDiagnostics(item.anchorDiagnostics) } : {})
  }));
}

function sanitizeDiagnosticSelector(value) {
  const selector = String(value ?? "");
  if (selector.startsWith("locatorpath:")) return "locatorpath:<redacted-target-plan>";
  if (selector.startsWith("shadowpath:")) return "shadowpath:<redacted-path>";
  if (selector.startsWith("targethandle:")) return "targethandle:<redacted>";
  return cleanText(selector, MAX_SELECTOR);
}

function sanitizeAnchorDiagnostics(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return {
    kind: "anchor",
    mainCandidateCount: nonNegativeInteger(value.mainCandidateCount),
    mainSamples: Array.isArray(value.mainSamples) ? value.mainSamples.slice(0, 3).map(sanitizeElement) : [],
    anchors: Array.isArray(value.anchors) ? value.anchors.slice(0, 8).map((anchor) => ({
      name: cleanText(anchor?.name, 80),
      beforeCandidateCount: nonNegativeInteger(anchor?.beforeCandidateCount),
      passedCandidateCount: nonNegativeInteger(anchor?.passedCandidateCount),
      filteredCandidateCount: nonNegativeInteger(anchor?.filteredCandidateCount),
      evidenceMatchCount: nonNegativeInteger(anchor?.evidenceMatchCount),
      multipleEvidenceCandidateCount: nonNegativeInteger(anchor?.multipleEvidenceCandidateCount),
      passedSamples: Array.isArray(anchor?.passedSamples) ? anchor.passedSamples.slice(0, 3).map(sanitizeElement) : [],
      filteredSamples: Array.isArray(anchor?.filteredSamples) ? anchor.filteredSamples.slice(0, 3).map(sanitizeElement) : []
    })) : [],
    survivingMainCount: nonNegativeInteger(value.survivingMainCount),
    expectedMatchCount: value.expectedMatchCount === null || value.expectedMatchCount === undefined ? null : nonNegativeInteger(value.expectedMatchCount),
    finalVisibleCount: value.finalVisibleCount === null || value.finalVisibleCount === undefined ? null : nonNegativeInteger(value.finalVisibleCount),
    hiddenCandidateCount: value.hiddenCandidateCount === null || value.hiddenCandidateCount === undefined ? null : nonNegativeInteger(value.hiddenCandidateCount),
    uniqueVisible: Boolean(value.uniqueVisible),
    failureAnchor: value.failureAnchor ? cleanText(value.failureAnchor, 80) : null,
    failureAnchorIndex: Number.isInteger(value.failureAnchorIndex) ? value.failureAnchorIndex : null,
    failureReason: value.failureReason ? cleanText(value.failureReason, 80) : null,
    selectedTag: value.selectedTag ? cleanText(value.selectedTag, 40) : null,
    selectedLabel: value.selectedLabel ? cleanText(value.selectedLabel, 120) : null
  };
}

function sanitizeActionability(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return {
    selector: sanitizeDiagnosticSelector(value.selector),
    targetCenter: sanitizePoint(value.targetCenter),
    hitPoint: sanitizePoint(value.hitPoint),
    elementFromPoint: sanitizeElement(value.elementFromPoint),
    domReplaced: Boolean(value.domReplaced)
  };
}

function sanitizePostcondition(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return {
    action: safeIdentifier(value.action),
    condition: safeIdentifier(value.condition),
    selector: sanitizeDiagnosticSelector(value.selector),
    expected: sanitizeState(value.expected),
    before: sanitizeState(value.before),
    last: sanitizeState(value.last),
    waitedMs: nonNegativeInteger(value.waitedMs),
    samples: nonNegativeInteger(value.samples),
    missingSamples: nonNegativeInteger(value.missingSamples),
    stableMs: nonNegativeInteger(value.stableMs)
  };
}

function sanitizeWait(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return {
    stepId: safeIdentifier(value.stepId),
    type: safeIdentifier(value.type),
    property: safeIdentifier(value.property),
    waitedMs: nonNegativeInteger(value.waitedMs),
    samples: nonNegativeInteger(value.samples),
    lastMatched: Boolean(value.lastMatched)
  };
}

function sanitizeState(value) {
  if (value === null || value === undefined || typeof value === "boolean" || typeof value === "number") return value ?? null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const allowedKeys = new Set(["checked", "nativeChecked", "ariaChecked", "selectedIndex", "controlType", "tag", "disabled", "editable", "visible", "count", "expanded"]);
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => allowedKeys.has(key))
    .slice(0, 12)
    .map(([key, item]) => [key, typeof item === "string" ? cleanText(item, 100) : item]));
}

function sanitizeElement(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return {
    tag: safeIdentifier(value.tag),
    id: cleanText(value.id, 160),
    class: cleanText(value.class, 240),
    ...(value.role ? { role: safeIdentifier(value.role) } : {}),
    ...(value.name ? { name: cleanText(value.name, 160) } : {}),
    ...(value.text ? { text: cleanText(value.text, 160) } : {})
  };
}

function formatElement(value) {
  if (!value) return "未知元素";
  const tag = value.tag || "element";
  const id = value.id ? `#${value.id}` : "";
  const className = value.class ? `.${value.class.split(/\s+/).filter(Boolean).slice(0, 2).join(".")}` : "";
  const label = value.name || value.text;
  return `<${tag}${id}${className}>${label ? ` ${JSON.stringify(label)}` : ""}`;
}

function sanitizePoint(value) {
  return value && Number.isFinite(Number(value.x)) && Number.isFinite(Number(value.y))
    ? { x: Number(value.x), y: Number(value.y) }
    : null;
}

function cleanMessage(value) {
  return cleanText(String(value ?? "未知浏览器错误").replace(/; diagnostics=\{.*\}$/s, ""), MAX_TEXT);
}

function cleanText(value, max) {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, max);
}

function safeIdentifier(value) {
  const text = cleanText(value, 180);
  return text || undefined;
}

function safeUrl(value) {
  if (!value) return undefined;
  try {
    const url = new URL(String(value));
    return `${url.origin}${url.pathname}`.slice(0, 1000);
  } catch {
    return cleanText(value, 1000);
  }
}

function nonNegativeInteger(value) {
  return Math.max(0, Math.round(Number(value) || 0));
}

function positiveInteger(value) {
  const number = Math.round(Number(value) || 0);
  return number > 0 ? number : undefined;
}

function withTimeout(promise, milliseconds) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("diagnostic timeout")), milliseconds); })
  ]).finally(() => clearTimeout(timer));
}

function phaseLabel(phase) {
  return {
    resolve_locator: "定位器解析",
    actionability: "元素可交互性检查",
    postcondition: "动作结果验证",
    wait: "等待页面状态",
    browser_runtime: "浏览器运行时",
    timeout: "超时",
    action: "执行动作"
  }[phase] ?? phase ?? "执行动作";
}
