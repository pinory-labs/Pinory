import { randomUUID } from "node:crypto";
import { assertNoChallenge } from "./behavior.mjs";
import { evaluate } from "./cdp.mjs";
import {
  clickSelector,
  doubleClickSelector,
  dragDropSelectors,
  hoverSelector,
  pressKeySelector,
  rightClickSelector,
  scroll,
  scrollIntoViewSelector,
  selectOptionSelector,
  setCheckedSelector,
  typeSelector,
  uploadSelector,
  waitFor
} from "./interactions.mjs";
import { resolveNodeExpression, resolveNodeSetExpression } from "./page-state.mjs";
import { prepareLocator } from "./anchor-formula.mjs";
import { waitForPostcondition } from "./postconditions.mjs";
import { getWorkflowRun, listWorkflowRuns, pruneWorkflowRuns, saveWorkflowRun } from "./storage.mjs";
import { sleep } from "./timing.mjs";
import { workflowHash } from "./workflow-schema.mjs";
import { isSecretBinding, normalizeSecretBinding, redactSensitiveError } from "./secret-broker-client.mjs";
import { readSecretOrigin } from "./secret-origin.mjs";

export async function executeWorkflow(manager, workflow, { session, parameters = {}, confirmSensitive = false, allowPlaintextSensitive = false, totalTimeoutMs = 300000, source, resumeRun, resumeAction, signal, resolveSecret } = {}) {
  if (!resumeRun) pruneWorkflowRuns();
  const restoredVariables = resumeRun ? restoreRunVariables(resumeRun) : {};
  const skipPaths = new Set(resumeRun?.steps?.filter((step) => ["completed", "completed_by_user"].includes(step.status)).map((step) => step.path) ?? []);
  if (resumeRun && resumeAction === "continue") {
    const waitingStep = [...resumeRun.steps].reverse().find((step) => step.status === "waiting_for_user");
    if (!waitingStep) throw new Error("workflow run has no waiting step to continue");
    waitingStep.status = "completed_by_user";
    waitingStep.endedAt = new Date().toISOString();
    waitingStep.summary = { completedByUser: true };
    skipPaths.add(waitingStep.path);
    resumeRun.completedSteps += 1;
  }
  const context = {
    manager,
    session,
    workflow,
    parameters: resolveParameters(workflow.parameters, parameters, { allowPlaintextSensitive, confirmSensitive }),
    variables: restoredVariables,
    sensitiveVariables: new Set(),
    items: {},
    pageStack: [],
    targetHandleScopes: new Map(),
    confirmSensitive,
    resolveSecret,
    clock: { deadline: performance.now() + clamp(totalTimeoutMs, 1000, 3600000) },
    transitions: 0,
    maxTransitions: Math.max(100, countSteps(workflow.steps) * 20),
    skipPaths,
    signal
  };
  const liveRun = resumeRun ?? {
    runId: randomUUID().replaceAll("-", ""),
    workflow: workflow.name,
    workflowVersion: workflow.version,
    workflowHash: workflowHash(workflow),
    source,
    session,
    sessionName: manager.sessions?.get(session)?.sessionName,
    sessionOwner: manager.sessions?.get(session)?.sessionOwner,
    status: "running",
    startedAt: new Date().toISOString(),
    endedAt: null,
    completedSteps: 0,
    totalSteps: countExecutableSteps(workflow.steps, context),
    parameterKeys: Object.keys(context.parameters),
    steps: [],
    outputs: {}
  };
  if (resumeRun) {
    liveRun.session = session;
    liveRun.status = "running";
    liveRun.endedAt = null;
    liveRun.error = undefined;
    liveRun.failedStep = undefined;
    liveRun.challenge = undefined;
    liveRun.resumeCount = Number(liveRun.resumeCount ?? 0) + 1;
    liveRun.lastResumedAt = new Date().toISOString();
  }
  persistRun(liveRun, context);
  let runtime;
  let previousRecording;
  try {
    runtime = manager.get(session);
    previousRecording = runtime.recording;
    runtime.recording = null;
    await executeSteps(context, workflow.steps, liveRun, "steps");
    liveRun.outputs = resolveOutputs(workflow.outputs, context);
    liveRun.status = "completed";
    liveRun.endedAt = new Date().toISOString();
    persistRun(liveRun, context);
    return liveRun;
  } catch (error) {
    if (["BROWSER_CHALLENGE", "MANUAL_CONTROL_ACTIVE"].includes(error?.code)) {
      liveRun.status = "waiting_for_user";
      liveRun.challenge = sanitizeChallenge(error.challenge);
    } else if (error?.code === "WORKFLOW_CANCELLED") {
      liveRun.status = "cancelled";
      const source = context.signal?.reason?.cancellationSource;
      error.cancellationSource = ["timeout", "revocation", "shutdown"].includes(source) ? source : "upstream";
    } else {
      liveRun.status = "failed";
    }
    const activeStep = liveRun.steps.findLast(step => step.status === "running");
    if (activeStep && liveRun.status === "cancelled") {
      activeStep.status = "cancelled";
      activeStep.endedAt = new Date().toISOString();
      activeStep.durationMs = Date.now() - Date.parse(activeStep.startedAt);
      error.workflowStep ??= activeStep.attempts.at(-1)?.error?.workflowStep ?? {
        id: activeStep.id, path: activeStep.path, type: activeStep.type, phase: "cancellation"
      };
      activeStep.error = safeError(error);
    }
    error.runId = liveRun.runId;
    error.completedSteps = liveRun.completedSteps;
    error.totalSteps = liveRun.totalSteps;
    liveRun.error = safeError(error);
    if (liveRun.error.workflowStep) liveRun.failedStep = liveRun.error.workflowStep;
    liveRun.endedAt = new Date().toISOString();
    persistRun(liveRun, context);
    if (liveRun.status === "waiting_for_user") return liveRun;
    error.runId = liveRun.runId;
    throw error;
  } finally {
    if (runtime) runtime.recording = previousRecording;
    await resolveSecret?.endTask?.();
  }
}

export function workflowRunList() {
  return listWorkflowRuns();
}

export function workflowRunResult(runId) {
  const run = getWorkflowRun(runId);
  if (!run) throw new Error(`unknown workflow run: ${runId}`);
  return run;
}

export async function probeWorkflowLocator(manager, { session, locator } = {}) {
  if (!session) throw new Error("workflow_locator_probe requires session");
  if (locator === undefined || locator === null) throw new Error("workflow_locator_probe requires locator or name plus targetRef");
  const prepared = prepareLocator(locator);
  const selectors = locatorSelectors(prepared);
  if (!selectors.length) throw new Error("workflow_locator_probe locator has no usable candidates");
  const runtime = await manager.ensureInteraction(session);
  const candidates = [];
  for (const [index, selector] of selectors.entries()) {
    const inspected = await inspectSelector(runtime.connection, selector, undefined, {
      includeMatches: true,
      includeLocatorDiagnostics: true
    });
    candidates.push({
      index,
      count: inspected.count,
      visibleCount: inspected.visibleCount,
      hiddenCount: inspected.hiddenCount,
      uniqueVisible: inspected.count === 1 && inspected.visibleCount === 1,
      ...(Array.isArray(inspected.matches) ? { matches: inspected.matches.slice(0, 5).map(sanitizeElementSummary) } : {}),
      ...(inspected.anchorDiagnostics ? { anchorDiagnostics: sanitizeAnchorDiagnostics(inspected.anchorDiagnostics) } : {})
    });
  }
  const selected = candidates.find((candidate) => candidate.uniqueVisible) ?? null;
  const anchorCandidate = candidates.find((candidate) => candidate.anchorDiagnostics)?.anchorDiagnostics ?? null;
  const best = selected ?? candidates.reduce((current, candidate) => {
    if (!current || candidate.visibleCount > current.visibleCount || (candidate.visibleCount === current.visibleCount && candidate.count > current.count)) return candidate;
    return current;
  }, null);
  return {
    kind: "workflow_locator_probe",
    readOnly: true,
    session: String(session).slice(0, 180),
    locatorCandidateCount: candidates.length,
    selectedCandidateIndex: selected?.index ?? null,
    mainCandidateCount: anchorCandidate?.mainCandidateCount ?? null,
    anchors: anchorCandidate?.anchors ?? [],
    finalMatchCount: anchorCandidate?.expectedMatchCount ?? best?.count ?? 0,
    finalVisibleCount: anchorCandidate?.finalVisibleCount ?? best?.visibleCount ?? 0,
    uniqueVisible: Boolean(selected),
    failureAnchor: anchorCandidate?.failureAnchor ?? null,
    failureReason: selected ? null : (anchorCandidate?.failureReason ?? (best?.visibleCount ? "multiple_visible_candidates" : "no_visible_candidates")),
    candidates
  };
}

