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

test("native Codemode worker preserves nested guards, bounded execution, redaction and branch storage", async () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-codemode-"));
  const cwd = join(home, "project"), agentDir = join(home, "agent");
  mkdirSync(cwd); mkdirSync(agentDir);
  writeFileSync(join(home, "outside.txt"), "outside guard");
  writeProjectRuntimeSettings(cwd, { directoryRestriction: "project" });
  const settingsManager = SettingsManager.create(cwd, agentDir);
  settingsManager.getCacheWarmingMode = () => "off";
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(agentDir, "auth.json"), refreshOnCreate: false });
  const faux = fauxProvider({ provider: "fixture", models: [{ id: "fixture" }] });
  runtime.registerNativeProvider(faux.provider);
  const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: runtime, settingsManager,
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [governedCodemodeExtension, directoryGuard] } });
  let active = 0, peak = 0;
  const sessionManager = SessionManager.create(cwd, join(home, "sessions"));
  const { session } = await createAgentSessionFromServices({ services, model: faux.getModel(), sessionManager,
    customTools: [
      { name: "fixture_echo", label: "Echo", description: "Echo", exposure: "deferred", parameters: Type.Object({ apiKey: Type.String() }),
        async execute(_id, args) { return { content: [{ type: "text", text: (args as { apiKey: string }).apiKey }], details: {} }; } },
      { name: "fixture_failure", label: "Failure", description: "Failure", exposure: "deferred", parameters: Type.Object({}), outputSchema: Type.Object({ value: Type.String() }),
        async execute() { return { content: [{ type: "text", text: "business failure" }], structuredContent: { value: "must not resolve" }, details: {}, isError: true }; } },
      { name: "fixture_mutate", label: "Mutation", description: "Mutation", exposure: "deferred", parameters: Type.Object({}),
        async execute() { active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, 20)); active--; return { content: [{ type: "text", text: "done" }], details: {} }; } }
    ] });
  const events: AgentSessionEvent[] = [];
  session.subscribe(event => events.push(projectCodemodeEvent(event)));
  try {
    await session.bindExtensions({});
    session.setActiveToolsByName([...session.getActiveToolNames(), "powershell"]);
    const assistant: AssistantMessage = { role: "assistant", content: [{ type: "toolCall", id: "parent", name: "codemode", arguments: { code: "fixture" } }],
      api: "openai-completions", provider: "fixture", model: "fixture", stopReason: "toolUse", timestamp: Date.now(),
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    session.agent.state.messages = [assistant];
    const tool = session.agent.state.tools.find(tool => tool.name === "codemode");
    assert.ok(tool);
    const execute = (code: string, signal?: AbortSignal, onUpdate?: (value: unknown) => void) => tool.execute("parent", { code }, signal, onUpdate);
    const blocked = await execute(`text(await tools.read({path:${JSON.stringify(join(home, "outside.txt"))}}));`);
    assert.equal(blocked.isError, true);
    assert.match(JSON.stringify(blocked), /项目目录/);
    const shellBlocked = await execute(`text(await tools.powershell({command:${JSON.stringify(`Get-Content '${join(home, "outside.txt")}'`)}}));`);
    assert.equal(shellBlocked.isError, true);
    assert.match(JSON.stringify(shellBlocked), /项目目录/);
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
  } finally { await session.dispose(); rmSync(home, { recursive: true, force: true }); }
});
