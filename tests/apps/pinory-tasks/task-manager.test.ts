import assert from "node:assert/strict";
import { test } from "node:test";
import { effectScope, ref } from "vue";
import { useTaskManager } from "../../../resources/apps/pinory-tasks/ui/task-manager.ts";
import type { TasksConfig, TaskConditions, TaskItem, TaskRun } from "../../../resources/apps/pinory-tasks/ui/types.ts";

function config(tickIntervalMs = 60000): TasksConfig {
  return { enabled: true, tickIntervalMs, maxDuePerTick: 1, displayTriggeredMessages: false,
    dryRun: false, projectKey: "test", dataDir: "data", settingsPath: "data/settings.json",
    channels: [], tasks: [], runs: [] };
}

function task(id: "heartbeat" | "dream", conditions: TaskConditions): TaskItem {
  return { id, title: id, kind: id, builtIn: true, enabled: false, createdAt: "", completedAt: "",
    intervalMs: 60000, firstDelayMs: 60000, onceAt: "", scheduleKind: "interval", schedulePreset: "",
    scheduleCronExpr: "", scheduleCronTz: "", delivery: "headless", channelTarget: "", channelTargetLabel: "",
    executionMode: "single", loopMaxSteps: 1, loopMaxMinutes: 1, maxFailures: 3, prompt: "prompt",
    conditions, completed: false, govern: true, discover: false, lastRunAt: "", nextRunAt: "", lastStatus: "",
    lastError: "", failureCount: 0, triggerCount: 0 };
}

test("accepted or approval-blocked runs never display successful delivery", () => {
  const scope = effectScope();
  const manager = scope.run(() => useTaskManager({ panelVisible: ref(false), callApi: async <T>() => config() as T }))!;
  try {
    for (const executionMode of ["single", "loop"] as const) {
      const run = { status: "queued", executionMode, finishedAt: "", loopControl: "", delivery: "new-session" } as TaskRun;
      assert.match(manager.runStatusLabel(run), /执行中|运行中/);
      assert.doesNotMatch(manager.runStatusLabel(run), /已投递|成功/);
      assert.equal(manager.runStatusLabel({ ...run, status: "error", message: "权限审批超时" }), "失败");
      assert.equal(manager.runStatusLabel({ ...run, status: "skipped" }), "跳过");
      assert.equal(manager.runStatusLabel({ ...run, status: "success" }), "成功");
    }
  } finally { scope.stop(); }
});

test("App condition edits preserve other settings, avoid mutating loaded data, and reject invalid times", async () => {
  const scope = effectScope(), requests: Record<string, unknown>[] = [];
  const latest = { ...config(), tasks: [task("heartbeat", { daysOfWeek: [1], timeWindows: [{ start: "22:00", end: "06:00" }] }),
    task("dream", { requireFiles: ["memory.md"], retryAfterMs: 90000 })] };
  const manager = scope.run(() => useTaskManager({ panelVisible: ref(false), callApi: async <T>(body: Record<string, unknown>) => {
    requests.push(body); return latest as T;
  } }))!;
  try {
    await manager.loadTasksConfig();
    manager.planForm.value.heartbeat.conditions.daysOfWeek!.push(3);
    assert.equal(manager.hasUnsavedChanges.value, true);
    assert.deepEqual(latest.tasks[0]!.conditions.daysOfWeek, [1]);
    await manager.saveTasksConfig();
    const saved = requests.at(-1)!;
    assert.equal(saved.action, "write-settings");
    for (const key of ["tickIntervalMs", "maxDuePerTick", "displayTriggeredMessages", "dryRun"]) {
      assert.equal(key in saved, false);
    }
    assert.deepEqual((saved.heartbeat as { conditions: TaskConditions }).conditions.daysOfWeek, [1, 3]);
    assert.deepEqual((saved.dream as { conditions: TaskConditions }).conditions, latest.tasks[1]!.conditions);
    assert.equal((saved.dream as { prompt?: string }).prompt, undefined);
    manager.planForm.value.heartbeat.conditions.timeWindows = [{ start: "", end: "06:00" }];
    const count = requests.length;
    await manager.saveTasksConfig();
    assert.equal(requests.length, count);
    assert.match(manager.planError.value, /执行时段/);
    assert.equal(manager.hasUnsavedChanges.value, true);
  } finally { scope.stop(); }
});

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
  let latest = { ...config(), tasks: [task("heartbeat", {}), task("dream", {})] };
  const manager = scope.run(() => useTaskManager({ panelVisible: ref(false), callApi: async <T>(body: Record<string, unknown>) => {
    requests.push(body); return latest as T;
  } }))!;
  try {
    await manager.loadTasksConfig();
    assert.equal(manager.hasUnsavedChanges.value, false);
    manager.planForm.value.heartbeat.intervalMs = 9999;
    latest = { ...latest, tickIntervalMs: 5000 }; await manager.loadTasksConfig({ silent: true });
    assert.equal(manager.planForm.value.heartbeat.intervalMs, 9999);
    assert.equal(manager.hasUnsavedChanges.value, true);
    await manager.saveTasksConfig();
    assert.equal(requests.at(-1)?.action, "write-settings");
    assert.equal(requests.at(-1)?.tickIntervalMs, undefined);
    assert.equal(manager.hasUnsavedChanges.value, false);
    latest = { ...latest, tickIntervalMs: 10000 }; await manager.loadTasksConfig({ silent: true });
    assert.equal(manager.planForm.value.heartbeat.intervalMs, 60000);
    assert.equal(manager.hasUnsavedChanges.value, false);
    assert.equal(manager.tasksConfig.value?.tickIntervalMs, 10000);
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
    assert.equal(manager.planForm.value.heartbeat.intervalMs, 15 * 60000);
    assert.equal(manager.isLoadingPlan.value, false);
  } finally { scope.stop(); }
});