async function executeSteps(context, steps, run, path, inheritedItems = {}) {
  for (const [index, step] of steps.entries()) {
    checkRunBounds(context);
    context.transitions += 1;
    const stepPath = `${path}[${index}]`;
    if (context.skipPaths.has(stepPath)) continue;
    if (step.type === "if") {
      const branch = evaluateCondition(step.condition, context, inheritedItems) ? step.then : (step.else ?? []);
      await executeSteps(context, branch, run, `${stepPath}.${branch === step.then ? "then" : "else"}`, inheritedItems);
      continue;
    }
    if (step.type === "foreach") {
      const source = resolveValue(step.items, context, inheritedItems);
      if (!Array.isArray(source)) {
        const error = new Error(`${step.id} foreach source is not an array`);
        throw await decorateWorkflowError(context, step, stepPath, 1, error);
      }
      const maximum = Math.min(source.length, Number(step.maxIterations ?? 100));
      const collected = [];
      for (let itemIndex = 0; itemIndex < maximum; itemIndex += 1) {
        const items = { ...inheritedItems, [step.as]: source[itemIndex], [`${step.as}.index`]: itemIndex };
        await executeSteps(context, step.steps, run, `${stepPath}.steps#${itemIndex}`, items);
        if (step.result !== undefined) collected.push(resolveStructuredValue(step.result, context, items));
      }
      if (step.collectAs) context.variables[step.collectAs] = collected;
      continue;
    }
    if (step.type === "foreachTarget") {
      try {
        await executeTargetSetStep(context, step, run, stepPath, inheritedItems);
      } catch (error) {
        if (!error?.workflowStep) throw await decorateWorkflowError(context, step, stepPath, 1, error);
        throw error;
      }
      continue;
    }
    const nextStep = context.skipPaths.has(`${path}[${index + 1}]`) ? undefined : steps[index + 1];
    await executeLeafWithPolicy(context, step, run, stepPath, inheritedItems, nextStep);
  }
}

async function executeTargetSetStep(context, step, run, path, inheritedItems) {
  if (step.frame !== undefined) await context.manager.switchFrameLocator(context.session, step.frame);
  const locator = resolveStepLocator(context, step, inheritedItems);
  const maximum = clamp(step.maxIterations ?? 100, 1, 1000);
  const runtime = await context.manager.ensureInteraction(context.session);
  const scope = randomUUID().replaceAll("-", "");
  context.targetHandleScopes.set(scope, {
    targetId: String(runtime.target?.id ?? ""),
    frame: String(runtime.activeFrameLocator ?? "main")
  });
  let targetSet;
  try {
    targetSet = await createTargetHandleSet(runtime.connection, locator, scope, maximum);
  } catch (error) {
    context.targetHandleScopes.delete(scope);
    throw error;
  }
  if (targetSet.count === 0) {
    await releaseTargetHandleSet(runtime.connection, scope);
    context.targetHandleScopes.delete(scope);
    if (step.allowEmpty === true) {
      if (step.collectAs) context.variables[step.collectAs] = [];
      return;
    }
    const error = new Error(`${step.id} target set is empty`);
    error.code = "TARGET_SET_EMPTY";
    await attachLocatorDiagnostics(error, runtime, locator);
    throw error;
  }
  if (targetSet.count > maximum) {
    await releaseTargetHandleSet(runtime.connection, scope);
    context.targetHandleScopes.delete(scope);
    const error = new Error(`${step.id} target set contains ${targetSet.count} visible elements; maxIterations is ${maximum}`);
    error.code = "TARGET_SET_LIMIT";
    await attachLocatorDiagnostics(error, runtime, locator);
    throw error;
  }
  const collected = [];
  try {
    for (let index = 0; index < targetSet.count; index += 1) {
      checkRunBounds(context);
      const items = {
        ...inheritedItems,
        [step.as]: `targethandle:${scope}:${index}`,
        [`${step.as}.index`]: index
      };
      await executeSteps(context, step.steps, run, `${path}.steps#${index}`, items);
      if (step.result !== undefined) {
        const value = resolveStructuredValue(step.result, context, items);
        if (containsRuntimeTargetHandle(value)) {
          const error = new Error(`${step.id} result must not persist a page-local target handle`);
          error.code = "TARGET_HANDLE_NOT_PERSISTABLE";
          throw error;
        }
        collected.push(value);
      }
    }
  } finally {
    await releaseTargetHandleSet(runtime.connection, scope);
    context.targetHandleScopes.delete(scope);
  }
  if (step.collectAs) context.variables[step.collectAs] = collected;
}

async function createTargetHandleSet(connection, locator, scope, maximum) {
  const encodedScope = JSON.stringify(scope);
  const encodedMaximum = JSON.stringify(maximum);
  const expression = `(() => {
    const resolved = ${resolveNodeSetExpression(locator)};
    const visible = (element) => {
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      for (let node = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || 1) <= 0.01 || node.getAttribute('aria-hidden') === 'true') return false;
      }
      return rect.width > 0 && rect.height > 0;
    };
    const nodes = [...new Set(Array.isArray(resolved) ? resolved : [])].filter(visible);
    const scope = ${encodedScope};
    const maximum = ${encodedMaximum};
    if (nodes.length <= maximum) {
      globalThis.__piBrowserAutomationTargetHandles ||= new Map();
      globalThis.__piBrowserAutomationTargetHandles.set(scope, { document, nodes, url: location.href });
    }
    return { count: nodes.length, maximum, url: location.href };
  })()`;
  return await evaluate(connection, expression);
}

async function releaseTargetHandleSet(connection, scope) {
  try {
    await evaluate(connection, `(() => { globalThis.__piBrowserAutomationTargetHandles?.delete(${JSON.stringify(scope)}); return true; })()`);
  } catch {
    // Navigation or a closed frame already discarded the page-local handles.
  }
}

async function executeLeafWithPolicy(context, step, run, path, items, nextStep) {
  const attempts = clamp(step.maxAttempts ?? 1, 1, 10);
  const timeoutMs = clamp(step.timeoutMs ?? defaultTimeout(step), 100, 300000);
  const started = performance.now();
  const record = {
    id: step.id,
    path,
    type: step.type,
    status: "running",
    startedAt: new Date().toISOString(),
    endedAt: null,
    durationMs: null,
    attempts: []
  };
  run.steps.push(record);
  persistRun(run, context);
  let lastError;
  let runtimeFailure = false;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const attemptStarted = performance.now();
    const waitProgress = { stepId: step.id, type: step.type,
      property: step.type === "waitForState" ? step.property : null, waitedMs: 0, samples: 0, lastMatched: false };
    const timeoutError = () => {
      const error = new Error(`${step.id} timed out after ${timeoutMs}ms`);
      if (step.type.startsWith("waitFor")) {
        error.code = "BROWSER_WAIT_TIMEOUT";
        error.waitDiagnostics = { ...waitProgress, waitedMs: performance.now() - attemptStarted };
      }
      return error;
    };
    try {
      const result = await withTimeout(({ signal, pause }) => executeLeaf({ ...context, signal, waitProgress,
        waitForReadiness: !nextStep?.type.startsWith("waitFor"),
        pauseExecution() {
          const started = performance.now(), resume = pause();
          return () => { context.clock.deadline += performance.now() - started; resume(); };
        }
      }, step, items), timeoutMs, timeoutError, context.signal);
      record.attempts.push({ attempt, status: "completed", durationMs: performance.now() - attemptStarted });
      record.status = "completed";
      record.endedAt = new Date().toISOString();
      record.durationMs = performance.now() - started;
      record.summary = summarizeResult(step, result);
      run.completedSteps += 1;
      persistRun(run, context);
      return result;
    } catch (error) {
      const failure = await decorateWorkflowError(context, step, path, attempt, error);
      lastError = failure;
      const challenge = ["BROWSER_CHALLENGE", "MANUAL_CONTROL_ACTIVE"].includes(failure?.code);
      record.attempts.push({ attempt, status: challenge ? "waiting_for_user" : failure?.code === "WORKFLOW_CANCELLED" ? "cancelled" : "failed", durationMs: performance.now() - attemptStarted, error: safeError(failure) });
      if (challenge) {
        record.status = "waiting_for_user";
        record.endedAt = new Date().toISOString();
        record.durationMs = performance.now() - started;
      }
      persistRun(run, context);
      if (challenge || failure?.code === "WORKFLOW_CANCELLED") throw failure;
      runtimeFailure = ["BROWSER_PAGE_CRASHED", "BROWSER_PAGE_EVALUATION_FAILED", "CDP_COMMAND_TIMEOUT", "CDP_CONNECTION_FAILED",
        "CDP_CONNECTION_CLOSED", "CDP_SEND_FAILED", "CDP_PROTOCOL_ERROR",
        "CDP_HTTP_REQUEST_FAILED", "CDP_HTTP_STATUS", "CDP_HTTP_INVALID_JSON"].includes(failure?.code)
        || failure?.operationMayHaveCompleted === true;
      if (runtimeFailure) break;
      checkRunBounds(context);
      if (attempt < attempts) await sleep(clamp(step.retryDelayMs ?? 250, 0, 60000));
    }
  }
  const continueOnError = step.onError === "continue" && !runtimeFailure;
  record.status = continueOnError ? "continued" : "failed";
  record.endedAt = new Date().toISOString();
  record.durationMs = performance.now() - started;
  record.error = safeError(lastError);
  persistRun(run, context);
  if (continueOnError) return null;
  throw lastError;
}

