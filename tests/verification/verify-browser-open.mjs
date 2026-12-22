// Real configured model + actual Browser Worker; all account/Profile/project
// writes are confined to a disposable verification HOME and project.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { isolatedEnvironment, verificationTemp } from "./context.mjs";

const output = resolve(process.argv[2]);
const provider = process.argv[3] ?? "newapi", modelId = process.argv[4] ?? "gpt-6.1-sol";
const url = process.argv[5] ?? "https://www.baidu.com/";
const direct = process.argv.includes("--direct");
const base = verificationTemp(), root = mkdtempSync(join(base, "browser-open-"));
const env = isolatedEnvironment(root), project = join(root, "project");
const source = resolve("userdata/.pi");
Object.assign(process.env, env, { PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" });
mkdirSync(project); mkdirSync(join(env.PINORY_HOME, ".pi"), { recursive: true });
for (const name of ["models.json", "auth.json"]) if (existsSync(join(source, name))) cpSync(join(source, name), join(env.PINORY_HOME, ".pi", name));
const { Agent } = await import("@earendil-works/pi-agent-core");
const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
const { createModelStreamGuard } = await import("../../app/core/model-stream-guard.ts");
const { browserCall, stopBrowserServices } = await import("../../app/builtin-apps/browser/service.ts");
const { browserTools } = await import("../../app/builtin-apps/browser/plan.ts");
const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
const { runnerConfigStore } = await import("../../app/core/security/runner-config.ts");
const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
const { flushSecurityAuditLogs } = await import("../../app/core/security/audit.ts");
const { closeControlPlane } = await import("../../app/core/control-plane/index.ts");
const { provisionProjects } = await import("../fixtures/control-plane.ts");
const report = { driver: direct ? "direct" : "model", provider, model: modelId, url, modes: [], success: false };
let agent;
try {
  runnerConfigStore.save({ runtime: "docker", image: "pinory-security-runner:supervisor-v6", wslDistribution: "Ubuntu" });
  provisionProjects(env.PINORY_HOME, [{ id: "browser-open", name: "Browser fixture", path: project, summary: "", executionMode: "host-unrestricted" }]);
  let runtime, model;
  if (!direct) {
    runtime = await ModelRuntime.create({ modelsPath: join(env.PINORY_HOME, ".pi/models.json"), authPath: join(env.PINORY_HOME, ".pi/auth.json"),
      modelsStorePath: join(root, "models-store.json"), allowModelNetwork: false });
    await (await import("../../app/core/chat-provider-adapters.ts")).installConfiguredChatAdapters(runtime, project);
    model = runtime.getModel(provider, modelId); assert.ok(model);
  }
  for (const mode of ["host-unrestricted", "project-isolated"]) {
    writeProjectRuntimeSettings(project, { executionMode: mode, approvalMode: "trusted" });
    const account = await browserCall(project, "account_save", { accountId: "default", mode: "fingerprint", gpuMode: "real", disableSpoofing: ["canvas"],
      interactionMode: "direct", confirm: true });
    assert.equal(account.isError, false);
    const row = { mode, requests: 0, tools: [], executionEvents: [], invocations: [], durationMs: 0 };
    report.modes.push(row);
    const schema = browserTools().find(tool => tool.name === "browser_open");
    const tool = { name: "mcp__app__pinory_browser__browser__browser_open", label: "Open browser", description: schema.description,
      parameters: schema.inputSchema, execute: async (_id, args, signal) => {
        const started = Date.now(), invocation = { argumentShape: Object.fromEntries(Object.entries(args).map(([key, value]) => [key, value === null ? "null" : typeof value])) };
        row.invocations.push(invocation);
        let result;
        try { result = await browserCall(project, "browser_open", args, {}, { signal }); }
        catch (error) { invocation.failure = { code: error.code, message: error.message }; throw error; }
        if (result.isError) invocation.failure = result.structuredContent;
        assert.equal(result.isError, false, JSON.stringify(result.structuredContent));
        const page = result.structuredContent;
        const actualUrl = page.url ?? page.target?.url;
        assert.equal(new URL(actualUrl).hostname, new URL(url).hostname);
        row.tools.push({ name: "browser_open", durationMs: Date.now() - started, started: page.started, actualUrl });
        return { content: [{ type: "text", text: JSON.stringify(page) }], details: {} };
      } };
    const started = Date.now();
    if (direct) {
      await tool.execute("direct-fixture", { session: "web", url, headed: false, confirm: true });
      row.durationMs = Date.now() - started;
    } else {
      const guard = createModelStreamGuard((model, context, options) => runtime.streamSimple(model, context, options));
      agent = new Agent({ initialState: { model, thinkingLevel: "off", tools: [tool],
        systemPrompt: `Verification: call the available tool ${tool.name} exactly once with session=web, the requested URL, headed=false, confirm=true. Use the configured default: omit accountId, accountScope, mode. After the result reply OK. No other tools or preflights are needed.` },
        streamFn: (model, context, options) => {
          row.requests++; assert.ok(row.requests <= 3);
          return guard(model, context, { ...options, timeoutMs: 30_000 });
        } });
      agent.subscribe(event => {
        if (["tool_execution_start", "tool_execution_end"].includes(event.type)) row.executionEvents.push({
          type: event.type, toolName: event.toolName, ...(event.type === "tool_execution_end" ? { isError: event.isError } : {})
        });
      });
      const timer = setTimeout(() => agent.abort(), 90_000);
      try { await agent.prompt(`Open ${url}`); } finally { clearTimeout(timer); row.durationMs = Date.now() - started; }
      const last = agent.state.messages.at(-1);
      row.finalStopReason = last?.stopReason;
      assert.equal(last?.role, "assistant"); assert.equal(last.stopReason, "stop");
      assert.equal(row.requests, 2, "one tool-generation request and one final reply");
    }
    assert.equal(row.tools.length, 1, JSON.stringify({ events: row.executionEvents, invocations: row.invocations })); assert.equal(row.tools[0].started, true);
    // Existing session navigation must not create another browser process.
    const before = await browserCall(project, "browser_environment");
    const again = await browserCall(project, "browser_open", { session: "web", url: "about:blank" });
    assert.equal(again.isError, false);
    const after = await browserCall(project, "browser_environment");
    assert.equal(after.structuredContent.activeSessions.length, 1);
    assert.equal(before.structuredContent.activeSessions[0].pid, after.structuredContent.activeSessions[0].pid);
    row.reusedProcess = true;
    await stopBrowserServices(project);
  }
  report.success = true;
} catch (error) {
  report.failureType = error.name; report.failure = error.message;
  process.exitCode = 1;
} finally {
  agent?.abort();
  await stopBrowserServices(project);
  await projectContainers.removeProject(project);
  await flushSecurityAuditLogs();
  await (await import("../../app/core/model-stream-diagnostics.ts")).flushModelStreamDiagnostics();
  closeControlPlane();
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(report, null, 2));
  assert.ok(!relative(base, root).startsWith(".."));
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
console.log(JSON.stringify(report));
