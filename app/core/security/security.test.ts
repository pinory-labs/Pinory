import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CapabilityBroker, createSystemPrincipal, SecurityAuthorizationError } from "./broker.ts";
import { ApprovalQueue } from "./approval.ts";
import { createDefaultSecurityPolicy, evaluateCapabilityRequest, mergeConstraints } from "./policy.ts";
import { ExecutionRunner, RunnerUnavailableError, getRunnerCapabilities } from "./runner.ts";
import { createJsonGrantStore } from "./store.ts";
import { RunnerPiStdioTransport } from "./stdio-transport.ts";
import { createJsonlAuditSink } from "./audit.ts";
import { principalFingerprint, resourceFingerprint } from "./resources.ts";

function request(overrides: Partial<Parameters<CapabilityBroker["authorize"]>[0]> = {}) {
  return {
    capability: "process.exec" as const,
    operation: "execute",
    principal: createSystemPrincipal({
      projectId: "project-a",
      projectPath: "C:/project-a",
      sessionId: "session-a",
      chain: [{ kind: "user", id: "user-a" }, { kind: "project", id: "project-a" }]
    }),
    resource: { kind: "command" as const, executable: "node", arguments: ["--version"], cwd: "C:/project-a" },
    ...overrides
  };
}

test("long browser workflows keep their one-hour budget without expanding other capabilities", () => {
  const policy = createDefaultSecurityPolicy();
  assert.equal(mergeConstraints(policy, request({ capability: "browser.control", constraints: { timeoutMs: 3660000 } })).timeoutMs, 3660000);
  assert.equal(mergeConstraints(policy, request({ constraints: { timeoutMs: 3660000 } })).timeoutMs, 600000);
  assert.equal(mergeConstraints(policy, request({ capability: "browser.control", constraints: { timeoutMs: 1000 } })).timeoutMs, 1000);
});

test("an explicit allow grant can override the default ask decision", () => {
  const policy = createDefaultSecurityPolicy(["C:/project-a"]);
  const principal = request().principal;
  const broker = new CapabilityBroker({ policy });
  assert.equal(broker.authorize(request()).effect, "ask");
  broker.addGrant({ scope: "session", effect: "allow", capability: "process.exec", principalId: "user-a", sessionId: principal.sessionId, reason: "test" });
  assert.equal(broker.authorize(request()).effect, "allow");
});

test("hard deny cannot be overridden by a grant", () => {
  const policy = createDefaultSecurityPolicy();
  const broker = new CapabilityBroker({ policy });
  broker.addGrant({ scope: "permanent", effect: "allow", capability: "system.modify", principalId: "*" });
  assert.equal(broker.authorize({ ...request(), capability: "system.modify", resource: { kind: "generic", value: "system" } }).effect, "deny");
});

test("once grants are consumed after one approval", () => {
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy(["C:/project-a"]) });
  const first = request();
  broker.addGrant({ scope: "once", effect: "allow", capability: "process.exec", principalId: "user-a", requestId: first.principal.requestId });
  assert.equal(broker.authorize(first).effect, "allow");
  assert.equal(broker.authorize({ ...first, principal: { ...first.principal, requestId: "next-request" } }).effect, "ask");
});

test("project root rejects relative traversal", () => {
  const policy = createDefaultSecurityPolicy(["C:/project-a"]);
  const result = evaluateCapabilityRequest({
    ...request(),
    capability: "fs.read",
    resource: { kind: "path", path: "../outside.txt", access: "read" }
  }, { policy });
  assert.equal(result.effect, "deny");
});

test("runner rejects a cwd outside its constrained roots", async () => {
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy(["C:/project-a"]) });
  const runner = new ExecutionRunner(broker);
  await assert.rejects(() => runner.run({ executable: process.execPath, cwd: "C:/outside", constraints: { roots: ["C:/project-a"] } }), SecurityAuthorizationError);
});

