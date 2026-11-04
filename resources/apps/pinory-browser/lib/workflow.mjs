import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { paths } from "./paths.mjs";
import { deleteWorkflow, getWorkflow, isInside, listWorkflows, saveWorkflow, slugify } from "./storage.mjs";
import { executeWorkflow, workflowRunList, workflowRunResult } from "./workflow-runner.mjs";
import {
  WORKFLOW_HASH_ALGORITHM,
  WORKFLOW_HASH_DESCRIPTION,
  assertValidWorkflow,
  validateAndHashWorkflow,
  validateWorkflow,
  workflowHash
} from "./workflow-schema.mjs";

export function startRecording(manager, { session, name, description = "" }) {
  const runtime = manager.get(session);
  if (runtime.recording) throw new Error("a workflow recording is already active");
  runtime.recording = {
    name,
    description,
    actions: [],
    createdAt: new Date().toISOString()
  };
  return { recording: true, name };
}

export function stopRecording(manager, { session, save = true }) {
  const runtime = manager.get(session);
  if (!runtime.recording) throw new Error("no workflow recording is active");
  const recording = runtime.recording;
  runtime.recording = null;
  const parameters = {};
  const usedParameterNames = new Set();
  const steps = recording.actions.map((action, index) => promoteAction(action, index, parameters, usedParameterNames));
  const workflow = assertValidWorkflow({
    version: 1,
    name: recording.name,
    description: recording.description,
    createdAt: recording.createdAt,
    parameters,
    steps,
    outputs: {}
  });
  return save ? saveWorkflow(workflow) : workflow;
}

export function workflowList() {
  return listWorkflows();
}

export function workflowGet({ name }) {
  const workflow = getWorkflow(name);
  if (!workflow) throw new Error(`unknown workflow: ${name}`);
  return assertValidWorkflow(workflow);
}

export function workflowValidate({ workflow, name }) {
  const candidate = workflow ?? (name ? getWorkflow(name) : null);
  if (!candidate) throw new Error(name ? `unknown workflow: ${name}` : "workflow is required");
  return validateWorkflow(candidate);
}

export function workflowSave({ workflow, overwrite = false }) {
  const validated = assertValidWorkflow(workflow);
  if (getWorkflow(validated.name) && !overwrite) throw new Error(`workflow already exists: ${validated.name}`);
  return saveWorkflow(validated);
}

export function workflowDelete({ name }) {
  return { name, deleted: deleteWorkflow(name) };
}

export function workflowDryRun({ workflow, name }) {
  const candidate = workflow ?? (name ? getWorkflow(name) : null);
  if (!candidate) throw new Error(name ? `unknown workflow: ${name}` : "workflow is required");
  const validation = validateWorkflow(candidate);
  if (!validation.valid) return { ...validation, executable: false };
  const steps = flattenWorkflowSteps(validation.workflow.steps);
  const sensitiveSteps = steps.filter((step) => step.sensitive || ["upload", "dialog"].includes(step.type)).map((step) => step.id);
  const sideEffectSteps = steps.filter((step) => ["click", "doubleClick", "rightClick", "pressKey", "selectOption", "check", "uncheck", "dragDrop", "upload", "dialog"].includes(step.type)).map((step) => step.id);
  return {
    valid: true,
    executable: true,
    workflow: validation.workflow.name,
    workflowHash: validation.hash,
    totalSteps: steps.length,
    requiredParameters: Object.entries(validation.workflow.parameters ?? {}).filter(([, definition]) => definition.required !== false && !Object.hasOwn(definition, "default")).map(([parameter]) => parameter),
    sensitiveParameters: Object.entries(validation.workflow.parameters ?? {}).filter(([, definition]) => definition.sensitive).map(([parameter]) => parameter),
    sensitiveSteps,
    sideEffectSteps,
    outputs: Object.keys(validation.workflow.outputs ?? {}),
    warnings: validation.warnings
  };
}

