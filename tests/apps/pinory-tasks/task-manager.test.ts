import assert from "node:assert/strict";
import { test } from "node:test";
import { createTaskManager as createManager } from "../../../resources/apps/pinory-tasks/ui/task-manager.ts";
import { createTaskTargets } from "../../../resources/apps/pinory-tasks/ui/task-targets.ts";
import type { TasksConfig, TaskConditions, TaskItem, TaskRun } from "../../../resources/apps/pinory-tasks/ui/types.ts";

function createTaskManager(options: Omit<Parameters<typeof createManager>[0], "account">) {
  return createManager({ ...options, account: createTaskTargets(async () => { throw new Error("Unexpected account request"); }) });
}

function config(maxDuePerTick = 1): TasksConfig {
  return { enabled: true, maxDuePerTick, displayTriggeredMessages: false,
    dryRun: false, projectKey: "test", dataDir: "data", settingsPath: "data/settings.json",
    channels: [], tasks: [], runs: [] };
}

function task(id: "heartbeat", conditions: TaskConditions): TaskItem {
  return { id, title: id, kind: id, builtIn: true, enabled: false, createdAt: "", completedAt: "",
    intervalMs: 60000, firstDelayMs: 60000, onceAt: "", scheduleKind: "interval", schedulePreset: "",
    scheduleCronExpr: "", scheduleCronTz: "", delivery: "headless", channelTarget: "", channelTargetLabel: "",
    executionMode: "single", loopMaxSteps: 1, loopMaxMinutes: 1, maxFailures: 3, prompt: "prompt",
    conditions, completed: false, lastRunAt: "", nextRunAt: "", lastStatus: "",
    lastError: "", failureCount: 0, triggerCount: 0 };
}

test("accepted or approval-blocked runs never display successful delivery", () => {
  const manager = createTaskManager({ panelVisible: () => false, callApi: async <T>() => config() as T });
  try {
    for (const executionMode of ["single", "loop"] as const) {
      const run = { status: "queued", executionMode, finishedAt: "", loopControl: "", delivery: "new-session" } as TaskRun;
      assert.match(manager.runStatusLabel(run), /排队中|执行中|运行中/);
      assert.doesNotMatch(manager.runStatusLabel(run), /已投递|成功/);
      assert.equal(manager.runStatusLabel({ ...run, status: "error", message: "权限审批超时" }), "失败");
      assert.equal(manager.runStatusLabel({ ...run, status: "skipped" }), "跳过");
      assert.equal(manager.runStatusLabel({ ...run, status: "success" }), "成功");
    }
  } finally { manager.dispose(); }
});

test("App condition edits preserve other settings, avoid mutating loaded data, and reject invalid times", async () => {
  const requests: Record<string, unknown>[] = [];
  const latest = { ...config(), tasks: [task("heartbeat", { daysOfWeek: [1], timeWindows: [{ start: "22:00", end: "06:00" }] })] };
  const manager = createTaskManager({ panelVisible: () => false, callApi: async <T>(body: Record<string, unknown>) => {
    requests.push(body); return latest as T;
  } });
  try {
    await manager.loadTasksConfig();
    manager.planForm.heartbeat.conditions.daysOfWeek!.push(3);
    assert.equal(manager.hasUnsavedChanges, true);
    assert.deepEqual(latest.tasks[0]!.conditions.daysOfWeek, [1]);
    await manager.saveTasksConfig();
    const saved = requests.at(-1)!;
    assert.equal(saved.action, "write-settings");
    for (const key of ["maxDuePerTick", "displayTriggeredMessages", "dryRun"]) {
      assert.equal(key in saved, false);
    }
    assert.deepEqual((saved.heartbeat as { conditions: TaskConditions }).conditions.daysOfWeek, [1, 3]);
    assert.equal(saved.dream, undefined);
    manager.planForm.heartbeat.conditions.timeWindows = [{ start: "", end: "06:00" }];
    const count = requests.length;
    await manager.saveTasksConfig();
    assert.equal(requests.length, count);
    assert.match(manager.planError, /执行时段/);
    assert.equal(manager.hasUnsavedChanges, true);
  } finally { manager.dispose(); }
});

test("task reads ignore older responses, mutations supersede reads, and disposal ignores late results", async () => {
  const pending: Array<{ resolve: (value: TasksConfig) => void; reject: (error: Error) => void }> = [];
  const manager = createTaskManager({ panelVisible: () => false,
    callApi: <T>() => new Promise<T>((resolve, reject) => pending.push({ resolve: value => resolve(value as T), reject })) });
  try {
    const old = manager.loadTasksConfig(), current = manager.loadTasksConfig();
    pending[1]!.resolve(config(5)); await current;
    pending[0]!.reject(new Error("old failure")); await old;
    assert.equal(manager.tasksConfig?.maxDuePerTick, 5);
    assert.equal(manager.planError, "");
    const refresh = manager.loadTasksConfig({ silent: true });
    manager.newTaskText = "task";
    const creation = manager.createUserTask();
    pending[3]!.resolve(config(10)); await creation;
    pending[2]!.resolve(config(9)); await refresh;
    assert.equal(manager.tasksConfig?.maxDuePerTick, 10);
    assert.equal(manager.newTaskText, "");
    const disposed = manager.loadTasksConfig();
    manager.dispose(); pending[4]!.reject(new Error("disposed failure")); await disposed;
    assert.equal(manager.planError, "");
    assert.equal(manager.tasksConfig?.maxDuePerTick, 10);
  } finally { manager.dispose(); }
});

