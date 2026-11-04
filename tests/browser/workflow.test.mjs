import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "pi-browser-workflow-"));
process.env.PINORY_AGENT_DIR = join(root, "userdata", ".pi");
process.env.PINORY_PROJECT_DIR = join(root, "project");
const schema = await import(`../../resources/apps/pinory-browser/lib/workflow-schema.mjs?workflow=${Date.now()}`);
const storage = await import(`../../resources/apps/pinory-browser/lib/storage.mjs?workflow=${Date.now()}`);
const workflowApi = await import(`../../resources/apps/pinory-browser/lib/workflow.mjs?workflow=${Date.now()}`);
const { extensionDataPath } = await import("../../resources/extension-runtime/extension-data.ts");
const anchorFormula = await import(`../../resources/apps/pinory-browser/lib/anchor-formula.mjs?workflow=${Date.now()}`);
const browserTools = await import(`../../resources/apps/pinory-browser/lib/tools.mjs?workflow=${Date.now()}`);

test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test("runtime failures stop workflows without retrying or obeying onError continue", async () => {
  const { executeWorkflow } = await import("../../resources/apps/pinory-browser/lib/workflow-runner.mjs");
  for (const code of ["BROWSER_PAGE_CRASHED", "BROWSER_PAGE_EVALUATION_FAILED", "CDP_COMMAND_TIMEOUT", "CDP_CONNECTION_FAILED", "CDP_CONNECTION_CLOSED", "CDP_SEND_FAILED", "CDP_PROTOCOL_ERROR",
    "CDP_HTTP_REQUEST_FAILED", "CDP_HTTP_STATUS", "CDP_HTTP_INVALID_JSON", "AMBIGUOUS_ACTION"]) {
    const calls = [], runtime = { recording: null };
    const manager = { get() { return runtime; }, async open(_session, url) {
      calls.push(url);
      throw Object.assign(new Error("browser runtime failed"), { code, ...(code === "AMBIGUOUS_ACTION" ? { operationMayHaveCompleted: true } : {}) });
    } };
    const workflow = { version: 1, name: "Runtime failure " + code, parameters: {}, outputs: {}, steps: [
      { id: "failed", type: "open", url: "https://example.test/action", maxAttempts: 3, onError: "continue" },
      { id: "later", type: "open", url: "https://example.test/later" }
    ] };
    await assert.rejects(executeWorkflow(manager, workflow, { session: "mock" }), error => {
      assert.equal(error.code, code);
      const run = workflowApi.workflowRun(error.runId);
      assert.equal(run.status, "failed");
      assert.equal(run.steps.length, 1);
      assert.equal(run.steps[0].status, "failed");
      assert.equal(run.steps[0].attempts.length, 1);
      return true;
    });
    assert.deepEqual(calls, ["https://example.test/action"]);
  }
});