export function workflowTrace(manager, { session, clear = false }) {
  return manager.trace(session, clear);
}

export function promoteTrace(manager, { session, name, description = "", overwrite = false }) {
  if (getWorkflow(name) && !overwrite) throw new Error(`workflow already exists: ${name}`);
  const trace = manager.trace(session, false).actions;
  if (!trace.length) throw new Error("session has no successful browser actions to promote");
  const parameters = {};
  const usedParameterNames = new Set();
  const steps = compactTrace(trace).map((action, index) => promoteAction(action, index, parameters, usedParameterNames));
  const workflow = assertValidWorkflow({
    version: 1,
    name,
    description,
    createdAt: new Date().toISOString(),
    generatedFrom: { type: "session-trace", actionCount: trace.length },
    parameters,
    steps,
    outputs: {}
  });
  const saved = saveWorkflow(workflow);
  return { ...saved, validation: validateWorkflow(saved) };
}

export function workflowReplaySummary(run) {
  const spooled = Boolean(run.source?.parameterSetId);
  const outputSummary = Object.fromEntries(Object.entries(run.outputs ?? {}).map(([key, value]) => [key, Array.isArray(value) ? { type: "array", count: value.length } : { type: typeof value }]));
  return {
    runId: run.runId,
    workflow: run.workflow,
    workflowVersion: run.workflowVersion,
    workflowHash: run.workflowHash,
    status: run.status,
    completedSteps: run.completedSteps,
    totalSteps: run.totalSteps,
    ...(run.failedStep ? { failedStep: run.failedStep } : {}),
    ...(spooled ? { outputRef: run.runId, outputSummary } : { outputs: run.outputs ?? {} }),
    challenge: run.challenge,
    error: run.error,
    source: run.source
  };
}

export async function replayWorkflow(manager, { session, name, skill, skillScope, workflowFile, workflowHash: expectedHash, parameters = {}, parameterSetId, confirmSensitive = false, allowPlaintextSensitive = false, totalTimeoutMs, signal, resolveSecret } = {}, authorizedSource) {
  const effectiveSkillScope = skill ? normalizeSkillScope(skillScope) : undefined;
  const workflow = loadWorkflowSource({ name, skill, skillScope: effectiveSkillScope, workflowFile, expectedHash }, authorizedSource);
  const parameterSet = parameterSetId ? loadWorkflowParameterSet(parameterSetId, workflow) : null;
  if (parameterSet && Object.keys(parameters ?? {}).length) throw new Error("workflow replay must not combine parameters with parameterSetId");
  const runtimeParameters = parameterSet?.parameters ?? parameters;
  const source = skill ? { skill, skillScope: effectiveSkillScope, workflowFile: workflowFile ?? "references/workflow.json", workflowHash: expectedHash, ...(parameterSetId ? { parameterSetId } : {}) } : { name, ...(parameterSetId ? { parameterSetId } : {}) };
  let run;
  let terminalRunCreated = false;
  try {
    run = await executeWorkflow(manager, workflow, { session, parameters: runtimeParameters, confirmSensitive, allowPlaintextSensitive, totalTimeoutMs, source, signal, resolveSecret });
    terminalRunCreated = run.status !== "waiting_for_user";
    return run;
  } catch (error) {
    // A recorded preflight failure has a runId but has not consumed any input.
    terminalRunCreated = Boolean(error?.runId && workflowRunResult(error.runId).steps.length);
    throw error;
  } finally {
    if (parameterSet && terminalRunCreated) removeWorkflowParameterSet(parameterSet.path);
  }
}