async function executeLeaf(context, step, items) {
  checkRunBounds(context);
  const { manager, session } = context;
  if (step.frame !== undefined) await manager.switchFrameLocator(session, step.frame);
  if (step.type === "open") return await manager.open(session, String(resolveValue(step.url, context, items)), Boolean(step.newTab));
  if (step.type === "click") {
    const selector = await resolveUniqueSelector(manager, session, resolveStepLocator(context, step, items));
    return await clickSelector(manager, session, selector, Boolean(step.sensitive), context.confirmSensitive, { waitForReadiness: context.waitForReadiness });
  }
  if (step.type === "type") {
    const selector = await resolveUniqueSelector(manager, session, resolveStepLocator(context, step, items));
    let value = resolveValue(step.value, context, items);
    let lease;
    let origin;
    if (step.sensitive && isSecretBinding(value)) {
      if (!context.resolveSecret) throw new Error("Secret Broker is unavailable for this workflow runtime");
      origin = await readSecretOrigin(manager, session);
      const resume = context.pauseExecution();
      try { lease = await context.resolveSecret(value.secretRef, "browser_type", { field: value.field, origin, signal: context.signal }); }
      finally { resume(); }
      value = lease.value;
    }
    try {
      checkRunBounds(context);
      return await typeSelector(manager, session, selector, String(value), {
        sensitive: Boolean(step.sensitive),
        confirm: context.confirmSensitive,
        clear: step.clear !== false,
        typingStyle: step.typingStyle ?? "natural",
        expectedSecretOrigin: origin,
        signal: context.signal
      });
    } catch (error) {
      throw lease ? redactSensitiveError(error, String(value)) : error;
    } finally {
      value = "";
      await lease?.release?.();
    }
  }
  if (step.type === "hover") {
    const selector = await resolveUniqueSelector(manager, session, resolveStepLocator(context, step, items));
    return await hoverSelector(manager, session, selector);
  }
  if (step.type === "doubleClick" || step.type === "rightClick") {
    const selector = await resolveUniqueSelector(manager, session, resolveStepLocator(context, step, items));
    const action = step.type === "doubleClick" ? doubleClickSelector : rightClickSelector;
    return await action(manager, session, selector, Boolean(step.sensitive), context.confirmSensitive, { waitForReadiness: context.waitForReadiness });
  }
  if (step.type === "pressKey") {
    const locator = resolveStepLocator(context, step, items, false);
    const selector = locator ? await resolveUniqueSelector(manager, session, locator) : null;
    return await pressKeySelector(manager, session, selector, step.key, { sensitive: Boolean(step.sensitive), confirm: context.confirmSensitive });
  }
  if (step.type === "selectOption") {
    const selector = await resolveUniqueSelector(manager, session, resolveStepLocator(context, step, items));
    const resolved = resolveValue(step.option, context, items);
    const option = resolved && typeof resolved === "object" ? resolved : { value: String(resolved) };
    return await selectOptionSelector(manager, session, selector, option, { sensitive: Boolean(step.sensitive), confirm: context.confirmSensitive });
  }
  if (step.type === "check" || step.type === "uncheck") {
    const selector = await resolveUniqueSelector(manager, session, resolveStepLocator(context, step, items));
    return await setCheckedSelector(manager, session, selector, step.type === "check", { sensitive: Boolean(step.sensitive), confirm: context.confirmSensitive });
  }
  if (step.type === "dragDrop") {
    const sourceSelector = await resolveUniqueSelector(manager, session, resolveInlineStepLocator(context, step.sourceLocator ?? step.sourceSelector, items));
    const targetSelector = await resolveUniqueSelector(manager, session, resolveInlineStepLocator(context, step.targetLocator ?? step.targetSelector, items));
    return await dragDropSelectors(manager, session, sourceSelector, targetSelector, { sensitive: Boolean(step.sensitive), confirm: context.confirmSensitive });
  }
  if (step.type === "scrollIntoView") {
    const selector = await resolveUniqueSelector(manager, session, resolveStepLocator(context, step, items));
    return await scrollIntoViewSelector(manager, session, selector);
  }
  if (step.type === "upload") {
    if (!context.confirmSensitive) throw new Error("workflow upload requires confirmSensitive=true");
    const selector = await resolveUniqueSelector(manager, session, resolveStepLocator(context, step, items));
    const path = resolveValue(step.path, context, items);
    return await uploadSelector(manager, session, selector, String(path));
  }
  if (step.type === "downloadWait") return await manager.waitForDownload(session, { guid: step.guid, fileName: step.fileName, timeoutMs: step.waitTimeoutMs ?? step.timeoutMs });
  if (step.type === "dialog") {
    if (!context.confirmSensitive) throw new Error("workflow dialog handling requires confirmSensitive=true");
    const promptText = step.prompt === undefined ? undefined : String(resolveValue(step.prompt, context, items));
    return await manager.handleDialog(session, { accept: step.action === "accept", promptText });
  }
  if (step.type === "popupWait") {
    const originalTargetId = manager.get(session).target?.id;
    const result = await manager.waitForPopup(session, {
      urlContains: resolveValue(step.urlContains, context, items),
      titleContains: resolveValue(step.titleContains, context, items),
      timeoutMs: step.waitTimeoutMs ?? step.timeoutMs,
      switchTo: step.switchTo !== false
    });
    if (result.switched && originalTargetId) context.pageStack.push(originalTargetId);
    return result;
  }
  if (step.type === "closePage") {
    const returnTargetId = context.pageStack.pop();
    return await manager.closePage(session, {
      returnTargetId,
      returnUrlContains: resolveValue(step.returnUrlContains, context, items),
      timeoutMs: step.waitTimeoutMs ?? step.timeoutMs,
      postCloseWaitMs: step.postCloseWaitMs
    });
  }
  if (step.type === "closeSession") {
    if (!context.confirmSensitive) throw new Error("workflow closeSession requires confirmSensitive=true");
    return await manager.stop(session);
  }
  if (step.type === "scroll") return await scroll(manager, { session, direction: step.direction, amount: step.amount });
  if (step.type === "wait") return await waitFor(manager, { session, milliseconds: step.milliseconds });

  const expected = step.expected === undefined ? undefined : resolveValue(step.expected, context, items);
  const locator = resolveStepLocator(context, step, items, false);
  if (step.type.startsWith("waitFor")) return await waitForWorkflowState(manager, session, step, expected, locator, context);
  if (step.type.startsWith("assert")) return await assertWorkflowState(manager, session, step, expected, locator);
  if (step.type.startsWith("extract")) {
    const value = await extractWorkflowValue(manager, session, step, locator);
    context.variables[step.saveAs] = value;
    if (step.sensitive) context.sensitiveVariables.add(step.saveAs);
    return { saveAs: step.saveAs, value: step.sensitive ? "[REDACTED]" : value };
  }
  throw new Error(`unsupported workflow step: ${step.type}`);
}

