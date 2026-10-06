import { createHash } from "node:crypto";
import { validateAnchorCandidate } from "./anchor-formula.mjs";

const leafStepTypes = new Set([
  "open", "click", "type", "scroll", "wait", "hover", "pressKey", "selectOption", "check", "uncheck",
  "doubleClick", "rightClick", "dragDrop", "scrollIntoView", "upload", "downloadWait", "dialog", "popupWait", "closePage", "closeSession",
  "waitForSelector", "waitForText", "waitForUrl", "waitForHidden", "waitForState",
  "assertExists", "assertText", "assertValue", "assertUrl", "assertCount",
  "extractText", "extractValue", "extractAttribute", "extractCount", "extractUrl"
]);
const parameterTypes = new Set(["string", "number", "boolean", "json"]);
const conditionOperators = new Set(["eq", "ne", "contains", "matches", "gt", "gte", "lt", "lte", "truthy", "exists", "and", "or", "not"]);
const waitStateProperties = new Set(["visible", "text", "value", "attribute", "count", "checked", "selected", "expanded", "disabled"]);
const namePattern = /^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/;

export const WORKFLOW_HASH_ALGORITHM = "sha256(stable-json-v1)";
export const WORKFLOW_HASH_DESCRIPTION = "SHA-256 of the validated workflow after recursively sorting object keys; not the raw JSON file bytes.";

export function validateWorkflow(input) {
  const errors = [];
  const warnings = [];
  const workflow = clone(input);
  if (!workflow || typeof workflow !== "object" || Array.isArray(workflow)) {
    return { valid: false, errors: ["workflow must be an object"], warnings, workflow: null, hash: null };
  }
  if (workflow.version !== 1) errors.push("workflow.version must be 1 for the current Unified Workflow format");
  if (!String(workflow.name ?? "").trim()) errors.push("workflow.name is required");
  if (workflow.version === 1) validateCurrentWorkflow(workflow, errors, warnings);

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    workflow,
    hash: errors.length ? null : workflowHash(workflow)
  };
}

export function assertValidWorkflow(input) {
  const result = validateWorkflow(input);
  if (!result.valid) throw new Error(`invalid workflow: ${result.errors.slice(0, 5).join("; ")}`);
  return result.workflow;
}

export function workflowHash(workflow) {
  return createHash("sha256").update(stableStringify(workflow)).digest("hex");
}

export function validateAndHashWorkflow(rawInput) {
  let input = rawInput;
  if (typeof rawInput === "string" || Buffer.isBuffer(rawInput)) {
    try {
      input = JSON.parse(String(rawInput));
    } catch (error) {
      return {
        valid: false,
        errors: [`workflow JSON is invalid: ${error instanceof Error ? error.message : String(error)}`],
        warnings: [],
        workflow: null,
        hash: null,
        workflowHash: null,
        hashAlgorithm: WORKFLOW_HASH_ALGORITHM,
        hashDescription: WORKFLOW_HASH_DESCRIPTION
      };
    }
  }
  const validation = validateWorkflow(input);
  return {
    ...validation,
    workflowHash: validation.hash,
    hashAlgorithm: WORKFLOW_HASH_ALGORITHM,
    hashDescription: WORKFLOW_HASH_DESCRIPTION
  };
}

export function isValueReference(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) &&
    ((Object.keys(value).length === 1 && typeof value.$param === "string") ||
      (Object.keys(value).length === 1 && typeof value.$var === "string") ||
      (Object.keys(value).length === 1 && typeof value.$item === "string")));
}