export async function resumeWorkflow(manager, { runId, session, action, parameters = {}, parameterSetId, confirmSensitive = false, allowPlaintextSensitive = false, totalTimeoutMs, signal, resolveSecret } = {}, authorizedSource) {
  const run = workflowRunResult(runId);
  if (!run) throw new Error(`unknown workflow run: ${runId}`);
  if (run.status !== "waiting_for_user") throw new Error("only a workflow waiting_for_user can be resumed");
  if (action === "retry" && run.error?.operationMayHaveCompleted) throw new Error("接管发生在操作返回途中，保存可能已经完成；核实页面后使用 action=continue，不能重复保存");
  if (!["retry", "continue"].includes(action)) throw new Error("workflow resume action must be retry or continue");
  if (!run.source) throw new Error("workflow run does not contain a resumable source");
  const workflow = loadWorkflowSource({
    name: run.source.name,
    skill: run.source.skill,
    skillScope: run.source.skillScope,
    workflowFile: run.source.workflowFile,
    expectedHash: run.source.workflowHash
  }, authorizedSource);
  if (workflowHash(workflow) !== run.workflowHash) throw new Error("workflow changed after the run paused; refusing to resume");
  const effectiveParameterSetId = parameterSetId ?? run.source.parameterSetId;
  const parameterSet = effectiveParameterSetId ? loadWorkflowParameterSet(effectiveParameterSetId, workflow) : null;
  if (parameterSet && Object.keys(parameters ?? {}).length) throw new Error("workflow resume must not combine parameters with parameterSetId");
  let resumed;
  const previousStepCount = run.steps.length;
  let terminalRunCreated = false;
  try {
    resumed = await executeWorkflow(manager, workflow, {
    session: session ?? run.session,
    parameters: parameterSet?.parameters ?? parameters,
    confirmSensitive,
    allowPlaintextSensitive,
    totalTimeoutMs,
    source: run.source,
    resumeRun: run,
    resumeAction: action,
    signal,
    resolveSecret
    });
    terminalRunCreated = resumed.status !== "waiting_for_user";
    return resumed;
  } catch (error) {
    terminalRunCreated = Boolean(error?.runId && workflowRunResult(error.runId).steps.length > previousStepCount);
    throw error;
  } finally {
    if (parameterSet && terminalRunCreated) removeWorkflowParameterSet(parameterSet.path);
  }
}

function loadWorkflowParameterSet(id, workflow) {
  const parameterSetId = String(id ?? "").trim().toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(parameterSetId)) throw new Error("parameterSetId must be 32 lowercase hexadecimal characters");
  mkdirSync(paths.workflowInputsDir, { recursive: true });
  const path = join(paths.workflowInputsDir, `${parameterSetId}.json`);
  if (!existsSync(path)) throw new Error("workflow parameter set is missing or already consumed");
  const bytes = readFileSync(path);
  if (bytes.length < 2 || bytes.length > 1024 * 1024) {
    removeWorkflowParameterSet(path);
    throw new Error("workflow parameter set must contain 2 bytes to 1 MiB");
  }
  let parsed;
  try { parsed = JSON.parse(bytes.toString("utf8")); } catch {
    removeWorkflowParameterSet(path);
    throw new Error("workflow parameter set is not valid JSON");
  }
  if (parsed?.version !== 1 || parsed.workflow !== workflow.name || !parsed.parameters || typeof parsed.parameters !== "object" || Array.isArray(parsed.parameters)) {
    removeWorkflowParameterSet(path);
    throw new Error("workflow parameter set does not match the requested workflow");
  }
  const expiresAt = Date.parse(String(parsed.expiresAt ?? ""));
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + 24 * 60 * 60 * 1000) {
    removeWorkflowParameterSet(path);
    throw new Error("workflow parameter set is expired or has an invalid lifetime");
  }
  return { path, parameters: parsed.parameters };
}

function removeWorkflowParameterSet(path) {
  try { rmSync(path, { force: true }); } catch {}
}

export function workflowRuns() {
  return workflowRunList();
}

export function workflowRun(runId) {
  return workflowRunResult(runId);
}