test("runner can execute an explicitly granted command", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-security-"));
  try {
    const principal = createSystemPrincipal({ projectId: root, projectPath: root, sessionId: "test-session", chain: [{ kind: "user", id: "user-a" }] });
    const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([root]) });
    broker.addGrant({ scope: "session", effect: "allow", capability: "process.exec", principalId: "user-a", sessionId: "test-session" });
    const result = await new ExecutionRunner(broker).run({ executable: process.execPath, arguments: ["-e", "process.stdout.write(JSON.stringify({ managed: process.env.PINORY_RUNNER_MANAGED, backend: process.env.PINORY_RUNNER_BACKEND, required: process.env.PINORY_REQUIRE_RUNNER }))"], cwd: root, principal, constraints: { roots: [root], timeoutMs: 5000 } });
    assert.equal(result.code, 0);
    assert.deepEqual(JSON.parse(result.stdout), { managed: "1", backend: "restricted-local", required: "1" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runner reports the platform lifecycle backend instead of claiming strict isolation", () => {
  const capabilities = getRunnerCapabilities();
  const restricted = capabilities.find((item) => item.backend === "restricted-local");
  assert.ok(restricted);
  assert.equal(restricted.enforced.includes("process-tree-cleanup"), true);
  const strict = capabilities.find((item) => item.backend === "isolated-strict");
  assert.equal(typeof strict?.available, "boolean");
});

test("strict policy keeps the isolated runner selected during constraint merging", () => {
  const policy = createDefaultSecurityPolicy();
  policy.runner = { defaultBackend: "isolated-strict" };
  const merged = mergeConstraints(policy, request());
  assert.equal(merged.runner, "isolated-strict");
  for (const runner of ["local", "restricted-local", "linux-cgroup", "linux-namespace"] as const) {
    assert.equal(mergeConstraints(policy, request({ constraints: { runner } })).runner, "isolated-strict");
  }
});

test("unavailable strict backends fail closed after authorization", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-strict-") );
  try {
    const principal = createSystemPrincipal({ projectId: root, projectPath: root, sessionId: "strict-session", chain: [{ kind: "user", id: "user-a" }] });
    const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([root]) });
    broker.addGrant({ scope: "session", effect: "allow", capability: "process.exec", principalId: "user-a", sessionId: "strict-session" });
    await assert.rejects(
      () => new ExecutionRunner(broker).run({ executable: process.execPath, arguments: ["-e", "process.stdout.write('must-not-run')"], cwd: root, principal, constraints: { roots: [root], runner: "windows-sandbox" } }),
      (error: unknown) => error instanceof RunnerUnavailableError && error.backend === "windows-sandbox"
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runner stdio transport forwards JSONL and terminates the managed worker", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-stdio-"));
  let transport: RunnerPiStdioTransport | undefined;
  let echoTimeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const principal = createSystemPrincipal({ projectId: root, projectPath: root, sessionId: "stdio-session", chain: [{ kind: "user", id: "user-a" }] });
    const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([root]) });
    broker.addGrant({ scope: "session", effect: "allow", capability: "mcp.connect", principalId: "user-a", sessionId: "stdio-session" });
    const authorization = broker.authorize({
      capability: "mcp.connect",
      operation: "stdio.start",
      principal,
      resource: { kind: "command", executable: process.execPath, cwd: root },
      constraints: { roots: [root], timeoutMs: 5000 }
    });
    assert.equal(authorization.effect, "allow");
    transport = new RunnerPiStdioTransport({
      broker,
      projectDir: root,
      command: process.execPath,
      args: ["-e", "process.stderr.write('fixture-stderr\\n'); process.stdin.on('data', chunk => process.stdout.write(chunk));"],
      cwd: root,
      authorization: { request: {
        capability: "mcp.connect", operation: "stdio.start", principal,
        resource: { kind: "command", executable: process.execPath, cwd: root },
        constraints: { roots: [root], timeoutMs: 5000 }
      }, result: authorization },
      constraints: { roots: [root], timeoutMs: 5000 },
      maxMessageBytes: 1024
    });
    const messages: unknown[] = [];
    await transport.start();
    const echoed = new Promise<void>((resolveEcho, rejectEcho) => {
      echoTimeout = setTimeout(() => rejectEcho(new Error("Managed worker did not echo JSONL")), 5000);
      transport!.onMessage(message => { messages.push(message); clearTimeout(echoTimeout); resolveEcho(); });
    });
    await Promise.all([transport.send({ jsonrpc: "2.0", id: 1, method: "fixture" } as never), echoed]);
    assert.deepEqual(messages, [{ jsonrpc: "2.0", id: 1, method: "fixture" }]);
    await assert.rejects(() => transport!.send({ jsonrpc: "2.0", id: 2, method: "x", params: { value: "x".repeat(2000) } } as never), /configured limit/);
    const pid = transport.pid;
    assert.equal(typeof pid, "number");
    await transport.close();
    assert.equal(transport.pid, undefined);
    if (process.platform === "win32") assert.throws(() => process.kill(pid!, 0), { code: "ESRCH" });
  } finally {
    clearTimeout(echoTimeout);
    await transport?.close();
    // Process death and Windows releasing directory handles can be separated
    // by a few milliseconds; the PID assertion above still verifies termination.
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("runner stdio transport rejects unavailable strict backends before spawning", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-stdio-strict-"));
  try {
    const principal = createSystemPrincipal({ projectId: root, projectPath: root, sessionId: "strict-stdio-session", chain: [{ kind: "user", id: "user-a" }] });
    const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([root]) });
    broker.addGrant({ scope: "session", effect: "allow", capability: "mcp.connect", principalId: "user-a", sessionId: "strict-stdio-session" });
    const authorization = broker.authorize({
      capability: "mcp.connect", operation: "stdio.start", principal,
      resource: { kind: "command", executable: process.execPath, cwd: root },
      constraints: { roots: [root], runner: "windows-sandbox" }
    });
    assert.equal(authorization.effect, "allow");
    const transport = new RunnerPiStdioTransport({
      broker, projectDir: root, command: process.execPath,
      args: ["-e", "process.exit(0)"], cwd: root,
      authorization: { request: authorization.snapshot.request, result: authorization },
      constraints: { roots: [root], runner: "windows-sandbox" }
    });
    await assert.rejects(() => transport.start(), (error: unknown) => error instanceof RunnerUnavailableError && error.backend === "windows-sandbox");
    assert.equal(transport.pid, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("approval queue converts a user approval into a scoped grant", async () => {
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy(["C:/project-a"]) });
  const queue = new ApprovalQueue(broker, 5000);
  const pendingResult = queue.request(request());
  const pending = queue.list();
  assert.equal(pending.length, 1);
  queue.approve(pending[0].id, "session");
  assert.equal((await pendingResult).effect, "allow");
  assert.equal(queue.list().length, 0);
});

