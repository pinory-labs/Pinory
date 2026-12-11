import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installBrowserService } from "./browser-service-port.ts";
import { quiesceProjectExecutionServices, removeProjectExecutionEnvironments } from "./execution-lifecycle.ts";
import { projectContainers } from "./security/sandbox/project-containers.ts";
import { botContainerRoot } from "./security/sandbox/task-workspace.ts";
import { processManager } from "./process-manager.ts";
import { closeAgentStates } from "./agent-state.ts";

test("deleting a project removes the Bot environment in its owning host and the project environment", async t => {
  const project = join(tmpdir(), "fixture-project"), state = join(tmpdir(), "fixture-host", ".pi", "pinory");
  const remove = t.mock.method(projectContainers, "removeProject", async () => {});
  await removeProjectExecutionEnvironments(project, state);
  assert.deepEqual(remove.mock.calls.map(call => call.arguments), [[botContainerRoot(project, state)], [project]]);
  remove.mock.resetCalls();
  await removeProjectExecutionEnvironments(project);
  assert.deepEqual(remove.mock.calls.map(call => call.arguments), [[botContainerRoot(project)], [project]]);
});

test("Core project quiescence preserves pending-start policy and propagates owner failure before terminating executions", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-core-quiesce-"));
  let fail = true;
  const calls: unknown[] = [];
  installBrowserService({ forExtension() { throw new Error("unused"); }, revoke: async () => {},
    async stop(projectDir, preservePendingStarts) { calls.push([projectDir, preservePendingStarts]); if (fail) throw new Error("owner shutdown failed"); }
  });
  const registered = processManager.register({ projectDir: root, kind: "command", backend: "local", label: "unrelated registered resource", target: { kind: "runtime" },
    activity: () => ({ busy: false }), stop: async () => { calls.push("stopped"); } });
  try {
    await assert.rejects(quiesceProjectExecutionServices(root, { preservePendingStarts: true }), /owner shutdown failed/);
    assert.deepEqual(calls, [[root, true]]);
    assert.equal(processManager.list(root).total, 1);
    fail = false;
    await quiesceProjectExecutionServices(root, { preservePendingStarts: true });
    assert.deepEqual(calls, [[root, true], [root, true]]);
  } finally { registered.unregister(); closeAgentStates(); rmSync(root, { recursive: true, force: true }); }
});