export function importWorkflowSkill({ skill, workflowHash: expectedHash, overwrite = false }) {
  const workflow = loadSkillWorkflow(skill, expectedHash);
  if (getWorkflow(workflow.name) && !overwrite) throw new Error(`workflow already exists: ${workflow.name}`);
  return saveWorkflow(workflow);
}

export function inspectWorkflowSkill({ skill, skillScope, workflowFile } = {}, authorizedSource) {
  const source = authorizedSource
    ? validateAuthorizedWorkflowSource({ skill, skillScope, workflowFile }, authorizedSource)
    : resolveWorkflowSkillSource({ skill, skillScope, workflowFile });
  const validation = validateAndHashWorkflow(source.raw);
  return {
    skill: source.skill,
    skillScope: source.skillScope,
    ...(source.resolvedPath ? { resolvedPath: source.resolvedPath } : {}),
    workflowFile: source.workflowFile,
    valid: validation.valid,
    validationErrors: validation.errors,
    validationWarnings: validation.warnings,
    workflowHash: validation.workflowHash,
    hashAlgorithm: WORKFLOW_HASH_ALGORITHM,
    hashDescription: WORKFLOW_HASH_DESCRIPTION
  };
}

export function resolveWorkflowSkillSource({ skill, skillScope, workflowFile } = {}) {
  const source = readSkillWorkflowSource({ skill, skillScope, workflowFile });
  return { ...source, ...validateAndHashWorkflow(source.raw) };
}

export function exportWorkflowSkill({ name, overwrite = false }) {
  const workflow = workflowGet({ name });
  const slug = `browser-workflow-${slugify(workflow.name)}`;
  const skillDir = join(paths.globalSkillsDir, slug);
  const referencesDir = join(skillDir, "references");
  if (existsSync(skillDir) && !overwrite) throw new Error(`Skill already exists: ${slug}`);
  if (existsSync(skillDir)) rmSync(skillDir, { recursive: true, force: true });
  mkdirSync(referencesDir, { recursive: true });
  const parameters = collectParameters(workflow);
  const hash = workflowHash(workflow);
  const skill = `---\nname: ${slug}\ndescription: ${escapeYaml(workflow.description || `Run the recorded browser workflow ${workflow.name}.`)}\n---\n\n# ${workflow.name}\n\nUse the built-in browser automation tools.\n\n1. Call \`browser_environment\` and ensure the intended account session is available.\n2. Launch or connect the intended account session.\n3. Call \`workflow_replay\` with \`skill: ${JSON.stringify(slug)}\` and \`workflowHash: ${JSON.stringify(hash)}\`.\n4. Supply these parameters when required: ${parameters.length ? parameters.map((item) => `\`${item}\``).join(", ") : "none"}.\n5. Ask for explicit confirmation before replaying sensitive actions.\n6. Inspect the workflow run result and resulting page state.\n\nThe self-contained workflow is \`references/workflow.json\`. Before replay, \`workflow_skill_inspect\` can validate the file and return its canonical \`${WORKFLOW_HASH_ALGORITHM}\` hash. This hash is calculated from validated stable JSON, not raw file bytes.\n`;
  writeFileSync(join(skillDir, "SKILL.md"), skill, "utf8");
  writeFileSync(join(referencesDir, "workflow.json"), `${JSON.stringify(workflow, null, 2)}\n`, "utf8");
  return {
    skill: slug,
    path: skillDir,
    parameters,
    workflowHash: hash,
    hashAlgorithm: WORKFLOW_HASH_ALGORITHM,
    hashDescription: WORKFLOW_HASH_DESCRIPTION,
    selfContained: true
  };
}

function loadWorkflowSource({ name, skill, skillScope, workflowFile, expectedHash }, authorizedSource) {
  if (skill) return loadSkillWorkflow(skill, expectedHash, workflowFile, skillScope, authorizedSource);
  if (!name) throw new Error("workflow_replay requires name or skill");
  const workflow = getWorkflow(name);
  if (!workflow) throw new Error(`unknown workflow: ${name}`);
  const validated = assertValidWorkflow(workflow);
  if (expectedHash && workflowHash(validated) !== expectedHash) throw new Error("workflow hash mismatch");
  return validated;
}