async function waitForWorkflowState(manager, session, step, expected, locator, context) {
  const timeout = clamp(step.waitTimeoutMs ?? step.timeoutMs ?? 10000, 100, 300000);
  const sample = async () => {
    context.signal?.throwIfAborted();
    const result = await sampleWorkflowState();
    context.signal?.throwIfAborted();
    Object.assign(context.waitProgress, { samples: context.waitProgress.samples + 1, lastMatched: Boolean(result.matched) });
    return result;
  };
  const sampleWorkflowState = async () => {
    context.signal?.throwIfAborted();
    const runtime = await manager.ensureInteraction(session);
    context.signal?.throwIfAborted();
    await assertNoChallenge(runtime.connection);
    context.signal?.throwIfAborted();
    return await inspectState(runtime);
  };
  const inspectState = async runtime => {
    if (step.type === "waitForSelector" || step.type === "waitForHidden") {
      const inspected = await inspectLocator(runtime.connection, locator);
      return { matched: step.type === "waitForSelector" ? inspected.visibleCount > 0 : inspected.visibleCount === 0, result: inspected };
    }
    if (step.type === "waitForText") {
      const matched = await pageTextMatches(runtime.connection, expected, step.match);
      return { matched, result: { matched: true } };
    }
    if (step.type === "waitForUrl") {
      const root = await manager.ensurePage(session);
      const url = await evaluate(root.connection, "location.href");
      return { matched: compareText(url, expected, step.match), result: { matched: true, url } };
    }
    if (step.type === "waitForState") {
      const inspected = await inspectLocator(runtime.connection, locator, step.attribute);
      const actual = workflowStateValue(inspected, step.property);
      return {
        matched: compareWorkflowState(actual, expected, step.match),
        result: { matched: true, property: step.property, actual }
      };
    }
    return { matched: false, result: null };
  };
  const verification = await waitForPostcondition(sample, (sample) => sample.matched, {
    timeoutMs: timeout,
    pollMs: 100,
    stableMs: step.stableMs ?? 150,
    signal: context.signal
  });
  if (verification.matched) return verification.value.result;
  const error = new Error(`${step.id} condition did not become true before timeout`);
  error.code = "BROWSER_WAIT_TIMEOUT";
  error.waitDiagnostics = {
    stepId: String(step.id ?? "").slice(0, 80),
    type: String(step.type ?? "").slice(0, 80),
    property: step.type === "waitForState" ? String(step.property ?? "").slice(0, 80) : null,
    waitedMs: verification.waitedMs,
    samples: verification.samples,
    lastMatched: Boolean(verification.value?.matched)
  };
  if (locator) await attachLocatorDiagnostics(error, runtimeForDiagnostics(manager, session), locator);
  throw error;
}

function workflowStateValue(inspected, property) {
  if (property === "visible") return inspected.visibleCount > 0;
  if (property === "text") return inspected.text;
  if (property === "value") return inspected.value;
  if (property === "attribute") return inspected.attribute;
  if (property === "count") return inspected.count;
  if (["checked", "selected", "expanded", "disabled"].includes(property)) return inspected[property];
  return undefined;
}

function compareWorkflowState(actual, expected, match) {
  if (typeof expected === "boolean") return actual === expected;
  if (typeof expected === "number") return Number(actual) === expected;
  if (expected === null) return actual === null;
  return compareText(actual, expected, match);
}

async function assertWorkflowState(manager, session, step, expected, locator) {
  if (step.type === "assertUrl") {
    const runtime = await manager.ensurePage(session);
    const actual = await evaluate(runtime.connection, "location.href");
    if (!compareText(actual, expected, step.match)) throw new Error(`${step.id} URL assertion failed`);
    return { asserted: true, actual };
  }
  const runtime = await manager.ensureInteraction(session);
  await assertNoChallenge(runtime.connection);
  const inspected = await inspectLocator(runtime.connection, locator, step.attribute);
  if (step.type === "assertExists" && inspected.count < 1) {
    const error = new Error(`${step.id} expected an element to exist`);
    await attachLocatorDiagnostics(error, runtime, locator);
    throw error;
  }
  if (step.type === "assertCount" && inspected.count !== Number(expected)) {
    const error = new Error(`${step.id} expected ${expected} elements but found ${inspected.count}`);
    await attachLocatorDiagnostics(error, runtime, locator);
    throw error;
  }
  if (step.type === "assertText" && !compareText(inspected.text, expected, step.match)) {
    const error = new Error(`${step.id} text assertion failed`);
    await attachLocatorDiagnostics(error, runtime, locator);
    throw error;
  }
  if (step.type === "assertValue" && !compareText(inspected.value, expected, step.match)) {
    const error = new Error(`${step.id} value assertion failed (actual type ${typeof inspected.value}, length ${String(inspected.value ?? "").length}; expected type ${typeof expected}, length ${String(expected ?? "").length})`);
    await attachLocatorDiagnostics(error, runtime, locator);
    throw error;
  }
  return { asserted: true, count: inspected.count };
}

async function extractWorkflowValue(manager, session, step, locator) {
  if (step.type === "extractUrl") {
    const runtime = await manager.ensurePage(session);
    return await evaluate(runtime.connection, "location.href");
  }
  const runtime = await manager.ensureInteraction(session);
  await assertNoChallenge(runtime.connection);
  const inspected = await inspectLocator(runtime.connection, locator, step.attribute);
  if (step.type === "extractCount") return inspected.count;
  if (inspected.count < 1) {
    const error = new Error(`${step.id} could not find an element to extract`);
    await attachLocatorDiagnostics(error, runtime, locator);
    throw error;
  }
  if (step.type === "extractText") return inspected.text;
  if (step.type === "extractValue") return inspected.value;
  if (step.type === "extractAttribute") return inspected.attribute;
  throw new Error(`unsupported extraction step: ${step.type}`);
}

function resolveStepLocator(context, step, items, required = true) {
  const raw = step.targetRef ? context.workflow.targets?.[step.targetRef] : (step.locator ?? step.selector);
  if ((raw === undefined || raw === null) && required) throw new Error(`${step.id} has no target locator`);
  if (raw === undefined || raw === null) return null;
  return resolveInlineStepLocator(context, raw, items);
}

function resolveInlineStepLocator(context, raw, items) {
  const locator = prepareLocator(resolveStructuredValue(raw, context, items));
  assertTargetHandleContext(context, locator);
  return locator;
}

function assertTargetHandleContext(context, locator) {
  if (typeof locator !== "string" || !locator.startsWith("targethandle:")) return;
  const separator = locator.lastIndexOf(":");
  const scope = locator.slice(13, separator);
  const expected = context.targetHandleScopes.get(scope);
  if (!expected) return;
  const runtime = context.manager.get(context.session);
  const actualTargetId = String(runtime.target?.id ?? "");
  const actualFrame = String(runtime.activeFrameLocator ?? "main");
  if (actualTargetId !== expected.targetId || actualFrame !== expected.frame) {
    const error = new Error("page-local target handle is no longer valid after a page or frame change");
    error.code = "TARGET_HANDLE_CONTEXT_CHANGED";
    throw error;
  }
}

function resolveStructuredValue(value, context, items) {
  if (Array.isArray(value)) return value.map((item) => resolveStructuredValue(item, context, items));
  if (!value || typeof value !== "object") return value;
  if (Object.keys(value).length === 1 && (Object.hasOwn(value, "$param") || Object.hasOwn(value, "$var") || Object.hasOwn(value, "$item") || Object.hasOwn(value, "$target"))) return resolveValue(value, context, items);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveStructuredValue(item, context, items)]));
}

async function resolveUniqueSelector(manager, session, locator) {
  const runtime = await manager.ensureInteraction(session);
  if (typeof locator === "string" && locator.startsWith("targethandle:")) {
    await assertPageTargetHandleAlive(runtime.connection, locator);
    return locator;
  }
  const diagnostics = [];
  const selectors = locatorSelectors(locator);
  for (const selector of selectors) {
    const inspected = await inspectSelector(runtime.connection, selector, undefined, { includeMatches: false });
    diagnostics.push({
      selector: diagnosticSelectorLabel(selector),
      count: inspected.count,
      visibleCount: inspected.visibleCount,
      hiddenCount: inspected.hiddenCount
    });
    if (inspected.count === 1 && inspected.visibleCount === 1) return selector;
  }
  for (const [index, diagnostic] of diagnostics.entries()) {
    const inspected = await inspectSelector(runtime.connection, selectors[index], undefined, {
      includeMatches: true,
      includeLocatorDiagnostics: true
    });
    diagnostic.matches = inspected.matches;
    if (inspected.anchorDiagnostics) diagnostic.anchorDiagnostics = inspected.anchorDiagnostics;
  }
  const failedAnchor = diagnostics.map((item) => item.anchorDiagnostics).find((item) => item?.failureAnchor);
  const message = failedAnchor
    ? `workflow locator did not resolve to exactly one visible element; anchor ${JSON.stringify(failedAnchor.failureAnchor)} reduced candidates to zero`
    : "workflow locator did not resolve to exactly one visible element";
  const error = new Error(message);
  error.code = "LOCATOR_NOT_UNIQUE";
  error.locatorDiagnostics = diagnostics.slice(0, 12);
  throw error;
}

