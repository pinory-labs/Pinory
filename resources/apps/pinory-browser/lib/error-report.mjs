import { evaluate } from "./cdp.mjs";
import { runtimeFailureContext } from "./runtime-diagnostics.mjs";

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
  if (report.launchSettingsDifferences?.length) lines.push(`启动差异：${report.launchSettingsDifferences.map(item =>
    "running" in item ? `${item.field} 当前 ${JSON.stringify(item.running)}，请求 ${JSON.stringify(item.requested)}` : `${item.field} 已变更`).join("；")}`);
  if (report.browserRuntime) {
    const runtime = report.browserRuntime;
    lines.push(`运行环境：${runtime.platform}${runtime.version ? `，Chromium ${runtime.version}` : ""}${runtime.processAlive === undefined ? "" : runtime.processAlive ? "，浏览器主进程仍在运行" : "，浏览器主进程已退出"}`);
    if (runtime.knownIssue) lines.push(`已知内核问题：${runtime.knownIssue.message} ${runtime.knownIssue.url}`);
  }
  if (report.sessionRetained) lines.push("浏览器会话已保留，可查看崩溃状态；未重新加载网页或重放任务。");
  if (report.accountLookup) {
    const lookup = report.accountLookup;
    lines.push(`账号查找：${lookup.accountId}；请求范围：${lookup.requestedScope ?? "自动"}；已查找：${lookup.searchedScopes.join(", ") || "无可用层"}`);
  }
  if (report.runId) lines.push(`运行编号：${report.runId}`);
  if (report.completedSteps !== undefined) lines.push(`已完成步骤：${report.completedSteps}/${report.totalSteps}`);
  if (report.cancellationSource) lines.push(`取消来源：${report.cancellationSource}`);
  if (report.operationMayHaveCompleted) lines.push("执行结果尚未确认；此前动作可能已经生效，请核实后再决定是否重试。");
  if (report.workflowStep) {
    const step = report.workflowStep;
    lines.push(`步骤：${step.id} (${step.type})，路径 ${step.path}${step.attempt ? `，第 ${step.attempt} 次尝试` : ""}`);
  }
  if (report.page?.url) lines.push(`页面：${report.page.url}${report.page.title ? `，标题：${report.page.title}` : ""}`);
  if (report.waitDiagnostics) {
    const wait = report.waitDiagnostics;
    lines.push(`等待诊断：${wait.type}，观察 ${wait.samples} 次，耗时 ${wait.waitedMs}ms，最后条件${wait.lastMatched ? "成立但未稳定" : "未成立"}`);
  }
  if (report.page?.feedback?.length) lines.push(`页面提示：${report.page.feedback.join("；")}`);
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
  if (error && !error.browserRuntime && manager && args?.session && inferPhase(error, String(error.code), tool) === "browser_runtime") {
    try { error.browserRuntime = runtimeFailureContext(manager.get(args.session)); } catch { /* The session may already be gone. */ }
  }
  const report = buildToolErrorReportSync(error, { tool, args });
  if (["account_resolution", "account_configuration", "browser_discovery", "browser_installation", "profile_ownership", "session_selection", "background_job"].includes(report.phase)) return report;
  const page = report.page ?? await readPageContext(manager, args?.session);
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
    phase: inferPhase(error, code, tool),
    message,
    error: message,
    ...(typeof error?.cdpPath === "string" && /^\/json\/(?:list|version)$/.test(error.cdpPath) ? { cdpPath: error.cdpPath } : {}),
    ...(typeof error?.networkCode === "string" && /^[A-Z0-9_]{1,80}$/i.test(error.networkCode) ? { networkCode: error.networkCode.toUpperCase() } : {}),
    ...(Number.isInteger(error?.httpStatus) && error.httpStatus >= 100 && error.httpStatus <= 599 ? { httpStatus: error.httpStatus } : {}),
    ...(typeof error?.method === "string" ? { cdpMethod: safeIdentifier(error.method) } : {}),
    ...(error?.sessionRetained === true ? { sessionRetained: true } : {}),
    ...(Array.isArray(error?.launchSettingsDifferences) ? { launchSettingsDifferences: sanitizeLaunchDifferences(error.launchSettingsDifferences) } : {}),
    ...(error?.browserRuntime ? { browserRuntime: sanitizeBrowserRuntime(error.browserRuntime) } : {}),
    ...(error?.operationMayHaveCompleted === true ? { operationMayHaveCompleted: true } : {}),
    ...(typeof error?.runId === "string" && /^[a-f0-9]{32}$/.test(error.runId) ? { runId: error.runId } : {}),
    ...(Number.isSafeInteger(error?.completedSteps) && error.completedSteps >= 0 ? { completedSteps: error.completedSteps } : {}),
    ...(Number.isSafeInteger(error?.totalSteps) && error.totalSteps >= 0 ? { totalSteps: error.totalSteps } : {}),
    ...(["timeout", "upstream", "revocation", "shutdown"].includes(error?.cancellationSource) ? { cancellationSource: error.cancellationSource } : {}),
    ...(workflowHashMismatch ?? {}),
    ...(code === "BROWSER_ACCOUNT_NOT_CONFIGURED" && error?.accountLookup ? { accountLookup: {
      accountId: safeIdentifier(error.accountLookup.accountId),
      requestedScope: ["project", "global"].includes(error.accountLookup.requestedScope) ? error.accountLookup.requestedScope : null,
      searchedScopes: Array.isArray(error.accountLookup.searchedScopes) ? [...new Set(error.accountLookup.searchedScopes.filter(scope => ["project", "global"].includes(scope)))].slice(0, 2) : []
    } } : {}),
    ...(code === "BROWSER_PROGRAM_UNAVAILABLE" && error?.browserDiscovery ? { browserDiscovery: {
      status: safeIdentifier(error.browserDiscovery.status),
      platform: safeIdentifier(error.browserDiscovery.platform),
      arch: safeIdentifier(error.browserDiscovery.arch),
      requiredVersion: safeIdentifier(error.browserDiscovery.requiredVersion),
      checked: (error.browserDiscovery.checked ?? []).slice(0, 8).map(item => ({ path: cleanText(item.path, 400), status: safeIdentifier(item.status) }))
    } } : {}),
    ...(error?.workflowStep ? { workflowStep: sanitizeWorkflowStep(error.workflowStep) } : {}),
    ...(error?.workflowPage ? { page: sanitizeFailurePage(error.workflowPage) } : {}),
    ...(Array.isArray(error?.locatorDiagnostics) ? { locatorDiagnostics: sanitizeLocatorDiagnostics(error.locatorDiagnostics) } : {}),
    ...(error?.diagnostics ? { actionabilityDiagnostics: sanitizeActionability(error.diagnostics) } : {}),
    ...(error?.postconditionDiagnostics ? { postconditionDiagnostics: sanitizePostcondition(error.postconditionDiagnostics) } : {}),
    ...(error?.waitDiagnostics ? { waitDiagnostics: sanitizeWait(error.waitDiagnostics) } : {})
  };
  report.suggestion = failureSuggestion(report);
  return report;
}

