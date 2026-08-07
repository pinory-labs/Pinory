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
import { resolveNodeExpression } from "./page-state.mjs";
import { prepareLocator } from "./anchor-formula.mjs";
import { waitForPostcondition } from "./postconditions.mjs";
import { getWorkflowRun, listWorkflowRuns, pruneWorkflowRuns, saveWorkflowRun } from "./storage.mjs";
import { sleep } from "./timing.mjs";
import { workflowHash } from "./workflow-schema.mjs";
import { redactSensitiveError } from "./secret-broker-client.mjs";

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
    confirmSensitive,
    resolveSecret,
    deadline: Date.now() + clamp(totalTimeoutMs, 1000, 3600000),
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
    liveRun.challenge = undefined;
    liveRun.resumeCount = Number(liveRun.resumeCount ?? 0) + 1;
    liveRun.lastResumedAt = new Date().toISOString();
  }
  persistRun(liveRun, context);
  const runtime = manager.get(session);
  const previousRecording = runtime.recording;
  runtime.recording = null;
  try {
    await executeSteps(context, workflow.steps, liveRun, "steps");
    liveRun.outputs = resolveOutputs(workflow.outputs, context);
    liveRun.status = "completed";
    liveRun.endedAt = new Date().toISOString();
    persistRun(liveRun, context);
    return liveRun;
  } catch (error) {
    if (error?.code === "BROWSER_CHALLENGE") {
      liveRun.status = "waiting_for_user";
      liveRun.challenge = sanitizeChallenge(error.challenge);
    } else if (error?.code === "WORKFLOW_CANCELLED") {
      liveRun.status = "cancelled";
    } else {
      liveRun.status = "failed";
    }
    liveRun.error = safeError(error);
    liveRun.endedAt = new Date().toISOString();
    persistRun(liveRun, context);
    if (liveRun.status === "waiting_for_user") return liveRun;
    error.runId = liveRun.runId;
    throw error;
  } finally {
    runtime.recording = previousRecording;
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
      if (!Array.isArray(source)) throw new Error(`${step.id} foreach source is not an array`);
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
    await executeLeafWithPolicy(context, step, run, stepPath, inheritedItems);
  }
}

async function executeLeafWithPolicy(context, step, run, path, items) {
  const attempts = clamp(step.maxAttempts ?? 1, 1, 10);
  const timeoutMs = clamp(step.timeoutMs ?? defaultTimeout(step.type, step.sensitive), 100, 300000);
  const started = Date.now();
  const record = {
    id: step.id,
    path,
    type: step.type,
    status: "running",
    startedAt: new Date(started).toISOString(),
    endedAt: null,
    durationMs: null,
    attempts: []
  };
  run.steps.push(record);
  persistRun(run, context);
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const attemptStarted = Date.now();
    try {
      const result = await withTimeout(executeLeaf(context, step, items), timeoutMs, `${step.id} timed out after ${timeoutMs}ms`);
      record.attempts.push({ attempt, status: "completed", durationMs: Date.now() - attemptStarted });
      record.status = "completed";
      record.endedAt = new Date().toISOString();
      record.durationMs = Date.now() - started;
      record.summary = summarizeResult(step, result);
      run.completedSteps += 1;
      persistRun(run, context);
      return result;
    } catch (error) {
      lastError = error;
      const challenge = error?.code === "BROWSER_CHALLENGE";
      record.attempts.push({ attempt, status: challenge ? "waiting_for_user" : "failed", durationMs: Date.now() - attemptStarted, error: safeError(error) });
      if (challenge) {
        record.status = "waiting_for_user";
        record.endedAt = new Date().toISOString();
        record.durationMs = Date.now() - started;
      }
      persistRun(run, context);
      if (challenge) throw error;
      if (attempt < attempts) await sleep(clamp(step.retryDelayMs ?? 250, 0, 60000));
    }
  }
  record.status = step.onError === "continue" ? "continued" : "failed";
  record.endedAt = new Date().toISOString();
  record.durationMs = Date.now() - started;
  record.error = safeError(lastError);
  persistRun(run, context);
  if (step.onError === "continue") return null;
  throw lastError;
}

