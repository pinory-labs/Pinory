import { observable } from "mobx";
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
  { id: "every-morning", label: "每天早上", cron: "0 8 * * *" },
  { id: "every-evening", label: "每天晚上", cron: "0 18 * * *" },
  { id: "hourly", label: "每小时", cron: "0 * * * *" },
  { id: "weekdays", label: "工作日", cron: "0 9 * * 1-5" },
  { id: "weekly", label: "每周一", cron: "0 9 * * 1" },
  { id: "monthly", label: "每月1号", cron: "0 9 1 * *" },
] as const;
export function createTaskManager(options: {
  panelVisible: () => boolean;
  callApi: <T>(body: Record<string, unknown>) => Promise<T>;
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
      planSaveStatus: "",
      savedForm: "",
    },
    {},
  );
  const derived = observable({
    get visiblePlanError() {
      return ui.planError || ui.tasksConfig?.backgroundWarning || "";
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
      return ui.tasksConfig?.tasks.filter((task) => !task.builtIn) ?? [];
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
      return ui.tasksConfig?.runs ?? [];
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
      if (ui.selectedPlanTaskId === "open") return "未完成任务";
      if (ui.selectedPlanTaskId === "completed") return "已完成事项";
      if (ui.selectedPlanTaskId === "recurring") return "周期任务";
      return "待办事项";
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
  function beginOperation(kind: "load" | "mutation" = "mutation") {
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
    if (!task) return "未加载";
    if (task.completed) return "已完成";
    if (
      task.kind === "reminder" &&
      task.onceAt &&
      Date.parse(task.onceAt) <= Date.now()
    )
      return "到期";
    if (task.kind === "todo") return "待办";
    if (!task.enabled) return "已停用";
    if (task.lastStatus) return task.lastStatus;
    if (task.nextRunAt) return `下次 ${formatPlanTime(task.nextRunAt)}`;
    return "等待调度";
  }
  function taskScheduleLabel(task: TaskItem | null) {
    if (!task) return "";
    if (task.kind === "todo") return "待办";
    if (task.onceAt) return `一次性：${formatPlanTime(task.onceAt)}`;
    if (task.scheduleKind === "preset")
      return taskPresetLabel(task.schedulePreset);
    if (task.scheduleKind === "cron")
      return `cron：${task.scheduleCronExpr || "-"}`;
    const interval = task.intervalMs
      ? formatDurationLabel(task.intervalMs)
      : "-";
    const firstDelay = task.firstDelayMs
      ? formatDurationLabel(task.firstDelayMs)
      : "立即";
    return `每 ${interval}，首次 ${firstDelay}`;
  }
  function taskTimelineLabel(task: TaskItem) {
    if (!task.completed) return taskScheduleLabel(task);
    const started = task.createdAt
      ? `开始 ${formatPlanTime(task.createdAt)}`
      : "";
    const completed = task.completedAt
      ? `完成 ${formatPlanTime(task.completedAt)}`
      : "已完成";
    return [started, completed].filter(Boolean).join(" · ");
  }
  function taskDraftModeLabel(draft: TaskDraft | null) {
    if (!draft) return "";
    if (draft.mode === "agent") return "自动任务";
    if (draft.mode === "reminder") return "到点提醒";
    return "普通待办";
  }
  function taskDraftScheduleLabel(draft: TaskDraft | null) {
    if (!draft || draft.scheduleKind === "none") return "无时间";
    if (draft.scheduleKind === "once")
      return draft.onceAt ? formatPlanTime(draft.onceAt) : "一次性时间未识别";
    if (draft.scheduleKind === "preset")
      return taskPresetLabel(draft.schedulePreset);
    if (draft.scheduleKind === "cron") return `cron：${draft.cronExpr || "-"}`;
    const interval = draft.everyMs ? formatDurationLabel(draft.everyMs) : "-";
    const firstDelay = draft.firstDelayMs
      ? formatDurationLabel(draft.firstDelayMs)
      : "立即";
    return `每 ${interval}，首次 ${firstDelay}`;
  }
  function taskDraftSourceLabel(draft: TaskDraft | null) {
    if (!draft) return "";
    const source = draft.source === "ai" ? "AI 草案" : "规则兜底";
    const confidence =
      draft.confidence === "high"
        ? "高置信"
        : draft.confidence === "medium"
          ? "中置信"
          : "低置信";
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
  function taskBadgeLabels(task: TaskItem) {
    const labels: string[] = [];
    if (task.kind === "agent") labels.push("自动任务");
    if (task.executionMode === "loop") labels.push("长任务");
    if (task.kind === "reminder")
      labels.push(
        taskChannelTargetLabel(task.channelTarget, task.channelTargetLabel),
      );
    if (isRecurringTask(task)) labels.push("周期");
    if (!task.enabled && task.kind !== "todo" && !task.completed)
      labels.push("未启用");
    if (
      hasActiveTaskRun(task) ||
      task.lastStatus === "running" ||
      task.lastStatus === "queued"
    )
      labels.push("运行中");
    if (task.lastStatus === "error" || task.lastError) labels.push("执行失败");
    return Array.from(new Set(labels));
  }
  function taskBadgeClass(label: string) {
    if (label === "执行失败") return "error";
    if (label === "运行中" || label === "执行中") return "running";
    if (label === "已完成") return "done";
    if (label === "周期") return "cycle";
    if (label === "自动任务") return "agent";
    if (label === "长任务") return "agent";
    return "";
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
    return (
      taskSchedulePresetOptions.find((item) => item.id === value)?.label ??
      "预设"
    );
  }
  function planRunsForTask(taskId: string) {
    return derived.planRuns.filter((run) => run.taskId === taskId);
  }
  function runStatusLabel(run: TaskRun) {
    if (run.status === "success") return "成功";
    if (run.status === "error") return "失败";
    if (run.status === "skipped") return "跳过";
    if (run.status === "dry-run") return "演练";
    if (isActiveLoopRun(run)) {
      if (run.loopControl === "pause") return "暂停中";
      if (run.loopControl === "cancel") return "取消中";
      return "运行中";
    }
    return "执行中";
  }
  function runTriggerLabel(run: TaskRun) {
    return run.trigger === "manual" ? "手动" : "自动";
  }
  function runDeliveryLabel(run: TaskRun) {
    if (run.delivery === "headless") return "后台";
    if (run.delivery === "new-session") return "新会话";
    if (run.delivery === "channel") return "通道";
    if (run.delivery === "current-session")
      return run.displayed === false ? "当前会话-隐藏" : "当前会话";
    return "不投递";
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
        ? " · 已请求暂停"
        : run.loopControl === "cancel"
          ? " · 已请求取消"
          : "";
    return (
      [`长任务`, stepCount > 0 ? `${stepCount} 轮` : "等待开始", outcome]
        .filter(Boolean)
        .join(" · ") + control
    );
  }
  function loopOutcomeLabel(outcome: string) {
    if (outcome === "done") return "已完成";
    if (outcome === "waiting") return "等待确认";
    if (outcome === "paused") return "已暂停";
    if (outcome === "cancelled") return "已取消";
    if (outcome === "budget-exhausted") return "达到预算";
    if (outcome === "error") return "执行失败";
    return "";
  }
  function loopEventStatusLabel(event: LoopEvent) {
    if (event.status === "running") return "执行中";
    if (event.status === "success") return "完成";
    if (event.status === "error") return "失败";
    if (event.status === "waiting") return "等待";
    if (event.status === "paused") return "暂停";
    if (event.status === "cancelled") return "取消";
    return "预算";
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
    if (!loadOptions.silent) {
      ui.isLoadingPlan = true;
      ui.planError = "";
    }
    const operation = beginOperation("load");
    try {
      const data = await options.callApi<TasksConfig>({
        action: "read-config",
      });
      if (!operation.current()) return;
      ui.tasksConfig = data;
      if (
        !loadOptions.silent ||
        !ui.savedForm ||
        JSON.stringify(ui.planForm) === ui.savedForm
      ) {
        ui.planForm = createPlanForm(data);
        ui.savedForm = JSON.stringify(ui.planForm);
      }
      ui.planError = "";
      if (
        ui.selectedPlanTaskId === "heartbeat" &&
        !data.tasks.some((task) => task.id === ui.selectedPlanTaskId)
      ) {
        ui.selectedPlanTaskId = "heartbeat";
      }
    } catch (error) {
      if (!operation.current()) return;
      if (!loadOptions.silent) ui.tasksConfig = null;
      ui.planError = error instanceof Error ? error.message : String(error);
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
      ui.planSaveStatus = "已保存";
    } catch (error) {
      if (!operation.current()) return;
      ui.planError = error instanceof Error ? error.message : String(error);
      ui.planSaveStatus = "保存失败";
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
      prompt: mode === "agent" ? title : "",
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
    return channelLabel ? `${channelLabel}提醒${suffix}` : "未指定提醒";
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
    if (!canMutate()) return;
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
      ui.taskDraft.mode === "reminder" &&
      derived.taskChannelOptions.length === 0
    ) {
      ui.planError = "没有可用提醒通道。请先启用通道插件并完成通道配置。";
      return;
    }
    ui.taskMutationId = "confirm";
    ui.planError = "";
    const operation = beginOperation();
    try {
      const hasTarget = Boolean(ui.taskDraftTargetId);
      const draft = prepareTaskDraftForSave(ui.taskDraft);
      const data = await options.callApi<TasksConfig>({
        action: hasTarget ? "update-task" : "create-task",
        taskId: ui.taskDraftTargetId,
        draft,
      });
      if (!operation.current()) return;
      ui.tasksConfig = data;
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
    const operation = beginOperation();
    try {
      const data = await options.callApi<TasksConfig>({
        action: "delete-task",
        taskId: task.id,
      });
      if (!operation.current()) return;
      ui.tasksConfig = data;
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
    set tasksConfig(value: typeof ui.tasksConfig) {
      ui.tasksConfig = value;
    },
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
    taskBadgeLabels: taskBadgeLabels,
    taskBadgeClass: taskBadgeClass,
    hasActiveTaskRun: hasActiveTaskRun,
    isExecutableTask: isExecutableTask,
    planRunsForTask: planRunsForTask,
    runStatusLabel: runStatusLabel,
    runTriggerLabel: runTriggerLabel,
    runDeliveryLabel: runDeliveryLabel,
    runStatusClass: runStatusClass,
    runTimeLabel: runTimeLabel,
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
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} 小时`;
  return `${Math.round(hours / 24)} 天`;
}

function formatPlanTime(value: string): string {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return new Intl.DateTimeFormat("zh-CN", {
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
      throw new Error("执行时段必须填写有效的开始和结束时间");
    }
  }
  if (
    conditions.retryAfterMs !== undefined &&
    (!Number.isFinite(conditions.retryAfterMs) ||
      conditions.retryAfterMs < 5000 ||
      conditions.retryAfterMs > 30 * 24 * 60 * 60000)
  ) {
    throw new Error("条件不满足时的重试间隔应在 5 秒到 30 天之间");
  }
  return copyConditions(conditions);
}

function clampDurationMs(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}
