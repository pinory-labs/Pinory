import { language, text } from "./language.ts";
import { observable } from "mobx";
import { defaultBotTaskMaximum } from "../../../extension-runtime/bot-task-contract.ts";
import type { createTaskTargets } from "./task-targets";
import type {
  TasksConfig,
  TaskDraft,
  TaskRun,
  TaskItem,
  TaskScheduleKind,
  TaskDelivery,
  LoopControlAction,
  LoopEvent,
  TaskConditions,
  BotTaskTarget,
} from "./types";
type PlanTaskId = "heartbeat";
type UserTaskPanelId = "custom" | "open" | "completed" | "recurring";
type PlanPanelId = PlanTaskId | UserTaskPanelId;
type TaskDraftMode = TaskDraft["mode"];

type PlanForm = {
  heartbeat: {
    enabled: boolean;
    intervalMs: number;
    firstDelayMs: number;
    maxFailures: number;
    conditions: TaskConditions;
    prompt: string;
  };
};
type PlanSavePayload = PlanForm;

const taskSchedulePresetOptions = [
  { id: "every-morning", label: "dailyMorning", cron: "0 8 * * *" },
  { id: "every-evening", label: "dailyEvening", cron: "0 18 * * *" },
  { id: "hourly", label: "hourly", cron: "0 * * * *" },
  { id: "weekdays", label: "weekdays", cron: "0 9 * * 1-5" },
  { id: "weekly", label: "mondays", cron: "0 9 * * 1" },
  { id: "monthly", label: "monthlyFirst", cron: "0 9 1 * *" },
] as const;
export function createTaskManager(options: {
  panelVisible: () => boolean;
  callApi: <T>(body: Record<string, unknown>) => Promise<T>;
  account: Pick<ReturnType<typeof createTaskTargets>, "rows" | "save" | "remove">;
}) {
  const ui = observable(
    {
      tasksConfig: null as TasksConfig | null,
      selectedPlanTaskId: "custom" as PlanPanelId,
      newTaskText: "",
      taskDraft: null as TaskDraft | null,
      taskDraftTargetId: "",
      taskMutationId: "",
      loopRunMutationId: "",
      expandedLoopRunId: "",
      editingTaskId: "",
      taskTitleDraft: "",
      deletingTaskId: "",
      planForm: createDefaultPlanForm() as PlanForm,
      isLoadingPlan: false,
      isSavingPlan: false,
      planError: "",
      projectLoadError: "",
      planSaveStatus: "",
      savedForm: "",
    },
    {},
  );
  const derived = observable({
    get visiblePlanError() {
      return [ui.planError, ui.projectLoadError, ui.tasksConfig?.backgroundWarning, options.account.rows.warning].filter(Boolean).join(" ");
    },
    get taskChannelOptions() {
      return ui.tasksConfig?.channels ?? [];
    },
    get hasUnsavedChanges() {
      return (
        !!ui.newTaskText.trim() ||
        !!ui.taskDraft ||
        !!ui.editingTaskId ||
        (Boolean(ui.savedForm) && JSON.stringify(ui.planForm) !== ui.savedForm)
      );
    },
    get heartbeatTask() {
      return (
        ui.tasksConfig?.tasks.find((task) => task.id === "heartbeat") ?? null
      );
    },
    get customPlanTasks() {
      return [...(ui.tasksConfig?.tasks.filter(task => !task.builtIn) ?? []), ...options.account.rows.tasks];
    },
    get unfinishedUserTasks() {
      return derived.customPlanTasks.filter((task) => !task.completed);
    },
    get openUserTasks() {
      return derived.unfinishedUserTasks;
    },
    get completedUserTasks() {
      return derived.customPlanTasks.filter((task) => task.completed);
    },
    get openTaskItems() {
      return derived.unfinishedUserTasks.filter((task) =>
        isExecutableTask(task),
      );
    },
    get recurringUserTasks() {
      return derived.openTaskItems.filter((task) => isRecurringTask(task));
    },
    get planRuns() {
      return [...(ui.tasksConfig?.runs ?? []), ...options.account.rows.runs]
        .sort((a, b) => (b.finishedAt || b.createdAt).localeCompare(a.finishedAt || a.createdAt));
    },
    get activeLoopRunByTaskId() {
      const result = new Map<string, TaskRun>();
      for (const run of derived.planRuns) {
        if (!isActiveLoopRun(run)) continue;
        const existing = result.get(run.taskId);
        if (!existing || runSortTime(run) > runSortTime(existing))
          result.set(run.taskId, run);
      }
      return result;
    },
    get visibleUserTasks() {
      if (ui.selectedPlanTaskId === "open")
        return sortUserTasksByRunState(derived.openTaskItems);
      if (ui.selectedPlanTaskId === "completed")
        return sortUserTasksByRunState(derived.completedUserTasks);
      if (ui.selectedPlanTaskId === "recurring")
        return sortUserTasksByRunState(derived.recurringUserTasks);
      return sortUserTasksByRunState(derived.openUserTasks);
    },
    get isTaskDraftVisible() {
      return Boolean(
        ui.taskDraft &&
          (!ui.taskDraftTargetId ||
            derived.visibleUserTasks.some(
              (task) => task.id === ui.taskDraftTargetId,
            )),
      );
    },
    get selectedUserTaskPanelTitle() {
      if (ui.selectedPlanTaskId === "open") return text("openTasks");
      if (ui.selectedPlanTaskId === "completed") return text("completedItems");
      if (ui.selectedPlanTaskId === "recurring") return text("recurringTasks");
      return text("todos");
    },
    get selectedUserTaskPanelCount() {
      return derived.visibleUserTasks.length;
    },
    get isUserTaskPanel() {
      return (
        ui.selectedPlanTaskId === "custom" ||
        ui.selectedPlanTaskId === "open" ||
        ui.selectedPlanTaskId === "completed" ||
        ui.selectedPlanTaskId === "recurring"
      );
    },
    get planRunStats() {
      return {
        total: derived.planRuns.length,
        errors: derived.planRuns.filter((run) => run.status === "error").length,
        success: derived.planRuns.filter((run) => run.status === "success")
          .length,
        skipped: derived.planRuns.filter((run) => run.status === "skipped")
          .length,
      };
    },
    get hasActiveLoopRun() {
      return derived.activeLoopRunByTaskId.size > 0;
    },
  });
  let disposed = false;
  let generation = 0;
  let loadSequence = 0;
  let mutationSequence = 0;
  function beginOperation(kind: "load" | "mutation" | "account-mutation" = "mutation") {
    const epoch = generation;
    const request = kind === "load" ? ++loadSequence : ++mutationSequence;
    if (kind === "mutation") {
      loadSequence++;
      ui.isLoadingPlan = false;
    }
    return {
      current: () =>
        !disposed &&
        generation === epoch &&
        request === (kind === "load" ? loadSequence : mutationSequence),
    };
  }
  function createDefaultPlanForm(): PlanForm {
    return {
      heartbeat: {
        enabled: false,
        intervalMs: 15 * 60000,
        firstDelayMs: 15 * 60000,
        maxFailures: 3,
        conditions: {},
        prompt: "",
      },
    };
  }
  function createPlanForm(config: TasksConfig): PlanForm {
    const heartbeat = config.tasks.find((task) => task.id === "heartbeat");
    const fallback = createDefaultPlanForm();
    return {
      heartbeat: {
        enabled: heartbeat?.enabled ?? fallback.heartbeat.enabled,
        intervalMs: heartbeat?.intervalMs ?? fallback.heartbeat.intervalMs,
        firstDelayMs:
          heartbeat?.firstDelayMs ?? fallback.heartbeat.firstDelayMs,
        maxFailures: heartbeat?.maxFailures ?? fallback.heartbeat.maxFailures,
        conditions: copyConditions(heartbeat?.conditions ?? {}),
        prompt: heartbeat?.prompt ?? fallback.heartbeat.prompt,
      },
    };
  }
  function normalizePlanForm(form: PlanForm): PlanForm {
    const minute = 60000;
    return {
      heartbeat: {
        enabled: form.heartbeat.enabled,
        intervalMs: clampDurationMs(
          form.heartbeat.intervalMs,
          5000,
          365 * 24 * 60 * minute,
        ),
        firstDelayMs: clampDurationMs(
          form.heartbeat.firstDelayMs,
          0,
          365 * 24 * 60 * minute,
        ),
        maxFailures: clampIntegerInput(form.heartbeat.maxFailures, 0, 100),
        conditions: checkedConditions(form.heartbeat.conditions),
        prompt: form.heartbeat.prompt.trim(),
      },
    };
  }
  function planMinutes(
    taskId: PlanTaskId,
    field: "intervalMs" | "firstDelayMs",
  ): number {
    const source = ui.planForm[taskId];
    return Math.round(source[field] / 60000);
  }
  function setPlanMinutes(
    taskId: PlanTaskId,
    field: "intervalMs" | "firstDelayMs",
    event: Event,
  ) {
    const input = event.target as HTMLInputElement | null;
    const minutes = input ? Number(input.value) : NaN;
    const value = Number.isFinite(minutes)
      ? Math.max(0, Math.floor(minutes)) * 60000
      : 0;
    ui.planForm[taskId][field] = value;
  }
  function taskStatusLabel(task: TaskItem | null) {
    if (!task) return text("notLoaded");
    if (task.completed) return text("completed");
    if (
      task.kind === "reminder" &&
      task.onceAt &&
      Date.parse(task.onceAt) <= Date.now()
    )
      return text("due");
    if (task.kind === "todo") return text("todo");
    if (!task.enabled) return text("disabled");
    if (task.botTarget) {
      if (task.lastStatus === "waiting") return text("waitingForHost");
      if (task.lastStatus === "queued") return text("queued");
      if (task.lastStatus === "running") return text("running");
      if (task.nextRunAt) return text("nextAt", { v1: String(formatPlanTime(task.nextRunAt)) });
      if (task.lastStatus === "success") return text("delivered");
      if (task.lastStatus === "error") return text("failed");
      if (task.lastStatus === "expired") return text("expired");
      if (task.lastStatus === "cancelled") return text("cancelled");
    }
    if (task.lastStatus) return task.lastStatus;
    if (task.nextRunAt) return text("nextAt", { v1: String(formatPlanTime(task.nextRunAt)) });
    return text("waitingForSchedule");
  }
  function taskScheduleLabel(task: TaskItem | null) {
    if (!task) return "";
    if (task.kind === "todo") return text("todo");
    if (task.onceAt) return text("onceAt", { v1: String(formatPlanTime(task.onceAt)) });
    if (task.botTarget) return text("dailyAt", { v1: String(task.botTarget.time), v2: String(task.botTarget.zone) });
    if (task.scheduleKind === "preset")
      return taskPresetLabel(task.schedulePreset);
    if (task.scheduleKind === "cron")
      return `cron：${task.scheduleCronExpr || "-"}`;
    const interval = task.intervalMs
      ? formatDurationLabel(task.intervalMs)
      : "-";
    const firstDelay = task.firstDelayMs
      ? formatDurationLabel(task.firstDelayMs)
      : text("immediately");
    return text("intervalAndFirst", { v1: String(interval), v2: String(firstDelay) });
  }
  function taskTimelineLabel(task: TaskItem) {
    if (!task.completed) return taskScheduleLabel(task);
    const started = task.createdAt
      ? text("startedAt", { v1: String(formatPlanTime(task.createdAt)) })
      : "";
    const completed = task.completedAt
      ? text("finishedAt", { v1: String(formatPlanTime(task.completedAt)) })
      : text("completed");
    return [started, completed].filter(Boolean).join(" · ");
  }
  function taskDraftModeLabel(draft: TaskDraft | null) {
    if (!draft) return "";
    if (draft.mode === "agent") return text("automatedTask");
    if (draft.mode === "reminder") return text("scheduledReminder");
    return text("plainTodo");
  }
  function taskDraftScheduleLabel(draft: TaskDraft | null) {
    if (!draft || draft.scheduleKind === "none") return text("noTime");
    if (draft.scheduleKind === "once")
      return draft.onceAt ? formatPlanTime(draft.onceAt) : text("invalidOnceTime");
    if (draft.botTarget) return text("dailyAt", { v1: String(draft.botTarget.time), v2: String(draft.botTarget.zone) });
    if (draft.scheduleKind === "preset")
      return taskPresetLabel(draft.schedulePreset);
    if (draft.scheduleKind === "cron") return `cron：${draft.cronExpr || "-"}`;
    const interval = draft.everyMs ? formatDurationLabel(draft.everyMs) : "-";
    const firstDelay = draft.firstDelayMs
      ? formatDurationLabel(draft.firstDelayMs)
      : text("immediately");
    return text("intervalAndFirst", { v1: String(interval), v2: String(firstDelay) });
  }
  function taskDraftSourceLabel(draft: TaskDraft | null) {
    if (!draft) return "";
    const source = draft.source === "ai" ? text("aiDraft") : text("ruleFallback");
    const confidence =
      draft.confidence === "high"
        ? text("highConfidence")
        : draft.confidence === "medium"
          ? text("mediumConfidence")
          : text("lowConfidence");
    return `${source} · ${confidence}`;
  }
  function taskDraftEveryMinutes() {
    const everyMs = ui.taskDraft?.everyMs ?? 60 * 60000;
    return Math.max(1, Math.round(everyMs / 60000));
  }
  function setTaskDraftEveryMinutes(event: Event) {
    if (!ui.taskDraft) return;
    const input = event.target as HTMLInputElement | null;
    const minutes = input ? Number(input.value) : NaN;
    const value =
      (Number.isFinite(minutes) ? Math.max(1, Math.floor(minutes)) : 1) * 60000;
    ui.taskDraft.everyMs = value;
    if (
      ui.taskDraft.firstDelayMs === null ||
      ui.taskDraft.firstDelayMs === undefined
    ) {
      ui.taskDraft.firstDelayMs = value;
    }
  }
  function taskDraftOnceLocalValue() {
    return toDateTimeLocalValue(ui.taskDraft?.onceAt ?? "");
  }
  function setTaskDraftOnceAt(event: Event) {
    if (!ui.taskDraft) return;
    const input = event.target as HTMLInputElement | null;
    ui.taskDraft.onceAt = fromDateTimeLocalValue(input?.value ?? "");
  }
  function setTaskDraftScheduleKind(event: Event) {
    if (!ui.taskDraft) return;
    const input = event.target as HTMLSelectElement | null;
    ui.taskDraft.scheduleKind = normalizeTaskScheduleKind(input?.value);
    normalizeTaskDraftSchedule();
  }
  function setTaskDraftPreset(value: TaskDraft["schedulePreset"]) {
    if (!ui.taskDraft) return;
    ui.taskDraft.schedulePreset = value;
    ui.taskDraft.scheduleKind = "preset";
  }
  function setTaskDraftCronExpr(event: Event) {
    if (!ui.taskDraft) return;
    const input = event.target as HTMLInputElement | null;
    ui.taskDraft.cronExpr = input?.value ?? "";
  }
  function setTaskDraftCronTz(event: Event) {
    if (!ui.taskDraft) return;
    const input = event.target as HTMLInputElement | null;
    ui.taskDraft.cronTz = input?.value ?? "";
  }
  function normalizeTaskDraftSchedule() {
    const draft = ui.taskDraft;
    if (!draft) return;
    if (draft.scheduleKind === "once" && !draft.onceAt) {
      draft.onceAt = new Date(Date.now() + 60 * 60000).toISOString();
    }
    if (draft.scheduleKind === "interval" && !draft.everyMs) {
      draft.everyMs = 60 * 60000;
      draft.firstDelayMs = 60 * 60000;
    }
    if (draft.scheduleKind === "preset" && !draft.schedulePreset) {
      draft.schedulePreset = "every-morning";
    }
    if (draft.scheduleKind === "cron" && !draft.cronExpr) {
      draft.cronExpr = "0 9 * * *";
      draft.cronTz = draft.cronTz || "Asia/Shanghai";
    }
    draft.executionMode = normalizeTaskExecutionMode(
      draft.executionMode,
      draft.mode,
    );
    draft.channelTarget = normalizeTaskChannelTarget(
      draft.channelTarget,
      draft.mode,
    );
    draft.loopMaxSteps = normalizeLoopBudget(draft.loopMaxSteps, 5, 1, 20);
    draft.loopMaxMinutes = normalizeLoopBudget(
      draft.loopMaxMinutes,
      15,
      1,
      180,
    );
  }
  function normalizeTaskScheduleKind(value: unknown): TaskScheduleKind {
    if (
      value === "once" ||
      value === "interval" ||
      value === "preset" ||
      value === "cron"
    )
      return value;
    return "none";
  }
  function toDateTimeLocalValue(value: string) {
    const date = value ? new Date(value) : null;
    if (!date || !Number.isFinite(date.getTime())) return "";
    const offsetMs = date.getTimezoneOffset() * 60000;
    return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16);
  }
  function fromDateTimeLocalValue(value: string) {
    if (!value) return "";
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : "";
  }
  function taskBadges(task: TaskItem) {
    const badges: { key: string; label: string; tone?: string }[] = [];
    const add = (key: Parameters<typeof text>[0], tone?: string) => badges.push({ key, label: text(key), tone });
    if (task.botTarget) add(task.botTarget.direction === "send" ? "sendToBot" : "botDelivery");
    else if (task.kind === "agent") add("automatedTask", "agent");
    if (task.executionMode === "loop") add("longTask", "agent");
    if (task.kind === "reminder") badges.push({ key: "channel", label: taskChannelTargetLabel(task.channelTarget, task.channelTargetLabel) });
    if (isRecurringTask(task)) add("recurring", "cycle");
    if (!task.enabled && task.kind !== "todo" && !task.completed) add("notEnabled");
    if (hasActiveTaskRun(task) || task.lastStatus === "running" || (!task.botTarget && task.lastStatus === "queued"))
      add("inProgress", "running");
    if (task.lastStatus === "error" || task.lastError) add("runFailed", "error");
    return badges;
  }
  function sortUserTasksByRunState(tasks: TaskItem[]) {
    return [...tasks].sort((a, b) => {
      const aRun = derived.activeLoopRunByTaskId.get(a.id);
      const bRun = derived.activeLoopRunByTaskId.get(b.id);
      if (aRun && bRun) return runSortTime(bRun) - runSortTime(aRun);
      if (aRun) return -1;
      if (bRun) return 1;
      return 0;
    });
  }
  function hasActiveTaskRun(task: TaskItem) {
    return derived.activeLoopRunByTaskId.has(task.id);
  }
  function isExecutableTask(task: TaskItem) {
    return task.kind === "agent" || task.kind === "reminder";
  }
  function isRecurringTask(task: TaskItem) {
    return (
      task.scheduleKind === "interval" ||
      task.scheduleKind === "preset" ||
      task.scheduleKind === "cron"
    );
  }
  function taskPresetLabel(value: TaskDraft["schedulePreset"]) {
    return text(taskSchedulePresetOptions.find(item => item.id === value)?.label ?? "preset");
  }
  function planRunsForTask(taskId: string) {
    return derived.planRuns.filter((run) => run.taskId === taskId);
  }
  function runStatusLabel(run: TaskRun) {
    if (run.status === "waiting") return text("waitingForReceipt");
    if (run.status === "running") return text("inProgress");
    if (run.status === "expired") return text("timedOut");
    if (run.status === "cancelled") return text("cancelled");
    if (run.status === "success") return text("succeeded");
    if (run.status === "error") return text("failed");
    if (run.status === "skipped") return text("skipped");
    if (run.status === "dry-run") return text("dryRun");
    if (isActiveLoopRun(run)) {
      if (run.loopControl === "pause") return text("pausing");
      if (run.loopControl === "cancel") return text("cancelling");
      return text("inProgress");
    }
    return text("queued");
  }
  function runTriggerLabel(run: TaskRun) {
    return run.trigger === "manual" ? text("manual") : text("automatic");
  }
  function runDeliveryLabel(run: TaskRun) {
    if (run.delivery === "headless") return text("background");
    if (run.delivery === "new-session") return text("newConversation");
    if (run.delivery === "channel") return text("channel");
    if (run.delivery === "current-session")
      return run.displayed === false ? text("quietConversation") : text("currentConversation");
    return text("noDelivery");
  }
  function runStatusClass(run: TaskRun) {
    return {
      success: run.status === "success",
      error: run.status === "error",
      skipped: run.status === "skipped",
      queued: run.status === "queued",
      dry: run.status === "dry-run",
    };
  }
  function runTimeLabel(run: TaskRun) {
    return run.finishedAt
      ? formatPlanTime(run.finishedAt)
      : formatPlanTime(run.startedAt || run.createdAt);
  }
  function runTimelineLabel(run: TaskRun) {
    const times = run.scheduleTimes;
    if (!times) return "";
    return [[times.dueAt, text("scheduled")], [times.admittedAt, text("admitted")], [run.startedAt, text("start")],
      [run.finishedAt, text("end")], [times.deliveredAt, text("delivery")]]
      .flatMap(([time, label]) => time ? [`${label} ${formatPlanTime(time)}`] : []).join(" · ");
  }
  function runDurationLabel(run: TaskRun) {
    return typeof run.durationMs === "number"
      ? formatDurationLabel(run.durationMs)
      : "-";
  }
  function runMessagePreview(run: TaskRun) {
    const text = run.message.trim().replace(/\s+/g, " ");
    return text.length > 180 ? `${text.slice(0, 180)}...` : text;
  }
  function isActiveLoopRun(run: TaskRun) {
    return (
      run.executionMode === "loop" && run.status === "queued" && !run.finishedAt
    );
  }
  function runSortTime(run: TaskRun) {
    const time = Date.parse(run.startedAt || run.createdAt);
    return Number.isFinite(time) ? time : 0;
  }
  function loopRunSummary(run: TaskRun) {
    const stepCount =
      run.loopStepCount ??
      run.loopEvents.filter((event) => event.status !== "running").length;
    const outcome = loopOutcomeLabel(run.loopOutcome);
    const control =
      run.loopControl === "pause"
        ? text("pauseRequested")
        : run.loopControl === "cancel"
          ? text("cancelRequested")
          : "";
    return (
      [text("longTask"), stepCount > 0 ? text("roundCount", { v1: String(stepCount) }) : text("waitingToStart"), outcome]
        .filter(Boolean)
        .join(" · ") + control
    );
  }
  function loopOutcomeLabel(outcome: string) {
    if (outcome === "done") return text("completed");
    if (outcome === "waiting") return text("waitingForApproval");
    if (outcome === "paused") return text("paused");
    if (outcome === "cancelled") return text("cancelled");
    if (outcome === "budget-exhausted") return text("budgetReached");
    if (outcome === "error") return text("runFailed");
    return "";
  }
  function loopEventStatusLabel(event: LoopEvent) {
    if (event.status === "running") return text("running");
    if (event.status === "success") return text("finish");
    if (event.status === "error") return text("failed");
    if (event.status === "waiting") return text("wait");
    if (event.status === "paused") return text("pause");
    if (event.status === "cancelled") return text("cancel");
    return text("budget");
  }
  function loopEventPreview(event: LoopEvent) {
    const text = event.message.trim().replace(/\s+/g, " ");
    return text.length > 220 ? `${text.slice(0, 220)}...` : text;
  }
  function isLoopRunExpanded(run: TaskRun) {
    return ui.expandedLoopRunId === run.runId;
  }
  function toggleLoopRunExpanded(run: TaskRun) {
    ui.expandedLoopRunId = isLoopRunExpanded(run) ? "" : run.runId;
  }
  function canPauseLoopRun(run: TaskRun) {
    return (
      isActiveLoopRun(run) &&
      run.loopControl !== "pause" &&
      run.loopControl !== "cancel"
    );
  }
  function canResumeLoopRun(run: TaskRun) {
    return isActiveLoopRun(run) && run.loopControl === "pause";
  }
  function canCancelLoopRun(run: TaskRun) {
    return isActiveLoopRun(run) && run.loopControl !== "cancel";
  }
  async function loadTasksConfig(
    loadOptions: {
      silent?: boolean;
    } = {},
  ) {
    if (
      disposed ||
      ui.isSavingPlan ||
      ui.taskMutationId ||
      ui.loopRunMutationId
    )
      return;
    ui.isLoadingPlan = true;
    if (!loadOptions.silent) ui.planError = "";
    const operation = beginOperation("load");
    try {
      const data = await options.callApi<TasksConfig>({
        action: "read-config",
      });
      if (!operation.current()) return;
      ui.tasksConfig = data;
      ui.projectLoadError = "";
      if (
        !loadOptions.silent ||
        !ui.savedForm ||
        JSON.stringify(ui.planForm) === ui.savedForm
      ) {
        ui.planForm = createPlanForm(data);
        ui.savedForm = JSON.stringify(ui.planForm);
      }
      if (
        ui.selectedPlanTaskId === "heartbeat" &&
        !data.tasks.some((task) => task.id === ui.selectedPlanTaskId)
      ) {
        ui.selectedPlanTaskId = "heartbeat";
      }
    } catch (error) {
      if (!operation.current()) return;
      if (!loadOptions.silent) ui.tasksConfig = null;
      ui.projectLoadError = text("projectTasksNotLoaded") + (error instanceof Error ? error.message : String(error));
    } finally {
      if (operation.current()) {
        ui.isLoadingPlan = false;
      }
    }
  }
  function canMutate() {
    return (
      !disposed &&
      !ui.isSavingPlan &&
      !ui.taskMutationId &&
      !ui.loopRunMutationId
    );
  }
  async function controlLoopRun(run: TaskRun, action: LoopControlAction) {
    if (!canMutate()) return;
    if (!isActiveLoopRun(run)) return;
    ui.loopRunMutationId = `${run.runId}:${action}`;
    ui.planError = "";
    const operation = beginOperation();
    try {
      const data = await options.callApi<TasksConfig>({
        action: "run-control",
        runId: run.runId,
        actionValue: action,
      });
      if (!operation.current()) return;
      ui.tasksConfig = data;
    } catch (error) {
      if (!operation.current()) return;
      ui.planError = error instanceof Error ? error.message : String(error);
    } finally {
      if (operation.current()) {
        ui.loopRunMutationId = "";
      }
    }
  }
  async function saveTasksConfig() {
    if (!canMutate()) return;
    ui.isSavingPlan = true;
    ui.planError = "";
    ui.planSaveStatus = "";
    const operation = beginOperation();
    try {
      const normalized = normalizePlanForm(ui.planForm);
      const payload: PlanSavePayload = normalized;
      const data = await options.callApi<TasksConfig>({
        action: "write-settings",
        ...payload,
      });
      if (!operation.current()) return;
      ui.tasksConfig = data;
      ui.planForm = createPlanForm(data);
      ui.savedForm = JSON.stringify(ui.planForm);
      if (!operation.current()) return;
      ui.planSaveStatus = text("saved");
    } catch (error) {
      if (!operation.current()) return;
      ui.planError = error instanceof Error ? error.message : String(error);
      ui.planSaveStatus = text("saveFailed");
    } finally {
      if (operation.current()) {
        ui.isSavingPlan = false;
      }
    }
  }
  function taskToDraft(task: TaskItem): TaskDraft {
    const mode: TaskDraftMode =
      task.kind === "reminder"
        ? "reminder"
        : task.kind === "agent"
          ? "agent"
          : "todo";
    return {
      source: "rules",
      originalText: task.title || task.id,
      title: task.title || task.id,
      mode,
      scheduleKind: task.scheduleKind,
      onceAt: task.onceAt,
      everyMs: task.intervalMs,
      firstDelayMs: task.firstDelayMs,
      schedulePreset: task.schedulePreset,
      cronExpr: task.scheduleCronExpr,
      cronTz: task.scheduleCronTz,
      delivery: task.delivery,
      channelTarget: task.channelTarget,
      executionMode: task.executionMode,
      loopMaxSteps: task.loopMaxSteps,
      loopMaxMinutes: task.loopMaxMinutes,
      prompt: task.prompt || task.title || task.id,
      confidence: "high",
      notes: [],
      botTarget: task.botTarget && { ...task.botTarget },
    };
  }
  function normalizeTaskDraftForForm(
    draft: TaskDraft,
    fallbackTitle: string,
  ): TaskDraft {
    const title = draft.title.trim() || fallbackTitle.trim();
    const mode: TaskDraftMode =
      draft.mode === "reminder" ? "reminder" : "agent";
    const executionMode = normalizeTaskExecutionMode(draft.executionMode, mode);
    return {
      ...draft,
      title,
      mode,
      scheduleKind: normalizeTaskScheduleKind(draft.scheduleKind),
      onceAt: draft.onceAt || "",
      everyMs: draft.everyMs,
      firstDelayMs: draft.firstDelayMs,
      schedulePreset: draft.schedulePreset,
      cronExpr: draft.cronExpr,
      cronTz: draft.cronTz,
      delivery: normalizeTaskDeliveryForExecution(
        draft.delivery,
        mode,
        executionMode,
      ),
      channelTarget: normalizeTaskChannelTarget(draft.channelTarget, mode),
      executionMode,
      loopMaxSteps: normalizeLoopBudget(draft.loopMaxSteps, 5, 1, 20),
      loopMaxMinutes: normalizeLoopBudget(draft.loopMaxMinutes, 15, 1, 180),
      prompt: title,
      notes: draft.notes,
    };
  }
  function prepareTaskDraftForSave(draft: TaskDraft): TaskDraft {
    const title = draft.title.trim();
    const mode = draft.mode;
    const executionMode = normalizeTaskExecutionMode(draft.executionMode, mode);
    return {
      ...draft,
      title,
      originalText: draft.originalText || title,
      scheduleKind:
        mode === "todo"
          ? "none"
          : normalizeTaskScheduleKind(draft.scheduleKind),
      onceAt: draft.scheduleKind === "once" ? draft.onceAt : "",
      everyMs: draft.scheduleKind === "interval" ? draft.everyMs : null,
      firstDelayMs:
        draft.scheduleKind === "interval" ? draft.firstDelayMs : null,
      schedulePreset:
        draft.scheduleKind === "preset" ? draft.schedulePreset : "",
      cronExpr: draft.scheduleKind === "cron" ? draft.cronExpr.trim() : "",
      cronTz: draft.scheduleKind === "cron" ? draft.cronTz.trim() : "",
      delivery: normalizeTaskDeliveryForExecution(
        draft.delivery,
        mode,
        executionMode,
      ),
      channelTarget: normalizeTaskChannelTarget(draft.channelTarget, mode),
      executionMode,
      loopMaxSteps: normalizeLoopBudget(draft.loopMaxSteps, 5, 1, 20),
      loopMaxMinutes: normalizeLoopBudget(draft.loopMaxMinutes, 15, 1, 180),
      prompt: draft.botTarget ? draft.prompt : mode === "agent" ? title : "",
    };
  }
  function normalizeTaskDelivery(
    value: unknown,
    mode: TaskDraftMode,
  ): TaskDelivery {
    if (mode === "todo") return "none";
    if (mode === "reminder") return "channel";
    if (value === "current-session" || value === "new-session") return value;
    return "headless";
  }
  function normalizeTaskExecutionMode(
    value: unknown,
    mode: TaskDraftMode,
  ): TaskDraft["executionMode"] {
    return mode === "agent" && value === "loop" ? "loop" : "single";
  }
  function normalizeTaskChannelTarget(
    value: unknown,
    mode: TaskDraftMode,
  ): TaskDraft["channelTarget"] {
    if (mode !== "reminder") return "";
    const options = derived.taskChannelOptions;
    const stringValue = typeof value === "string" ? value : "";
    if (options.some((option) => option.id === stringValue)) return stringValue;
    return options[0]?.id ?? "";
  }
  function taskChannelTargetLabel(
    value: TaskDraft["channelTarget"],
    targetLabel = "",
  ) {
    const suffix = targetLabel ? `：${targetLabel}` : "";
    const channelLabel =
      derived.taskChannelOptions.find((option) => option.id === value)?.label ||
      value;
    return channelLabel ? text("reminderChannelLabel", { v1: String(channelLabel), v2: String(suffix) }) : text("noReminderSelected");
  }
  function normalizeTaskDeliveryForExecution(
    value: unknown,
    mode: TaskDraftMode,
    executionMode: TaskDraft["executionMode"],
  ): TaskDelivery {
    const delivery = normalizeTaskDelivery(value, mode);
    return executionMode === "loop" && delivery === "current-session"
      ? "headless"
      : delivery;
  }
  function normalizeLoopBudget(
    value: unknown,
    fallback: number,
    min: number,
    max: number,
  ) {
    const number =
      typeof value === "number"
        ? value
        : typeof value === "string" && value.trim()
          ? Number(value)
          : NaN;
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(number)));
  }
  async function createUserTask() {
    const text = ui.newTaskText.trim();
    if (!canMutate() || !ui.tasksConfig) return;
    if (!text) return;
    ui.taskMutationId = "create";
    ui.planError = "";
    const operation = beginOperation();
    try {
      const data = await options.callApi<TasksConfig>({
        action: "create-todo",
        text,
      });
      if (!operation.current()) return;
      ui.tasksConfig = data;
      ui.newTaskText = "";
    } catch (error) {
      if (!operation.current()) return;
      ui.planError = error instanceof Error ? error.message : String(error);
    } finally {
      if (operation.current()) {
        ui.taskMutationId = "";
      }
    }
  }
  function newTask() {
    if (!canMutate() || !ui.tasksConfig && !options.account.rows.targets.length) return;
    ui.selectedPlanTaskId = "custom";
    ui.taskDraftTargetId = "";
    ui.taskDraft = normalizeTaskDraftForForm({
      source: "rules", originalText: "", title: "", mode: "agent", scheduleKind: "once", onceAt: "",
      everyMs: null, firstDelayMs: null, schedulePreset: "", cronExpr: "", cronTz: "",
      delivery: "headless", channelTarget: "", executionMode: "single", loopMaxSteps: 5, loopMaxMinutes: 15,
      prompt: "", confidence: "high", notes: [],
    }, ui.newTaskText);
    normalizeTaskDraftSchedule();
    if (!ui.tasksConfig) changeTaskTarget(options.account.rows.targets[0]?.direction);
  }
  function changeTaskTarget(direction?: BotTaskTarget["direction"]) {
    const draft = ui.taskDraft;
    if (!draft || ui.taskDraftTargetId) return;
    draft.botTarget = direction ? { direction, product: "", destination: "", time: "12:00",
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone, maximum: defaultBotTaskMaximum, enabled: true } : undefined;
    if (direction) {
      draft.mode = "agent";
      draft.executionMode = "single";
      draft.scheduleKind = "once";
      normalizeTaskDraftSchedule();
    }
  }
  async function createTaskDraftFromTask(task: TaskItem) {
    if (!canMutate()) return;
    if (task.builtIn) return;
    if (isExecutableTask(task)) {
      ui.taskDraftTargetId = task.id;
      ui.taskDraft = taskToDraft(task);
      normalizeTaskDraftSchedule();
      return;
    }
    ui.taskMutationId = task.id;
    ui.taskDraftTargetId = task.id;
    ui.planError = "";
    const operation = beginOperation();
    try {
      const data = await options.callApi<{
        draft: TaskDraft;
      }>({
        action: "create-draft",
        text: task.title || task.id,
      });
      if (!operation.current()) return;
      ui.taskDraft = normalizeTaskDraftForForm(
        data.draft,
        task.title || task.id,
      );
      normalizeTaskDraftSchedule();
    } catch (error) {
      if (!operation.current()) return;
      ui.planError = error instanceof Error ? error.message : String(error);
      ui.taskDraftTargetId = "";
    } finally {
      if (operation.current()) {
        ui.taskMutationId = "";
      }
    }
  }
  async function confirmTaskDraft() {
    if (!canMutate()) return;
    if (!ui.taskDraft) return;
    if (
      !ui.taskDraft.botTarget && ui.taskDraft.mode === "reminder" &&
      derived.taskChannelOptions.length === 0
    ) {
      ui.planError = text("missingReminderChannel");
      return;
    }
    ui.taskMutationId = "confirm";
    ui.planError = "";
    const operation = beginOperation(ui.taskDraft.botTarget ? "account-mutation" : "mutation");
    try {
      const hasTarget = Boolean(ui.taskDraftTargetId);
      const draft = prepareTaskDraftForSave(ui.taskDraft);
      if (!draft.botTarget && !ui.tasksConfig) throw new Error(text("projectTasksPending"));
      const data = draft.botTarget
        ? await options.account.save(ui.taskDraftTargetId || crypto.randomUUID(), draft)
        : await options.callApi<TasksConfig>({
          action: hasTarget ? "update-task" : "create-task", taskId: ui.taskDraftTargetId, draft,
        });
      if (!operation.current()) return;
      if (data) ui.tasksConfig = data;
      ui.newTaskText = "";
      ui.taskDraft = null;
      ui.taskDraftTargetId = "";
    } catch (error) {
      if (!operation.current()) return;
      ui.planError = error instanceof Error ? error.message : String(error);
    } finally {
      if (operation.current()) {
        ui.taskMutationId = "";
      }
    }
  }
  function cancelTaskDraft() {
    ui.taskDraft = null;
    ui.taskDraftTargetId = "";
  }
  async function setUserTaskCompleted(task: TaskItem, completed: boolean) {
    if (!canMutate()) return;
    await patchUserTask(task, { completed });
  }
  function setUserTaskCompletedFromEvent(task: TaskItem, event: Event) {
    const input = event.target as HTMLInputElement | null;
    void setUserTaskCompleted(task, Boolean(input?.checked));
  }
  function startTaskTitleEdit(task: TaskItem) {
    if (!canMutate()) return;
    if (task.builtIn) return;
    ui.editingTaskId = task.id;
    ui.taskTitleDraft = task.title || task.id;
  }
  function cancelTaskTitleEdit() {
    ui.editingTaskId = "";
    ui.taskTitleDraft = "";
  }
  async function saveTaskTitleEdit(task: TaskItem) {
    const title = ui.taskTitleDraft.trim();
    if (!canMutate()) return;
    if (!title) return;
    const revision = generation;
    await patchUserTask(task, { title });
    if (disposed || revision !== generation) return;
    cancelTaskTitleEdit();
  }
  function startDeleteUserTask(task: TaskItem) {
    if (!canMutate()) return;
    if (task.builtIn) return;
    ui.deletingTaskId = task.id;
  }
  function cancelDeleteUserTask() {
    ui.deletingTaskId = "";
  }
  async function confirmDeleteUserTask(task: TaskItem) {
    if (!canMutate()) return;
    if (task.builtIn) return;
    ui.taskMutationId = task.id;
    ui.planError = "";
    const operation = beginOperation(task.botTarget ? "account-mutation" : "mutation");
    try {
      const data = task.botTarget ? await options.account.remove(task.id)
        : await options.callApi<TasksConfig>({ action: "delete-task", taskId: task.id });
      if (!operation.current()) return;
      if (data) ui.tasksConfig = data;
      if (ui.deletingTaskId === task.id) ui.deletingTaskId = "";
    } catch (error) {
      if (!operation.current()) return;
      ui.planError = error instanceof Error ? error.message : String(error);
    } finally {
      if (operation.current()) {
        ui.taskMutationId = "";
      }
    }
  }
  async function patchUserTask(task: TaskItem, patch: Record<string, unknown>) {
    if (!canMutate()) return;
    if (task.builtIn) return;
    ui.taskMutationId = task.id;
    ui.planError = "";
    const operation = beginOperation();
    try {
      const data = await options.callApi<TasksConfig>({
        action: "update-task",
        taskId: task.id,
        ...patch,
      });
      if (!operation.current()) return;
      ui.tasksConfig = data;
    } catch (error) {
      if (!operation.current()) return;
      ui.planError = error instanceof Error ? error.message : String(error);
    } finally {
      if (operation.current()) {
        ui.taskMutationId = "";
      }
    }
  }
  return {
    get tasksConfig() {
      return ui.tasksConfig;
    },
    get canCreateTask() { return Boolean(ui.tasksConfig || options.account.rows.targets.length); },
    get hasAccountTasks() { return Boolean(options.account.rows.targets.length || options.account.rows.tasks.length || options.account.rows.runs.length); },
    hasTask(id: string) { return ui.tasksConfig?.tasks.some(task => task.id === id) || options.account.rows.tasks.some(task => task.id === id); },
    get selectedPlanTaskId() {
      return ui.selectedPlanTaskId;
    },
    set selectedPlanTaskId(value: typeof ui.selectedPlanTaskId) {
      ui.selectedPlanTaskId = value;
    },
    get newTaskText() {
      return ui.newTaskText;
    },
    set newTaskText(value: typeof ui.newTaskText) {
      ui.newTaskText = value;
    },
    get taskDraft() {
      return ui.taskDraft;
    },
    set taskDraft(value: typeof ui.taskDraft) {
      ui.taskDraft = value;
    },
    get taskDraftTargetId() {
      return ui.taskDraftTargetId;
    },
    set taskDraftTargetId(value: typeof ui.taskDraftTargetId) {
      ui.taskDraftTargetId = value;
    },
    get taskMutationId() {
      return ui.taskMutationId;
    },
    set taskMutationId(value: typeof ui.taskMutationId) {
      ui.taskMutationId = value;
    },
    get loopRunMutationId() {
      return ui.loopRunMutationId;
    },
    set loopRunMutationId(value: typeof ui.loopRunMutationId) {
      ui.loopRunMutationId = value;
    },
    get editingTaskId() {
      return ui.editingTaskId;
    },
    set editingTaskId(value: typeof ui.editingTaskId) {
      ui.editingTaskId = value;
    },
    get taskTitleDraft() {
      return ui.taskTitleDraft;
    },
    set taskTitleDraft(value: typeof ui.taskTitleDraft) {
      ui.taskTitleDraft = value;
    },
    get deletingTaskId() {
      return ui.deletingTaskId;
    },
    set deletingTaskId(value: typeof ui.deletingTaskId) {
      ui.deletingTaskId = value;
    },
    get planForm() {
      return ui.planForm;
    },
    set planForm(value: typeof ui.planForm) {
      ui.planForm = value;
    },
    get isLoadingPlan() {
      return ui.isLoadingPlan;
    },
    set isLoadingPlan(value: typeof ui.isLoadingPlan) {
      ui.isLoadingPlan = value;
    },
    get isSavingPlan() {
      return ui.isSavingPlan;
    },
    set isSavingPlan(value: typeof ui.isSavingPlan) {
      ui.isSavingPlan = value;
    },
    get planError() {
      return derived.visiblePlanError;
    },
    get planSaveStatus() {
      return ui.planSaveStatus;
    },
    set planSaveStatus(value: typeof ui.planSaveStatus) {
      ui.planSaveStatus = value;
    },
    get hasUnsavedChanges() {
      return derived.hasUnsavedChanges;
    },
    get taskChannelOptions() {
      return derived.taskChannelOptions;
    },
    get heartbeatTask() {
      return derived.heartbeatTask;
    },
    get customPlanTasks() {
      return derived.customPlanTasks;
    },
    get openUserTasks() {
      return derived.openUserTasks;
    },
    get completedUserTasks() {
      return derived.completedUserTasks;
    },
    get openTaskItems() {
      return derived.openTaskItems;
    },
    get recurringUserTasks() {
      return derived.recurringUserTasks;
    },
    get visibleUserTasks() {
      return derived.visibleUserTasks;
    },
    get isTaskDraftVisible() {
      return derived.isTaskDraftVisible;
    },
    get selectedUserTaskPanelTitle() {
      return derived.selectedUserTaskPanelTitle;
    },
    get selectedUserTaskPanelCount() {
      return derived.selectedUserTaskPanelCount;
    },
    get isUserTaskPanel() {
      return derived.isUserTaskPanel;
    },
    get planRunStats() {
      return derived.planRunStats;
    },
    get hasActiveLoopRun() {
      return derived.hasActiveLoopRun;
    },
    planMinutes: planMinutes,
    setPlanMinutes: setPlanMinutes,
    taskStatusLabel: taskStatusLabel,
    taskScheduleLabel: taskScheduleLabel,
    taskTimelineLabel: taskTimelineLabel,
    taskDraftModeLabel: taskDraftModeLabel,
    taskDraftScheduleLabel: taskDraftScheduleLabel,
    taskDraftSourceLabel: taskDraftSourceLabel,
    taskDraftEveryMinutes: taskDraftEveryMinutes,
    setTaskDraftEveryMinutes: setTaskDraftEveryMinutes,
    taskDraftOnceLocalValue: taskDraftOnceLocalValue,
    setTaskDraftOnceAt: setTaskDraftOnceAt,
    setTaskDraftScheduleKind: setTaskDraftScheduleKind,
    setTaskDraftPreset: setTaskDraftPreset,
    setTaskDraftCronExpr: setTaskDraftCronExpr,
    setTaskDraftCronTz: setTaskDraftCronTz,
    normalizeTaskDraftSchedule: normalizeTaskDraftSchedule,
    taskBadges,
    hasActiveTaskRun: hasActiveTaskRun,
    isExecutableTask: isExecutableTask,
    planRunsForTask: planRunsForTask,
    runStatusLabel: runStatusLabel,
    runTriggerLabel: runTriggerLabel,
    runDeliveryLabel: runDeliveryLabel,
    runStatusClass: runStatusClass,
    runTimeLabel: runTimeLabel,
    runTimelineLabel,
    runDurationLabel: runDurationLabel,
    runMessagePreview: runMessagePreview,
    loopRunSummary: loopRunSummary,
    loopEventStatusLabel: loopEventStatusLabel,
    loopEventPreview: loopEventPreview,
    isLoopRunExpanded: isLoopRunExpanded,
    toggleLoopRunExpanded: toggleLoopRunExpanded,
    canPauseLoopRun: canPauseLoopRun,
    canResumeLoopRun: canResumeLoopRun,
    canCancelLoopRun: canCancelLoopRun,
    loadTasksConfig: loadTasksConfig,
    controlLoopRun: controlLoopRun,
    saveTasksConfig: saveTasksConfig,
    createUserTask: createUserTask,
    createTaskDraftFromTask: createTaskDraftFromTask,
    newTask,
    changeTaskTarget,
    confirmTaskDraft: confirmTaskDraft,
    cancelTaskDraft: cancelTaskDraft,
    setUserTaskCompleted: setUserTaskCompleted,
    setUserTaskCompletedFromEvent: setUserTaskCompletedFromEvent,
    startTaskTitleEdit: startTaskTitleEdit,
    cancelTaskTitleEdit: cancelTaskTitleEdit,
    saveTaskTitleEdit: saveTaskTitleEdit,
    startDeleteUserTask: startDeleteUserTask,
    cancelDeleteUserTask: cancelDeleteUserTask,
    confirmDeleteUserTask: confirmDeleteUserTask,
    taskSchedulePresetOptions: taskSchedulePresetOptions,
    dispose() {
      disposed = true;
      generation++;
    },
  };
}
function formatDurationLabel(ms: number): string {
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return text("durationMinutes", { v1: String(minutes) });
  const hours = Math.round(minutes / 60);
  if (hours < 48) return text("durationHours", { v1: String(hours) });
  return text("durationDays", { v1: String(Math.round(hours / 24)) });
}

function formatPlanTime(value: string): string {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return new Intl.DateTimeFormat(language.current(), {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(ms));
}

function clampIntegerInput(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function copyConditions(conditions: TaskConditions): TaskConditions {
  return JSON.parse(JSON.stringify(conditions)) as TaskConditions;
}

function checkedConditions(conditions: TaskConditions): TaskConditions {
  for (const window of conditions.timeWindows ?? []) {
    if (
      ![window.start, window.end].every((value) =>
        /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value),
      )
    ) {
      throw new Error(text("invalidTimeWindow"));
    }
  }
  if (
    conditions.retryAfterMs !== undefined &&
    (!Number.isFinite(conditions.retryAfterMs) ||
      conditions.retryAfterMs < 5000 ||
      conditions.retryAfterMs > 30 * 24 * 60 * 60000)
  ) {
    throw new Error(text("invalidRetryInterval"));
  }
  return copyConditions(conditions);
}

function clampDurationMs(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}