async function assertPageTargetHandleAlive(connection, selector) {
  const separator = selector.lastIndexOf(":");
  const scope = selector.slice(13, separator);
  const index = Number(selector.slice(separator + 1));
  const state = await evaluate(connection, `(() => {
    const record = globalThis.__piBrowserAutomationTargetHandles?.get(${JSON.stringify(scope)});
    const element = Number.isInteger(${JSON.stringify(index)}) ? record?.nodes?.[${JSON.stringify(index)}] : null;
    return { exists: Boolean(record), connected: Boolean(record?.document === document && element?.isConnected && element?.ownerDocument === document) };
  })()`);
  if (!state?.exists) {
    const error = new Error("page-local target handle expired after navigation or loop cleanup");
    error.code = "TARGET_HANDLE_EXPIRED";
    throw error;
  }
  if (!state.connected) {
    const error = new Error("page-local target handle is stale because its DOM element was replaced or detached");
    error.code = "TARGET_HANDLE_STALE";
    throw error;
  }
}

async function inspectLocator(connection, locator, attribute) {
  const selectors = locatorSelectors(locator);
  if (!selectors.length) return emptyInspectedState();
  let best = null;
  for (const selector of selectors) {
    const result = await inspectSelector(connection, selector, attribute);
    if (!best || result.visibleCount > best.visibleCount || result.count > best.count) best = result;
    if (result.visibleCount === 1) return result;
  }
  return best;
}

async function inspectSelector(connection, selector, attribute, { includeMatches = false, includeLocatorDiagnostics = false } = {}) {
  const encodedSelector = JSON.stringify(selector);
  const encodedAttribute = JSON.stringify(attribute ?? null);
  const expression = `(() => {
    const selector = ${encodedSelector};
    const attribute = ${encodedAttribute};
    const includeMatches = ${includeMatches ? "true" : "false"};
    const includeLocatorDiagnostics = ${includeLocatorDiagnostics ? "true" : "false"};
    const visible = (element) => {
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      for (let node = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || 1) <= 0.01 || node.getAttribute('aria-hidden') === 'true') return false;
      }
      return rect.width > 0 && rect.height > 0;
    };
    const summarize = (element) => element ? {
      tag: String(element.tagName || '').toLowerCase(),
      id: String(element.id || ''),
      class: String(typeof element.className === 'string' ? element.className : element.className?.baseVal || '').slice(0, 240),
      role: String(element.getAttribute?.('role') || ''),
      name: String(element.getAttribute?.('aria-label') || ''),
      text: /^(input|textarea|select)$/i.test(String(element.tagName || '')) ? '' : String(element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160)
    } : null;
    if (selector.startsWith('shadowpath:') || selector.startsWith('locatorpath:') || selector.startsWith('targethandle:')) {
      const element = ${resolveNodeExpression(selector)};
      const anchorDiagnostics = globalThis.__piBrowserAutomationTargetReceipt?.kind === 'anchor'
        ? globalThis.__piBrowserAutomationTargetReceipt
        : null;
      const subject = element?.tagName === 'LABEL' ? (element.control || element.querySelector('input,select,textarea,[role="checkbox"],[role="radio"],[role="option"]')) : element;
      const nativeChecked = typeof subject?.checked === 'boolean' ? subject.checked : null;
      const nativeSelected = typeof subject?.selected === 'boolean' ? subject.selected : null;
      const isVisible = visible(element);
      const count = anchorDiagnostics ? Number(anchorDiagnostics.expectedMatchCount ?? anchorDiagnostics.survivingMainCount ?? 0) : (element ? 1 : 0);
      const visibleCount = anchorDiagnostics ? Number(anchorDiagnostics.finalVisibleCount ?? (isVisible ? 1 : 0)) : (isVisible ? 1 : 0);
      const hiddenCount = anchorDiagnostics ? Number(anchorDiagnostics.hiddenCandidateCount ?? Math.max(0, count - visibleCount)) : (element && !isVisible ? 1 : 0);
      return { count, visibleCount, hiddenCount, ...(includeMatches ? { matches: element ? [summarize(element)] : [] } : {}), ...(includeLocatorDiagnostics && anchorDiagnostics ? { anchorDiagnostics } : {}), text: String(element?.innerText || element?.textContent || '').replace(/\\s+/g,' ').trim(), value: subject?.value ?? '', attribute: subject && attribute ? subject.getAttribute(attribute) : null, checked: nativeChecked === null ? subject?.getAttribute('aria-checked') === 'true' : nativeChecked, selected: nativeSelected === null ? subject?.getAttribute('aria-selected') === 'true' : nativeSelected, expanded: subject?.getAttribute('aria-expanded') === null ? null : subject?.getAttribute('aria-expanded') === 'true', disabled: Boolean(subject?.disabled || subject?.getAttribute('aria-disabled') === 'true') };
    }
    let elements = [];
    try { elements = [...document.querySelectorAll(selector)]; } catch { return { count: 0, visibleCount: 0, text: '', value: '', attribute: null, checked: null, selected: null, expanded: null, disabled: null }; }
    const visibleElements = elements.filter(visible);
    const element = visibleElements[0] ?? elements[0] ?? null;
    const subject = element?.tagName === 'LABEL' ? (element.control || element.querySelector('input,select,textarea,[role="checkbox"],[role="radio"],[role="option"]')) : element;
    const nativeChecked = typeof subject?.checked === 'boolean' ? subject.checked : null;
    const nativeSelected = typeof subject?.selected === 'boolean' ? subject.selected : null;
    return { count: elements.length, visibleCount: visibleElements.length, hiddenCount: Math.max(0, elements.length - visibleElements.length), ...(includeMatches ? { matches: elements.slice(0, 5).map(summarize) } : {}), text: String(element?.innerText || element?.textContent || '').replace(/\\s+/g,' ').trim(), value: subject?.value ?? '', attribute: subject && attribute ? subject.getAttribute(attribute) : null, checked: nativeChecked === null ? subject?.getAttribute('aria-checked') === 'true' : nativeChecked, selected: nativeSelected === null ? subject?.getAttribute('aria-selected') === 'true' : nativeSelected, expanded: subject?.getAttribute('aria-expanded') === null ? null : subject?.getAttribute('aria-expanded') === 'true', disabled: subject ? Boolean(subject.disabled || subject.getAttribute('aria-disabled') === 'true') : null };
  })()`;
  return await evaluate(connection, expression);
}

async function attachLocatorDiagnostics(error, runtime, locator) {
  if (!runtime?.connection || !locator) return error;
  try {
    error.locatorDiagnostics = await collectLocatorDiagnostics(runtime.connection, locator);
  } catch {
    // The primary workflow error is more useful than a second diagnostic failure.
  }
  return error;
}

function runtimeForDiagnostics(manager, session) {
  try { return manager.get(session); } catch { return null; }
}

async function collectLocatorDiagnostics(connection, locator) {
  return await Promise.all(locatorSelectors(locator).slice(0, 12).map(async (selector) => {
    const inspected = await inspectSelector(connection, selector, undefined, { includeMatches: true, includeLocatorDiagnostics: true });
    return {
      selector: diagnosticSelectorLabel(selector),
      count: inspected.count,
      visibleCount: inspected.visibleCount,
      hiddenCount: inspected.hiddenCount,
      ...(inspected.matches ? { matches: inspected.matches } : {}),
      ...(inspected.anchorDiagnostics ? { anchorDiagnostics: inspected.anchorDiagnostics } : {})
    };
  }));
}

function emptyInspectedState() {
  return { count: 0, visibleCount: 0, text: "", value: "", attribute: null, checked: null, selected: null, expanded: null, disabled: null };
}

async function pageTextMatches(connection, expected, mode = "equals") {
  // Match in the page so a long document neither hides a confirmation near its
  // end nor sends the entire document over CDP on every polling sample.
  return await evaluate(connection, `(() => {
    const actual = String(document.body?.innerText || '').replace(/\\s+/g, ' ').trim();
    const expected = ${JSON.stringify(String(expected ?? ""))};
    const mode = ${JSON.stringify(mode)};
    if (mode === 'contains') return actual.includes(expected);
    if (mode === 'matches') {
      if (expected.length > 200 || actual.length > 50000) return false;
      return new RegExp(expected).test(actual);
    }
    return actual === expected;
  })()`);
}

