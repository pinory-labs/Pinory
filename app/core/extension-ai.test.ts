import assert from "node:assert/strict";
import test, { after } from "node:test";
import { readFileSync, mkdtempSync, mkdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = mkdtempSync(join(tmpdir(), "pinory-extension-work-"));
process.env.PINORY_HOME = join(root, "home"); process.env.PINORY_CACHE_DIR = join(root, "cache");
const { startExtensionWork, readExtensionWork, cancelExtensionWork, captureExtensionOrigin, releaseExtensionOrigin, releaseExtensionViewOrigins } = await import("./extension-ai.ts");
const { withSecurityContext } = await import("./security/context.ts");
const { getRpcSession, startRpcSession, destroyAllRpcSessions } = await import("./rpc-manager.ts");
const { resolveSessionPath } = await import("./session-reader.ts");
const { createAgentProvider } = await import("../../tests/fixtures/agent-provider.ts");
const { setSourcePermission } = await import("./security/permission-settings.ts");
const { writeProjectRuntimeSettings } = await import("./project-settings.ts");

function installFixture(projectDir: string) {
  const dir = join(projectDir, ".pi/apps/fixture"); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "app.json"), JSON.stringify({ id: "fixture", name: "Fixture",
    mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost/mcp" } } },
    apps: [{ id: "main", label: "Fixture", entry: "ui.html", instanceScope: "project", server: "main", resourceUri: "ui://fixture/main.html" }] }));
  writeFileSync(join(dir, "ui.html"), "<html></html>");
  writeFileSync(join(projectDir, ".pi/settings.json"), JSON.stringify({ apps: { entries: { fixture: { enabled: true } } } }));
  writeProjectRuntimeSettings(projectDir, { executionMode: "host-unrestricted", approvalMode: "trusted" });
  setSourcePermission(projectDir, { kind: "app", id: "fixture" }, "agent-use", "allow");
}
installFixture(root);
after(async () => { await destroyAllRpcSessions(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
const owner = { projectDir: root, extensionKind: "app" as const, extensionId: "fixture", instanceId: "view-a" };
async function settled(projectDir: string, id: string, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const work = readExtensionWork(projectDir, id);
    if (["completed", "failed", "cancelled"].includes(work.status)) return work;
    assert.ok(Date.now() < deadline, JSON.stringify(work));
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
test("queued work cancels before creating a session and freezes a copy of its context", async () => {
  const projectDir = join(root, "project"); mkdirSync(projectDir);
  const context = { draft: "original" };
  const work = startExtensionWork({ projectDir, extensionKind: "app", extensionId: "fixture", text: "Do not run", context });
  context.draft = "changed";
  const cancelled = await cancelExtensionWork(projectDir, work.id);
  assert.equal(cancelled.status, "cancelled"); assert.deepEqual(cancelled.context, { draft: "original" });
  await new Promise(resolve => setTimeout(resolve, 100));
  const result = readExtensionWork(projectDir, work.id); assert.equal(result.status, "cancelled"); assert.equal(result.sessionId, work.sessionId); assert.ok(work.sessionId);
  assert.equal(getRpcSession(work.sessionId), undefined); assert.equal(await resolveSessionPath(work.sessionId, projectDir), null);
  assert.throws(() => readExtensionWork(join(root, "other"), work.id), /unavailable/);
});
test("invalid and oversized requests fail before acceptance", () => {
  for (const text of ["", " ", "x".repeat(100001)]) assert.throws(() => startExtensionWork({ projectDir: root, extensionId: "fixture", extensionKind: "plugin", text }), /Invalid/);
  for (const originId of ["", " ", 123] as unknown as string[]) assert.throws(() => startExtensionWork({ ...owner, originId, text: "reply" }), /retargeted/);
  for (const context of ["x".repeat(256001), { bigint: 1n }, () => {}]) assert.throws(() => captureExtensionOrigin({ ...owner, context }), /Invalid Agent context/);
  assert.throws(() => captureExtensionOrigin({ ...owner, sessionId: "" }), /Invalid Agent target/);
  assert.throws(() => captureExtensionOrigin({ ...owner, createSession: "yes" as unknown as boolean }), /Invalid Agent target/);
});

test("capturing has no session side effects and cancelled replies consume the original address once", async () => {
  const context = { selected: { path: "a.txt" } }, sessionId = randomUUID();
  const origin = captureExtensionOrigin({ ...owner, sessionId, createSession: true, context });
  context.selected.path = "b.txt";
  assert.equal(getRpcSession(sessionId), undefined); assert.equal(await resolveSessionPath(sessionId, root), null);
  const work = startExtensionWork({ ...owner, originId: origin.id, text: "reply" });
  assert.equal(work.sessionId, sessionId); assert.equal(work.originId, origin.id); assert.deepEqual(work.context, { selected: { path: "a.txt" } });
  assert.throws(() => startExtensionWork({ ...owner, originId: origin.id, text: "again" }), /unavailable/);
  await cancelExtensionWork(root, work.id);
});

test("origins bind extension kind, identity, project and view without being consumed by foreign calls", async () => {
  const origin = captureExtensionOrigin(owner);
  for (const other of [{ ...owner, extensionKind: "plugin" as const }, { ...owner, extensionId: "other" }, { ...owner, projectDir: join(root, "other") }, { ...owner, instanceId: "view-b" }, { ...owner, instanceId: undefined }]) {
    assert.throws(() => startExtensionWork({ ...other, originId: origin.id, text: "stolen" }), /unavailable/);
    assert.throws(() => releaseExtensionOrigin(other, origin.id), /unavailable/);
  }
  const work = startExtensionWork({ ...owner, originId: origin.id, text: "owned" });
  assert.equal(work.sessionId, origin.sessionId); await cancelExtensionWork(root, work.id);
});

test("captured destinations reject retargeting, context replacement and invalid text before consumption", async () => {
  const origin = captureExtensionOrigin(owner);
  for (const extra of [{ sessionId: "other" }, { createSession: true }, { context: {} }]) assert.throws(() => startExtensionWork({ ...owner, originId: origin.id, text: "reply", ...extra }), /retargeted/);
  assert.throws(() => startExtensionWork({ ...owner, originId: origin.id, text: "" }), /Invalid/);
  const work = startExtensionWork({ ...owner, originId: origin.id, text: "valid" }); await cancelExtensionWork(root, work.id);
});

test("abandoned and closed-view origins become unusable while other views retain their addresses", async () => {
  const released = captureExtensionOrigin(owner), closed = captureExtensionOrigin(owner);
  const otherOwner = { ...owner, instanceId: "view-b" }, retained = captureExtensionOrigin(otherOwner);
  releaseExtensionOrigin(owner, released.id); releaseExtensionViewOrigins(owner.instanceId);
  for (const origin of [released, closed]) assert.throws(() => startExtensionWork({ ...owner, originId: origin.id, text: "late" }), /unavailable/);
  const work = startExtensionWork({ ...otherOwner, originId: retained.id, text: "valid" }); await cancelExtensionWork(root, work.id);
});

test("backend captures inherit the initiating session only within their own project", async () => {
  const first = withSecurityContext({ projectDir: root, sessionId: "session-a" }, () => captureExtensionOrigin(owner));
  const work = withSecurityContext({ projectDir: root, sessionId: "session-b" }, () => startExtensionWork({ ...owner, originId: first.id, text: "late reply" }));
  assert.equal(work.sessionId, "session-a"); await cancelExtensionWork(root, work.id);
  const foreign = withSecurityContext({ projectDir: join(root, "foreign"), sessionId: "foreign-session" }, () => captureExtensionOrigin(owner));
  assert.notEqual(foreign.sessionId, "foreign-session"); releaseExtensionOrigin(owner, foreign.id);
});

test("existing-session capture requires an explicit or inherited same-project address", () => {
  assert.throws(() => captureExtensionOrigin({ ...owner, createSession: false }), /没有可用的目标会话/);
  assert.throws(() => withSecurityContext({ projectDir: join(root, "foreign"), sessionId: "foreign" },
    () => captureExtensionOrigin({ ...owner, createSession: false })), /没有可用的目标会话/);
  const origin = captureExtensionOrigin({ ...owner, sessionId: "explicit", createSession: false });
  assert.equal(origin.sessionId, "explicit"); releaseExtensionOrigin(owner, origin.id);
});

test("explicit new-session capture cannot inherit the initiating conversation", () => {
  const origin = withSecurityContext({ projectDir: root, sessionId: "initiating-session" },
    () => captureExtensionOrigin({ ...owner, createSession: true }));
  assert.notEqual(origin.sessionId, "initiating-session");
  releaseExtensionOrigin(owner, origin.id);
});

test("an existing-session target that is missing fails without creating or choosing another session", async () => {
  const sessionId = randomUUID(), origin = captureExtensionOrigin({ ...owner, sessionId });
  const work = startExtensionWork({ ...owner, originId: origin.id, text: "must not recreate" });
  const final = await settled(root, work.id); assert.equal(final.status, "failed"); assert.match(final.error!, /目标会话不存在/);
  assert.equal(final.sessionId, sessionId); assert.equal(getRpcSession(sessionId), undefined); assert.equal(await resolveSessionPath(sessionId, root), null);
});

test("real Agent creates the exact blank target, accepts a live unpersisted target and preserves delayed reply context", { timeout: 90000 }, async () => {
  const projectDir = join(root, "runtime"); mkdirSync(projectDir);
  installFixture(projectDir);
  const provider = await createAgentProvider(process.env.PINORY_HOME!);
  const { getSecurityRuntime, clearSecurityRuntime } = await import("./security/runtime.ts");
  getSecurityRuntime(projectDir).broker.addGrant({ effect: "allow", scope: "project", projectId: projectDir, principalId: "*", capability: "net.connect", resourceKind: "network", resourcePattern: "*" });
  const own = { ...owner, projectDir }, sessionId = randomUUID();
  try {
    const modelPath = join(process.env.PINORY_HOME!, ".pi/models.json");
    const config = JSON.parse(readFileSync(modelPath, "utf8"));
    config.providers.fixture.models.push({ ...config.providers.fixture.models[0], id: "editor" });
    writeFileSync(modelPath, JSON.stringify(config));
    const options = { ...own, sessionId, createSession: true, text: "first app message", context: { draft: "original" } };
    const work = startExtensionWork(options); options.text = "mutated"; options.sessionId = randomUUID(); options.context.draft = "changed";
    assert.equal(work.sessionId, sessionId);
    const final = await settled(projectDir, work.id, 60_000); assert.equal(final.status, "completed", final.error);
    assert.equal(getRpcSession(sessionId)?.sessionId, sessionId); assert.ok(existsSync((await resolveSessionPath(sessionId, projectDir))!));
    const userMessages = JSON.stringify(provider.requests.at(-1)?.messages.filter(message => message.role === "user"));
    assert.match(userMessages, /first app message/); assert.doesNotMatch(userMessages, /mutated|changed/);
    const appSession = { mode: "app" as const, key: "image-document" };
    const model = { provider: "fixture", modelId: "editor" };
    const appWork = startExtensionWork({ ...own, session: appSession, model, text: "edit document" });
    model.modelId = "fixture";
    const edited = await settled(projectDir, appWork.id);
    assert.equal(edited.status, "completed", edited.error);
    assert.equal((provider.requests.at(-1) as { model?: string }).model, "editor");
    assert.equal(getRpcSession(sessionId)?.inner.model?.id, "fixture");
    assert.throws(() => startExtensionWork({ ...own, session: { mode: "existing", id: sessionId }, model, text: "other" }), /Invalid app model/);
    const count = provider.requests.length;
    const missing = await settled(projectDir, startExtensionWork({ ...own, session: appSession, model: { provider: "fixture", modelId: "removed" }, text: "missing" }).id);
    assert.equal(missing.status, "failed"); assert.equal(provider.requests.length, count);
    const blankId = randomUUID();
    await startRpcSession(blankId, "", projectDir, [], { newSessionId: blankId });
    assert.equal(await resolveSessionPath(blankId, projectDir), null);
    const origin = captureExtensionOrigin({ ...own, sessionId: blankId, context: { file: "before.txt" } });
    const reply = withSecurityContext({ projectDir, sessionId }, () => startExtensionWork({ ...own, originId: origin.id, text: "delayed app reply" }));
    const finished = await settled(projectDir, reply.id); assert.equal(finished.status, "completed", finished.error); assert.equal(finished.sessionId, blankId);
    assert.match(JSON.stringify(provider.requests.at(-1)), /before.txt/);
    assert.doesNotMatch(JSON.stringify(getRpcSession(sessionId)?.inner.messages), /delayed app reply/);
    const projectedUsers = JSON.stringify(provider.requests.flatMap(request => request.messages.filter(message => message.role === "user")));
    assert.match(projectedUsers, /扩展上下文/);
    assert.doesNotMatch(projectedUsers, /Extension request|instance backend|view-a/);
    const emptyContext = startExtensionWork({ ...own, sessionId: blankId, text: "plain app message" });
    assert.equal((await settled(projectDir, emptyContext.id)).status, "completed");
    const latestUser = getRpcSession(blankId)!.inner.messages.filter(message => message.role === "user").at(-1)!;
    assert.deepEqual(latestUser.content, [{ type: "text", text: "plain app message" }]);
    const foreign = startExtensionWork({ ...owner, sessionId: blankId, text: "wrong project" });
    assert.match((await settled(root, foreign.id)).error!, /不存在|其它项目/);
  } finally { await destroyAllRpcSessions(); await provider.close(); clearSecurityRuntime(projectDir); }
});

test("Agent and model permission blocks all generation paths without changing allowed model input", { timeout: 60000 }, async () => {
  const projectDir = join(root, "permission-project"); installFixture(projectDir);
  const source = { kind: "app" as const, id: "fixture" }, own = { ...owner, projectDir };
  const { createExtensionHostApi } = await import("./extension-host-api.ts");
  const { getSecurityRuntime, clearSecurityRuntime } = await import("./security/runtime.ts");
  const provider = await createAgentProvider(process.env.PINORY_HOME!);
  const host = createExtensionHostApi({ cwd: projectDir, extensionId: source.id, extensionKind: source.kind });
  const input = { prompt: "identical user input", systemPrompt: "stable system input", provider: "fixture", modelId: "fixture" };
  try {
    setSourcePermission(projectDir, source, "agent-use", "deny");
    setSourcePermission(projectDir, source, "network", "allow");
    const work = startExtensionWork({ ...own, text: "must not reach a model" });
    assert.match((await settled(projectDir, work.id)).error!, /禁止/);
    assert.equal(getRpcSession(work.sessionId!), undefined);
    assert.equal(await resolveSessionPath(work.sessionId!, projectDir), null);
    await assert.rejects(host.ai.generate(input), /禁止/);
    await assert.rejects(host.channel.runTextReply({ cwd: root, channelId: "test", participantId: "one", prompt: "blocked", timeoutMs: 1000 }), /禁止/);
    assert.equal(provider.requests.length, 0, "denied work sends no model request and consumes no tokens");

    setSourcePermission(projectDir, source, "agent-use", "allow");
    setSourcePermission(projectDir, source, "network", "deny");
    await host.ai.generate(input); await host.ai.generate(input);
    assert.equal(provider.requests.length, 2);
    assert.deepEqual(provider.requests[0].messages, provider.requests[1].messages, "permission checks do not alter the cacheable model input");
    assert.deepEqual(provider.requests[0].messages.map(message => message.content), [input.systemPrompt, input.prompt]);
    await assert.rejects(host.channel.sendNotification({ cwd: root, text: "blocked send" }), /禁止/);

    setSourcePermission(projectDir, source, "agent-use", "ask");
    const background = await withSecurityContext({ projectDir, background: true, taskId: "scheduled" }, () => host.agent.start({ text: "needs foreground authorization" }));
    const failed = await settled(projectDir, background.id);
    assert.match(failed.error!, /PERMISSION_REQUIRED/);
    const runtime = getSecurityRuntime(projectDir);
    assert.equal(runtime.approvals.list().length, 0);
    assert.ok(runtime.approvals.deferred().some(row => row.request.capability === "agent.invoke"));
    assert.equal(provider.requests.length, 2);
  } finally { await provider.close(); clearSecurityRuntime(projectDir); }
});
