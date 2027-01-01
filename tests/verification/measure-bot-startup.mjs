// Opt-in: measures the real Bot workspace with a controlled model response.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { lstat, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { isolatedEnvironment, verificationTemp } from "./context.mjs";

const root = await mkdtemp(join(verificationTemp(), "bot-startup-"));
Object.assign(process.env, isolatedEnvironment(root), {
  PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1",
  PINORY_TRACE_BOT_STARTUP: "1",
  ...(process.env.PINORY_TEST_SUPERVISOR_IMAGE
    ? { PINORY_CONTAINER_IMAGE: process.env.PINORY_TEST_SUPERVISOR_IMAGE } : {}),
});

const scenarios = [
  { name: "no-extensions", packages: 0, modules: 0 },
  { name: "multi-extension", packages: 12, modules: 32 },
  { name: "large-extension-set", packages: 24, modules: 64 },
];
const warmRuns = Number(process.env.PINORY_BOT_STARTUP_WARM_RUNS ?? 5);
const concurrency = Number(process.env.PINORY_BOT_STARTUP_CONCURRENCY ?? 1);
const readResources = process.env.PINORY_BOT_STARTUP_RESOURCE_SAMPLE === "1";
const useTool = process.env.PINORY_BOT_STARTUP_USE_TOOL === "1";
const selected = process.argv.length > 2 ? process.argv.slice(2) : ["no-extensions", "multi-extension"];
const model = fauxProvider().getModel();
let close;
try {
  assert.ok(Number.isInteger(warmRuns) && warmRuns > 0 && warmRuns <= 20);
  assert.ok(Number.isInteger(concurrency) && concurrency > 0 && concurrency <= 4);
  assert.ok(selected.every(name => scenarios.some(scenario => scenario.name === name)));
  const [{ resolveBotLoadout }, { executeBotAgent }, { IsolatedBotWorkspace }, { getSandboxAdapter },
    { projectContainers }, { defaultAgentPreferences }, { writeProjectRuntimeSettings }, { closeControlPlane },
    { resolveContainerEngineAsync }, { runContainerCommand }, { botContainerRoot, botTaskPath }] = await Promise.all([
    import("../../app/core/bots/capabilities.ts"), import("../../app/core/bots/agent-execution.ts"),
    import("../../app/core/bots/workspace.ts"), import("../../app/core/security/sandbox/registry.ts"),
    import("../../app/core/security/sandbox/project-containers.ts"), import("../../app/shared/agents.ts"),
    import("../../app/core/project-settings.ts"), import("../../app/core/control-plane/index.ts"),
    import("../../app/core/security/sandbox/container-engine.ts"), import("../../app/core/security/sandbox/container-command.ts"),
    import("../../app/core/security/sandbox/task-workspace.ts"),
  ]);
  const engine = readResources ? await resolveContainerEngineAsync() : undefined;
  assert.ok(!readResources || engine);
  const adapter = getSandboxAdapter("container"), start = adapter.start;
  const timings = new AsyncLocalStorage();
  adapter.start = async function (...args) {
    const marks = timings.getStore();
    assert.ok(marks);
    marks.taskStarts = (marks.taskStarts ?? 0) + 1;
    marks.taskId = args[0].requestId;
    marks.adapterStart = performance.now();
    const execution = await start.apply(this, args);
    marks.adapterReady = performance.now();
    marks.adapterReadyAt = Date.now();
    marks.workerPhases = [];
    let stderr = "";
    execution.process.stderr.on("data", chunk => {
      stderr += String(chunk);
      const lines = stderr.split("\n");
      stderr = lines.pop()?.slice(-4096) ?? "";
      for (const line of lines)
        if (line.startsWith("[bot-startup] ")) marks.workerPhases.push(JSON.parse(line.slice("[bot-startup] ".length)));
    });
    return execution;
  };
  close = async () => {
    adapter.start = start;
    try { await projectContainers.close(); } finally { closeControlPlane(); }
  };

  for (const { name, packages, modules } of scenarios.filter(item => selected.includes(item.name))) {
    const project = join(root, name);
    await mkdir(join(project, ".pi"), { recursive: true });
    writeProjectRuntimeSettings(project, { executionMode: "project-isolated", approvalMode: "trusted" });
    const ids = Array.from({ length: packages }, (_, index) => `startup-probe-${index}`);
    const entries = Object.fromEntries(ids.map(id => [id, { enabled: true }]));
    await writeFile(join(project, ".pi", "settings.json"), JSON.stringify({ plugins: { entries } }));
    for (const id of ids) {
      const directory = join(project, ".pi", "extensions", id);
      await mkdir(join(directory, "lib"), { recursive: true });
      await Promise.all([
        writeFile(join(directory, "plugin.json"), JSON.stringify({
          id, mcp: { servers: { probe: { transport: "streamable-http", protocolVersion: "2026-07-28",
            entry: "./server.mjs", handler: "serve" } } },
        })),
        writeFile(join(directory, "server.mjs"), "throw new Error('unused MCP must not start');"),
        ...Array.from({ length: modules }, (_, index) => writeFile(join(directory, "lib", `module-${index}.mjs`), "export default 42;\n")),
      ]);
    }
    const agent = { ...defaultAgentPreferences("Startup probe"), id: "startup", projectId: "probe", isDefault: true,
      instructions: "", extensions: { mode: "select", extensionIds: ids.map(id => `plugin:${id}`) } };
    const measure = run => timings.run({ started: performance.now() }, async () => {
      const marks = timings.getStore();
      try {
        const assets = await resolveBotLoadout(project, agent);
        marks.assetsReady = performance.now();
        assert.equal(assets.extensions.length, packages);
        const signal = AbortSignal.timeout(120_000);
        const output = await executeBotAgent({
          name: agent.name, description: "", instructions: agent.instructions,
          model: { provider: model.provider, id: model.id, connectionHash: "probe" },
        }, { text: "Repeat OK." }, signal, {
          model, inputBudget: Infinity, assertSource() {},
          workspace: async () => {
            marks.workspaceStart = performance.now();
            const workspace = await IsolatedBotWorkspace.open({ assets, sourceProject: project,
              attachments: useTool ? [{ name: "probe.txt", content: Buffer.from("STARTUP_PROBE_CONTENT") }] : [], references: [],
              signal, assertSource() {} });
            marks.workspaceReady = performance.now();
            const bind = workspace.bind.bind(workspace);
            workspace.bind = async (...args) => {
              marks.bindStart = performance.now();
              await bind(...args);
              marks.bindReady = performance.now();
            };
            return workspace;
          },
          complete: async context => {
            if (marks.modelRequest !== undefined) {
              assert.ok(useTool);
              assert.equal(marks.taskStarts, 1, "both tools use the same isolated task");
              const results = context.messages.filter(message => message.role === "toolResult");
              assert.ok(results.some(result => result.toolName === "read" && !result.isError &&
                result.content.some(part => part.type === "text" && part.text.includes("STARTUP_PROBE_CONTENT"))), JSON.stringify(results));
              assert.ok(results.some(result => result.toolName === "ls" && !result.isError), JSON.stringify(results));
              marks.toolResults = performance.now();
              return fauxAssistantMessage("OK");
            }
            marks.modelRequest = performance.now();
            assert.equal(marks.taskStarts, undefined, "the first request does not start an unused task");
            assert.ok(context.tools?.some(tool => tool.name === "read"), "normal tools are still advertised");
            assert.ok(!context.tools?.some(tool => tool.name.includes("startup_probe")), "deferred MCP tools should stay unloaded");
            if (useTool) return fauxAssistantMessage([
              fauxToolCall("read", { path: "/workspace/input/attachments/probe.txt" }),
              fauxToolCall("ls", { path: "/workspace/input/attachments" }),
            ], { stopReason: "toolUse" });
            return fauxAssistantMessage("OK");
          },
        });
        assert.equal(output.text, "OK");
        assert.equal(marks.taskStarts ?? 0, useTool ? 1 : 0);
        if (useTool) {
          assert.ok(marks.taskId);
          await assert.rejects(lstat(botTaskPath(marks.taskId)), { code: "ENOENT" },
            "completed Bot tasks remove their staging directory");
        }
        const elapsed = (start, end) => Number.isFinite(marks[start]) && Number.isFinite(marks[end])
          ? Math.round(marks[end] - marks[start]) : undefined;
        console.log(JSON.stringify({ scenario: name, operation: useTool ? "file-tools" : "plain-text",
          phase: run ? "warm" : "cold", run, packages, modules, taskStarts: marks.taskStarts ?? 0,
          mounts: assets.sourceMounts.length, loadoutMs: elapsed("started", "assetsReady"),
          containerMs: elapsed("adapterStart", "adapterReady"),
          sessionMs: elapsed("workspaceReady", "modelRequest"), bindMs: elapsed("bindStart", "bindReady"),
          firstToolsMs: elapsed("modelRequest", "toolResults"),
          workerPhases: marks.workerPhases?.map(({ at, ...phase }) => ({ ...phase, afterAdapterMs: at - marks.adapterReadyAt })),
          firstModelMs: elapsed("started", "modelRequest"), finishedMs: Math.round(performance.now() - marks.started) }));
      } catch (error) {
        const reachedMs = Object.fromEntries(Object.entries(marks).filter(([key]) => key !== "taskStarts" && Number.isFinite(marks[key]) && key !== "adapterReadyAt")
          .map(([key, value]) => [key, Math.round(value - marks.started)]));
        console.error(JSON.stringify({ scenario: name, run, reachedMs, failedAfterMs: Math.round(performance.now() - marks.started) }));
        throw error;
      }
    });
    await measure(0);
    for (let run = 1; run <= warmRuns; run += concurrency) {
      const results = await Promise.allSettled(Array.from({ length: Math.min(concurrency, warmRuns - run + 1) }, (_, i) => measure(run + i)));
      const failure = results.find(result => result.status === "rejected");
      if (failure) throw failure.reason;
    }
    const pool = projectContainers.status().find(entry => entry.project.toLowerCase() === botContainerRoot(project).toLowerCase());
    assert.equal(Boolean(pool), useTool, "only file operations create an isolated task pool");
    if (pool) assert.equal(pool.activeTasks, 0, "completed Bot tasks release their pool slots");
    if (engine && pool) {
      const report = await runContainerCommand(engine, ["exec", pool.name, "/bin/sh", "-ec",
        `for file in memory.current memory.peak memory.max cpu.stat pids.current pids.peak pids.max; do
          if test -r /sys/fs/cgroup/$file; then printf '%s: ' "$file"; cat /sys/fs/cgroup/$file; fi
        done`], 15_000);
      assert.equal(report.code, 0, report.stderr);
      console.log(JSON.stringify({ scenario: name, concurrency, resources: report.stdout.trim().split("\n") }));
    }
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  try { await close?.(); }
  finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}
