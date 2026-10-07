import assert from "node:assert/strict";
import { test } from "node:test";
import { effectScope, ref } from "vue";
import { useTaskManager } from "./task-manager.ts";
import type { ResourceItem } from "./types.ts";

test("task responses and errors cannot overwrite another project or survive disposal", async (t) => {
  const pending: Array<(value: Response) => void> = [];
  t.mock.method(globalThis, "fetch", () => new Promise<Response>(resolve => pending.push(resolve)));
  const projectId = ref("one"), scope = effectScope();
  const manager = scope.run(() => useTaskManager({ projectId,
    resources: ref([{ pluginId: "pinory-tasks", enabled: true } as ResourceItem]), panelVisible: ref(false), onConfigChanged: async () => {} }))!;
  const old = manager.loadTasksConfig();
  projectId.value = "two";
  const current = manager.loadTasksConfig();
  pending[1]!(Response.json({ tasks: [], runs: [], tickIntervalMs: 1000 }));
  await current;
  pending[0]!(Response.json({ error: "old error" }, { status: 400 }));
  await old;
  assert.equal(manager.tasksConfig.value?.tickIntervalMs, 1000);
  assert.equal(manager.planError.value, "");
  manager.newTaskText.value = "new task";
  const creating = manager.createUserTask();
  projectId.value = "three";
  manager.newTaskText.value = "another project draft";
  pending[2]!(Response.json({ tasks: [], runs: [], tickIntervalMs: 9999 }));
  await creating;
  assert.equal(manager.tasksConfig.value, null);
  assert.equal(manager.newTaskText.value, "another project draft");
  const disposed = manager.loadTasksConfig();
  scope.stop();
  pending[3]!(Response.json({ error: "disposed error" }, { status: 400 }));
  await disposed;
  assert.equal(manager.planError.value, "");
});

test("silent task refresh preserves the edited form", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ tasks: [], runs: [], tickIntervalMs: 1000 }));
  const scope = effectScope();
  const manager = scope.run(() => useTaskManager({ projectId: ref("one"),
    resources: ref([{ pluginId: "pinory-tasks", enabled: true } as ResourceItem]), panelVisible: ref(false), onConfigChanged: async () => {} }))!;
  try {
    await manager.loadTasksConfig();
    manager.planForm.value.tickIntervalMs = 9999;
    await manager.loadTasksConfig({ silent: true });
    assert.equal(manager.planForm.value.tickIntervalMs, 9999);
  } finally { scope.stop(); }
});