function sanitizeBrowserRuntime(value) {
  const issue = value.knownIssue;
  return {
    platform: ["win32", "linux", "darwin"].includes(value.platform) ? value.platform : "unknown",
    ...(typeof value.version === "string" && /^\d+\.\d+\.\d+\.\d+$/.test(value.version) ? { version: value.version } : {}),
    ...(["fingerprint", "chrome", "obscura", "attached"].includes(value.mode) ? { mode: value.mode } : {}),
    ...(typeof value.processAlive === "boolean" ? { processAlive: value.processAlive } : {}),
    ...(issue?.id === "fingerprint-150-canvas-readback" ? { knownIssue: {
      id: issue.id, message: "当前指纹内核存在 Canvas 像素读取崩溃的上游缺陷；此提示不代替本次崩溃的原生诊断。",
      url: "https://github.com/adryfish/fingerprint-chromium/issues/104"
    } } : {})
  };
}

function sanitizeLaunchDifferences(value) {
  const fields = new Set(["accountId", "accountScope", "profileName", "mode", "headed", "viewport", "browserPath", "proxyServer", "proxyRef", "locale", "timezone", "fingerprintSeed", "fingerprintPlatform", "hardwareConcurrency", "disableSpoofing", "allowedDomains", "interactionMode"]);
  const visible = new Set(["mode", "locale", "timezone", "fingerprintPlatform", "interactionMode"]);
  for (const field of ["obscuraProfile", "obscuraStealth", "obscuraPlatform", "obscuraUserAgent", "obscuraGeolocation"]) fields.add(field);
  const cleanValue = (field, item) => {
    if (field === "headed") return typeof item === "boolean" ? item : null;
    if (field === "hardwareConcurrency") return Number.isInteger(item) && item > 0 && item <= 256 ? item : null;
    if (field === "viewport") return Number.isInteger(item?.width) && Number.isInteger(item?.height)
      ? { width: Math.min(7680, Math.max(320, item.width)), height: Math.min(4320, Math.max(240, item.height)) } : null;
    if (field === "disableSpoofing") return Array.isArray(item) ? [...new Set(item.filter(part => ["canvas", "gpu", "audio", "font", "clientrects"].includes(part)))] : null;
    return visible.has(field) ? cleanText(item, 100) : undefined;
  };
  return value.slice(0, fields.size).filter(item => fields.has(item?.field)).map(item => {
    const running = cleanValue(item.field, item.running), requested = cleanValue(item.field, item.requested);
    return { field: item.field, ...(running !== undefined && requested !== undefined ? { running, requested } : {}) };
  });
}