function validateCurrentWorkflow(workflow, errors, warnings) {
  if (!workflow.parameters || typeof workflow.parameters !== "object" || Array.isArray(workflow.parameters)) workflow.parameters = {};
  for (const [name, definition] of Object.entries(workflow.parameters)) {
    const path = `parameters.${name}`;
    if (!namePattern.test(name)) errors.push(`${path} has an invalid name`);
    if (!definition || typeof definition !== "object" || !parameterTypes.has(definition.type)) errors.push(`${path}.type must be string, number, boolean, or json`);
    if (definition?.sensitive && Object.hasOwn(definition, "default")) errors.push(`${path} must not store a default for a sensitive parameter`);
    if (Object.hasOwn(definition ?? {}, "default") && !matchesType(definition.default, definition.type)) errors.push(`${path}.default does not match its type`);
  }
  if (workflow.targets === undefined) workflow.targets = {};
  if (!workflow.targets || typeof workflow.targets !== "object" || Array.isArray(workflow.targets)) errors.push("workflow.targets must be an object when provided");
  else {
    for (const [name, locator] of Object.entries(workflow.targets)) {
      if (!namePattern.test(name)) errors.push(`targets.${name} has an invalid name`);
      validateLocator(locator, `targets.${name}`, workflow, errors);
    }
  }
  if (!Array.isArray(workflow.steps)) {
    errors.push("workflow.steps must be an array");
    return;
  }
  const ids = new Set();
  const counters = { steps: 0 };
  validateSteps(workflow.steps, "steps", workflow, ids, counters, errors, warnings, 0);
  if (counters.steps > 1000) errors.push("workflow has more than 1000 total steps");
  if (!workflow.outputs || typeof workflow.outputs !== "object" || Array.isArray(workflow.outputs)) workflow.outputs = {};
  for (const [name, value] of Object.entries(workflow.outputs)) {
    if (!namePattern.test(name)) errors.push(`outputs.${name} has an invalid name`);
    if (!isValueReference(value)) errors.push(`outputs.${name} must be a parameter, variable, or item reference`);
  }
}

function validateSteps(steps, path, workflow, ids, counters, errors, warnings, depth) {
  if (depth > 8) {
    errors.push(`${path} exceeds maximum nesting depth 8`);
    return;
  }
  for (const [index, step] of steps.entries()) {
    counters.steps += 1;
    const stepPath = `${path}[${index}]`;
    if (!step || typeof step !== "object" || Array.isArray(step)) {
      errors.push(`${stepPath} must be an object`);
      continue;
    }
    if (!namePattern.test(String(step.id ?? ""))) errors.push(`${stepPath}.id is required and must be stable`);
    else if (ids.has(step.id)) errors.push(`${stepPath}.id is duplicated`);
    else ids.add(step.id);
    validateExecutionPolicy(step, stepPath, errors);

    if (leafStepTypes.has(step.type)) {
      validateLeafStep(step, stepPath, workflow, errors, warnings);
      continue;
    }
    if (step.type === "if") {
      validateCondition(step.condition, `${stepPath}.condition`, errors, depth + 1);
      if (!Array.isArray(step.then)) errors.push(`${stepPath}.then must be an array`);
      else validateSteps(step.then, `${stepPath}.then`, workflow, ids, counters, errors, warnings, depth + 1);
      if (step.else !== undefined) {
        if (!Array.isArray(step.else)) errors.push(`${stepPath}.else must be an array`);
        else validateSteps(step.else, `${stepPath}.else`, workflow, ids, counters, errors, warnings, depth + 1);
      }
      continue;
    }
    if (step.type === "foreach") {
      if (!isValueReference(step.items)) errors.push(`${stepPath}.items must be a parameter or variable reference`);
      if (!namePattern.test(String(step.as ?? ""))) errors.push(`${stepPath}.as must be a valid item variable name`);
      const maximum = Number(step.maxIterations ?? 100);
      if (!Number.isInteger(maximum) || maximum < 1 || maximum > 1000) errors.push(`${stepPath}.maxIterations must be between 1 and 1000`);
      if (step.collectAs !== undefined && !namePattern.test(String(step.collectAs))) errors.push(`${stepPath}.collectAs must be a valid variable name`);
      if (step.collectAs !== undefined && step.result === undefined) errors.push(`${stepPath}.result is required when collectAs is set`);
      if (step.result !== undefined) validateNestedReferences(step.result, `${stepPath}.result`, workflow, errors);
      if (!Array.isArray(step.steps)) errors.push(`${stepPath}.steps must be an array`);
      else validateSteps(step.steps, `${stepPath}.steps`, workflow, ids, counters, errors, warnings, depth + 1);
      continue;
    }
    if (step.type === "foreachTarget") {
      validateTargetSetStep(step, stepPath, workflow, ids, counters, errors, warnings, depth);
      continue;
    }
    errors.push(`${stepPath}.type is unsupported`);
  }
}