test("cancelled workflows preserve completed actions and close the active step without retrying", async () => {
  const { executeWorkflow } = await import("../../resources/apps/pinory-browser/lib/workflow-runner.mjs");
  const controller = new AbortController(), runtime = { recording: "original" };
  const calls = [];
  const manager = { get() { return runtime; }, async open(_session, url) {
    calls.push(url);
    if (url.endsWith("second")) {
      controller.abort(Object.assign(new Error("deadline"), { cancellationSource: "timeout" }));
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    return {};
  } };
  const workflow = { version: 1, name: "Cancellation Receipt", parameters: {}, outputs: {}, steps: [
    { id: "first", type: "open", url: "https://example.test/first" },
    { id: "second", type: "open", url: "https://example.test/second", maxAttempts: 3 },
    { id: "third", type: "open", url: "https://example.test/third" }
  ] };
  await assert.rejects(executeWorkflow(manager, workflow, { session: "mock", signal: controller.signal }), error => {
    assert.equal(error.code, "WORKFLOW_CANCELLED"); assert.equal(error.cancellationSource, "timeout");
    assert.equal(error.completedSteps, 1); assert.equal(error.totalSteps, 3);
    const run = workflowApi.workflowRun(error.runId);
    assert.equal(run.status, "cancelled"); assert.equal(run.completedSteps, 1);
    assert.equal(run.steps[0].status, "completed"); assert.equal(run.steps[1].status, "cancelled");
    assert.equal(run.steps[1].attempts.length, 1); assert.equal(run.steps[1].attempts[0].status, "cancelled");
    assert.ok(run.steps[1].endedAt); assert.equal(run.failedStep.id, "second");
    assert.equal(run.error.cancellationSource, "timeout"); return true;
  });
  assert.deepEqual(calls, ["https://example.test/first", "https://example.test/second"]);
  assert.equal(runtime.recording, "original");
});

test("Unified Workflow schema accepts one format and rejects sensitive defaults", () => {
  const valid = schema.validateWorkflow({ version: 1, name: "Current", parameters: {}, steps: [], outputs: {} });
  assert.equal(valid.valid, true);
  const obsolete = schema.validateWorkflow({ version: 2, name: "Obsolete", parameters: {}, steps: [], outputs: {} });
  assert.equal(obsolete.valid, false);
  assert.match(obsolete.errors.join(" "), /Unified Workflow format/);
  const unsafe = schema.validateWorkflow({
    version: 1,
    name: "Unsafe",
    parameters: { password: { type: "string", required: true, sensitive: true, default: "secret" } },
    steps: [],
    outputs: {}
  });
  assert.equal(unsafe.valid, false);
  assert.match(unsafe.errors.join(" "), /must not store a default/);
});

test("canonical workflow hash ignores JSON formatting and object key order", () => {
  const compact = '{"version":1,"name":"Canonical Hash","parameters":{},"steps":[],"outputs":{}}';
  const reformatted = '{\r\n  "outputs": {},\r\n  "steps": [],\r\n  "parameters": {},\r\n  "name": "Canonical Hash",\r\n  "version": 1\r\n}\r\n';
  const first = schema.validateAndHashWorkflow(compact);
  const second = schema.validateAndHashWorkflow(reformatted);
  assert.equal(first.valid, true);
  assert.equal(second.valid, true);
  assert.equal(first.workflowHash, second.workflowHash);
  assert.equal(first.hashAlgorithm, "sha256(stable-json-v1)");
  assert.match(first.hashDescription, /not the raw JSON file bytes/i);

  const changed = schema.validateAndHashWorkflow(reformatted.replace("Canonical Hash", "Canonical Hash Changed"));
  assert.equal(changed.valid, true);
  assert.notEqual(changed.workflowHash, first.workflowHash);

  const rawHash = createHash("sha256").update(reformatted).digest("hex");
  assert.notEqual(rawHash, second.workflowHash);
});

test("Unified Workflow supports declarative stable element-state waits", () => {
  const valid = schema.validateWorkflow({
    version: 1,
    name: "State Wait",
    parameters: { desired: { type: "string", required: true } },
    steps: [{
      id: "wait-value",
      type: "waitForState",
      locator: "#status",
      property: "value",
      expected: { $param: "desired" },
      match: "equals",
      stableMs: 200,
      timeoutMs: 5000
    }],
    outputs: {}
  });
  assert.equal(valid.valid, true, valid.errors.join("; "));

  const invalid = schema.validateWorkflow({
    version: 1,
    name: "Unsafe State Wait",
    parameters: {},
    steps: [{ id: "wait-state", type: "waitForState", locator: "#status", property: "script", expected: true }],
    outputs: {}
  });
  assert.equal(invalid.valid, false);
  assert.match(invalid.errors.join(" "), /property is unsupported/);
});

test("Unified Workflow target plans validate bounded anchor formulas and references", () => {
  const target = {
    version: 1,
    candidates: [{
      strategy: "anchor",
      main: { selector: { strategy: "selector", value: "input.amount" }, kind: "input", filters: { visible: true } },
      anchors: [
        { name: "item", formula: "$(this).closest('.item').find(\"*:contains('{skuName}')\")", params: { skuName: { $item: "product.skuName" } } },
        { name: "field", formula: "$(this).closest('.field').find(\"label:contains('Amount')\")" }
      ]
    }]
  };
  const valid = schema.validateWorkflow({
    version: 1,
    name: "Target Plan",
    parameters: { items: { type: "json", required: true } },
    targets: { amount: target },
    steps: [{
      id: "items",
      type: "foreach",
      items: { $param: "items" },
      as: "product",
      steps: [{ id: "amount", type: "type", targetRef: "amount", value: { $item: "product.profit" } }]
    }],
    outputs: {}
  });
  assert.equal(valid.valid, true, valid.errors.join("; "));
  const prepared = anchorFormula.prepareLocator({
    ...target,
    candidates: [{ ...target.candidates[0], anchors: [
      { ...target.candidates[0].anchors[0], params: { skuName: "SKU 'A'" } },
      target.candidates[0].anchors[1]
    ] }]
  });
  assert.equal(prepared.candidates[0].anchors[0].operations[0].name, "closest");
  assert.equal(prepared.candidates[0].anchors[0].operations[1].name, "find");
  const unknown = schema.validateWorkflow({ version: 1, name: "Unknown Target", targets: {}, parameters: {}, steps: [{ id: "bad", type: "click", targetRef: "missing" }], outputs: {} });
  assert.equal(unknown.valid, false);
  assert.match(unknown.errors.join(" "), /unknown target/);
  const arbitrary = schema.validateWorkflow({
    version: 1,
    name: "Arbitrary Formula",
    parameters: {},
    targets: { bad: { version: 1, candidates: [{ strategy: "anchor", main: { kind: "input" }, anchors: [{ formula: "$(this).evaluate('alert(1)')" }] }] } },
    steps: [{ id: "bad", type: "click", targetRef: "bad" }],
    outputs: {}
  });
  assert.equal(arbitrary.valid, false);
  assert.match(arbitrary.errors.join(" "), /unsupported anchor formula method/);
});

test("workflow locator probe resolves only declared non-sensitive target parameters", () => {
  const name = "Probe Target Parameters";
  workflowApi.workflowSave({ workflow: {
    version: 1,
    name,
    parameters: {
      label: { type: "string", required: true },
      password: { type: "string", required: false, sensitive: true }
    },
    targets: {
      amount: {
        version: 1,
        candidates: [{
          strategy: "anchor",
          main: { selector: { strategy: "selector", value: "input.amount" }, kind: "input" },
          anchors: [{ name: "label", formula: "$(this).closest('.row').find(\"*:contains('{label}')\")", params: { label: { $param: "label" } } }]
        }]
      }
    },
    steps: [],
    outputs: {}
  } });

  const resolved = browserTools.resolveProbeLocator({ name, targetRef: "amount", parameters: { label: "SKU 'A' \\ Limited" } });
  assert.equal(resolved.candidates[0].anchors[0].params.label, "SKU 'A' \\ Limited");
  assert.throws(
    () => browserTools.resolveProbeLocator({ name, targetRef: "amount", parameters: { label: "SKU A", password: "literal-secret" } }),
    /cannot accept sensitive parameter/
  );
  assert.throws(
    () => browserTools.resolveProbeLocator({ locator: { version: 1, candidates: [] }, name, targetRef: "amount" }),
    /either locator or name plus targetRef/
  );
});

test("foreachTarget accepts an intentional target set and rejects unbounded or missing declarations", () => {
  const valid = schema.validateWorkflow({
    version: 1,
    name: "Target Set",
    parameters: {},
    targets: { rows: "input.row" },
    steps: [{
      id: "rows",
      type: "foreachTarget",
      targetRef: "rows",
      as: "row",
      maxIterations: 20,
      steps: [{ id: "read", type: "extractText", locator: { $target: "row" }, saveAs: "label" }]
    }],
    outputs: {}
  });
  assert.equal(valid.valid, true, valid.errors.join("; "));

  const invalid = schema.validateWorkflow({
    version: 1,
    name: "Invalid Target Set",
    parameters: {},
    steps: [{ id: "rows", type: "foreachTarget", as: "row", maxIterations: 0, steps: [] }],
    outputs: {}
  });
  assert.equal(invalid.valid, false);
  assert.match(invalid.errors.join(" "), /requires targetRef, locator, or selector/);
  assert.match(invalid.errors.join(" "), /maxIterations must be between 1 and 1000/);
});

test("Unified Workflow executor persists bounded control flow, extraction, and outputs", async () => {
  const runtime = { recording: null, trace: [] };
  const connection = {
    async send(method, params) {
      assert.equal(method, "Runtime.evaluate");
      const value = params.expression === "location.href" ? "https://example.test/ok" : null;
      return { result: { value } };
    }
  };
  const manager = {
    get() { return runtime; },
    async ensurePage() { return { ...runtime, connection }; },
    async ensureInteraction() { return { ...runtime, connection }; },
    record(_session, action) { runtime.trace.push(action); }
  };
  const saved = workflowApi.workflowSave({
    overwrite: false,
    workflow: {
      version: 1,
      name: "Control Flow",
      parameters: { items: { type: "json", required: true, sensitive: false } },
      steps: [
        { id: "extract-url", type: "extractUrl", saveAs: "current_url" },
        {
          id: "url-branch",
          type: "if",
          condition: { op: "contains", left: { $var: "current_url" }, right: "/ok" },
          then: [{
            id: "items-loop",
            type: "foreach",
            items: { $param: "items" },
            as: "item",
            maxIterations: 3,
            steps: [{ id: "bounded-wait", type: "wait", milliseconds: 0 }]
          }],
          else: []
        }
      ],
      outputs: { currentUrl: { $var: "current_url" } }
    }
  });
  const run = await workflowApi.replayWorkflow(manager, { session: "test", name: saved.name, parameters: { items: [1, 2] } });
  assert.equal(run.status, "completed");
  assert.equal(run.completedSteps, 3);
  assert.equal(run.outputs.currentUrl, "https://example.test/ok");
  const persisted = workflowApi.workflowRun(run.runId);
  assert.equal(persisted.steps.length, 3);
  assert.equal(persisted.parameterKeys[0], "items");
  assert.equal(JSON.stringify(persisted).includes("[1,2]"), false);
});

test("workflow popup lifecycle returns to the originating page and can close the session", async () => {
  const runtime = { recording: null, trace: [], target: { id: "main" } };
  let stopped = false;
  let active = true;
  const manager = {
    get() {
      if (!active) throw new Error("unknown session: popup");
      return runtime;
    },
    async waitForPopup() { runtime.target = { id: "popup" }; return { found: true, switched: true, id: "popup" }; },
    async closePage(_session, options) {
      assert.equal(options.returnTargetId, "main");
      assert.equal(options.returnUrlContains, "/item/list");
      runtime.target = { id: "main" };
      return { closed: true, returnTargetId: "main" };
    },
    async stop(session) {
      assert.equal(session, "popup");
      stopped = true;
      active = false;
      return { stopped: true, session };
    }
  };
  const saved = workflowApi.workflowSave({
    overwrite: false,
    workflow: {
      version: 1,
      name: "Popup Lifecycle",
      parameters: {},
      steps: [
        { id: "popup", type: "popupWait", urlContains: "/edit", switchTo: true },
        { id: "close", type: "closePage", returnUrlContains: "/item/list" },
        { id: "close-session", type: "closeSession", sensitive: true }
      ],
      outputs: {}
    }
  });
  const run = await workflowApi.replayWorkflow(manager, { session: "popup", name: saved.name, confirmSensitive: true });
  assert.equal(run.status, "completed");
  assert.equal(runtime.target.id, "main");
  assert.equal(stopped, true);
});

test("workflow references resolve nested item and variable paths", async () => {
  const runtime = { recording: null, trace: [] };
  const connection = { async send() { return { result: { value: null } }; } };
  const manager = {
    get() { return runtime; },
    async ensurePage() { return { ...runtime, connection }; },
    async ensureInteraction() { return { ...runtime, connection }; },
    async open() { return null; },
    async waitFor() { return null; },
    record() {}
  };
  const saved = workflowApi.workflowSave({
    overwrite: false,
    workflow: {
      version: 1,
      name: "Nested References",
      parameters: { items: { type: "json", required: true } },
      steps: [{
        id: "nested-loop",
        type: "foreach",
        items: { $param: "items" },
        as: "item",
        maxIterations: 2,
        collectAs: "results",
        result: { skuName: { $item: "item.skuName" }, profit: { $item: "item.profit" } },
        steps: [{ id: "nested-wait", type: "wait", milliseconds: 0 }]
      }],
      outputs: { items: { $param: "items" }, results: { $var: "results" } }
    }
  });
  const run = await workflowApi.replayWorkflow(manager, {
    session: "nested",
    name: saved.name,
    parameters: { items: [{ profit: 12.34, skuName: "SKU-A" }] }
  });
  assert.equal(run.status, "completed");
  assert.deepEqual(run.outputs.items, [{ profit: 12.34, skuName: "SKU-A" }]);
  assert.deepEqual(run.outputs.results, [{ profit: 12.34, skuName: "SKU-A" }]);
});


test("workflow consumes one bounded parameter set without returning parameter values", async () => {
  const runtime = { recording: null, trace: [] };
  const manager = { get() { return runtime; }, async waitFor() { return null; } };
  const saved = workflowApi.workflowSave({
    overwrite: false,
    workflow: {
      version: 1,
      name: "Spool Parameters",
      parameters: { items: { type: "json", required: true } },
      steps: [],
      outputs: { items: { $param: "items" } }
    }
  });
  const id = "0123456789abcdef0123456789abcdef";
  const directory = join(extensionDataPath(join(root, "project"), "pinory-browser", "app"), "workflow-inputs");
  const file = join(directory, `${id}.json`);
  mkdirSync(directory, { recursive: true });
  writeFileSync(file, JSON.stringify({ version: 1, workflow: saved.name, expiresAt: new Date(Date.now() + 60000).toISOString(), parameters: { items: [{ sku: "A" }] } }));
  const run = await workflowApi.replayWorkflow(manager, { session: "spool", name: saved.name, parameterSetId: id });
  assert.deepEqual(run.outputs.items, [{ sku: "A" }]);
  assert.equal(existsSync(file), false);
  assert.equal(JSON.stringify(workflowApi.workflowRun(run.runId)).includes('"sku":"A"'), true);
  assert.equal(JSON.stringify(workflowApi.workflowRun(run.runId)).includes(id), true);
});

test("workflow retains a parameter set when execution fails before a run starts", async () => {
  const saved = workflowApi.workflowSave({
    overwrite: false,
    workflow: { version: 1, name: "Preflight Retention", parameters: { items: { type: "json", required: true } }, steps: [], outputs: {} }
  });
  const id = "fedcba9876543210fedcba9876543210";
  const directory = join(extensionDataPath(join(root, "project"), "pinory-browser", "app"), "workflow-inputs");
  const file = join(directory, `${id}.json`);
  mkdirSync(directory, { recursive: true });
  writeFileSync(file, JSON.stringify({ version: 1, workflow: saved.name, expiresAt: new Date(Date.now() + 60000).toISOString(), parameters: { items: [] } }));
  const manager = { get() { throw new Error("unknown session: missing"); } };
  let ended = false;
  const resolveSecret = Object.assign(async () => "unused", { endTask() { ended = true; } });
  await assert.rejects(() => workflowApi.replayWorkflow(manager, { session: "missing", name: saved.name, parameterSetId: id, resolveSecret }), error => {
    assert.match(error.message, /unknown session/);
    const run = workflowApi.workflowRun(error.runId);
    assert.equal(run.status, "failed");
    assert.ok(run.endedAt);
    assert.equal(run.completedSteps, 0);
    return true;
  });
  assert.equal(ended, true);
  assert.equal(existsSync(file), true);
});

test("workflow SecretRef parameters remain unresolved and redacted outside the input action", async () => {
  const runtime = { recording: null, trace: [] };
  const connection = { async send() { return { result: { value: null } }; } };
  const manager = {
    get() { return runtime; },
    async ensurePage() { return { ...runtime, connection }; },
    async ensureInteraction() { return { ...runtime, connection }; },
    async waitFor() { return null; },
    record() {}
  };
  const saved = workflowApi.workflowSave({
    overwrite: false,
    workflow: {
      version: 1,
      name: "SecretRef Redaction",
      parameters: { password: { type: "string", required: true, sensitive: true } },
      steps: [{ id: "no-secret-consumption", type: "wait", milliseconds: 0 }],
      outputs: { password: { $param: "password" } }
    }
  });
  const reference = { source: "provider", provider: "1password", id: "op://PiAgentUI/test/password" };
  const run = await workflowApi.replayWorkflow(manager, {
    session: "secret-ref",
    name: saved.name,
    parameters: { password: { secretRef: reference } }
  });
  assert.equal(run.status, "completed");
  assert.equal(run.outputs.password, "[REDACTED]");
  const persisted = workflowApi.workflowRun(run.runId);
  assert.equal(JSON.stringify(persisted).includes(reference.id), false);

  // The production failure put field inside SecretRef. Never default such input to the password.
  for (const field of ["phone", "password", "username"]) {
    await assert.rejects(workflowApi.replayWorkflow(manager, {
      session: "secret-ref", name: saved.name,
      parameters: { password: { secretRef: { ...reference, field } } }
    }), /invalid SecretRef binding.*field must be beside secretRef/);
  }

  await assert.rejects(() => workflowApi.replayWorkflow(manager, {
    session: "secret-ref",
    name: saved.name,
    parameters: { password: "literal-runtime-secret" },
    confirmSensitive: true
  }), /requires allowPlaintextSensitive=true/);
  const plaintextRun = await workflowApi.replayWorkflow(manager, {
    session: "secret-ref",
    name: saved.name,
    parameters: { password: "literal-runtime-secret" },
    allowPlaintextSensitive: true,
    confirmSensitive: true
  });
  assert.equal(plaintextRun.outputs.password, "[REDACTED]");
  assert.equal(JSON.stringify(workflowApi.workflowRun(plaintextRun.runId)).includes("literal-runtime-secret"), false);
});

test("workflow resolves username and secret fields from one SecretRef only for sensitive input actions", async () => {
  const commands = [];
  const actions = [];
  let failInputValue = "";
  let credentialOrigin = "https://example.test";
  const runtime = {
    recording: null,
    interactionMode: "direct",
    activeFrameLocator: null,
    mouse: { x: 10, y: 10 },
    refs: new Map(),
    connection: {
      async send(method, params = {}) {
        commands.push({ method, params });
        if (method === "Input.insertText" && params.text === failInputValue) throw new Error(`could not type ${params.text}`);
        if (method !== "Runtime.evaluate") return {};
        const expression = params.expression;
        if (expression === "location.origin") return { result: { value: credentialOrigin } };
        if (expression.includes("const visibleElements")) {
          return { result: { value: { count: 1, visibleCount: 1, text: "", value: "", attribute: null, checked: null, selected: null, expanded: null, disabled: false } } };
        }
        if (expression.includes("return {left:rect.left")) {
          return { result: { value: { left: 50, top: 50, right: 250, bottom: 90, width: 200, height: 40, viewportWidth: 800, viewportHeight: 600, visible: true } } };
        }
        if (expression.includes("receivesEvents")) {
          return { result: { value: { attached: true, visible: true, receivesEvents: true, disabled: false, editable: true, rect: { x: 50, y: 50, width: 200, height: 40 } } } };
        }
        if (expression.includes("viewportWidth: innerWidth")) {
          return { result: { value: { x: 50, y: 50, width: 200, height: 40, viewportWidth: 800, viewportHeight: 600, disabled: false } } };
        }
        if (expression.includes("const timeoutMs")) return { result: { value: { settled: true, elapsed: 1, readyState: "complete" } } };
        return { result: { value: null } };
      }
    }
  };
  const manager = {
    get() { return runtime; },
    async ensureInteraction() { return runtime; },
    record(_session, action) { actions.push(action); }
  };
  const name = "Credential Field Binding";
  workflowApi.workflowSave({ workflow: {
    version: 1,
    name,
    parameters: {
      username: { type: "string", required: true, sensitive: true },
      password: { type: "string", required: true, sensitive: true }
    },
    steps: [
      { id: "username", type: "type", locator: "#username", value: { $param: "username" }, sensitive: true },
      { id: "password", type: "type", locator: "#password", value: { $param: "password" }, sensitive: true }
    ],
    outputs: { username: { $param: "username" }, password: { $param: "password" } }
  } });
  const reference = { source: "provider", provider: "local", id: "local://vault/shared-login" };
  const resolvedFields = [];
  const releasedFields = [];
  const values = { username: "private-user", secret: "private-password" };
  let completedScopes = 0;
  const resolveFields = Object.assign(async (resolvedRef, action, options) => {
    assert.deepEqual(resolvedRef, reference);
    assert.equal(action, "browser_type");
    assert.equal(options.origin, "https://example.test");
    const field = options.field ?? "secret";
    resolvedFields.push(field);
    return { value: values[field], async release() { releasedFields.push(field); } };
  }, { async endTask() { completedScopes += 1; } });
  const run = await workflowApi.replayWorkflow(manager, {
    session: "credential-fields",
    name,
    parameters: {
      username: { secretRef: reference, field: "username" },
      password: { secretRef: reference, field: "secret" }
    },
    confirmSensitive: true,
    resolveSecret: resolveFields
  });
  assert.equal(completedScopes, 1);
  assert.deepEqual(resolvedFields, ["username", "secret"]);
  assert.deepEqual(releasedFields, ["username", "secret"]);
  assert.deepEqual(commands.filter((entry) => entry.method === "Input.insertText").map((entry) => entry.params.text), ["private-user", "private-password"]);
  assert.equal(actions.every((action) => action.sensitive === true), true);
  assert.deepEqual(run.outputs, { username: "[REDACTED]", password: "[REDACTED]" });
  const persisted = JSON.stringify(workflowApi.workflowRun(run.runId));
  assert.equal(persisted.includes("private-user"), false);
  assert.equal(persisted.includes("private-password"), false);

  failInputValue = "private-user";
  let failed;
  try {
    await workflowApi.replayWorkflow(manager, {
      session: "credential-fields",
      name,
      parameters: {
        username: { secretRef: reference, field: "username" },
        password: { secretRef: reference }
      },
      confirmSensitive: true,
      async resolveSecret(_resolvedRef, _action, options) {
        const field = options.field ?? "secret";
        return { value: values[field], async release() {} };
      }
    });
  } catch (error) {
    failed = error;
  }
  assert.ok(failed);
  assert.equal(String(failed.message).includes("private-user"), false);
  const failedPersisted = JSON.stringify(workflowApi.workflowRun(failed.runId));
  assert.equal(failedPersisted.includes("private-user"), false);
  assert.equal(failedPersisted.includes("private-password"), false);
  failInputValue = "";

  // Human response time must not consume either step or workflow execution time.
  const waitingName = "Credential Human Wait";
  workflowApi.workflowSave({ workflow: { version: 1, name: waitingName, parameters: {
    password: { type: "string", required: true, sensitive: true }
  }, steps: [
    { id: "password", type: "type", locator: "#password", value: { $param: "password" }, sensitive: true, timeoutMs: 1500 },
    { id: "after-input", type: "type", locator: "#after", value: "continued" }
  ] } });
  const waitingRun = await workflowApi.replayWorkflow(manager, {
    session: "credential-fields", name: waitingName, totalTimeoutMs: 2500,
    parameters: { password: { secretRef: reference } }, confirmSensitive: true,
    async resolveSecret() {
      await new Promise(resolve => setTimeout(resolve, 2700));
      return { value: "private-wait-value", async release() {} };
    }
  });
  assert.equal(waitingRun.status, "completed");
  assert.ok(commands.some(entry => entry.method === "Input.insertText" && entry.params.text === "continued"));

  // A resolver finishing after cancellation must never type a late secret.
  const cancelledInput = new AbortController();
  let releaseLate = false, finishResolve;
  const entered = new Promise(resolve => { finishResolve = resolve; });
  const cancelledRun = workflowApi.replayWorkflow(manager, {
    session: "credential-fields", name: waitingName,
    parameters: { password: { secretRef: reference } }, confirmSensitive: true, signal: cancelledInput.signal,
    async resolveSecret() {
      finishResolve();
      await new Promise(resolve => setTimeout(resolve, 100));
      return { value: "late-private-value", async release() { releaseLate = true; } };
    }
  });
  const cancelledCheck = assert.rejects(cancelledRun, /cancelled/);
  await entered;
  cancelledInput.abort();
  await cancelledCheck;
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(releaseLate, true);
  assert.ok(!commands.some(entry => entry.method === "Input.insertText" && entry.params.text === "late-private-value"));

  for (const terminal of ["origin-change", "cancel"]) {
    let released = false;
    let ended = false;
    const controller = new AbortController();
    const previousInputs = commands.filter((entry) => entry.method === "Input.insertText").length;
    const resolver = Object.assign(async () => {
      if (terminal === "origin-change") credentialOrigin = "https://other.test";
      else controller.abort();
      return { value: "test-private", async release() { released = true; } };
    }, { async endTask() { ended = true; } });
    await assert.rejects(workflowApi.replayWorkflow(manager, {
      session: "credential-fields", name, parameters: { username: { secretRef: reference, field: "username" }, password: { secretRef: reference } },
      confirmSensitive: true, signal: controller.signal, resolveSecret: resolver
    }), terminal === "origin-change" ? /target website changed/ : /cancelled/);
    assert.equal(commands.filter((entry) => entry.method === "Input.insertText").length, previousInputs);
    assert.equal(released, true);
    assert.equal(ended, true);
    credentialOrigin = "https://example.test";
  }

  await assert.rejects(() => workflowApi.replayWorkflow(manager, {
    session: "credential-fields",
    name,
    parameters: {
      username: { secretRef: reference, field: "phone" },
      password: { secretRef: reference }
    },
    confirmSensitive: true
  }), /invalid SecretRef binding/);
});

test("successful natural-language trace promotes to typed parameters", () => {
  const actions = [
    { type: "open", url: "https://example.test", newTab: false },
    { type: "type", selector: "input[name=search]", locator: { version: 1, candidates: [{ strategy: "selector", value: "input[name=search]" }] }, value: { literal: "shoes" }, sensitive: false, clear: true },
    { type: "click", selector: "#submit", locator: { version: 1, candidates: [{ strategy: "selector", value: "#submit" }] }, sensitive: false }
  ];
  const manager = { trace() { return { session: "test", actions: structuredClone(actions), cleared: false }; } };
  const promoted = workflowApi.promoteTrace(manager, { session: "test", name: "Promoted Search" });
  assert.equal(promoted.version, 1);
  assert.equal(promoted.parameters.search.default, "shoes");
  assert.deepEqual(promoted.steps[1].value, { $param: "search" });
  assert.equal(promoted.validation.valid, true);
});

test("interaction-rich traces promote every common action to the Unified Workflow", () => {
  const locator = { version: 1, candidates: [{ strategy: "selector", value: "#control" }], expected: { tag: "button" } };
  const actions = [
    { type: "hover", selector: "#control", locator },
    { type: "pressKey", key: "Control+A", selector: "#control", locator },
    { type: "selectOption", selector: "#select", locator, option: { parameter: "status" } },
    { type: "check", selector: "#check", locator },
    { type: "uncheck", selector: "#check", locator },
    { type: "doubleClick", selector: "#control", locator },
    { type: "rightClick", selector: "#control", locator },
    { type: "dragDrop", sourceSelector: "#source", sourceLocator: locator, targetSelector: "#target", targetLocator: locator },
    { type: "scrollIntoView", selector: "#control", locator },
    { type: "upload", selector: "#upload", locator, path: { parameter: "upload_path" }, sensitive: true },
    { type: "downloadWait", fileName: "report.csv", timeoutMs: 30000 },
    { type: "dialog", action: "accept", prompt: { parameter: "dialog_prompt" }, sensitive: true },
    { type: "popupWait", urlContains: "/result", titleContains: "Result", timeoutMs: 10000, switchTo: true }
  ];
  const manager = { trace() { return { session: "test", actions: structuredClone(actions), cleared: false }; } };
  const promoted = workflowApi.promoteTrace(manager, { session: "test", name: "Common Interactions" });
  assert.equal(promoted.validation.valid, true);
  assert.deepEqual(promoted.steps.map((step) => step.type), actions.map((action) => action.type));
  assert.equal(promoted.parameters.status.type, "string");
  assert.equal(promoted.parameters.upload_path.sensitive, true);
  assert.equal(promoted.parameters.dialog_prompt.sensitive, true);
});

test("waiting workflows resume with explicit retry or continue on the same runId", async () => {
  for (const action of ["retry", "continue"]) {
    let opens = 0;
    const runtime = { recording: null, trace: [] };
    const connection = { async send() { return { result: { value: null } }; } };
    const manager = {
      get() { return runtime; },
      async open() {
        opens += 1;
        if (opens === 1) {
          const error = new Error("manual verification required");
          error.code = "BROWSER_CHALLENGE";
          error.challenge = { detected: true, strength: "strong", url: "https://example.test/challenge", title: "Verify", selectors: ["#captcha"], phrases: ["verify you are human"] };
          throw error;
        }
        return { opened: true };
      },
      async ensureInteraction() { return { ...runtime, connection }; },
      record(_session, step) { runtime.trace.push(step); }
    };
    const name = `Resume ${action}`;
    workflowApi.workflowSave({ workflow: {
      version: 1,
      name,
      parameters: {},
      steps: [
        { id: "challenge-open", type: "open", url: "https://example.test/challenge" },
        { id: "after-manual", type: "wait", milliseconds: 0 }
      ],
      outputs: {}
    } });
    let scopesEnded = 0;
    const resolver = Object.assign(async () => { throw new Error("No secret should be requested"); }, { async endTask() { scopesEnded += 1; } });
    const paused = await workflowApi.replayWorkflow(manager, { session: "resume", name, resolveSecret: resolver });
    assert.equal(paused.status, "waiting_for_user");
    assert.equal(paused.steps.at(-1).status, "waiting_for_user");
    assert.equal(scopesEnded, 1);
    const resumed = await workflowApi.resumeWorkflow(manager, { runId: paused.runId, session: "resume", action });
    assert.equal(resumed.runId, paused.runId);
    assert.equal(resumed.status, "completed");
    assert.equal(resumed.completedSteps, 2);
    assert.equal(resumed.resumeCount, 1);
    assert.equal(opens, action === "retry" ? 2 : 1);
  }
});

test("resume retains parameters if its browser session disappeared before any new step", async () => {
  const name = "Resume Preflight Retention";
  workflowApi.workflowSave({ workflow: { version: 1, name, parameters: {},
    steps: [{ id: "open", type: "open", url: "https://example.test" }], outputs: {} } });
  const id = "aabbccddaabbccddaabbccddaabbccdd";
  const directory = join(extensionDataPath(join(root, "project"), "pinory-browser", "app"), "workflow-inputs");
  const file = join(directory, `${id}.json`);
  mkdirSync(directory, { recursive: true });
  writeFileSync(file, JSON.stringify({ version: 1, workflow: name, expiresAt: new Date(Date.now() + 60000).toISOString(), parameters: {} }));
  const runtime = { recording: null, trace: [] };
  const manager = {
    get() { return runtime; },
    async open() { throw Object.assign(new Error("verification required"), { code: "BROWSER_CHALLENGE" }); },
    record() {}
  };
  const paused = await workflowApi.replayWorkflow(manager, { session: "lost", name, parameterSetId: id });
  assert.equal(paused.status, "waiting_for_user");
  manager.get = () => { throw new Error("unknown session: lost"); };
  await assert.rejects(workflowApi.resumeWorkflow(manager, { runId: paused.runId, action: "retry" }), /unknown session/);
  assert.equal(workflowApi.workflowRun(paused.runId).status, "failed");
  assert.equal(existsSync(file), true);
});

test("failed workflow runs preserve structured actionability diagnostics", async () => {
  const runtime = { recording: null, trace: [] };
  const actionabilityDiagnostics = {
    selector: "#submit",
    targetCenter: { x: 170, y: 100 },
    hitPoint: { x: 170, y: 100 },
    elementFromPoint: { tag: "div", id: "overlay", class: "modal-overlay active" },
    domReplaced: true
  };
  const manager = {
    get() { return runtime; },
    async open() {
      const error = new Error("element is covered and cannot receive pointer events");
      error.code = "BROWSER_ACTIONABILITY";
      error.diagnostics = actionabilityDiagnostics;
      throw error;
    }
  };
  const name = "Actionability Diagnostics";
  workflowApi.workflowSave({ workflow: {
    version: 1,
    name,
    parameters: {},
    steps: [{ id: "open", type: "open", url: "https://example.test" }],
    outputs: {}
  } });

  let failed;
  try {
    await workflowApi.replayWorkflow(manager, { session: "diagnostics", name });
  } catch (error) {
    failed = error;
  }
  assert.equal(failed?.code, "BROWSER_ACTIONABILITY");
  const run = workflowApi.workflowRun(failed.runId);
  assert.equal(run.error.code, "BROWSER_ACTIONABILITY");
  assert.deepEqual(run.failedStep, {
    id: "open",
    path: "steps[0]",
    type: "open",
    phase: "actionability",
    attempt: 1
  });
  assert.deepEqual(failed.workflowStep, run.failedStep);
  assert.deepEqual(run.error.actionabilityDiagnostics, actionabilityDiagnostics);
  assert.deepEqual(run.steps[0].error.actionabilityDiagnostics, actionabilityDiagnostics);
});

test("failed workflow runs preserve structured semantic postcondition diagnostics", async () => {
  const runtime = { recording: null, trace: [] };
  const postconditionDiagnostics = {
    action: "check",
    condition: "checked",
    selector: "#plan-radio",
    locator: { version: 1, candidates: [{ strategy: "selector", value: "#plan-radio" }] },
    expected: { checked: true },
    before: { controlType: "radio", checked: false, nativeChecked: false, ariaChecked: "false", containerClass: "plan-option" },
    last: { controlType: "radio", checked: false, nativeChecked: false, ariaChecked: "false", containerClass: "plan-option" },
    waitedMs: 3000,
    samples: 41,
    missingSamples: 0,
    stableMs: 0
  };
  const manager = {
    get() { return runtime; },
    async open() {
      const error = new Error("check postcondition checked was not satisfied within 3000ms");
      error.code = "BROWSER_POSTCONDITION_TIMEOUT";
      error.postconditionDiagnostics = postconditionDiagnostics;
      throw error;
    }
  };
  const name = "Checked State Diagnostics";
  workflowApi.workflowSave({ workflow: {
    version: 1,
    name,
    parameters: {},
    steps: [{ id: "open", type: "open", url: "https://example.test" }],
    outputs: {}
  } });

  let failed;
  try {
    await workflowApi.replayWorkflow(manager, { session: "checked-diagnostics", name });
  } catch (error) {
    failed = error;
  }
  const run = workflowApi.workflowRun(failed.runId);
  assert.equal(run.error.code, "BROWSER_POSTCONDITION_TIMEOUT");
  assert.deepEqual(run.error.postconditionDiagnostics, postconditionDiagnostics);
  assert.deepEqual(run.steps[0].error.postconditionDiagnostics, postconditionDiagnostics);
});

test("dry-run reports side effects and delete removes only the local workflow", () => {
  const name = "Managed Workflow";
  workflowApi.workflowSave({ workflow: {
    version: 1,
    name,
    parameters: { secret: { type: "string", required: true, sensitive: true } },
    steps: [
      { id: "sensitive-click", type: "click", locator: "#submit", sensitive: true },
      { id: "branch", type: "if", condition: { op: "truthy", value: true }, then: [{ id: "wait", type: "wait", milliseconds: 10 }], else: [] }
    ],
    outputs: {}
  } });
  const report = workflowApi.workflowDryRun({ name });
  assert.equal(report.executable, true);
  assert.equal(report.totalSteps, 3);
  assert.deepEqual(report.requiredParameters, ["secret"]);
  assert.deepEqual(report.sensitiveSteps, ["sensitive-click"]);
  assert.deepEqual(workflowApi.workflowDelete({ name }), { name, deleted: true });
  assert.throws(() => workflowApi.workflowGet({ name }), /unknown workflow/);
});

test("workflow replays a hash-pinned file bundled in a project domain Skill", async () => {
  const workflow = { version: 1, name: "Bundled Domain Workflow", parameters: {}, steps: [], outputs: {} };
  const validated = schema.validateWorkflow(workflow);
  assert.equal(validated.valid, true);
  const directory = join(root, "project", ".pi", "skills", "domain-skill", "references");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "browser-flow.json"), JSON.stringify(workflow));
  const inspected = workflowApi.inspectWorkflowSkill({
    skill: "domain-skill",
    skillScope: "project",
    workflowFile: "references/browser-flow.json"
  });
  assert.equal(inspected.valid, true);
  assert.equal(inspected.workflowHash, validated.hash);
  assert.equal(inspected.hashAlgorithm, "sha256(stable-json-v1)");
  assert.match(inspected.hashDescription, /not the raw JSON file bytes/i);
  assert.equal(inspected.skill, "domain-skill");
  assert.equal(inspected.skillScope, "project");
  assert.equal(inspected.workflowFile, "references/browser-flow.json");
  assert.equal(inspected.resolvedPath, join(directory, "browser-flow.json"));
  const runtime = { recording: null, trace: [] };
  const manager = { get() { return runtime; } };
  const run = await workflowApi.replayWorkflow(manager, {
    session: "domain",
    skill: "domain-skill",
    skillScope: "project",
    workflowFile: "references/browser-flow.json",
    workflowHash: inspected.workflowHash
  });
  assert.equal(run.status, "completed");
  assert.equal(run.source.skillScope, "project");
  await assert.rejects(() => workflowApi.replayWorkflow(manager, {
    session: "domain",
    skill: "domain-skill",
    skillScope: "project",
    workflowFile: "../browser-flow.json",
    workflowHash: validated.hash
  }), /workflowFile/);

  assert.throws(() => workflowApi.inspectWorkflowSkill({
    skill: "domain-skill",
    skillScope: "project",
    workflowFile: "../browser-flow.json"
  }), /workflowFile/);
});