function sanitizeFailurePage(page) {
  if (!page || typeof page !== "object") return undefined;
  return { url: safeUrl(page.url), title: cleanText(page.title, 200),
    ...(Array.isArray(page.feedback) ? { feedback: page.feedback.slice(0, 3).map(text => cleanText(text, 160)) } : {}) };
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
  if (runtime.connection?.socket && !runtime.connection.isCrashed?.() && !runtime.browser?.connectionFailed) {
    try {
      const current = await evaluate(runtime.connection, "({ url: location.href, title: document.title })", { timeoutMs: 500 });
      if (current?.url) page.url = safeUrl(current.url);
      if (current?.title !== undefined) page.title = cleanText(current.title, 200);
    } catch {
      // The browser may have disconnected while the failure was being reported.
    }
  }
  return Object.fromEntries(Object.entries(page).filter(([, value]) => value));
}

function inferPhase(error, code, tool) {
  if (["BROWSER_SESSION_BUSY", "BROWSER_SESSION_CONFIGURATION_MISMATCH", "BROWSER_PROFILE_CONFIGURATION_MISMATCH"].includes(code)) return "session_selection";
  if (code === "BROWSER_JOB_OWNER_UNAVAILABLE") return "background_job";
  if (code === "BROWSER_PROFILE_BUSY") return "profile_ownership";
  if (code === "BROWSER_UPDATE_UNAVAILABLE" || ["browser_install", "fingerprint_install"].includes(tool)) return "browser_installation";
  if (code === "BROWSER_ACCOUNT_NOT_CONFIGURED") return "account_resolution";
  if (["BROWSER_ACCOUNT_INVALID", "BROWSER_GLOBAL_ACCOUNT_READ_ONLY"].includes(code)) return "account_configuration";
  if (code === "BROWSER_PROGRAM_UNAVAILABLE") return "browser_discovery";
  if (code === "BROWSER_PAGE_CRASHED") return "browser_runtime";
  if (["BROWSER_PAGE_EVALUATION_FAILED", "CDP_CONNECTION_FAILED", "CDP_CONNECTION_CLOSED", "CDP_SEND_FAILED", "CDP_PROTOCOL_ERROR"].includes(code)) return "browser_runtime";
  if (["CDP_HTTP_REQUEST_FAILED", "CDP_HTTP_STATUS", "CDP_HTTP_INVALID_JSON"].includes(code)) return "browser_runtime";
  if (error?.workflowStep?.phase) return error.workflowStep.phase;
  if (code === "LOCATOR_NOT_UNIQUE" || Array.isArray(error?.locatorDiagnostics)) return "resolve_locator";
  if (code === "BROWSER_ACTIONABILITY") return "actionability";
  if (code === "BROWSER_WAIT_TIMEOUT") return "wait";
  if (code === "BROWSER_POSTCONDITION_TIMEOUT") return "postcondition";
  if (code === "WORKFLOW_CANCELLED") return "cancellation";
  if (code.includes("TIMEOUT") || /timed out|timeout/i.test(String(error?.message ?? ""))) return "timeout";
  if (/navigation|target|page|browser/i.test(String(error?.message ?? ""))) return "browser_runtime";
  return "action";
}

