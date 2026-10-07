import assert from "node:assert/strict";
import { test } from "node:test";
import { effectScope, ref } from "vue";
import { useTaskManager } from "./task-manager.ts";
import type { TasksConfig } from "./types.ts";

function config(tickIntervalMs = 60000): TasksConfig {
  return { enabled: true, tickIntervalMs, maxDuePerTick: 1, displayTriggeredMessages: false,
    dryRun: false, projectKey: "test", dataDir: "data", projectSettingsPath: "settings.json",
    promptsOverridePath: "prompts.json", channels: [], tasks: [], runs: [] };
}

test("task reads ignore older responses, mutations supersede reads, and disposal ignores late results", async () => {
  const pending: Array<{ resolve: (value: TasksConfig) => void; reject: (error: Error) => void }> = [];
  const scope = effectScope();
  const manager = scope.run(() => useTaskManager({ panelVisible: ref(false),
    callApi: <T>() => new Promise<T>((resolve, reject) => pending.push({ resolve: value => resolve(value as T), reject })) }))!;
  try {
    const old = manager.loadTasksConfig(), current = manager.loadTasksConfig();
    pending[1]!.resolve(config(5000)); await current;
    pending[0]!.reject(new Error("old failure")); await old;
    assert.equal(manager.tasksConfig.value?.tickIntervalMs, 5000);
    assert.equal(manager.planError.value, "");
    const refresh = manager.loadTasksConfig({ silent: true });
    manager.newTaskText.value = "task";
    const creation = manager.createUserTask();
    pending[3]!.resolve(config(10000)); await creation;
    pending[2]!.resolve(config(9999)); await refresh;
    assert.equal(manager.tasksConfig.value?.tickIntervalMs, 10000);
    assert.equal(manager.newTaskText.value, "");
    const disposed = manager.loadTasksConfig();
    scope.stop(); pending[4]!.reject(new Error("disposed failure")); await disposed;
    assert.equal(manager.planError.value, "");
    assert.equal(manager.tasksConfig.value?.tickIntervalMs, 10000);
  } finally { scope.stop(); }
});

test("refresh preserves dirty forms, updates clean forms, and saves through the App API", async () => {
  const scope = effectScope();
  const requests: Record<string, unknown>[] = [];
  let latest = config();
  const manager = scope.run(() => useTaskManager({ panelVisible: ref(false), callApi: async <T>(body: Record<string, unknown>) => {
    requests.push(body); return latest as T;
  } }))!;
  try {
    await manager.loadTasksConfig();
    assert.equal(manager.planForm.value.displayTriggeredMessages, false);
    assert.equal(manager.hasUnsavedChanges.value, false);
    manager.planForm.value.tickIntervalMs = 9999;
    latest = config(5000); await manager.loadTasksConfig({ silent: true });
    assert.equal(manager.planForm.value.tickIntervalMs, 9999);
    assert.equal(manager.hasUnsavedChanges.value, true);
    await manager.saveTasksConfig();
    assert.equal(requests.at(-1)?.action, "write-config");
    assert.equal(requests.at(-1)?.displayTriggeredMessages, false);
    assert.equal(manager.hasUnsavedChanges.value, false);
    latest = config(10000); await manager.loadTasksConfig({ silent: true });
    assert.equal(manager.planForm.value.tickIntervalMs, 10000);
    manager.newTaskText.value = "unfinished";
    assert.equal(manager.hasUnsavedChanges.value, true);
    latest = { ...config(), channels: [{ id: "test", label: "Test" }] };
    await manager.loadTasksConfig({ silent: true });
    assert.deepEqual(manager.taskChannelOptions.value, latest.channels);
  } finally { scope.stop(); }
});

test("refresh recovers from errors without discarding drafts", async () => {
  const scope = effectScope();
  let fails = true;
  const manager = scope.run(() => useTaskManager({ panelVisible: ref(false), callApi: async <T>() => {
    if (fails) throw new Error("temporary failure"); return config() as T;
  } }))!;
  try {
    await manager.loadTasksConfig(); assert.match(manager.planError.value, /temporary/);
    manager.newTaskText.value = "draft"; fails = false;
    await manager.loadTasksConfig({ silent: true });
    assert.equal(manager.planError.value, "");
    assert.equal(manager.newTaskText.value, "draft");
    assert.equal(manager.planForm.value.tickIntervalMs, 60000);
    assert.equal(manager.isLoadingPlan.value, false);
  } finally { scope.stop(); }
});
