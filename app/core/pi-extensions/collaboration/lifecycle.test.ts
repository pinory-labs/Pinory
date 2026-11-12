import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Type } from "typebox";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import { createAgentSessionServices, createAgentSessionFromServices, ModelRuntime, SessionManager, SettingsManager, type AgentToolResult } from "@earendil-works/pi-coding-agent";
import { addProject, deleteProject } from "../../project-store.ts";
import { defaultProjectAgentId, inProjectAgent } from "../../project-agents.ts";
import { writeProjectRuntimeSettings } from "../../project-settings.ts";
import { CollaborationManager } from "../../collaboration.ts";
import { withSecurityContext } from "../../security/context.ts";
import { agentWorkLimits } from "../../agent-work-limits.ts";
import { closeAgentStates } from "../../agent-state.ts";
import { installCollaborationLifecycle, type CollaborationReceipt } from "./lifecycle.ts";

for (const explicit of [false, true]) test(`native Pi async delegation continues other tools and delivers once (${explicit ? "explicit wait" : "settlement boundary"})`, { timeout: 15000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-pi-delegation-")), project = addProject(root);
  const agentId = defaultProjectAgentId(root), caller = { projectId: project.id, agentId, sessionId: "source", source: { kind: "agent" as const, id: "project-agent" } };
  writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "trusted" });
  let release!: () => void, reached!: () => void, workCalls = 0, taskId = "", round = 1, blockUntilAbort = false;
  const gate = new Promise<void>(resolve => { release = resolve; }), independent = new Promise<void>(resolve => { reached = resolve; });
  const manager = new CollaborationManager(undefined, async (_task, _branch, _prompt, signal) => {
    workCalls++;
    if (blockUntilAbort) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    else await gate;
    return "CHILD-RESULT";
  });
  const requests: TranscriptContext[] = [];
  const provider = fauxProvider({ provider: "fixture", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(root, "auth.json"), allowModelNetwork: false }); runtime.registerNativeProvider(provider.provider);
  const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } }); settings.getCacheWarmingMode = () => "off";
  const sessionsDir = join(root, "sessions"); mkdirSync(sessionsDir);
  const storage = SessionManager.create(root, sessionsDir, { id: caller.sessionId });
  const services = await createAgentSessionServices({ cwd: root, agentDir: root, modelRuntime: runtime, settingsManager: settings,
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [pi => {
        installCollaborationLifecycle(pi, manager);
        pi.registerTool({ name: "collaborate", label: "Delegate", description: "Delegate", parameters: Type.Object({ action: Type.String() }),
          async execute(_id, args, signal): Promise<AgentToolResult<{collaboration: CollaborationReceipt}>> {
            if (args.action === "dispatch") {
              const task = await manager.create(caller, { agents: [{ agentId }] }, `one-${round}`, "Review"); taskId = task.id;
              const accepted = await manager.dispatch(task.id, caller, [{ key: "one", agentId, instruction: "Review" }], signal);
              return { content: [{ type: "text", text: JSON.stringify(accepted) }], details: { collaboration: { taskId, sessionId: caller.sessionId, accepted: accepted.branches.map(branch => branch.branchId) } } };
            }
            const value = await manager.wait(taskId, caller, undefined, signal);
            return { content: [{ type: "text", text: JSON.stringify(value) }], details: { collaboration: { taskId, sessionId: caller.sessionId, delivered: value.results.map(result => result.branchId) } } };
          } });
        pi.registerTool({ name: "fixture_independent", label: "Independent", description: "Independent", parameters: Type.Object({}), async execute() {
          assert.equal(manager.read(taskId, project.id).status, "running"); reached();
          return { content: [{ type: "text", text: "INDEPENDENT-DONE" }], details: {} };
        } });
      }] } });
  let session: Awaited<ReturnType<typeof createAgentSessionFromServices>>["session"] | undefined;
  try {
    await inProjectAgent(root, agentId, async () => {
      const created = await createAgentSessionFromServices({ services, model: provider.getModel(), sessionManager: storage }); session = created.session;
      await session.bindExtensions({}); session.setActiveToolsByName(["collaborate", "fixture_independent"]);
      const respond = (ctx: TranscriptContext) => {
        requests.push(structuredClone(ctx));
        if (requests.length === 1) return fauxAssistantMessage(fauxToolCall("collaborate", { action: "dispatch" }));
        if (requests.length === 2) return fauxAssistantMessage(fauxToolCall("fixture_independent", {}));
        if (requests.length === 3) return explicit ? fauxAssistantMessage(fauxToolCall("collaborate", { action: "wait" })) : fauxAssistantMessage("OTHER-WORK-DONE");
        return fauxAssistantMessage("FINAL");
      };
      provider.setResponses(Array.from({length: 5}, () => respond));
      const controller = new AbortController();
      const running = withSecurityContext({ projectDir: root, agentId, sessionId: caller.sessionId, signal: controller.signal }, () => agentWorkLimits.run(root, controller.signal, () => session!.prompt("Delegate and continue independent work")));
      await independent;
      assert.equal(workCalls, 1); assert.equal(manager.read(taskId, project.id).status, "running");
      release(); await running;
      assert.equal(requests.length, 4, "no polling or notification-only model request");
      assert.match(JSON.stringify(requests[3]), /CHILD-RESULT/);
      const notifications = storage.getBranch().filter(entry => entry.type === "custom_message" && entry.customType === "pinory.collaboration.results");
      assert.equal(notifications.length, explicit ? 0 : 1);
      assert.deepEqual(requests[0].messages.filter(message => message.role === "system"), requests[3].messages.filter(message => message.role === "system"), "prompt prefix stays stable");
      await session!.dispose(); session = undefined;
      const reopened = await createAgentSessionFromServices({ services, model: provider.getModel(), sessionManager: SessionManager.open(storage.getSessionFile()!, sessionsDir) }); session = reopened.session;
      await session.bindExtensions({}); session.setActiveToolsByName(["collaborate", "fixture_independent"]);
      await session.prompt("Check history");
      assert.equal(requests.length, 5, "reopen neither replays work nor delivers a second result");
      assert.equal(workCalls, 1);
      provider.setResponses([
        fauxAssistantMessage(fauxToolCall("collaborate", { action: "dispatch" })), fauxAssistantMessage("DUPLICATE-ACCEPTED")
      ]);
      await session.prompt("Submit the identical stable key");
      assert.equal(workCalls, 1);
      assert.equal(session.sessionManager.getBranch().filter(entry => entry.type === "custom_message" && entry.customType === "pinory.collaboration.results").length, explicit ? 0 : 1, "duplicate acceptance does not redeliver an acknowledged branch");
      await manager.remove(taskId, async () => {}, project.id);
      round++; blockUntilAbort = true;
      provider.setResponses([
        fauxAssistantMessage(fauxToolCall("collaborate", { action: "dispatch" })),
        fauxAssistantMessage(fauxToolCall("fixture_independent", {})),
        fauxAssistantMessage("OTHER-WORK-DONE")
      ]);
      const cancelledAtBoundary = new Promise<void>(resolve => { reached = resolve; });
      const stop = new AbortController();
      const cancelled = withSecurityContext({ projectDir: root, agentId, sessionId: caller.sessionId, signal: stop.signal }, () => agentWorkLimits.run(root, stop.signal, () => session!.prompt("Delegate then cancel")));
      await cancelledAtBoundary;
      // Let Pi enter the settlement wait, where its low-level tool signal has ended.
      await new Promise(resolve => setTimeout(resolve, 30));
      stop.abort(new Error("user stopped source"));
      await session.abort(); await cancelled;
      const stopped = await manager.wait(taskId, caller);
      assert.equal(stopped.status, "cancelled"); assert.equal(workCalls, 2);
      assert.equal(session.isStreaming, false);
    });
    assert.deepEqual(agentWorkLimits.status(), { running: 0, queued: 0 });
  } finally {
    release(); await session?.dispose(); closeAgentStates(); deleteProject(project.id, "keepData"); rmSync(root, { recursive: true, force: true });
  }
});
