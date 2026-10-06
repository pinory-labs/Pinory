import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { collectMcpServerPlans } from "../mcp-plan.ts";
import { coreBrowserTools, browserRoot } from "./plan.ts";
import { RfbClientFilter } from "./rfb-input-filter.ts";
import { DisplayTickets } from "./display-tickets.ts";
import { browserCall, revokeBrowserPlugin, authorizeBrowser, assertLegacyBrowserDenies } from "./service.ts";
import { withSecurityContext } from "../security/context.ts";
import { getSecurityRuntime } from "../security/runtime.ts";
import { writeProjectRuntimeSettings } from "../project-settings.ts";
import { projectRoot } from "../paths.ts";

test("browser authorization inherits the parent timeout and resource limits", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-limits-"));
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "off" });
    const authorization = await withSecurityContext({ projectDir: root, constraints: { timeoutMs: 1000, maxMemoryBytes: 100000000, maxProcesses: 20, network: "deny" } },
      () => authorizeBrowser(root, "workflow_replay", {}));
    const limits = authorization.result.snapshot.effectiveConstraints;
    assert.equal(limits.timeoutMs, 1000); assert.equal(limits.maxMemoryBytes, 100000000);
    assert.equal(limits.maxProcesses, 20); assert.equal(limits.network, "deny");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("all 58 old schemas and qualified names survive disabling the browser plugin", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-contract-"));
  try {
    const agent = join(root, "agent"); mkdirSync(agent);
    const plans = await collectMcpServerPlans({ cwd: root, agentDir: agent, settingsManager: SettingsManager.create(root, agent, { projectTrusted: true }) });
    const browser = plans.filter(p => p.coreService === "browser"); assert.equal(browser.length, 1);
    assert.equal(browser[0]!.toolPrefix, "mcp__pi_browser_automation__browser__");
    const baseline = JSON.parse(readFileSync(join(projectRoot, "reports/browser-service-baseline-2026-10-06.json"), "utf8"));
    assert.deepEqual(coreBrowserTools().map(t => ({ name: t.name, inputSchema: t.inputSchema })), baseline.toolContracts);
  } finally { rmSync(root, { recursive: true, force: true }); }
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
    for (const name of ["one", "two"]) await paths.withBrowserContext({ projectDir: join(root, name) }, async () => {
      const epoch = control.assertAgentControl("same");
      control.acquireManualControl("same", name); assert.throws(() => control.assertAgentControl("same"), /manual/);
      control.releaseManualControl("same", name); assert.throws(() => control.assertAgentControl("same", epoch), /changed/);
      const file = join(paths.paths.controlDir, "same.json"); writeFileSync(file, "broken"); assert.throws(() => control.assertAgentControl("same"), /unreadable/);
    });
    assert.notEqual(paths.browserPathsFor(join(root, "one")).runtimesFile, paths.browserPathsFor(join(root, "two")).runtimesFile);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test("plugin.load approval never grants browser.control and revocation cancels pending browser operations", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-policy-"));
  try {
    const plugin = join(root, ".pi/extensions/caller"); mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ id: "caller", name: "测试插件", version: "1" }));
    writeFileSync(join(root, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { caller: { enabled: true } } }, pinory: { approvalMode: "manual" } }));
    const runtime = getSecurityRuntime(root);
    runtime.broker.addGrant({ effect: "allow", scope: "permanent", capability: "plugin.load", principalId: "*" });
    const call = browserCall(root, "browser_environment", {}, { pluginId: "caller" });
    const rejected = assert.rejects(call, /取消/);
    await new Promise(r => setTimeout(r, 10)); assert.equal(runtime.approvals.list()[0]?.request.capability, "browser.control");
    revokeBrowserPlugin(root, "caller"); await rejected; assert.equal(runtime.approvals.list().length, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("both production workflow hashes match the Skill and wrong hashes are rejected before Worker startup", async () => {
  const root = join(projectRoot, "userdata/pi-20260714"), skillRoot = join(root, ".pi/skills/weidian-price-update");
  const paths = await import(pathToFileURL(join(browserRoot, "lib/paths.mjs")).href);
  const workflow = await import(pathToFileURL(join(browserRoot, "lib/workflow.mjs")).href);
  const skill = readFileSync(join(skillRoot, "SKILL.md"), "utf8");
  for (const file of ["browser-workflow.json", "login-workflow.json"]) {
    const inspected = paths.withBrowserContext({ projectDir: root }, () => workflow.inspectWorkflowSkill({ skill: "weidian-price-update", skillScope: "project", workflowFile: `references/${file}` }));
    assert.equal(inspected.valid, true); assert.ok(skill.includes(inspected.workflowHash));
    await assert.rejects(authorizeBrowser(root, "workflow_replay", { skill: "weidian-price-update", skillScope: "project", workflowFile: `references/${file}`, workflowHash: "0".repeat(64) }), /hash/);
  }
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
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("explicit old alias denials survive migration without turning old allows into new browser grants", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-old-deny-"));
  try {
    const broker = getSecurityRuntime(root).broker;
    const grant = broker.addGrant({ effect: "deny", scope: "project", projectId: root, capability: "mcp.invoke", principalId: "*", resourceKind: "mcp", resourcePattern: "browser:browser_open" });
    assert.throws(() => assertLegacyBrowserDenies(root, "browser_open", []), /旧浏览器/);
    assertLegacyBrowserDenies(root, "browser_state", []);
    broker.revokeGrant(grant.id); assertLegacyBrowserDenies(root, "browser_open", []);
    broker.addGrant({ effect: "deny", scope: "project", projectId: root, capability: "mcp.invoke", principalId: "*", resourceKind: "mcp", resourcePattern: "calendar:*" });
    assertLegacyBrowserDenies(root, "browser_open", []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("strict global accounts fail before Worker creation instead of aliasing a project Profile", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-global-"));
  try {
    writeProjectRuntimeSettings(root, { executionProfile: "isolated-strict", approvalMode: "off" });
    await assert.rejects(browserCall(root, "account_list", { accountScope: "global" }), /全局 Profile/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