function taskRequest(taskId: string, kind: "app" | "plugin" = "app") {
  return request({
    capability: "task.run",
    operation: "task.run",
    source: kind,
    resource: { kind: "task", task: taskId },
    principal: createSystemPrincipal({
      projectId: "project-a", projectPath: "C:/project-a", sessionId: "session-a", taskId,
      chain: [{ kind: "project", id: "project-a" }, { kind, id: "scheduler", version: "1" },
        { kind: "session", id: "session-a" }, { kind: "task-run", id: `run-${taskId}` }]
    }),
    constraints: { roots: ["C:/project-a"], runner: "restricted-local" }
  });
}

for (const kind of ["app", "plugin"] as const) {
  for (const capability of ["task.run", "task.schedule"] as const) {
    test(`${kind} project ${capability} approval covers new tasks and survives restart`, async () => {
      const root = mkdtempSync(join(tmpdir(), "pinory-task-grant-"));
      try {
        const store = createJsonGrantStore(join(root, "grants.json"));
        const broker = new CapabilityBroker({ grantStore: store });
        const queue = new ApprovalQueue(broker, 5000);
        const first = { ...taskRequest("first", kind), capability, operation: capability };
        const pending = queue.request(first);
        queue.approve(queue.list()[0].id, "project");
        assert.equal((await pending).effect, "allow");
        assert.equal(broker.listGrants()[0].resourcePattern, "*");
        const second = { ...taskRequest("second", kind), capability, operation: capability, summary: "A different task prompt",
          principal: { ...taskRequest("second", kind).principal, sessionId: "session-b",
            chain: [{ kind: "project" as const, id: "project-a" }, { kind, id: "scheduler", version: "1" },
              { kind: "session" as const, id: "session-b" }, { kind: "task-run" as const, id: "another-run" }] } };
        assert.equal((await queue.request(second)).effect, "allow");
        assert.equal(queue.list().length, 0);
        const restarted = new CapabilityBroker({ grantStore: store });
        assert.equal(restarted.authorize(second).effect, "allow");
        assert.equal(restarted.revokeGrant(restarted.listGrants()[0].id), true);
        assert.equal(restarted.authorize(second).effect, "ask");
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
  }
}

test("project task approval preserves project, source, operation and execution boundaries", async () => {
  const broker = new CapabilityBroker();
  const queue = new ApprovalQueue(broker, 5000);
  const first = taskRequest("first");
  const pending = queue.request(first);
  queue.approve(queue.list()[0].id, "project");
  await pending;
  const second = taskRequest("second");
  assert.equal(broker.authorize(second).effect, "allow");
  for (const changed of [
    { ...second, principal: { ...second.principal, projectId: "project-b" } },
    { ...second, source: "plugin" },
    taskRequest("second", "plugin"),
    { ...second, principal: { ...second.principal, chain: [{ kind: "project" as const, id: "project-a" }, { kind: "app" as const, id: "other-app" }] } },
    { ...second, principal: { ...second.principal, chain: [{ kind: "project" as const, id: "project-a" }, { kind: "app" as const, id: "scheduler", version: "2" }] } },
    { ...second, capability: "task.schedule" as const },
    { ...second, operation: "task.delete" },
    { ...second, constraints: { ...second.constraints, runner: "isolated-strict" as const } },
    { ...second, constraints: { ...second.constraints, roots: ["C:/"] } },
    { ...second, resource: { kind: "command" as const, executable: "node", arguments: ["-e", "console.log(123)"] } },
    { ...second, capability: "fs.write" as const, resource: { kind: "path" as const, path: "C:/project-a/output.txt" } },
    { ...second, capability: "secret.use" as const, resource: { kind: "secret" as const, provider: "vault", reference: "key" } }
  ]) assert.notEqual(broker.authorize(changed).effect, "allow", JSON.stringify(changed));
  assert.equal(broker.authorize({ ...second, capability: "net.connect", resource: { kind: "network", host: "example.test" } }).effect, "deny");
  const denied = broker.getPolicy();
  denied.hardDeny.push("task.run");
  broker.setPolicy(denied);
  assert.equal(broker.authorize(second).effect, "deny");
});

test("explicit single-task project grants retain their declared target", () => {
  const broker = new CapabilityBroker();
  const first = taskRequest("first");
  broker.addGrant({
    scope: "project", effect: "allow", capability: first.capability,
    principalId: "project-a", projectId: "project-a", operation: first.operation,
    resourceKind: "task", resourcePattern: "first",
    principalFingerprint: principalFingerprint(first), resourceFingerprint: resourceFingerprint(first)
  });
  assert.equal(broker.authorize(first).effect, "allow");
  assert.equal(broker.authorize(taskRequest("second")).effect, "ask");
});

for (const scope of ["once", "task", "session"] as const) {
  test(`${scope} task approvals remain limited to the approved request or task`, async () => {
    const broker = new CapabilityBroker();
    const queue = new ApprovalQueue(broker, 5000);
    const first = taskRequest("first");
    const pending = queue.request(first);
    queue.approve(queue.list()[0].id, scope);
    assert.equal((await pending).effect, "allow");
    assert.equal(broker.authorize(taskRequest("second")).effect, "ask");
    assert.equal(broker.authorize(first).effect, scope === "once" ? "ask" : "allow");
    if (scope === "session") assert.equal(broker.authorize({ ...first, principal: { ...first.principal, sessionId: "session-b" } }).effect, "ask");
  });
}

test("project command and file approvals still bind the full target and arguments", async () => {
  for (const first of [request(), request({ capability: "fs.write", resource: { kind: "path", path: "C:/project-a/first.txt", access: "write" } })]) {
    const broker = new CapabilityBroker();
    const queue = new ApprovalQueue(broker, 5000);
    const pending = queue.request(first);
    queue.approve(queue.list()[0].id, "project");
    await pending;
    assert.equal(broker.authorize(first).effect, "allow");
    const resource = first.resource?.kind === "command" ? { ...first.resource, arguments: ["-e", "console.log(123)"] }
      : { kind: "path" as const, path: "C:/project-a/second.txt", access: "write" as const };
    assert.equal(broker.authorize({ ...first, resource }).effect, "ask");
  }
});

test("duplicate approvals share one pending request and both callers resume", async () => {
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy(["C:/project-a"]) });
  const queue = new ApprovalQueue(broker, 5000);
  const first = queue.request(request());
  const second = queue.request(request());
  assert.equal(queue.list().length, 1);
  queue.approve(queue.list()[0].id, "once");
  assert.equal((await first).effect, "allow");
  assert.equal((await second).effect, "allow");
});

test("expired approval rejects the waiting operation and is removed from the UI queue", async () => {
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy(["C:/project-a"]) });
  const queue = new ApprovalQueue(broker, 10);
  const pending = queue.request(request());
  await assert.rejects(pending, /审批超时/);
  assert.equal(queue.list().length, 0);
});