function loadSkillWorkflow(skill, expectedHash, workflowFile = "references/workflow.json", skillScope = "global", authorizedSource) {
  const source = authorizedSource
    ? validateAuthorizedWorkflowSource({ skill, skillScope, workflowFile }, authorizedSource)
    : resolveWorkflowSkillSource({ skill, skillScope, workflowFile });
  const validation = { ...source, ...validateAndHashWorkflow(source.raw) };
  if (!validation.valid) throw new Error(`invalid workflow: ${validation.errors.slice(0, 5).join("; ")}`);
  if (!expectedHash) throw new Error("workflowHash is required when loading a self-contained Skill");
  if (!timingSafeHashEqual(validation.workflowHash, expectedHash)) {
    throw workflowSkillHashMismatch({
      suppliedHash: expectedHash,
      actualHash: validation.workflowHash,
      skill: source.skill,
      skillScope: source.skillScope,
      workflowFile: source.workflowFile
    });
  }
  return validation.workflow;
}

function readSkillWorkflowSource({ skill, skillScope, workflowFile } = {}) {
  const { safeSkill, safeScope, safeWorkflowFile } = normalizeSkillWorkflowReference({ skill, skillScope, workflowFile });
  const skillsRoot = safeScope === "project" ? paths.projectSkillsDir : process.env.PINORY_BROWSER_GLOBAL_SKILLS_DIR || paths.globalSkillsDir;
  if (!skillsRoot) throw new Error("project Skill scope is unavailable because the MCP worker has no project context");
  const skillDir = join(skillsRoot, safeSkill);
  const candidate = join(skillDir, ...safeWorkflowFile.split("/"));
  if (!existsSync(candidate)) throw new Error(`workflow Skill is missing ${safeWorkflowFile}: ${safeSkill}`);
  const realRoot = realpathSync(skillsRoot);
  const realCandidate = realpathSync(candidate);
  if (!isInside(realRoot, realCandidate) || !isInside(resolve(skillDir), realCandidate)) throw new Error("workflow Skill path escapes the controlled Skill directory");
  const raw = readFileSync(realCandidate, "utf8");
  if (Buffer.byteLength(raw, "utf8") > 1024 * 1024) throw new Error("workflow Skill definition exceeds 1 MiB");
  return {
    skill: safeSkill,
    skillScope: safeScope,
    workflowFile: safeWorkflowFile,
    resolvedPath: realCandidate,
    raw
  };
}

function validateAuthorizedWorkflowSource(reference, supplied) {
  const { safeSkill, safeScope, safeWorkflowFile } = normalizeSkillWorkflowReference(reference);
  if (!supplied || supplied.skill !== safeSkill || supplied.skillScope !== safeScope || supplied.workflowFile !== safeWorkflowFile
    || typeof supplied.raw !== "string" || Buffer.byteLength(supplied.raw, "utf8") > 1024 * 1024) {
    throw new Error("authorized workflow source does not match the requested Skill");
  }
  const validation = validateAndHashWorkflow(supplied.raw);
  if (supplied.workflowHash != null && supplied.workflowHash !== validation.workflowHash) {
    throw new Error("authorized workflow source hash changed in transit");
  }
  return { skill: safeSkill, skillScope: safeScope, workflowFile: safeWorkflowFile, raw: supplied.raw, ...validation };
}

function normalizeSkillWorkflowReference({ skill, skillScope, workflowFile } = {}) {
  const safeSkill = String(skill ?? "");
  if (!/^[a-z0-9][a-z0-9._-]{0,80}$/.test(safeSkill)) throw new Error("invalid workflow Skill name");
  const safeWorkflowFile = String(workflowFile ?? "references/workflow.json").replaceAll("\\", "/");
  if (!/^references\/[a-z0-9][a-z0-9._-]{0,80}\.json$/.test(safeWorkflowFile)) throw new Error("workflowFile must be a direct JSON file under references");
  return { safeSkill, safeScope: normalizeSkillScope(skillScope), safeWorkflowFile };
}