function locatorSelectors(locator) {
  if (typeof locator === "string") return [locator];
  if (!locator || !Array.isArray(locator.candidates)) return [];
  const semantic = `locatorpath:${JSON.stringify(locator)}`;
  const shadow = locator.candidates
    .filter((candidate) => candidate?.strategy === "selector" && String(candidate.value).startsWith("shadowpath:"))
    .map((candidate) => candidate.value);
  return [semantic, ...shadow].slice(0, 12);
}

function diagnosticSelectorLabel(selector) {
  const value = String(selector ?? "");
  if (value.startsWith("locatorpath:")) return "locatorpath:<redacted-target-plan>";
  if (value.startsWith("shadowpath:")) return "shadowpath:<redacted-path>";
  if (value.startsWith("targethandle:")) return "targethandle:<redacted>";
  return value.slice(0, 180);
}

function resolveParameters(definitions = {}, supplied = {}, { allowPlaintextSensitive = false, confirmSensitive = false } = {}) {
  const values = {};
  for (const [name, definition] of Object.entries(definitions)) {
    let value = supplied[name];
    if (definition.sensitive) value = resolveSensitiveValue(value, name, { allowPlaintextSensitive, confirmSensitive });
    else if (value === undefined && Object.hasOwn(definition, "default")) value = definition.default;
    if (value === undefined && definition.required !== false) throw new Error(`missing workflow parameter: ${name}`);
    if (value !== undefined && !parameterTypeMatches(value, definition.type)) throw new Error(`workflow parameter ${name} must be ${definition.type}`);
    values[name] = value;
  }
  for (const key of Object.keys(supplied)) if (!definitions[key]) throw new Error(`unknown workflow parameter: ${key}`);
  return values;
}

function resolveSensitiveValue(value, name, { allowPlaintextSensitive, confirmSensitive }) {
  if (value && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, "secretRef")) {
    const binding = normalizeSecretBinding(value);
    if (!binding) throw new Error(`sensitive workflow parameter ${name} has an invalid SecretRef binding: use {secretRef:{source:"provider",provider:"local",id:"..."},field:"username"} for an account or field:"secret" for a password. field must be beside secretRef, never inside it`);
    return binding;
  }
  const envName = value && typeof value === "object" && !Array.isArray(value) ? String(value.env ?? "") : "";
  if (/^[A-Z][A-Z0-9_]{0,127}$/.test(envName)) {
    if (process.env[envName] === undefined) throw new Error(`environment variable is not set: ${envName}`);
    return process.env[envName];
  }
  if (allowPlaintextSensitive !== true) {
    throw new Error(`sensitive workflow parameter ${name} requires allowPlaintextSensitive=true for a literal; env or SecretRef is strongly recommended`);
  }
  if (confirmSensitive !== true) throw new Error("plaintext sensitive workflow parameters require confirmSensitive=true");
  return value;
}

function resolveValue(value, context, items = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  if (Object.hasOwn(value, "$param")) return resolvePath(context.parameters, value.$param);
  if (Object.hasOwn(value, "$var")) return resolvePath(context.variables, value.$var);
  if (Object.hasOwn(value, "$item")) return resolvePath(items, value.$item);
  if (Object.hasOwn(value, "$target")) return resolvePath(items, value.$target);
  return value;
}

function resolvePath(root, path) {
  const rawPath = String(path ?? "");
  if (root !== null && root !== undefined && (typeof root === "object" || typeof root === "function") && Object.hasOwn(root, rawPath)) return root[rawPath];
  const parts = rawPath.split(".");
  let value = root;
  for (const part of parts) {
    if (!part || value === null || value === undefined) return undefined;
    if ((typeof value !== "object" && typeof value !== "function") || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value;
}

function containsRuntimeTargetHandle(value) {
  if (typeof value === "string") return value.startsWith("targethandle:");
  if (Array.isArray(value)) return value.some(containsRuntimeTargetHandle);
  if (!value || typeof value !== "object") return false;
  return Object.values(value).some(containsRuntimeTargetHandle);
}

function evaluateCondition(condition, context, items) {
  const value = (item) => resolveValue(item, context, items);
  if (condition.op === "and") return condition.conditions.every((item) => evaluateCondition(item, context, items));
  if (condition.op === "or") return condition.conditions.some((item) => evaluateCondition(item, context, items));
  if (condition.op === "not") return !evaluateCondition(condition.condition, context, items);
  if (condition.op === "truthy") return Boolean(value(condition.value));
  if (condition.op === "exists") return value(condition.value) !== undefined && value(condition.value) !== null;
  const left = value(condition.left);
  const right = value(condition.right);
  if (condition.op === "eq") return left === right;
  if (condition.op === "ne") return left !== right;
  if (condition.op === "contains") return Array.isArray(left) ? left.includes(right) : String(left ?? "").includes(String(right ?? ""));
  if (condition.op === "matches") {
    const pattern = String(right ?? "");
    if (pattern.length > 200 || String(left ?? "").length > 50000) return false;
    return new RegExp(pattern).test(String(left ?? ""));
  }
  if (condition.op === "gt") return left > right;
  if (condition.op === "gte") return left >= right;
  if (condition.op === "lt") return left < right;
  if (condition.op === "lte") return left <= right;
  return false;
}

function restoreRunVariables(run) {
  const variables = {};
  for (const step of run.steps ?? []) {
    if (!["completed", "completed_by_user"].includes(step.status)) continue;
    if (!step.summary?.saveAs || step.summary.value === "[REDACTED]") continue;
    variables[step.summary.saveAs] = step.summary.value;
  }
  return variables;
}

function resolveOutputs(outputs = {}, context) {
  return Object.fromEntries(Object.entries(outputs).map(([name, reference]) => {
    const sensitive = (reference?.$param && context.workflow.parameters?.[reference.$param]?.sensitive) || (reference?.$var && context.sensitiveVariables.has(reference.$var));
    return [name, sensitive ? "[REDACTED]" : resolveValue(reference, context)];
  }));
}

function compareText(actual, expected, mode = "equals") {
  const left = String(actual ?? "");
  const right = String(expected ?? "");
  if (mode === "contains") return left.includes(right);
  if (mode === "matches") {
    if (right.length > 200 || left.length > 50000) return false;
    return new RegExp(right).test(left);
  }
  return left === right;
}

function parameterTypeMatches(value, type) {
  if (isSecretBinding(value)) return type === "string";
  if (type === "json") return true;
  return typeof value === type;
}

function countSteps(steps) {
  return steps.reduce((count, step) => count + (step.type === "if" ? countSteps(step.then) + countSteps(step.else ?? []) : ["foreach", "foreachTarget"].includes(step.type) ? countSteps(step.steps) : 1), 0);
}

function countExecutableSteps(steps, context, inheritedItems = {}) {
  let count = 0;
  for (const step of steps) {
    if (step.type === "if") {
      const branch = evaluateCondition(step.condition, context, inheritedItems) ? step.then : (step.else ?? []);
      count += countExecutableSteps(branch, context, inheritedItems);
    } else if (step.type === "foreach") {
      const source = resolveValue(step.items, context, inheritedItems);
      const maximum = Array.isArray(source) ? Math.min(source.length, Number(step.maxIterations ?? 100)) : 0;
      for (let index = 0; index < maximum; index += 1) {
        const items = { ...inheritedItems, [step.as]: source[index], [`${step.as}.index`]: index };
        count += countExecutableSteps(step.steps, context, items);
      }
    } else if (step.type === "foreachTarget") {
      const maximum = Math.min(Number(step.maxIterations ?? 100), 1000);
      count += maximum * countSteps(step.steps);
    } else {
      count += 1;
    }
  }
  return count;
}

function checkRunBounds(context) {
  if (context.signal?.aborted) {
    const error = new Error("workflow execution was cancelled");
    error.code = "WORKFLOW_CANCELLED";
    throw error;
  }
  if (performance.now() > context.clock.deadline) throw new Error("workflow total timeout exceeded");
  if (context.transitions > context.maxTransitions) throw new Error("workflow transition limit exceeded");
}

function defaultTimeout({ type, sensitive = false, milliseconds }) {
  // A timed wait needs room for its full duration and browser state checks.
  if (type === "wait") return Math.max(10000, clamp(milliseconds ?? 1000, 0, 30000) + 5000);
  if (type === "type" && sensitive) return 120000;
  if (type.startsWith("waitFor")) return 15000;
  if (["open", "scrollIntoView", "dragDrop", "downloadWait", "popupWait"].includes(type)) return 30000;
  return 10000;
}

function withTimeout(run, timeoutMs, timeoutError, signal) {
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  let timer, started, remaining = timeoutMs, ended = false, abort;
  const schedule = () => { started = performance.now(); timer = setTimeout(() => controller.abort(timeoutError()), Math.max(0, remaining)); };
  const pause = () => {
    clearTimeout(timer); remaining -= performance.now() - started;
    let resumed = false;
    return () => { if (!resumed && !ended) { resumed = true; schedule(); } };
  };
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(signal?.aborted
      ? Object.assign(new Error("workflow execution was cancelled"), { code: "WORKFLOW_CANCELLED" })
      : combined.reason instanceof Error ? combined.reason : timeoutError());
    combined.addEventListener("abort", abort, { once: true });
    if (combined.aborted) abort();
  });
  schedule();
  return Promise.race([Promise.resolve().then(() => { combined.throwIfAborted(); return run({ signal: combined, pause }); }), cancelled])
    .finally(() => { ended = true; clearTimeout(timer); combined.removeEventListener("abort", abort); });
}