test("approval summaries redact secrets and keep full command scope", () => {
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy(["C:/project-a"]) });
  const queue = new ApprovalQueue(broker, 5000);
  void queue.request(request({
    resource: { kind: "command", executable: "node", arguments: ["--token=top-secret", "--version"], cwd: "C:/project-a" },
    sensitiveValues: ["top-secret"]
  })).catch(() => {});
  const summary = queue.list()[0].request;
  assert.equal(summary.sensitiveValues, undefined);
  assert.deepEqual(summary.resource, { kind: "command", executable: "node", arguments: ["--token=[REDACTED]", "--version"], cwd: "C:/project-a" });
});

test("approval summaries redact arbitrary sensitive values embedded in commands", () => {
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy(["C:/project-a"]) });
  const queue = new ApprovalQueue(broker, 5000);
  void queue.request(request({
    resource: { kind: "command", executable: "node --header Authorization=sk-live-value", cwd: "C:/project-a" },
    sensitiveValues: ["sk-live-value"]
  })).catch(() => {});
  const summary = queue.list()[0].request;
  assert.equal(JSON.stringify(summary).includes("sk-live-value"), false);
  assert.match(summary.resource?.kind === "command" ? summary.resource.executable : "", /REDACTED/);
});

test("approval summaries expose the actual decision reason with secrets redacted", async () => {
  const policy = createDefaultSecurityPolicy(["C:/project-a"]);
  policy.rules.push({ id: "ask-special", effect: "ask", capability: "process.exec", reason: "确认 special-private-value" });
  const queue = new ApprovalQueue(new CapabilityBroker({ policy }), 5000);
  const pending = queue.request(request({ sensitiveValues: ["special-private-value"] }));
  const summary = queue.list()[0];
  assert.match(summary.decisionReason, /确认.*REDACTED/);
  assert.equal(JSON.stringify(summary).includes("special-private-value"), false);
  queue.deny(summary.id);
  assert.equal((await pending).effect, "deny");
});