export function workflowSkillHashMismatch({ suppliedHash, actualHash, skill, skillScope, workflowFile }) {
  const supplied = String(suppliedHash ?? "");
  const validFormat = /^[a-f0-9]{64}$/.test(supplied);
  const currentHash = typeof actualHash === "string" ? " Current canonical value: " + actualHash + "." : "";
  const error = new Error(validFormat ? "workflow Skill hash mismatch"
    : "workflowHash must be a complete 64-character lowercase SHA-256 value; received " + supplied.length + " characters. Obtain the current value from workflow_skill_inspect and pass it unchanged." + currentHash);
  Object.assign(error, {
    code: "WORKFLOW_SKILL_HASH_MISMATCH",
    suppliedHash: supplied,
    suppliedHashLength: supplied.length,
    suppliedHashFormatValid: validFormat,
    actualHash,
    hashAlgorithm: WORKFLOW_HASH_ALGORITHM,
    skill,
    skillScope,
    workflowFile,
    recoveryHint: "Run workflow_skill_inspect to obtain the current canonical workflowHash. Review the workflow change before replaying with that hash."
  });
  return error;
}

function normalizeSkillScope(value) {
  const scope = value === undefined || value === null || value === "" ? "global" : String(value);
  if (!["global", "project"].includes(scope)) throw new Error("skillScope must be global or project");
  return scope;
}

function promoteAction(action, index, parameters, usedNames) {
  const step = {
    id: `step-${index + 1}`,
    type: action.type,
    timeoutMs: action.type === "open" ? 30000 : 10000,
    maxAttempts: action.type === "click" ? 2 : 1,
    retryDelayMs: 300,
    onError: "stop"
  };
  if (action.type === "open") return { ...step, url: action.url, newTab: Boolean(action.newTab) };
  if (["click", "hover", "doubleClick", "rightClick", "check", "uncheck", "scrollIntoView"].includes(action.type)) {
    return { ...step, locator: action.locator ?? action.selector, sensitive: Boolean(action.sensitive), frame: action.frame ?? null };
  }
  if (action.type === "type") {
    const requestedName = action.value?.parameter ?? inferParameterName(action, index);
    const parameterName = uniqueParameterName(requestedName, usedNames);
    const sensitive = Boolean(action.sensitive);
    parameters[parameterName] = {
      type: "string",
      required: sensitive || action.value?.literal === undefined,
      sensitive,
      ...(!sensitive && action.value?.literal !== undefined ? { default: String(action.value.literal) } : {})
    };
    return {
      ...step,
      locator: action.locator ?? action.selector,
      value: { $param: parameterName },
      sensitive,
      clear: action.clear !== false,
      typingStyle: action.typingStyle ?? "natural",
      frame: action.frame ?? null
    };
  }
  if (action.type === "pressKey") return { ...step, key: action.key, locator: action.locator ?? action.selector, sensitive: Boolean(action.sensitive), frame: action.frame ?? null };
  if (action.type === "selectOption") {
    if (action.option?.parameter) {
      const parameterName = uniqueParameterName(action.option.parameter, usedNames);
      parameters[parameterName] = { type: "string", required: true, sensitive: Boolean(action.sensitive) };
      return { ...step, locator: action.locator ?? action.selector, option: { $param: parameterName }, sensitive: Boolean(action.sensitive), frame: action.frame ?? null };
    }
    return { ...step, locator: action.locator ?? action.selector, option: action.option, sensitive: Boolean(action.sensitive), frame: action.frame ?? null };
  }
  if (action.type === "dragDrop") return { ...step, sourceLocator: action.sourceLocator ?? action.sourceSelector, targetLocator: action.targetLocator ?? action.targetSelector, sensitive: Boolean(action.sensitive), frame: action.frame ?? null };
  if (action.type === "upload") {
    const parameterName = uniqueParameterName(action.path?.parameter ?? "upload_path", usedNames);
    parameters[parameterName] = { type: "string", required: true, sensitive: true };
    return { ...step, locator: action.locator ?? action.selector, path: { $param: parameterName }, sensitive: true, frame: action.frame ?? null };
  }
  if (action.type === "dialog") {
    if (!action.prompt?.parameter) return { ...step, action: action.action };
    const parameterName = uniqueParameterName(action.prompt.parameter, usedNames);
    parameters[parameterName] = { type: "string", required: true, sensitive: true };
    return { ...step, action: action.action, prompt: { $param: parameterName }, sensitive: true };
  }
  if (action.type === "downloadWait") return { ...step, guid: action.guid, fileName: action.fileName, waitTimeoutMs: action.timeoutMs };
  if (action.type === "popupWait") return { ...step, urlContains: action.urlContains, titleContains: action.titleContains, waitTimeoutMs: action.timeoutMs, switchTo: action.switchTo !== false };
  if (action.type === "scroll") return { ...step, direction: action.direction, amount: action.amount, frame: action.frame ?? null };
  if (action.type === "wait") return { ...step, milliseconds: action.milliseconds };
  throw new Error(`trace contains unsupported action: ${action.type}`);
}

