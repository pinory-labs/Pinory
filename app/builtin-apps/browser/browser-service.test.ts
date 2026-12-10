import { flushSecurityAuditLogs } from "../../core/security/audit.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { collectMcpServerPlans } from "../../core/mcp-plan.ts";
import { browserTools, browserRoot, createBrowserToolCatalog } from "./plan.ts";
import { checkAppValue } from "../../core/apps/validation.ts";
import { RfbClientFilter } from "./rfb-input-filter.ts";
import { DisplayTickets } from "./display-tickets.ts";
import { browserCall, browserAccountCapabilities, browserRuntimeCapabilities, revokeBrowserPlugin, authorizeBrowser, resolveBrowserWorkflowSource } from "./service.ts";
import { withSecurityContext } from "../../core/security/context.ts";
import { getSecurityRuntime } from "../../core/security/runtime.ts";
import { writeProjectRuntimeSettings } from "../../core/project-settings.ts";
import { extensionDataPath } from "../../../resources/extension-runtime/extension-data.ts";
import { RunnerUnavailableError } from "../../core/security/runner.ts";

test("account validation reuses an unchanged catalog and picks up replaced tool declarations", () => {
  const root = mkdtempSync(join(tmpdir(), "browser-catalog-"));
  try {
    const file = join(root, "tools.json");
    const current = browserTools().find(t => t.name === "account_save")!;
    const old = structuredClone(current);
    delete (old.inputSchema as { properties: Record<string, unknown> }).properties.obscuraStealth;
    const args = { accountId: "fixture", mode: "obscura", obscuraStealth: false, confirm: true };
    writeFileSync(file, JSON.stringify([old]));
    const read = createBrowserToolCatalog(file), initial = read();
    assert.throws(() => checkAppValue(args, initial[0]!.inputSchema));
    assert.equal(read(), initial);
    writeFileSync(file, JSON.stringify([current]));
    const updated = read();
    assert.doesNotThrow(() => checkAppValue(args, updated[0]!.inputSchema));
    assert.throws(() => checkAppValue({ ...args, unlisted: true }, updated[0]!.inputSchema));
    assert.equal(read(), updated);
    writeFileSync(file, "{");
    assert.throws(read);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("browser SDK rejects hidden Worker options before approval or process startup", async () => {
  const root = mkdtempSync(join(tmpdir(), "browser-input-boundary-"));
  try {
    for (const extra of [{ transientAccount: { browserPath: "untrusted" } }, { resolvedAccount: { browserPath: "untrusted" } }, { sessionOwner: "forged" }, { disposable: true }]) {
      await assert.rejects(browserCall(root, "browser_launch", { session: "fixture", confirm: true, ...extra }), { code: "BROWSER_TOOL_ARGUMENTS_INVALID" });
    }
    await assert.rejects(browserCall(root, "account_list", { accountScope: "project-only" }), { code: "BROWSER_TOOL_ARGUMENTS_INVALID" });
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("browser authorization inherits the parent timeout and resource limits", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-limits-"));
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "off" });
    const authorization = await withSecurityContext({ projectDir: root, constraints: { timeoutMs: 1000, maxMemoryBytes: 100000000, maxProcesses: 20, network: "deny" } },
      () => authorizeBrowser(root, "workflow_replay", {}));
    const limits = authorization.result.snapshot.effectiveConstraints;
    assert.equal(limits.timeoutMs, 1000); assert.equal(limits.maxMemoryBytes, 100000000);
    assert.equal(limits.maxProcesses, 20); assert.equal(limits.network, "deny");
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("browser App tools have ordinary MCP discovery and complete schemas", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-contract-"));
  try {
    const agent = join(root, "agent"); mkdirSync(agent);
    mkdirSync(join(root, ".pi"), { recursive: true });
    writeFileSync(join(root, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { "pinory-browser": { enabled: true } } } }), "utf8");
    const plans = await collectMcpServerPlans({ cwd: root, agentDir: agent, settingsManager: SettingsManager.create(root, agent, { projectTrusted: true }) });
    const browser = plans.filter(p => p.extensionKind === "app" && p.pluginId === "pinory-browser" && p.serverName === "browser"); assert.equal(browser.length, 1);
    assert.equal(browser[0]!.toolPrefix, "mcp__app__pinory_browser__browser__");
    // Credential access is inherited from the current Agent execution
    // context.  The browser plugin does not need a manifest declaration to
    // receive a broker identity; `secret.use` remains the authorization gate.
    assert.equal(browser[0]!.secrets, undefined);
    const tools = browserTools();
    assert.equal(tools.length, 59);
    assert.equal(new Set(tools.map(tool => tool.name)).size, tools.length);
    for (const tool of tools) {
      const schema = tool.inputSchema as { type?: string; required?: string[]; properties?: Record<string, unknown> };
      assert.equal(schema.type, "object", tool.name);
      assert.ok(tool.description?.trim(), tool.name);
      for (const field of schema.required ?? []) assert.ok(Object.hasOwn(schema.properties ?? {}, field), `${tool.name}.${field}`);
    }
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});
test("RFB fragmented stream blocks keyboard/clipboard/resize, forces shared ClientInit, and checks each lease", () => {
  let input = false; const filter = new RfbClientFilter(() => input);
  const hello = Buffer.from("RFB 003.008\n\x01\x00", "binary");
  assert.deepEqual(filter.feed(hello.subarray(0, 13)), hello.subarray(0, 13));
  assert.deepEqual(filter.feed(hello.subarray(13)), Buffer.from([1]));
  for (const type of [4, 5, 6, 251, 255]) {
    const lengths: Record<number, number> = { 4: 8, 5: 6, 6: 8, 251: 8, 255: 12 };
    const message = Buffer.alloc(lengths[type]!); message[0] = type;
    assert.equal(filter.feed(message.subarray(0, 2)).length, 0); assert.equal(filter.feed(message.subarray(2)).length, 0);
    input = true; assert.deepEqual(filter.feed(message), message); input = false;
  }
  const update = Buffer.alloc(10); update[0] = 3; assert.deepEqual(filter.feed(update), update);
  const oversized = Buffer.alloc(8); oversized[0] = 6; oversized.writeInt32BE(-262145, 4);
  assert.throws(() => filter.feed(oversized), /too large/);
  const unknown = new RfbClientFilter(() => true); unknown.feed(hello); assert.throws(() => unknown.feed(Buffer.from([99])), /unknown/);
});
test("display tickets expire after 30 seconds, are single use, and cannot cross projects", () => {
  const tickets = new DisplayTickets(), viewer = { id: "server-viewer", projectDir: "/one", session: "default", generation: 0, expires: Date.now() + 300000 };
  const first = tickets.mint(viewer), consumed = tickets.consume(first, "/one");
  assert.equal(consumed.id, viewer.id); assert.equal(consumed.expires, viewer.expires); assert.throws(() => tickets.consume(first));
  const second = tickets.mint(viewer); assert.throws(() => tickets.consume(second, "/two"));
  const third = tickets.mint(viewer), now = Date.now; Date.now = () => now() + 30001;
  try { assert.throws(() => tickets.consume(third), /失效/); } finally { Date.now = now; }
});
test("multi-project host callers use explicit paths, corrupt leases fail closed, and epochs reject stale results", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-scope-"));
  const paths = await import(pathToFileURL(join(browserRoot, "lib/paths.mjs")).href);
  const control = await import(pathToFileURL(join(browserRoot, "lib/manual-control.mjs")).href);
  try {
    for (const name of ["one", "two"]) {
      mkdirSync(join(root, name), { recursive: true });
      await paths.withBrowserContext({ projectDir: join(root, name) }, async () => {
        const epoch = control.assertAgentControl("same");
        control.acquireManualControl("same", name); assert.throws(() => control.assertAgentControl("same"), /manual/);
        control.releaseManualControl("same", name); assert.throws(() => control.assertAgentControl("same", epoch), /changed/);
        const file = join(paths.paths.controlDir, "same.json"); writeFileSync(file, "broken"); assert.throws(() => control.assertAgentControl("same"), /unreadable/);
      });
    }
    assert.notEqual(paths.browserPathsFor(join(root, "one")).runtimesFile, paths.browserPathsFor(join(root, "two")).runtimesFile);
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});
test("plugin.load approval never grants browser.control and revocation cancels pending browser operations", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-policy-"));
  try {
    const plugin = join(root, ".pi/extensions/caller"); mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ id: "caller", name: "测试插件", version: "1" }));
    writeProjectRuntimeSettings(root, { approvalMode: "manual" });
    writeFileSync(join(root, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { caller: { enabled: true } } } }));
    const runtime = getSecurityRuntime(root);
    runtime.broker.addGrant({ effect: "allow", scope: "permanent", capability: "plugin.load", principalId: "*" });
    const call = browserCall(root, "browser_environment", {}, { extensionId: "caller" });
    const rejected = assert.rejects(call, /取消/);
    await new Promise(r => setTimeout(r, 10)); assert.equal(runtime.approvals.list()[0]?.request.capability, "browser.control");
    revokeBrowserPlugin(root, "caller"); await rejected; assert.equal(runtime.approvals.list().length, 0);
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("workflow hashes are stable across formatting and wrong hashes fail before Worker startup", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-hash-"));
  try {
    const skillRoot = join(root, ".pi/skills/hash-fixture/references"); mkdirSync(skillRoot, { recursive: true });
    const source = { version: 1, name: "hash-fixture", steps: [{ id: "pause", type: "wait", milliseconds: 1 }] };
    writeFileSync(join(skillRoot, "workflow.json"), JSON.stringify(source));
    const paths = await import(pathToFileURL(join(browserRoot, "lib/paths.mjs")).href);
    const workflow = await import(pathToFileURL(join(browserRoot, "lib/workflow.mjs")).href);
    const inspect = () => paths.withBrowserContext({ projectDir: root }, () => workflow.inspectWorkflowSkill({ skill: "hash-fixture", skillScope: "project" }));
    const first = inspect(); assert.equal(first.valid, true);
    writeFileSync(join(skillRoot, "workflow.json"), JSON.stringify(source, null, 2));
    assert.equal(inspect().workflowHash, first.workflowHash);
    await assert.rejects(authorizeBrowser(root, "workflow_replay", { skill: "hash-fixture", skillScope: "project", workflowHash: "0".repeat(64) }), /hash/);
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("Core transfers only the validated project Skill workflow to the isolated Worker", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-source-transfer-"));
  try {
    const directory = join(root, ".pi", "skills", "source-transfer", "references");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "workflow.json"), JSON.stringify({
      version: 1, name: "source-transfer", parameters: {}, steps: [], outputs: {}
    }));
    const paths = await import(pathToFileURL(join(browserRoot, "lib", "paths.mjs")).href);
    const workflow = await import(pathToFileURL(join(browserRoot, "lib", "workflow.mjs")).href);
    const inspected = paths.withBrowserContext({ projectDir: root }, () =>
      workflow.inspectWorkflowSkill({ skill: "source-transfer", skillScope: "project" }));
    const source = await resolveBrowserWorkflowSource(root, "workflow_replay", {
      skill: "source-transfer",
      skillScope: "project",
      workflowHash: inspected.workflowHash
    });
    assert.deepEqual(source, {
      skill: "source-transfer",
      skillScope: "project",
      workflowFile: "references/workflow.json",
      workflowHash: inspected.workflowHash,
      raw: JSON.stringify({ version: 1, name: "source-transfer", parameters: {}, steps: [], outputs: {} })
    });
    assert.equal(Object.hasOwn(source, "resolvedPath"), false);
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("verified Skill provenance does not mutate its parent context", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-provenance-"));
  try {
    const skill = join(root, ".pi/skills/sample/references"); mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "workflow.json"), JSON.stringify({ version: 1, name: "sample", steps: [{ id: "pause", type: "wait", milliseconds: 1 }] }));
    writeProjectRuntimeSettings(root, { approvalMode: "off" });
    const paths = await import(pathToFileURL(join(browserRoot, "lib/paths.mjs")).href);
    const workflow = await import(pathToFileURL(join(browserRoot, "lib/workflow.mjs")).href);
    const inspected = paths.withBrowserContext({ projectDir: root }, () => workflow.inspectWorkflowSkill({ skill: "sample", skillScope: "project" }));
    const chain = [{ kind: "project" as const, id: root }];
    const auth = await withSecurityContext({ projectDir: root, chain }, () => authorizeBrowser(root, "workflow_replay", { skill: "sample", skillScope: "project", workflowHash: inspected.workflowHash }));
    assert.equal(chain.length, 1); assert.equal(auth.request.principal.chain.at(-1)?.kind, "skill");
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("workflow resume reads the unified plugin data directory and never falls back to the old directory", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-resume-path-"));
  try {
    const skill = join(root, ".pi/skills/sample/references"); mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "workflow.json"), JSON.stringify({ version: 1, name: "sample", steps: [] }));
    writeProjectRuntimeSettings(root, { approvalMode: "off" });
    const paths = await import(pathToFileURL(join(browserRoot, "lib/paths.mjs")).href);
    const workflow = await import(pathToFileURL(join(browserRoot, "lib/workflow.mjs")).href);
    const inspected = paths.withBrowserContext({ projectDir: root }, () => workflow.inspectWorkflowSkill({ skill: "sample", skillScope: "project" }));
    const runId = "a".repeat(32), run = { runId, session: "sample", source: { skill: "sample", skillScope: "project", workflowHash: inspected.workflowHash } };
    const runDir = join(extensionDataPath(root, "pinory-browser", "app"), "workflow-runs"); mkdirSync(runDir, { recursive: true });
    const runFile = join(runDir, `${runId}.json`); writeFileSync(runFile, JSON.stringify(run));
    const authorization = await authorizeBrowser(root, "workflow_resume", { runId });
    assert.equal(authorization.request.principal.chain.at(-1)?.kind, "skill");
    assert.equal(authorization.request.principal.chain.at(-1)?.fingerprint, inspected.workflowHash);
    rmSync(runFile);
    const oldRunDir = join(root, ".pi", "data", "pinory-browser", "workflow-runs"); mkdirSync(oldRunDir, { recursive: true });
    writeFileSync(join(oldRunDir, `${runId}.json`), JSON.stringify(run));
    await assert.rejects(authorizeBrowser(root, "workflow_resume", { runId }), { code: "ENOENT" });
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("browser operations obey their own denied capability before starting a Worker", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-deny-"));
  try {
    const broker = getSecurityRuntime(root).broker;
    broker.addGrant({ effect: "deny", scope: "project", projectId: root, capability: "browser.control", principalId: "*", resourceKind: "browser", resourcePattern: "*" });
    await assert.rejects(authorizeBrowser(root, "browser_open", {}));
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("global accounts reach the configured isolation backend without a separate scope prohibition", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-global-"));
  try {
    const { dockerAdapter } = await import("../../core/security/sandbox/docker.ts");
    let reachedBackend = false;
    t.mock.method(dockerAdapter, "start", async () => {
      reachedBackend = true;
      throw new RunnerUnavailableError("container", "controlled backend failure");
    });
    mkdirSync(join(root, ".pi"));
    writeFileSync(join(root, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { "pinory-browser": { enabled: true } } } }));
    writeProjectRuntimeSettings(root, { executionMode: "project-isolated", approvalMode: "off" });
    await assert.rejects(withSecurityContext({ projectDir: root, constraints: { runner: "windows-sandbox" } },
      () => browserCall(root, "account_list", { accountScope: "global" })),
      (error: unknown) => error instanceof RunnerUnavailableError && error.backend === "container");
    assert.equal(reachedBackend, true, "global account access must reach the ordinary isolation backend");
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("global registry mutations require local mode and cannot bypass inherited read-only constraints", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-global-policy-"));
  try {
    writeProjectRuntimeSettings(root, { executionMode: "project-isolated", approvalMode: "trusted" });
    assert.deepEqual(browserAccountCapabilities(root), { globalReadable: true, globalWritable: false });
    for (const name of ["account_save", "account_delete"]) {
      await assert.rejects(browserCall(root, name, { accountId: "default", accountScope: "global", ...(name === "account_save" ? { mode: "chrome" } : {}), confirm: true }), { code: "BROWSER_GLOBAL_ACCOUNT_READ_ONLY" });
    }
    writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "trusted" });
    assert.equal(browserAccountCapabilities(root).globalWritable, true);
    await assert.rejects(withSecurityContext({ projectDir: root, constraints: { globalAccess: "read" } }, () =>
      browserCall(root, "account_save", { accountId: "default", accountScope: "global", mode: "chrome", confirm: true })), { code: "BROWSER_GLOBAL_ACCOUNT_READ_ONLY" });
    await assert.rejects(withSecurityContext({ projectDir: root, constraints: { readOnly: true } }, () =>
      browserCall(root, "account_delete", { accountId: "default", accountScope: "global", confirm: true })), { code: "BROWSER_GLOBAL_ACCOUNT_READ_ONLY" });
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("browser installation and updates require local permission before starting any Worker", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-install-policy-"));
  try {
    writeProjectRuntimeSettings(root, { executionMode: "project-isolated", approvalMode: "off" });
    assert.equal(browserRuntimeCapabilities(root).canInstall, false);
    for (const name of ["browser_install", "fingerprint_install"]) {
      await assert.rejects(browserCall(root, name, { confirm: true }), { code: "BROWSER_RUNTIME_READ_ONLY" });
    }
    writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "off" });
    assert.equal(browserRuntimeCapabilities(root).canInstall, true);
    for (const constraints of [{ globalAccess: "read" as const }, { readOnly: true }, { runner: "container" as const }]) {
      await assert.rejects(withSecurityContext({ projectDir: root, constraints }, () =>
        browserCall(root, "browser_install", { confirm: true })), { code: "BROWSER_RUNTIME_READ_ONLY" });
    }
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});