function summarizeResult(step, result) {
  if (step.type.startsWith("extract")) return { saveAs: step.saveAs, value: step.sensitive ? "[REDACTED]" : result?.value };
  return { ok: true, ...(step.type === "click" ? { actionDispatched: result?.clicked === true } : {}) };
}

function persistRun(run, context) {
  const copy = structuredClone(run);
  copy.outputs = redactSensitiveOutputs(copy.outputs, context);
  saveWorkflowRun(copy);
}

async function decorateWorkflowError(context, step, path, attempt, error) {
  const failure = error instanceof Error ? error : new Error(String(error));
  if (!failure.code) failure.code = "WORKFLOW_STEP_FAILED";
  failure.workflowStep = {
    id: String(step.id ?? "").slice(0, 120),
    path: String(path ?? "").slice(0, 300),
    type: String(step.type ?? "").slice(0, 80),
    phase: workflowFailurePhase(failure),
    attempt,
    ...(step.targetRef ? { targetRef: String(step.targetRef).slice(0, 120) } : {})
  };
  if (failure.code !== "MANUAL_CONTROL_ACTIVE") failure.workflowPage = await captureWorkflowPage(context);
  for (const [name, definition] of Object.entries(context.workflow.parameters ?? {})) {
    if (definition.sensitive && typeof context.parameters[name] === "string") redactSensitiveError(failure, context.parameters[name]);
  }
  for (const name of context.sensitiveVariables) {
    if (typeof context.variables[name] === "string") redactSensitiveError(failure, context.variables[name]);
  }
  return failure;
}

function workflowFailurePhase(error) {
  if (["BROWSER_PAGE_EVALUATION_FAILED", "CDP_CONNECTION_FAILED", "CDP_CONNECTION_CLOSED", "CDP_SEND_FAILED", "CDP_PROTOCOL_ERROR"].includes(error?.code)) return "browser_runtime";
  if (["CDP_HTTP_REQUEST_FAILED", "CDP_HTTP_STATUS", "CDP_HTTP_INVALID_JSON"].includes(error?.code)) return "browser_runtime";
  if (error?.code === "LOCATOR_NOT_UNIQUE" || Array.isArray(error?.locatorDiagnostics)) return "resolve_locator";
  if (error?.code === "BROWSER_ACTIONABILITY") return "actionability";
  if (error?.code === "BROWSER_WAIT_TIMEOUT") return "wait";
  if (error?.code === "BROWSER_POSTCONDITION_TIMEOUT") return "postcondition";
  if (error?.code === "WORKFLOW_CANCELLED") return "cancellation";
  if (/timed out|timeout/i.test(String(error?.message ?? ""))) return "timeout";
  if (/navigation|target|page|browser/i.test(String(error?.message ?? ""))) return "browser_runtime";
  return "action";
}

async function captureWorkflowPage(context) {
  let runtime;
  try {
    runtime = context.manager.get(context.session);
  } catch {
    return undefined;
  }
  if (!runtime) return undefined;
  const page = {
    targetId: runtime.target?.id,
    url: safePageUrl(runtime.target?.url),
    title: String(runtime.target?.title ?? "").slice(0, 200),
    frame: runtime.activeFrameLocator ?? "main"
  };
  if (runtime.connection && !runtime.connection.isCrashed?.()) {
    try {
      const current = await evaluate(runtime.connection, `({ url: location.href, title: document.title,
        feedback: Array.from(document.querySelectorAll('[role="alert"],[role="status"],[aria-live="assertive"]'))
          .filter(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden')
          .slice(0,3).map(node => String(node.innerText || '').replace(/\\s+/g,' ').trim().slice(0,160)).filter(Boolean) })`, { timeoutMs: 500 });
      if (current?.url) page.url = safePageUrl(current.url);
      if (current?.title !== undefined) page.title = String(current.title).slice(0, 200);
      if (current?.feedback?.length) page.feedback = current.feedback;
    } catch {
      // The browser may have disconnected while the failure was being persisted.
    }
  }
  return Object.fromEntries(Object.entries(page).filter(([, value]) => value));
}

function safePageUrl(value) {
  if (!value) return undefined;
  try {
    const url = new URL(String(value));
    return `${url.origin}${url.pathname}`.slice(0, 1000);
  } catch {
    return String(value).replace(/[\r\n]+/g, " ").slice(0, 1000);
  }
}

function redactSensitiveOutputs(outputs, context) {
  const sensitiveValues = new Set(Object.entries(context.workflow.parameters ?? {}).filter(([, definition]) => definition.sensitive).map(([name]) => context.parameters[name]));
  return Object.fromEntries(Object.entries(outputs ?? {}).map(([key, value]) => [key, sensitiveValues.has(value) ? "[REDACTED]" : value]));
}

function safeError(error) {
  const diagnostics = Array.isArray(error?.locatorDiagnostics)
    ? error.locatorDiagnostics.slice(0, 12).map((item) => ({
      selector: String(item.selector ?? "").slice(0, 180),
      count: Number(item.count) || 0,
      visibleCount: Number(item.visibleCount) || 0,
      ...(item.hiddenCount !== undefined ? { hiddenCount: Number(item.hiddenCount) || 0 } : {}),
      ...(Array.isArray(item.matches) ? { matches: item.matches.slice(0, 5).map(sanitizeElementSummary) } : {}),
      ...(item.anchorDiagnostics ? { anchorDiagnostics: sanitizeAnchorDiagnostics(item.anchorDiagnostics) } : {})
    }))
    : undefined;
  const actionabilityDiagnostics = sanitizeActionabilityDiagnostics(error?.diagnostics);
  const postconditionDiagnostics = sanitizePostconditionDiagnostics(error?.postconditionDiagnostics);
  const waitDiagnostics = sanitizeWaitDiagnostics(error?.waitDiagnostics);
  const workflowStep = sanitizeWorkflowStep(error?.workflowStep);
  const page = sanitizeWorkflowPage(error?.workflowPage);
  return {
    code: String(error?.code ?? "WORKFLOW_STEP_FAILED").slice(0, 80),
    ...(typeof error?.cdpPath === "string" && /^\/json\/(?:list|version)$/.test(error.cdpPath) ? { cdpPath: error.cdpPath } : {}),
    ...(typeof error?.networkCode === "string" && /^[A-Z0-9_]{1,80}$/i.test(error.networkCode) ? { networkCode: error.networkCode.toUpperCase() } : {}),
    ...(Number.isInteger(error?.httpStatus) && error.httpStatus >= 100 && error.httpStatus <= 599 ? { httpStatus: error.httpStatus } : {}),
    ...(error?.operationMayHaveCompleted === true ? { operationMayHaveCompleted: true } : {}),
    ...(error?.cancellationSource ? { cancellationSource: error.cancellationSource } : {}),
    message: sanitizeWorkflowErrorMessage(error?.message ?? error),
    ...(workflowStep ? { workflowStep } : {}),
    ...(page ? { page } : {}),
    ...(diagnostics ? { locatorDiagnostics: diagnostics } : {}),
    ...(actionabilityDiagnostics ? { actionabilityDiagnostics } : {}),
    ...(postconditionDiagnostics ? { postconditionDiagnostics } : {}),
    ...(waitDiagnostics ? { waitDiagnostics } : {})
  };
}