function compactTrace(actions) {
  const compacted = [];
  for (const action of actions) {
    const copy = structuredClone(action);
    delete copy.recordedAt;
    const previous = compacted.at(-1);
    if (copy.type === "open" && previous?.type === "open" && previous.url === copy.url && previous.newTab === copy.newTab) continue;
    if (copy.type === "wait" && Number(copy.milliseconds) <= 0) continue;
    compacted.push(copy);
  }
  return compacted;
}

function inferParameterName(action, index) {
  const selector = String(action.selector ?? "");
  const nameMatch = selector.match(/\[name\s*=\s*(?:["']([^"']+)["']|([^\]\s]+))\]/);
  const candidate = nameMatch?.[1] ?? nameMatch?.[2] ?? selector.match(/^#([a-zA-Z][a-zA-Z0-9_-]*)$/)?.[1] ?? `input_${index + 1}`;
  const normalized = candidate.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return /^[a-zA-Z_]/.test(normalized) ? normalized.slice(0, 64) : `input_${index + 1}`;
}

function uniqueParameterName(requested, used) {
  const base = String(requested || "input").replace(/[^a-zA-Z0-9_.-]+/g, "_").slice(0, 56) || "input";
  let candidate = /^[a-zA-Z_]/.test(base) ? base : `input_${base}`;
  let suffix = 2;
  while (used.has(candidate)) candidate = `${base}_${suffix++}`.slice(0, 64);
  used.add(candidate);
  return candidate;
}

function flattenWorkflowSteps(steps) {
  return steps.flatMap((step) => {
    if (step.type === "if") return [step, ...flattenWorkflowSteps(step.then), ...flattenWorkflowSteps(step.else ?? [])];
    if (step.type === "foreach" || step.type === "foreachTarget") return [step, ...flattenWorkflowSteps(step.steps)];
    return [step];
  });
}

function collectParameters(workflow) {
  return Object.keys(workflow.parameters ?? {});
}

function timingSafeHashEqual(left, right) {
  const normalized = String(right ?? "").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) return false;
  const leftBuffer = Buffer.from(left, "hex");
  const rightBuffer = Buffer.from(normalized, "hex");
  return leftBuffer.length === rightBuffer.length && process.getBuiltinModule("node:crypto").timingSafeEqual(leftBuffer, rightBuffer);
}

function escapeYaml(value) {
  return JSON.stringify(String(value));
}