test("isolated Worker replays only the host-authorized project Skill source", async () => {
  const workflow = { version: 1, name: "Worker Source Transfer", parameters: {}, steps: [], outputs: {} };
  const directory = join(root, "project", ".pi", "skills", "worker-source", "references");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "workflow.json"), JSON.stringify(workflow));
  const inspected = workflowApi.inspectWorkflowSkill({ skill: "worker-source", skillScope: "project" });
  const source = workflowApi.resolveWorkflowSkillSource({ skill: "worker-source", skillScope: "project" });
  assert.equal(source.workflowHash, inspected.workflowHash);
  rmSync(join(root, "project", ".pi", "skills"), { recursive: true });

  const runtime = { recording: null, trace: [] };
  const manager = { get() { return runtime; } };
  const request = {
    session: "worker-source",
    skill: "worker-source",
    skillScope: "project",
    workflowHash: inspected.workflowHash
  };
  const run = await workflowApi.replayWorkflow(manager, request, source);
  assert.equal(run.status, "completed");
  assert.equal(run.source.skill, "worker-source");
  await assert.rejects(
    workflowApi.replayWorkflow(manager, request, { ...source, raw: JSON.stringify({ ...workflow, name: "Changed in transit" }) }),
    /hash changed in transit/
  );
  await assert.rejects(workflowApi.replayWorkflow(manager, request), /workflow Skill is missing/);
});