function validateTargetSetStep(step, path, workflow, ids, counters, errors, warnings, depth) {
  if (step.targetRef !== undefined) {
    if (!namePattern.test(String(step.targetRef)) || !workflow.targets?.[step.targetRef]) errors.push(`${path}.targetRef references an unknown target`);
    if (step.locator !== undefined || step.selector !== undefined) errors.push(`${path} must not combine targetRef with an inline locator`);
  } else {
    const locator = step.locator ?? step.selector;
    if (locator === undefined) errors.push(`${path} requires targetRef, locator, or selector`);
    else validateLocator(locator, path, workflow, errors);
  }
  if (!namePattern.test(String(step.as ?? ""))) errors.push(`${path}.as must be a valid target variable name`);
  const maximum = Number(step.maxIterations ?? 100);
  if (!Number.isInteger(maximum) || maximum < 1 || maximum > 1000) errors.push(`${path}.maxIterations must be between 1 and 1000`);
  if (step.allowEmpty !== undefined && typeof step.allowEmpty !== "boolean") errors.push(`${path}.allowEmpty must be a boolean`);
  if (step.collectAs !== undefined && !namePattern.test(String(step.collectAs))) errors.push(`${path}.collectAs must be a valid variable name`);
  if (step.collectAs !== undefined && step.result === undefined) errors.push(`${path}.result is required when collectAs is set`);
  if (step.result !== undefined) validateNestedReferences(step.result, `${path}.result`, workflow, errors);
  if (!Array.isArray(step.steps)) errors.push(`${path}.steps must be an array`);
  else validateSteps(step.steps, `${path}.steps`, workflow, ids, counters, errors, warnings, depth + 1);
}

function validateExecutionPolicy(step, path, errors) {
  if (step.timeoutMs !== undefined && (!Number.isInteger(step.timeoutMs) || step.timeoutMs < 100 || step.timeoutMs > 300000)) errors.push(`${path}.timeoutMs must be between 100 and 300000`);
  if (step.maxAttempts !== undefined && (!Number.isInteger(step.maxAttempts) || step.maxAttempts < 1 || step.maxAttempts > 10)) errors.push(`${path}.maxAttempts must be between 1 and 10`);
  if (step.retryDelayMs !== undefined && (!Number.isInteger(step.retryDelayMs) || step.retryDelayMs < 0 || step.retryDelayMs > 60000)) errors.push(`${path}.retryDelayMs must be between 0 and 60000`);
  if (step.stableMs !== undefined && (!Number.isInteger(step.stableMs) || step.stableMs < 0 || step.stableMs > 5000)) errors.push(`${path}.stableMs must be between 0 and 5000`);
  if (step.onError !== undefined && !["stop", "continue"].includes(step.onError)) errors.push(`${path}.onError must be stop or continue`);
}

