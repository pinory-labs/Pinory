// Explicit live check: synthetic conversation, read-only Browser tools, disposable
// projects/HOME, real configured provider. No prompts or credentials in reports.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { isolatedEnvironment, verificationTemp } from "./context.mjs";

const output = resolve(process.argv[2]);
const provider = process.argv[3] ?? "newapi", modelId = process.argv[4] ?? "gpt-6.1-sol";
const source = resolve("userdata/.pi"), base = verificationTemp(), root = mkdtempSync(join(base, "model-tool-stream-"));
const env = isolatedEnvironment(root), project = join(root, "project");
Object.assign(process.env, env, { PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" });
mkdirSync(project); mkdirSync(join(env.PINORY_HOME, ".pi"), { recursive: true });
for (const name of ["models.json", "auth.json"]) if (existsSync(join(source, name))) cpSync(join(source, name), join(env.PINORY_HOME, ".pi", name));
const { Agent } = await import("@earendil-works/pi-agent-core");
const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
const { createModelStreamGuard } = await import("../../app/core/model-stream-guard.ts");
const { browserCall, stopBrowserServices } = await import("../../app/builtin-apps/browser/service.ts");
const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
const { runnerConfigStore } = await import("../../app/core/security/runner-config.ts");
const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
const { flushSecurityAuditLogs } = await import("../../app/core/security/audit.ts");
const { closeControlPlane } = await import("../../app/core/control-plane/index.ts");
const { provisionProjects } = await import("../fixtures/control-plane.ts");
const report = { provider, model: modelId, modes: [], success: false };
let agent;
try {
  runnerConfigStore.save({ runtime: "docker", image: "pinory-security-runner:supervisor-v5", wslDistribution: "Ubuntu" });
  provisionProjects(env.PINORY_HOME, [{ id: "model-stream", name: "Stream fixture", path: project, summary: "", executionMode: "host-unrestricted" }]);
  const runtime = await ModelRuntime.create({ modelsPath: join(env.PINORY_HOME, ".pi/models.json"), authPath: join(env.PINORY_HOME, ".pi/auth.json"),
    modelsStorePath: join(root, "models-store.json"), allowModelNetwork: false });
  await (await import("../../app/core/chat-provider-adapters.ts")).installConfiguredChatAdapters(runtime, project);
  const model = runtime.getModel(provider, modelId); assert.ok(model);
  for (const mode of ["host-unrestricted", "project-isolated"]) {
    writeProjectRuntimeSettings(project, { executionMode: mode, approvalMode: "trusted" });
    const row = { mode, requests: 0, providerEvents: 0, tools: [], usage: [], durationMs: 0 };
    const tools = ["browser_environment", "account_list"].map(name => ({ name: `mcp__app__pinory_browser__browser__${name}`,
      label: name, description: name === "browser_environment" ? "Inspect the browser environment." : "List browser accounts.",
      parameters: { type: "object", properties: {} }, execute: async () => {
        const started = Date.now(), result = await browserCall(project, name, {});
        assert.equal(result.isError, false);
        row.tools.push({ name, durationMs: Date.now() - started, success: true });
        return { content: [{ type: "text", text: JSON.stringify(result.structuredContent) }], details: {} };
      } }));
    const guard = createModelStreamGuard((model, context, options) => runtime.streamSimple(model, { messages: context.messages }, options));
    agent = new Agent({ initialState: { model, thinkingLevel: "off", tools,
      systemPrompt: "This is a verification fixture. Call browser_environment once, then account_list once. After both complete, reply only OK. Do not open or change browser accounts." },
      streamFn: (model, context, options) => {
        row.requests++; assert.ok(row.requests <= 5, "bounded model request count");
        return guard(model, context, { ...options, timeoutMs: 30_000 });
      }, onProviderStreamEvent: () => { row.providerEvents++; } });
    agent.subscribe(event => { if (event.type === "message_end" && event.message.role === "assistant") row.usage.push(event.message.usage); });
    const timer = setTimeout(() => agent.abort(), 90_000), started = Date.now();
    try { await agent.prompt("Inspect the browser environment, list existing accounts, and report OK."); }
    finally { clearTimeout(timer); }
    row.durationMs = Date.now() - started;
    const last = agent.state.messages.at(-1);
    assert.equal(last?.role, "assistant"); assert.equal(last.stopReason, "stop");
    assert.deepEqual(row.tools.map(tool => tool.name), ["browser_environment", "account_list"]);
    report.modes.push(row);
    await stopBrowserServices(project);
  }
  report.success = true;
} catch (error) {
  report.failureType = error.name;
  process.exitCode = 1;
} finally {
  agent?.abort();
  await stopBrowserServices(project);
  await projectContainers.removeProject(project);
  await flushSecurityAuditLogs();
  await (await import("../../app/core/model-stream-diagnostics.ts")).flushModelStreamDiagnostics();
  closeControlPlane();
  mkdirSync(resolve(output, ".."), { recursive: true });
  writeFileSync(output, JSON.stringify(report, null, 2));
  assert.ok(!relative(base, root).startsWith(".."));
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
console.log(JSON.stringify(report));