test("workflow Skill inspection supports global scope and reports validation without executing", () => {
  const directory = join(root, "userdata", ".pi", "skills", "inspect-global", "references");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "workflow.json"), JSON.stringify({ version: 1, name: "", steps: [] }));
  const inspected = workflowApi.inspectWorkflowSkill({ skill: "inspect-global" });
  assert.equal(inspected.skillScope, "global");
  assert.equal(inspected.valid, false);
  assert.equal(inspected.workflowHash, null);
  assert.match(inspected.validationErrors.join(" "), /workflow.name is required/);
});

test("workflow Skill hash mismatch returns canonical hash metadata and recovery guidance", async () => {
  const workflow = { version: 1, name: "Mismatch", parameters: {}, steps: [], outputs: {} };
  const directory = join(root, "userdata", ".pi", "skills", "mismatch-skill", "references");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "workflow.json"), `${JSON.stringify(workflow, null, 2)}\n`);
  const inspected = workflowApi.inspectWorkflowSkill({ skill: "mismatch-skill" });
  const suppliedHash = "0".repeat(64);
  await assert.rejects(
    () => workflowApi.replayWorkflow({ get() { throw new Error("browser must not be reached"); } }, {
      session: "unused",
      skill: "mismatch-skill",
      workflowHash: suppliedHash
    }),
    (error) => {
      assert.equal(error.code, "WORKFLOW_SKILL_HASH_MISMATCH");
      assert.equal(error.message, "workflow Skill hash mismatch");
      assert.equal(error.suppliedHash, suppliedHash);
      assert.equal(error.actualHash, inspected.workflowHash);
      assert.equal(error.hashAlgorithm, "sha256(stable-json-v1)");
      assert.equal(error.skill, "mismatch-skill");
      assert.equal(error.skillScope, "global");
      assert.equal(error.workflowFile, "references/workflow.json");
      assert.match(error.recoveryHint, /workflow_skill_inspect/);
      return true;
    }
  );
});