function validateLeafStep(step, path, workflow, errors, warnings) {
  const locatorTypes = new Set(["click", "type", "hover", "selectOption", "check", "uncheck", "doubleClick", "rightClick", "scrollIntoView", "upload", "waitForSelector", "waitForHidden", "waitForState", "assertExists", "assertText", "assertValue", "assertCount", "extractText", "extractValue", "extractAttribute", "extractCount"]);
  if (step.targetRef !== undefined) {
    if (!namePattern.test(String(step.targetRef)) || !workflow.targets?.[step.targetRef]) errors.push(`${path}.targetRef references an unknown target`);
    if (step.locator !== undefined || step.selector !== undefined) errors.push(`${path} must not combine targetRef with an inline locator`);
  }
  if (locatorTypes.has(step.type) && step.targetRef === undefined) validateLocator(step.locator ?? step.selector, path, workflow, errors);
  if (step.type === "type") {
    if (step.value === undefined) errors.push(`${path}.value is required`);
    validateValue(step.value, `${path}.value`, workflow, errors);
    if (step.sensitive && !isSensitiveReference(step.value, workflow)) errors.push(`${path}.value must reference a sensitive parameter`);
  }
  if (step.type === "pressKey" && typeof step.key !== "string") errors.push(`${path}.key is required`);
  if (step.type === "selectOption") {
    if (step.option === undefined) errors.push(`${path}.option is required`);
    if (isValueReference(step.option)) validateValue(step.option, `${path}.option`, workflow, errors);
    else if (!validOption(step.option)) errors.push(`${path}.option must contain exactly one of value, label, or index`);
    if (step.sensitive && !isSensitiveReference(step.option, workflow)) errors.push(`${path}.option must reference a sensitive parameter`);
  }
  if (step.type === "dragDrop") {
    if (!validLocator(step.sourceLocator ?? step.sourceSelector)) errors.push(`${path}.sourceLocator is required`);
    if (!validLocator(step.targetLocator ?? step.targetSelector)) errors.push(`${path}.targetLocator is required`);
  }
  if (step.type === "upload") {
    validateValue(step.path, `${path}.path`, workflow, errors);
    if (!isSensitiveReference(step.path, workflow)) errors.push(`${path}.path must reference a sensitive parameter`);
  }
  if (step.type === "dialog") {
    if (!["accept", "dismiss"].includes(step.action)) errors.push(`${path}.action must be accept or dismiss`);
    if (step.prompt !== undefined) {
      validateValue(step.prompt, `${path}.prompt`, workflow, errors);
      if (!isSensitiveReference(step.prompt, workflow)) errors.push(`${path}.prompt must reference a sensitive parameter`);
    }
  }
  if (["waitForText", "waitForUrl", "waitForState", "assertText", "assertValue", "assertUrl"].includes(step.type) && step.expected === undefined) errors.push(`${path}.expected is required`);
  if (["waitForText", "waitForUrl", "waitForState", "assertText", "assertValue", "assertUrl"].includes(step.type) && step.expected !== undefined) validateValue(step.expected, `${path}.expected`, workflow, errors);
  if (step.match !== undefined && !["equals", "contains", "matches"].includes(step.match)) errors.push(`${path}.match must be equals, contains, or matches`);
  if (step.type === "waitForState") {
    if (!waitStateProperties.has(step.property)) errors.push(`${path}.property is unsupported`);
    if (step.property === "attribute" && !/^[a-zA-Z_:][a-zA-Z0-9_.:-]{0,127}$/.test(String(step.attribute ?? ""))) errors.push(`${path}.attribute is required and must be valid`);
  }
  if (["extractText", "extractValue", "extractAttribute", "extractCount", "extractUrl"].includes(step.type) && !namePattern.test(String(step.saveAs ?? ""))) errors.push(`${path}.saveAs is required`);
  if (step.type === "extractAttribute" && !/^[a-zA-Z_:][a-zA-Z0-9_.:-]{0,127}$/.test(String(step.attribute ?? ""))) errors.push(`${path}.attribute is invalid`);
  if (step.type === "open" && step.url === undefined) errors.push(`${path}.url is required`);
  if (step.type === "closeSession" && step.sensitive !== true) errors.push(`${path}.sensitive must be true for closeSession`);
  if (step.locator?.candidates?.length > 12) warnings.push(`${path}.locator has more than 12 candidates; excess candidates increase ambiguity`);
}

