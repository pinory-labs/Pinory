import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Type } from "typebox";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type AssistantMessage } from "@earendil-works/pi-ai";
import { createAgentSessionFromServices, createAgentSessionServices, ModelRuntime, SessionManager, SettingsManager, type AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { governedCodemodeExtension, projectCodemodeEvent } from "./governed-codemode.ts";
import directoryGuard from "./pi-extensions/directory-guard/index.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { UserInputRequests } from "./user-input.ts";
import { ApprovalQueue } from "./security/approval.ts";
import { CapabilityBroker, createSystemPrincipal } from "./security/broker.ts";
import { createDefaultSecurityPolicy } from "./security/policy.ts";
import { createPinoryBashToolDefinition } from "./security/pi-bash.ts";
import { projectContainers } from "./security/sandbox/project-containers.ts";

// This scenario invokes the real container-backed bash tool and retires its
// project environment. Keep it in the serial integration group.
test("native Codemode worker preserves nested guards, bounded execution, redaction and branch storage", async () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-codemode-"));
  const cwd = join(home, "project"), agentDir = join(home, "agent");
  mkdirSync(cwd); mkdirSync(agentDir);
  writeFileSync(join(home, "outside.txt"), "outside guard");
  writeProjectRuntimeSettings(cwd, { executionMode: "project-isolated" });
  const settingsManager = SettingsManager.create(cwd, agentDir);
  settingsManager.getCacheWarmingMode = () => "off";
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(agentDir, "auth.json"), refreshOnCreate: false });
  const faux = fauxProvider({ provider: "fixture", models: [{ id: "fixture" }] });
  runtime.registerNativeProvider(faux.provider);
  const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: runtime, settingsManager,
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [governedCodemodeExtension, directoryGuard] } });
  let active = 0, peak = 0, mutations = 0, reads = 0, peakReads = 0;
  const inputs = new UserInputRequests();
  const approvals = new ApprovalQueue(new CapabilityBroker({ policy: createDefaultSecurityPolicy([cwd]) }));
  let inputStarted: (() => void) | undefined;
  let approvalStarted: (() => void) | undefined;
  const sessionManager = SessionManager.create(cwd, join(home, "sessions"));
  const bash = createPinoryBashToolDefinition(cwd, {
    projectDir: cwd,
    agentDir,
    sessionId: sessionManager.getSessionId(),
    source: "pi"
  });
  const { session } = await createAgentSessionFromServices({ services, model: faux.getModel(), sessionManager,
    customTools: [bash as any,
      { name: "fixture_read", label: "Independent read", description: "Independent read", exposure: "deferred", executionMode: "parallel", parameters: Type.Object({}),
        async execute() { assert.equal(active, 0); reads++; peakReads = Math.max(peakReads, reads); await new Promise(resolve => setTimeout(resolve, 25)); reads--; return { content: [{ type: "text", text: "read" }], details: {} }; } },
      { name: "fixture_echo", label: "Echo", description: "Echo", exposure: "deferred", parameters: Type.Object({ apiKey: Type.String() }),
        async execute(_id, args) { return { content: [{ type: "text", text: (args as { apiKey: string }).apiKey }], details: {} }; } },
      { name: "fixture_failure", label: "Failure", description: "Failure", exposure: "deferred", parameters: Type.Object({}), outputSchema: Type.Object({ value: Type.String() }),
        async execute() { return { content: [{ type: "text", text: "business failure" }], structuredContent: { value: "must not resolve" }, details: {}, isError: true }; } },
      { name: "fixture_mutate", label: "Mutation", description: "Mutation", exposure: "deferred", parameters: Type.Object({}),
        async execute() { assert.equal(reads, 0); mutations++; active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, 20)); active--; return { content: [{ type: "text", text: "done" }], details: {} }; } },
      { name: "fixture_input", label: "Private input", description: "Wait for user", exposure: "deferred", parameters: Type.Object({}),
        async execute(_id, _args, signal) {
          const waiting = inputs.request({ projectId: "fixture", projectDir: cwd, extensionId: "fixture", extensionKind: "plugin", sessionId: sessionManager.getSessionId() },
            { title: "Private input", fields: [{ id: "password", label: "Password", type: "password" }], timeoutMs: null }, { signal });
          inputStarted?.();
          const values = await waiting;
          values.password = "";
          return { content: [{ type: "text", text: "received" }], details: {} };
        } },
      { name: "fixture_approval", label: "Approval", description: "Wait for approval", exposure: "deferred", parameters: Type.Object({}),
        async execute(_id, _args, signal) {
          const waiting = approvals.request({ capability: "process.exec", operation: "execute",
            principal: createSystemPrincipal({ projectId: "fixture", projectPath: cwd, sessionId: sessionManager.getSessionId() }),
            resource: { kind: "command", executable: "fixture", arguments: [], cwd } }, null, signal);
          approvalStarted?.();
          const result = await waiting;
          assert.equal(result.effect, "allow");
          return { content: [{ type: "text", text: "approved" }], details: {} };
        } }
    ] });
  const events: AgentSessionEvent[] = [];
  session.subscribe(event => events.push(projectCodemodeEvent(event)));
  try {
    await session.bindExtensions({});
    session.setActiveToolsByName([...session.getActiveToolNames(), "bash"]);
    const assistant: AssistantMessage = { role: "assistant", content: [{ type: "toolCall", id: "parent", name: "codemode", arguments: { code: "fixture" } }],
      api: "openai-completions", provider: "fixture", model: "fixture", stopReason: "toolUse", timestamp: Date.now(),
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    session.agent.state.messages = [assistant];
    const tool = session.agent.state.tools.find(tool => tool.name === "codemode");
    assert.ok(tool);
    const execute = (code: string, signal?: AbortSignal, onUpdate?: (value: unknown) => void) => tool.execute("parent", { code }, signal, onUpdate);
    const blocked = await execute(`text(await tools.read({path:${JSON.stringify(join(home, "outside.txt"))}}));`);
    assert.equal(blocked.isError, true);
    assert.match(JSON.stringify(blocked), /挂载目录|当前项目/);
    const shellBlocked = await execute(`text(await tools.bash({command:${JSON.stringify(`cat '${join(home, "outside.txt")}'`)}}));`);
    assert.equal(shellBlocked.isError, true);
    assert.doesNotMatch(JSON.stringify(shellBlocked), /outside guard/);
    assert.ok(events.some(event => event.type === "tool_execution_start" && event.parentToolCallId === "parent"), JSON.stringify({ blocked, events }));
    const failed = await execute("text(await tools.fixture_failure({}));");
    assert.equal(failed.isError, true);
    assert.match(JSON.stringify(failed), /business failure/);
    const updates: unknown[] = [];
    const secret = "fixture-sensitive-value-12345";
    const redacted = await execute(`const value=await tools.fixture_echo({apiKey:${JSON.stringify(secret)}}); store("copy",value); text(value.repeat(1000));`, undefined, value => updates.push(value));
    assert.equal(redacted.isError, undefined);
    assert.ok(!JSON.stringify([redacted, updates, session.sessionManager.getBranch()]).includes(secret));
    const outputPath = (redacted.details as { fullOutputPath?: string }).fullOutputPath;
    assert.ok(outputPath);
    assert.ok(!readFileSync(outputPath, "utf8").includes(secret));
    rmSync(outputPath);
    assert.match(JSON.stringify(await execute('text(load("copy")); text(typeof models);')), /REDACTED[\s\S]*undefined/);
    const mutation = await execute("text(await Promise.all([tools.fixture_mutate({}),tools.fixture_mutate({})]));");
    assert.equal(mutation.isError, undefined); assert.equal(peak, 1);
    const parallel = await execute("text(await Promise.all(Array.from({length:8},()=>tools.fixture_read({})))); text(await tools.fixture_mutate({}));");
    assert.equal(parallel.isError, undefined); assert.equal(peakReads, 4);
    const barriers = await execute("text(await Promise.all([tools.fixture_read({}), tools.fixture_mutate({}), tools.fixture_read({})]));");
    assert.equal(barriers.isError, undefined); assert.equal(reads, 0); assert.equal(active, 0);
    assert.ok(!JSON.stringify(events).includes(secret));
    await assert.rejects(execute('store("large","x".repeat(140000));'), /small JSON/);
    await assert.rejects(execute('store("image",{type:"image",data:"abc",mimeType:"image/png"});'), /asset paths/);
    const timedOut = await execute('// @options: {"timeout_ms":100}\nwhile(true) {}');
    assert.equal(timedOut.isError, true); assert.match(JSON.stringify(timedOut), /timed out/);
    const controller = new AbortController();
    const cancelled = execute("while(true) {}", controller.signal);
    setTimeout(() => controller.abort(), 100);
    assert.match(JSON.stringify(await cancelled), /aborted/);
    events.length = 0;
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("codemode", { code: `text(await tools.fixture_echo({apiKey:${JSON.stringify(secret)}}));` })),
      fauxAssistantMessage("done")
    ]);
    await session.prompt("run fixture");
    assert.equal(faux.state.callCount, 2);
    const history = JSON.stringify(sessionManager.getBranch());
    assert.match(history, /nestedCalls/);
    assert.match(history, /fixture_echo/);
    assert.match(history, /REDACTED/);
    assert.ok(!history.includes(secret), history);
    assert.ok(!JSON.stringify(events).includes(secret), JSON.stringify(events.filter(event => JSON.stringify(event).includes(secret))));
    assert.ok(!readFileSync(sessionManager.getSessionFile()!, "utf8").includes(secret));
    const started = new Promise<void>(resolve => { inputStarted = resolve; });
    const previousCalls = faux.state.callCount, previousMutations = mutations;
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("codemode", { code: '// @options: {"timeout_ms":1000}\ntext(await tools.fixture_input({})); text(await tools.fixture_mutate({}));' })),
      fauxAssistantMessage("resumed after private input")
    ]);
    const prompt = session.prompt("wait for user before proceeding");
    await started;
    await new Promise(resolve => setTimeout(resolve, 1200));
    assert.equal(faux.state.callCount, previousCalls + 1, "Agent must not make the next model request before input");
    assert.equal(mutations, previousMutations, "the next nested tool must not run before input");
    const request = inputs.list("fixture")[0]!;
    assert.ok(request, "the input survives beyond the script execution budget");
    inputs.submit("fixture", request.id, { password: "private-input-value" });
    await prompt;
    assert.equal(faux.state.callCount, previousCalls + 2);
    assert.equal(mutations, previousMutations + 1);
    assert.ok(!JSON.stringify(sessionManager.getBranch()).includes("private-input-value"));
    const approvalReady = new Promise<void>(resolve => { approvalStarted = resolve; });
    const callsBeforeApproval = faux.state.callCount, mutationsBeforeApproval = mutations;
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("codemode", { code: '// @options: {"timeout_ms":1000}\ntext(await tools.fixture_approval({})); text(await tools.fixture_mutate({}));' })),
      fauxAssistantMessage("resumed after approval")
    ]);
    const approvalPrompt = session.prompt("wait for permission before proceeding");
    await approvalReady;
    await new Promise(resolve => setTimeout(resolve, 1200));
    assert.equal(faux.state.callCount, callsBeforeApproval + 1);
    assert.equal(mutations, mutationsBeforeApproval);
    const approval = approvals.list()[0]!;
    assert.ok(approval, "approval must survive the execution budget");
    assert.equal(approval.expiresAt, null);
    approvals.approve(approval.id);
    await approvalPrompt;
    assert.equal(faux.state.callCount, callsBeforeApproval + 2);
    assert.equal(mutations, mutationsBeforeApproval + 1);
  } finally {
    inputs.cancelWhere(() => true); approvals.cancelWhere(() => true);
    await session.dispose();
    if (projectContainers.status().some(entry => entry.project === cwd)) await projectContainers.removeProject(cwd);
    rmSync(home, { recursive: true, force: true });
  }
});