test("a truncated workflow hash reports its length and the current canonical value", async () => {
  const workflow = { version: 1, name: "Truncated Hash", parameters: {}, steps: [], outputs: {} };
  const directory = join(root, "userdata", ".pi", "skills", "truncated-hash", "references");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "workflow.json"), JSON.stringify(workflow));
  const inspected = workflowApi.inspectWorkflowSkill({ skill: "truncated-hash" });
  const suppliedHash = inspected.workflowHash.slice(1);
  assert.equal(suppliedHash.length, 63);
  await assert.rejects(() => workflowApi.replayWorkflow({ get() { throw new Error("browser must not be reached"); } }, {
    session: "unused", skill: "truncated-hash", workflowHash: suppliedHash
  }), error => {
    assert.equal(error.code, "WORKFLOW_SKILL_HASH_MISMATCH");
    assert.equal(error.suppliedHashLength, 63);
    assert.equal(error.suppliedHashFormatValid, false);
    assert.equal(error.actualHash, inspected.workflowHash);
    assert.match(error.message, /received 63 characters/);
    assert.match(error.message, new RegExp(inspected.workflowHash));
    return true;
  });
});

test("exported Skill replays with an empty local workflows directory", async () => {
  workflowApi.workflowSave({
    workflow: { version: 1, name: "Portable Empty", parameters: {}, steps: [], outputs: {} }
  });
  const exported = workflowApi.exportWorkflowSkill({ name: "Portable Empty", overwrite: true });
  rmSync(storage.workflowPath("Portable Empty"), { force: true });
  const runtime = { recording: null, trace: [] };
  const manager = { get() { return runtime; } };
  const run = await workflowApi.replayWorkflow(manager, {
    session: "portable",
    skill: exported.skill,
    workflowHash: exported.workflowHash
  });
  assert.equal(run.status, "completed");
  assert.equal(run.totalSteps, 0);
  assert.equal(exported.selfContained, true);
  assert.equal(exported.hashAlgorithm, "sha256(stable-json-v1)");
  const inspected = workflowApi.inspectWorkflowSkill({ skill: exported.skill });
  assert.equal(inspected.workflowHash, exported.workflowHash);
  const imported = workflowApi.importWorkflowSkill({ skill: exported.skill, workflowHash: inspected.workflowHash });
  assert.equal(imported.name, "Portable Empty");
});