function validateValue(value, path, workflow, errors) {
  if (!isValueReference(value)) return;
  if (value.$param && !workflow.parameters[value.$param]) errors.push(`${path} references unknown parameter ${value.$param}`);
  const reference = value.$param ?? value.$var ?? value.$item;
  if (!namePattern.test(reference)) errors.push(`${path} has an invalid reference`);
}

function validateCondition(condition, path, errors, depth) {
  if (!condition || typeof condition !== "object" || !conditionOperators.has(condition.op)) {
    errors.push(`${path}.op is unsupported`);
    return;
  }
  if (depth > 8) errors.push(`${path} exceeds maximum condition depth 8`);
  if (["and", "or"].includes(condition.op)) {
    if (!Array.isArray(condition.conditions) || condition.conditions.length === 0 || condition.conditions.length > 50) errors.push(`${path}.conditions must contain 1 to 50 items`);
    else condition.conditions.forEach((item, index) => validateCondition(item, `${path}.conditions[${index}]`, errors, depth + 1));
  } else if (condition.op === "not") {
    validateCondition(condition.condition, `${path}.condition`, errors, depth + 1);
  } else if (["truthy", "exists"].includes(condition.op)) {
    if (condition.value === undefined) errors.push(`${path}.value is required`);
  } else if (condition.left === undefined || condition.right === undefined) {
    errors.push(`${path}.left and right are required`);
  }
}

function validOption(option) {
  if (!option || typeof option !== "object" || Array.isArray(option)) return false;
  const present = [option.value !== undefined, option.label !== undefined, option.index !== undefined].filter(Boolean).length;
  return present === 1 && (option.index === undefined || (Number.isInteger(option.index) && option.index >= 0));
}

function validLocator(locator) {
  if (typeof locator === "string") return locator.length > 0 && locator.length <= 4000;
  if (isTargetReference(locator)) return true;
  return Boolean(locator && typeof locator === "object" && locator.version === 1 && Array.isArray(locator.candidates) && locator.candidates.length > 0);
}

function validateLocator(locator, path, workflow, errors) {
  if (!validLocator(locator)) {
    errors.push(`${path} requires a locator or selector`);
    return;
  }
  if (isTargetReference(locator)) return;
  if (typeof locator === "string") return;
  if (locator.candidates.length > 12) errors.push(`${path}.candidates must contain at most 12 entries`);
  const strategies = new Set(["selector", "xpath", "text", "role", "label", "anchor"]);
  for (const [index, candidate] of locator.candidates.entries()) {
    const candidatePath = `${path}.candidates[${index}]`;
    if (!candidate || typeof candidate !== "object" || !strategies.has(candidate.strategy)) {
      errors.push(`${candidatePath}.strategy is unsupported`);
      continue;
    }
    if (candidate.strategy === "anchor") {
      try { validateAnchorCandidate(candidate); } catch (error) { errors.push(`${candidatePath} is invalid: ${error.message}`); }
    }
    validateNestedReferences(candidate, candidatePath, workflow, errors);
  }
}

function validateNestedReferences(value, path, workflow, errors) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => validateNestedReferences(item, `${path}[${index}]`, workflow, errors));
    return;
  }
  if (!value || typeof value !== "object") return;
  if (isTargetReference(value)) {
    if (!namePattern.test(String(value.$target))) errors.push(`${path}.$target must be a valid target variable name`);
    return;
  }
  if (isValueReference(value)) {
    validateValue(value, path, workflow, errors);
    return;
  }
  for (const [key, item] of Object.entries(value)) validateNestedReferences(item, `${path}.${key}`, workflow, errors);
}

function isSensitiveReference(value, workflow) {
  return Boolean(value?.$param && workflow.parameters[value.$param]?.sensitive === true);
}

function isTargetReference(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 1 && typeof value.$target === "string");
}

function matchesType(value, type) {
  if (type === "json") return true;
  return typeof value === type;
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function clone(value) {
  try { return structuredClone(value); } catch { return null; }
}