test("aborting an approval removes it and does not resume the operation", async () => {
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy(["C:/project-a"]) });
  const queue = new ApprovalQueue(broker, 5000);
  const controller = new AbortController();
  const pending = queue.request(request(), 5000, controller.signal);
  assert.equal(queue.list().length, 1);
  controller.abort();
  await assert.rejects(pending, /审批已取消/);
  assert.equal(queue.list().length, 0);
});

test("denying an approval emits a denied audit event", async () => {
  const events: string[] = [];
  const broker = new CapabilityBroker({
    policy: createDefaultSecurityPolicy(["C:/project-a"]),
    audit: (event) => events.push(event.type)
  });
  const queue = new ApprovalQueue(broker, 5000);
  const pending = queue.request(request());
  queue.deny(queue.list()[0].id);
  assert.equal((await pending).effect, "deny");
  assert.equal(events.includes("denied"), true);
});

test("grant store persists and restores grants", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-grants-"));
  try {
    const file = join(root, "grants.json");
    const store = createJsonGrantStore(file);
    const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy(), grantStore: store });
    const grant = broker.addGrant({ scope: "installation", effect: "allow", capability: "fs.read", principalId: "user-a" });
    assert.equal(new CapabilityBroker({ grantStore: store }).listGrants()[0].id, grant.id);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("temporary approvals stay in memory while project grants survive restart", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-temporary-grants-"));
  try {
    const file = join(root, "grants.json");
    const store = createJsonGrantStore(file);
    const broker = new CapabilityBroker({ grantStore: store });
    for (const scope of ["once", "session", "task"] as const) broker.addGrant({ scope, effect: "allow", capability: "fs.read", principalId: "user-a" });
    assert.equal(broker.listGrants().length, 3);
    assert.equal(existsSync(file), false);
    const project = broker.addGrant({ scope: "project", effect: "allow", capability: "fs.read", principalId: "user-a", projectId: root });
    assert.deepEqual(store.load().map(grant => grant.id), [project.id]);
    assert.deepEqual(new CapabilityBroker({ grantStore: store }).listGrants().map(grant => grant.id), [project.id]);
    // Older versions wrote session/once/task records to disk. Never resurrect those.
    store.save(broker.listGrants());
    assert.deepEqual(new CapabilityBroker({ grantStore: store }).listGrants().map(grant => grant.id), [project.id]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("audit sink recovers after its directory is removed", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-audit-recovery-"));
  const directory = join(root, "logs");
  const file = join(directory, "audit.jsonl");
  try {
    const broker = new CapabilityBroker({ audit: createJsonlAuditSink(file) });
    broker.authorize(request());
    rmSync(directory, { recursive: true, force: true });
    broker.authorize(request());
    assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