async function executeLeaf(context, step, items) {
  const { manager, session } = context;
  if (step.frame !== undefined) await manager.switchFrameLocator(session, step.frame);
  if (step.type === "open") return await manager.open(session, String(resolveValue(step.url, context, items)), Boolean(step.newTab));
  if (step.type === "click") {
    const selector = await resolveUniqueSelector(manager, session, resolveStepLocator(context, step, items));
    return await clickSelector(manager, session, selector, Boolean(step.sensitive), context.confirmSensitive);
  }
  if (step.type === "type") {
    const selector = await resolveUniqueSelector(manager, session, resolveStepLocator(context, step, items));
    let value = resolveValue(step.value, context, items);
    let lease;
    if (step.sensitive && isSecretBinding(value)) {
      if (!context.resolveSecret) throw new Error("Secret Broker is unavailable for this workflow runtime");
      lease = await context.resolveSecret(value.secretRef, "browser_type", { field: value.field });
      value = lease.value;
    }
    try {
      return await typeSelector(manager, session, selector, String(value), {
        sensitive: Boolean(step.sensitive),
        confirm: context.confirmSensitive,
        clear: step.clear !== false,
        typingStyle: step.typingStyle ?? "natural"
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
    return await action(manager, session, selector, Boolean(step.sensitive), context.confirmSensitive);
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
    const sourceSelector = await resolveUniqueSelector(manager, session, prepareLocator(resolveStructuredValue(step.sourceLocator ?? step.sourceSelector, context, items)));
    const targetSelector = await resolveUniqueSelector(manager, session, prepareLocator(resolveStructuredValue(step.targetLocator ?? step.targetSelector, context, items)));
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
  if (step.type.startsWith("waitFor")) return await waitForWorkflowState(manager, session, step, expected, locator);
  if (step.type.startsWith("assert")) return await assertWorkflowState(manager, session, step, expected, locator);
  if (step.type.startsWith("extract")) {
    const value = await extractWorkflowValue(manager, session, step, locator);
    context.variables[step.saveAs] = value;
    if (step.sensitive) context.sensitiveVariables.add(step.saveAs);
    return { saveAs: step.saveAs, value: step.sensitive ? "[REDACTED]" : value };
  }
  throw new Error(`unsupported workflow step: ${step.type}`);
}

async function waitForWorkflowState(manager, session, step, expected, locator) {
  const timeout = clamp(step.waitTimeoutMs ?? step.timeoutMs ?? 10000, 100, 300000);
  const verification = await waitForPostcondition(async () => {
    const runtime = await manager.ensureInteraction(session);
    await assertNoChallenge(runtime.connection);
    if (step.type === "waitForSelector" || step.type === "waitForHidden") {
      const inspected = await inspectLocator(runtime.connection, locator);
      return { matched: step.type === "waitForSelector" ? inspected.visibleCount > 0 : inspected.visibleCount === 0, result: inspected };
    }
    if (step.type === "waitForText") {
      const snapshot = await pageSnapshot(runtime.connection);
      return { matched: compareText(snapshot.text, expected, step.match), result: { matched: true } };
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
  }, (sample) => sample.matched, {
    timeoutMs: timeout,
    pollMs: 100,
    stableMs: step.stableMs ?? 150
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
  if (step.type === "assertExists" && inspected.count < 1) throw new Error(`${step.id} expected an element to exist`);
  if (step.type === "assertCount" && inspected.count !== Number(expected)) throw new Error(`${step.id} expected ${expected} elements but found ${inspected.count}`);
  if (step.type === "assertText" && !compareText(inspected.text, expected, step.match)) throw new Error(`${step.id} text assertion failed`);
  if (step.type === "assertValue" && !compareText(inspected.value, expected, step.match)) throw new Error(`${step.id} value assertion failed (actual type ${typeof inspected.value}, length ${String(inspected.value ?? "").length}; expected type ${typeof expected}, length ${String(expected ?? "").length})`);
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
  if (inspected.count < 1) throw new Error(`${step.id} could not find an element to extract`);
  if (step.type === "extractText") return inspected.text;
  if (step.type === "extractValue") return inspected.value;
  if (step.type === "extractAttribute") return inspected.attribute;
  throw new Error(`unsupported extraction step: ${step.type}`);
}

function resolveStepLocator(context, step, items, required = true) {
  const raw = step.targetRef ? context.workflow.targets?.[step.targetRef] : (step.locator ?? step.selector);
  if ((raw === undefined || raw === null) && required) throw new Error(`${step.id} has no target locator`);
  return raw === undefined || raw === null ? null : prepareLocator(resolveStructuredValue(raw, context, items));
}

function resolveStructuredValue(value, context, items) {
  if (Array.isArray(value)) return value.map((item) => resolveStructuredValue(item, context, items));
  if (!value || typeof value !== "object") return value;
  if (Object.keys(value).length === 1 && (Object.hasOwn(value, "$param") || Object.hasOwn(value, "$var") || Object.hasOwn(value, "$item"))) return resolveValue(value, context, items);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveStructuredValue(item, context, items)]));
}

async function resolveUniqueSelector(manager, session, locator) {
  const runtime = await manager.ensureInteraction(session);
  const diagnostics = [];
  for (const selector of locatorSelectors(locator)) {
    const inspected = await inspectSelector(runtime.connection, selector);
    diagnostics.push({ selector: selector.slice(0, 180), count: inspected.count, visibleCount: inspected.visibleCount });
    if (inspected.count === 1 && inspected.visibleCount === 1) return selector;
  }
  const error = new Error("workflow locator did not resolve to exactly one visible element");
  error.locatorDiagnostics = diagnostics.slice(0, 12);
  throw error;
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

async function inspectSelector(connection, selector, attribute) {
  const encodedSelector = JSON.stringify(selector);
  const encodedAttribute = JSON.stringify(attribute ?? null);
  const expression = `(() => {
    const selector = ${encodedSelector};
    const attribute = ${encodedAttribute};
    const visible = (element) => {
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      for (let node = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || 1) <= 0.01 || node.getAttribute('aria-hidden') === 'true') return false;
      }
      return rect.width > 0 && rect.height > 0;
    };
    if (selector.startsWith('shadowpath:') || selector.startsWith('locatorpath:')) {
      const element = ${resolveNodeExpression(selector)};
      const subject = element?.tagName === 'LABEL' ? (element.control || element.querySelector('input,select,textarea,[role="checkbox"],[role="radio"],[role="option"]')) : element;
      const nativeChecked = typeof subject?.checked === 'boolean' ? subject.checked : null;
      const nativeSelected = typeof subject?.selected === 'boolean' ? subject.selected : null;
      return { count: element ? 1 : 0, visibleCount: visible(element) ? 1 : 0, text: String(element?.innerText || element?.textContent || '').replace(/\\s+/g,' ').trim(), value: subject?.value ?? '', attribute: subject && attribute ? subject.getAttribute(attribute) : null, checked: nativeChecked === null ? subject?.getAttribute('aria-checked') === 'true' : nativeChecked, selected: nativeSelected === null ? subject?.getAttribute('aria-selected') === 'true' : nativeSelected, expanded: subject?.getAttribute('aria-expanded') === null ? null : subject?.getAttribute('aria-expanded') === 'true', disabled: Boolean(subject?.disabled || subject?.getAttribute('aria-disabled') === 'true') };
    }
    let elements = [];
    try { elements = [...document.querySelectorAll(selector)]; } catch { return { count: 0, visibleCount: 0, text: '', value: '', attribute: null, checked: null, selected: null, expanded: null, disabled: null }; }
    const visibleElements = elements.filter(visible);
    const element = visibleElements[0] ?? elements[0] ?? null;
    const subject = element?.tagName === 'LABEL' ? (element.control || element.querySelector('input,select,textarea,[role="checkbox"],[role="radio"],[role="option"]')) : element;
    const nativeChecked = typeof subject?.checked === 'boolean' ? subject.checked : null;
    const nativeSelected = typeof subject?.selected === 'boolean' ? subject.selected : null;
    return { count: elements.length, visibleCount: visibleElements.length, text: String(element?.innerText || element?.textContent || '').replace(/\\s+/g,' ').trim(), value: subject?.value ?? '', attribute: subject && attribute ? subject.getAttribute(attribute) : null, checked: nativeChecked === null ? subject?.getAttribute('aria-checked') === 'true' : nativeChecked, selected: nativeSelected === null ? subject?.getAttribute('aria-selected') === 'true' : nativeSelected, expanded: subject?.getAttribute('aria-expanded') === null ? null : subject?.getAttribute('aria-expanded') === 'true', disabled: subject ? Boolean(subject.disabled || subject.getAttribute('aria-disabled') === 'true') : null };
  })()`;
  return await evaluate(connection, expression);
}

function emptyInspectedState() {
  return { count: 0, visibleCount: 0, text: "", value: "", attribute: null, checked: null, selected: null, expanded: null, disabled: null };
}

async function pageSnapshot(connection) {
  return await evaluate(connection, "({url:location.href,title:document.title,text:String(document.body?.innerText||'').replace(/\\s+/g,' ').trim().slice(0,50000)})");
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
    if (!binding) throw new Error(`sensitive workflow parameter ${name} has an invalid SecretRef binding`);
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

function normalizeSecretRef(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.source !== "provider") return null;
  const provider = String(value.provider ?? "").trim().toLowerCase();
  const id = String(value.id ?? "").trim();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(provider) || !id || id.length > 2048) return null;
  return { source: "provider", provider, id };
}

function isSecretBinding(value) {
  return normalizeSecretBinding(value) !== null;
}

function normalizeSecretBinding(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (keys.some((key) => !["secretRef", "field"].includes(key))) return null;
  const secretRef = normalizeSecretRef(value.secretRef);
  if (!secretRef) return null;
  const field = value.field === undefined ? "secret" : String(value.field).trim();
  if (!["secret", "username"].includes(field)) return null;
  return { secretRef, ...(field === "secret" ? {} : { field }) };
}

function resolveValue(value, context, items = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  if (Object.hasOwn(value, "$param")) return resolvePath(context.parameters, value.$param);
  if (Object.hasOwn(value, "$var")) return resolvePath(context.variables, value.$var);
  if (Object.hasOwn(value, "$item")) return resolvePath(items, value.$item);
  return value;
}

function resolvePath(root, path) {
  const parts = String(path ?? "").split(".");
  let value = root;
  for (const part of parts) {
    if (!part || value === null || value === undefined) return undefined;
    if ((typeof value !== "object" && typeof value !== "function") || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value;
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
  return steps.reduce((count, step) => count + (step.type === "if" ? countSteps(step.then) + countSteps(step.else ?? []) : step.type === "foreach" ? countSteps(step.steps) : 1), 0);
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
  if (Date.now() > context.deadline) throw new Error("workflow total timeout exceeded");
  if (context.transitions > context.maxTransitions) throw new Error("workflow transition limit exceeded");
}

function defaultTimeout(type, sensitive = false) {
  if (type === "type" && sensitive) return 120000;
  if (type.startsWith("waitFor")) return 15000;
  if (["open", "scrollIntoView", "dragDrop", "downloadWait", "popupWait"].includes(type)) return 30000;
  return 10000;
}

function withTimeout(promise, timeoutMs, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeoutMs); })
  ]).finally(() => clearTimeout(timer));
}

function summarizeResult(step, result) {
  if (step.type.startsWith("extract")) return { saveAs: step.saveAs, value: step.sensitive ? "[REDACTED]" : result?.value };
  return { ok: true };
}

function persistRun(run, context) {
  const copy = structuredClone(run);
  copy.outputs = redactSensitiveOutputs(copy.outputs, context);
  saveWorkflowRun(copy);
}

function redactSensitiveOutputs(outputs, context) {
  const sensitiveValues = new Set(Object.entries(context.workflow.parameters ?? {}).filter(([, definition]) => definition.sensitive).map(([name]) => context.parameters[name]));
  return Object.fromEntries(Object.entries(outputs ?? {}).map(([key, value]) => [key, sensitiveValues.has(value) ? "[REDACTED]" : value]));
}

function safeError(error) {
  const diagnostics = Array.isArray(error?.locatorDiagnostics)
    ? error.locatorDiagnostics.slice(0, 12).map((item) => ({ selector: String(item.selector ?? "").slice(0, 180), count: Number(item.count) || 0, visibleCount: Number(item.visibleCount) || 0 }))
    : undefined;
  const actionabilityDiagnostics = sanitizeActionabilityDiagnostics(error?.diagnostics);
  const postconditionDiagnostics = sanitizePostconditionDiagnostics(error?.postconditionDiagnostics);
  const waitDiagnostics = sanitizeWaitDiagnostics(error?.waitDiagnostics);
  return {
    code: String(error?.code ?? "WORKFLOW_STEP_FAILED").slice(0, 80),
    message: String(error?.message ?? error).replace(/[\r\n]+/g, " ").slice(0, 500),
    ...(diagnostics ? { locatorDiagnostics: diagnostics } : {}),
    ...(actionabilityDiagnostics ? { actionabilityDiagnostics } : {}),
    ...(postconditionDiagnostics ? { postconditionDiagnostics } : {}),
    ...(waitDiagnostics ? { waitDiagnostics } : {})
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
    selector: String(value.selector ?? "").slice(0, 500),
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
    selector: String(value.selector ?? "").slice(0, 500),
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
    const serialized = JSON.stringify(value);
    if (serialized.length <= 2000) return JSON.parse(serialized);
    return { truncated: true, preview: serialized.slice(0, 1800) };
  } catch {
    return null;
  }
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