test("refresh preserves dirty forms, updates clean forms, and saves through the App API", async () => {
  const requests: Record<string, unknown>[] = [];
  let latest = { ...config(), tasks: [task("heartbeat", {})] };
  const manager = createTaskManager({ panelVisible: () => false, callApi: async <T>(body: Record<string, unknown>) => {
    requests.push(body); return latest as T;
  } });
  try {
    await manager.loadTasksConfig();
    assert.equal(manager.hasUnsavedChanges, false);
    manager.planForm.heartbeat.intervalMs = 9;
    latest = { ...latest, maxDuePerTick: 5 }; await manager.loadTasksConfig({ silent: true });
    assert.equal(manager.planForm.heartbeat.intervalMs, 9);
    assert.equal(manager.hasUnsavedChanges, true);
    await manager.saveTasksConfig();
    assert.equal(requests.at(-1)?.action, "write-settings");
    assert.equal(requests.at(-1)?.maxDuePerTick, undefined);
    assert.equal(manager.hasUnsavedChanges, false);
    latest = { ...latest, maxDuePerTick: 10 }; await manager.loadTasksConfig({ silent: true });
    assert.equal(manager.planForm.heartbeat.intervalMs, 60000);
    assert.equal(manager.hasUnsavedChanges, false);
    assert.equal(manager.tasksConfig?.maxDuePerTick, 10);
    manager.newTaskText = "unfinished";
    assert.equal(manager.hasUnsavedChanges, true);
    latest = { ...config(), channels: [{ id: "test", label: "Test" }] };
    await manager.loadTasksConfig({ silent: true });
    assert.deepEqual(manager.taskChannelOptions, latest.channels);
  } finally { manager.dispose(); }
});

test("refresh recovers from errors without discarding drafts", async () => {
  let fails = true;
  const manager = createTaskManager({ panelVisible: () => false, callApi: async <T>() => {
    if (fails) throw new Error("temporary failure"); return config() as T;
  } });
  try {
    await manager.loadTasksConfig(); assert.match(manager.planError, /temporary/);
    manager.newTaskText = "draft"; fails = false;
    await manager.loadTasksConfig({ silent: true });
    assert.equal(manager.planError, "");
    assert.equal(manager.newTaskText, "draft");
    assert.equal(manager.planForm.heartbeat.intervalMs, 15 * 60000);
    assert.equal(manager.isLoadingPlan, false);
  } finally { manager.dispose(); }
});

test("a scheduled Bot task can be saved while the project configuration is still loading", async () => {
  let resolveProject!: (value: TasksConfig) => void;
  const project = new Promise<TasksConfig>(resolve => { resolveProject = resolve; });
  const localCalls: string[] = [];
  const accountCalls: string[] = [];
  const option = { direction: "push", product: "bot:example", name: "Example", free: true };
  const account = createTaskTargets(async <T>(body: Record<string, unknown>) => {
    accountCalls.push(String(body.action));
    return { targets: [option], tasks: [], runs: [] } as T;
  });
  const manager = createManager({ panelVisible: () => true, account, callApi: <T>(body: Record<string, unknown>) => {
    localCalls.push(String(body.action));
    return project as Promise<T>;
  } });
  const local = manager.loadTasksConfig();
  try {
    await account.refresh();
    assert.equal(manager.canCreateTask, true);
    assert.equal(manager.tasksConfig, null);
    manager.newTask();
    assert.ok(manager.taskDraft?.botTarget);
    assert.equal(manager.taskDraft.botTarget.direction, "push");
    manager.taskDraft.botTarget.product = option.product;
    manager.taskDraft.botTarget.destination = "test-conversation";
    manager.taskDraft.onceAt = "2026-11-28T12:00:00Z";
    manager.taskDraft.title = "Report";
    manager.taskDraft.prompt = "Send the report";
    await manager.confirmTaskDraft();
    assert.equal(manager.taskDraft, null);
    assert.equal(manager.isLoadingPlan, true);
    assert.deepEqual(accountCalls, ["list", "save", "list"]);
    assert.deepEqual(localCalls, ["read-config"]);
    resolveProject(config(5));
    await local;
    assert.equal((manager.tasksConfig as TasksConfig | null)?.maxDuePerTick, 5);
  } finally { manager.dispose(); resolveProject(config()); }
});