function failureSuggestion(report) {
  if (report.code === "BROWSER_SESSION_BUSY") return "同一会话已有打开请求执行中，请等待其结果，不并发导航或重复提交。";
  if (report.code === "BROWSER_SESSION_CONFIGURATION_MISMATCH") return "当前会话使用了不同的账号或启动设置；沿用当前身份，或明确选择新的会话。不会切换账号、覆盖原会话或重放操作。";
  if (report.code === "BROWSER_PROFILE_CONFIGURATION_MISMATCH") return "同账号可并发使用独立标签页，但共享一个浏览器进程。省略 headed、viewport 可沿用当前进程；显式启动要求的差异见上方。指纹、代理或程序设置变更需结束该 Profile 的所有会话后重新启动，不能只换会话名。关闭 App 界面不等于停止后台浏览器；不会强停其他任务、切换 Profile 或重放业务。";
  if (report.code === "BROWSER_JOB_OWNER_UNAVAILABLE") return "任务属于另一运行中或归属尚未确认的 Worker，未取消或标记中断；通过原运行环境管理该任务。";
  if (report.code === "BROWSER_PROFILE_BUSY") return "该账号的 Profile 暂不能被另一个浏览器进程打开。同一项目的会话应复用项目浏览器服务；跨项目并行请使用各自的项目账号。先核实占用实例，不删除锁、不强制关闭其他会话，也不重放业务。";
  if (report.code === "BROWSER_PAGE_CRASHED" && report.sessionRetained) return "当前页面的渲染进程已崩溃，会话和 Profile 仍保留；无需重新 browser_launch。可查看画面与 browser_events，确认业务状态后明确导航或新开标签。不会自动刷新、重放或修改指纹策略。当前内核有 Canvas 已知问题时，可由用户选择 Canvas 使用运行环境真实值，再停止并启动该账号使策略生效。";
  if (report.code === "BROWSER_UPDATE_UNAVAILABLE") return "无法查询官方稳定渠道。检查网络后再主动更新；已安装程序可继续使用，无需重装或重放网页任务。";
  if (report.phase === "browser_installation") return "浏览器安装准备失败；按原始错误检查下载网络、解压工具、平台依赖及 runtime 权限。准备未完成不会发布新版本；无需检查页面定位器或重放业务。";
  if (report.code === "BROWSER_ACCOUNT_INVALID") return "修正账号参数后重新保存。新建指纹账号省略 fingerprintSeed 会自动生成并保存；已有账号省略时保留原 seed。无需启动浏览器、探测页面或安装程序。";
  if (report.code === "BROWSER_GLOBAL_ACCOUNT_READ_ONLY") return "全局账号可继续使用；修改全局配置需要本机模式权限，也可创建独立的项目账号。";
  if (report.code === "BROWSER_PROGRAM_UNAVAILABLE") return "先检查 browser_environment 返回的当前执行平台、路径与发现诊断。发现现有程序时先验证版本和权限，通过账号 browserPath 使用已验证的程序，或由有权限者整理到规范 runtime 目录；宿主已有程序但隔离环境不可见时检查挂载。只有确认确实缺少才安装，不自动下载或重放业务。";
  if (report.code === "BROWSER_ACCOUNT_NOT_CONFIGURED") return "当前查找范围内未找到指定账号，浏览器尚未启动。这是账号登记查找失败，不是浏览器进程故障。显式 accountScope 只查指定层，不代表执行模式；先核对任务原定参数，不自动切换范围、创建账号或重放业务。";
  if (report.code === "BROWSER_PAGE_CRASHED") return "当前页面的渲染进程已崩溃；账号数据仍保留。确认业务执行情况后，可明确导航或新开标签页尝试恢复。若新页面也无法响应，应先停止受影响的浏览器任务，再处理共享浏览器环境。不会自动刷新、重新登录、重放业务动作或重启其他会话共用的浏览器。";
  if (report.code === "BROWSER_PAGE_EVALUATION_FAILED") return "浏览器已响应，但页面脚本执行时报错；这不是定位器未命中。先查看当前页面和事件，确认站点页面自身的状态后，再决定是否继续。";
  if (report.networkCode === "DNS_ADDRESS_BLOCKED") return "浏览器已响应，但 DNS 返回的地址被浏览器安全策略拒绝。请在浏览器所在环境检查该公网域名的解析；不需要重连 CDP 或重跑业务。";
  if (["CDP_CONNECTION_FAILED", "CDP_CONNECTION_CLOSED", "CDP_SEND_FAILED", "CDP_PROTOCOL_ERROR"].includes(report.code)) return "Pinory 与浏览器页面之间的 CDP 连接失败；这是浏览器运行故障，不是定位器未命中。查看页面和浏览器会话状态；若先前工作流含有写入步骤，确认页面结果后再决定是否重放。";
  if (["CDP_HTTP_REQUEST_FAILED", "CDP_HTTP_STATUS", "CDP_HTTP_INVALID_JSON"].includes(report.code)) return "Pinory 无法读取浏览器的 CDP 页面列表；这是浏览器连接问题，不是定位器未命中。检查浏览器会话和事件。若先前工作流含有写入步骤，确认页面结果后再决定是否重放。";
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

function phaseLabel(phase) {
  return {
    session_selection: "会话选择",
    background_job: "后台任务归属",
    account_resolution: "账号查找",
    account_configuration: "账号配置",
    browser_discovery: "浏览器程序发现",
    browser_installation: "浏览器安装与更新",
    resolve_locator: "定位器解析",
    actionability: "元素可交互性检查",
    postcondition: "动作结果验证",
    wait: "等待页面状态",
    browser_runtime: "浏览器运行时",
    profile_ownership: "账号 Profile 归属",
    timeout: "超时",
    cancellation: "取消",
    action: "执行动作"
  }[phase] ?? phase ?? "执行动作";
}