function sanitizeWorkflowStep(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return {
    id: String(value.id ?? "").slice(0, 120),
    path: String(value.path ?? "").slice(0, 300),
    type: String(value.type ?? "").slice(0, 80),
    phase: String(value.phase ?? "").slice(0, 80),
    attempt: Math.max(0, Math.round(Number(value.attempt) || 0)),
    ...(value.targetRef ? { targetRef: String(value.targetRef).slice(0, 120) } : {})
  };
}

function sanitizeWorkflowPage(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return {
    ...(value.targetId ? { targetId: String(value.targetId).slice(0, 180) } : {}),
    ...(value.url ? { url: String(value.url).slice(0, 1000) } : {}),
    ...(value.title ? { title: String(value.title).replace(/[\r\n]+/g, " ").slice(0, 200) } : {}),
    ...(value.frame ? { frame: typeof value.frame === "string" ? value.frame.slice(0, 300) : "selected" } : {}),
    ...(Array.isArray(value.feedback) ? { feedback: value.feedback.slice(0, 3).map(text => String(text).slice(0, 160)) } : {})
  };
}

function sanitizeElementSummary(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return {
    tag: String(value.tag ?? "").slice(0, 50),
    id: String(value.id ?? "").slice(0, 160),
    class: String(value.class ?? "").slice(0, 240),
    ...(value.role ? { role: String(value.role).slice(0, 80) } : {}),
    ...(value.name ? { name: String(value.name).replace(/[\r\n]+/g, " ").slice(0, 160) } : {}),
    ...(value.text ? { text: String(value.text).replace(/[\r\n]+/g, " ").slice(0, 160) } : {})
  };
}

function sanitizeAnchorDiagnostics(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return {
    kind: "anchor",
    mainCandidateCount: Math.max(0, Math.round(Number(value.mainCandidateCount) || 0)),
    mainSamples: Array.isArray(value.mainSamples) ? value.mainSamples.slice(0, 3).map(sanitizeElementSummary) : [],
    anchors: Array.isArray(value.anchors) ? value.anchors.slice(0, 8).map((anchor) => ({
      name: String(anchor?.name ?? "").slice(0, 80),
      beforeCandidateCount: Math.max(0, Math.round(Number(anchor?.beforeCandidateCount) || 0)),
      passedCandidateCount: Math.max(0, Math.round(Number(anchor?.passedCandidateCount) || 0)),
      filteredCandidateCount: Math.max(0, Math.round(Number(anchor?.filteredCandidateCount) || 0)),
      evidenceMatchCount: Math.max(0, Math.round(Number(anchor?.evidenceMatchCount) || 0)),
      multipleEvidenceCandidateCount: Math.max(0, Math.round(Number(anchor?.multipleEvidenceCandidateCount) || 0)),
      passedSamples: Array.isArray(anchor?.passedSamples) ? anchor.passedSamples.slice(0, 3).map(sanitizeElementSummary) : [],
      filteredSamples: Array.isArray(anchor?.filteredSamples) ? anchor.filteredSamples.slice(0, 3).map(sanitizeElementSummary) : []
    })) : [],
    survivingMainCount: Math.max(0, Math.round(Number(value.survivingMainCount) || 0)),
    expectedMatchCount: value.expectedMatchCount === null || value.expectedMatchCount === undefined ? null : Math.max(0, Math.round(Number(value.expectedMatchCount) || 0)),
    finalVisibleCount: value.finalVisibleCount === null || value.finalVisibleCount === undefined ? null : Math.max(0, Math.round(Number(value.finalVisibleCount) || 0)),
    hiddenCandidateCount: value.hiddenCandidateCount === null || value.hiddenCandidateCount === undefined ? null : Math.max(0, Math.round(Number(value.hiddenCandidateCount) || 0)),
    uniqueVisible: Boolean(value.uniqueVisible),
    failureAnchor: value.failureAnchor ? String(value.failureAnchor).slice(0, 80) : null,
    failureAnchorIndex: Number.isInteger(value.failureAnchorIndex) ? value.failureAnchorIndex : null,
    failureReason: value.failureReason ? String(value.failureReason).slice(0, 80) : null,
    selectedTag: value.selectedTag ? String(value.selectedTag).slice(0, 40) : null,
    selectedLabel: value.selectedLabel ? String(value.selectedLabel).replace(/[\r\n]+/g, " ").slice(0, 120) : null
  };
}

function sanitizeActionabilityDiagnostics(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const point = (candidate) => candidate && typeof candidate === "object" && !Array.isArray(candidate)
    && Number.isFinite(Number(candidate.x)) && Number.isFinite(Number(candidate.y))
    ? { x: Number(candidate.x), y: Number(candidate.y) }
    : null;
  const hit = value.elementFromPoint && typeof value.elementFromPoint === "object" && !Array.isArray(value.elementFromPoint)
    ? {
        tag: String(value.elementFromPoint.tag ?? "").slice(0, 50),
        id: String(value.elementFromPoint.id ?? "").slice(0, 180),
        class: String(value.elementFromPoint.class ?? "").slice(0, 300)
      }
    : null;
  return {
    selector: sanitizeRuntimeSelector(value.selector),
    targetCenter: point(value.targetCenter),
    hitPoint: point(value.hitPoint),
    elementFromPoint: hit,
    domReplaced: Boolean(value.domReplaced)
  };
}

function sanitizePostconditionDiagnostics(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return {
    action: String(value.action ?? "").slice(0, 80),
    condition: String(value.condition ?? "").slice(0, 80),
    selector: sanitizeRuntimeSelector(value.selector),
    locator: sanitizeDiagnosticLocator(value.locator),
    expected: sanitizePostconditionState(value.expected),
    before: sanitizePostconditionState(value.before),
    last: sanitizePostconditionState(value.last),
    waitedMs: Math.max(0, Math.round(Number(value.waitedMs) || 0)),
    samples: Math.max(0, Math.round(Number(value.samples) || 0)),
    missingSamples: Math.max(0, Math.round(Number(value.missingSamples) || 0)),
    stableMs: Math.max(0, Math.round(Number(value.stableMs) || 0))
  };
}

function sanitizePostconditionState(value, depth = 0) {
  if (value === null || value === undefined || typeof value === "boolean" || typeof value === "number") return value ?? null;
  if (typeof value === "string") return value.slice(0, 300);
  if (depth >= 3) return "[TRUNCATED]";
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitizePostconditionState(item, depth + 1));
  if (typeof value !== "object") return String(value).slice(0, 300);
  return Object.fromEntries(Object.entries(value).slice(0, 20).map(([key, item]) => [String(key).slice(0, 80), sanitizePostconditionState(item, depth + 1)]));
}

function sanitizeWaitDiagnostics(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return {
    stepId: String(value.stepId ?? "").slice(0, 80),
    type: String(value.type ?? "").slice(0, 80),
    property: value.property === null || value.property === undefined ? null : String(value.property).slice(0, 80),
    waitedMs: Math.max(0, Math.round(Number(value.waitedMs) || 0)),
    samples: Math.max(0, Math.round(Number(value.samples) || 0)),
    lastMatched: Boolean(value.lastMatched)
  };
}

function sanitizeDiagnosticLocator(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  try {
    const serialized = JSON.stringify(value, (_key, item) => typeof item === "string" && item.startsWith("targethandle:") ? "targethandle:<redacted>" : item);
    if (serialized.length <= 2000) return JSON.parse(serialized);
    return { truncated: true, preview: serialized.slice(0, 1800) };
  } catch {
    return null;
  }
}

function sanitizeRuntimeSelector(value) {
  const selector = String(value ?? "");
  return selector.startsWith("targethandle:") ? "targethandle:<redacted>" : selector.slice(0, 500);
}

function sanitizeWorkflowErrorMessage(value) {
  return String(value ?? "workflow failed")
    .replace(/; diagnostics=\{.*\}$/s, "")
    .replace(/targethandle:[a-zA-Z0-9_-]+:\d+/g, "targethandle:<redacted>")
    .replace(/[\r\n]+/g, " ")
    .slice(0, 500);
}

function sanitizeChallenge(challenge) {
  return challenge ? { detected: true, strength: challenge.strength, url: sanitizeDiagnosticUrl(challenge.url), title: challenge.title, selectors: (challenge.selectors ?? []).slice(0, 10), selectorEvidence: (challenge.selectorEvidence ?? []).slice(0, 10), phrases: (challenge.phrases ?? []).slice(0, 10), urlMatched: Boolean(challenge.urlMatched) } : { detected: true };
}

function sanitizeDiagnosticUrl(value) {
  try {
    const url = new URL(String(value));
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, Number(value) || min));
}
