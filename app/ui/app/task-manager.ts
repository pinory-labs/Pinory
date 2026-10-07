import { computed, ref, watch, onScopeDispose, type Ref } from "vue";
import type { ResourceItem, TasksConfig, TaskDraft, TaskRun, TaskItem, TaskScheduleKind, TaskDelivery, LoopControlAction, LoopEvent } from "./types";
type PlanTaskId = "heartbeat" | "dream";
type UserTaskPanelId = "custom" | "open" | "completed" | "recurring";
type PlanPanelId = PlanTaskId | UserTaskPanelId;
type TaskDraftMode = TaskDraft["mode"];

type TaskChannelOption = {
  id: string;
  label: string;
};

type PlanForm = {
  tickIntervalMs: number;
  maxDuePerTick: number;
  displayTriggeredMessages: boolean;
  dryRun: boolean;
  heartbeat: {
    enabled: boolean;
    intervalMs: number;
    firstDelayMs: number;
    maxFailures: number;
    prompt: string;
  };
  dream: {
    enabled: boolean;
    intervalMs: number;
    firstDelayMs: number;
    maxFailures: number;
    govern: boolean;
    discover: boolean;
    prompt: string;
  };
};
type PlanSavePayload = Omit<PlanForm, "dream"> & {
  dream: Omit<PlanForm["dream"], "prompt"> & { prompt?: string };
};


const taskSchedulePresetOptions = [
  { id: "every-morning", label: "每天早上", cron: "0 8 * * *" },
  { id: "every-evening", label: "每天晚上", cron: "0 18 * * *" },
  { id: "hourly", label: "每小时", cron: "0 * * * *" },
  { id: "weekdays", label: "工作日", cron: "0 9 * * 1-5" },
  { id: "weekly", label: "每周一", cron: "0 9 * * 1" },
  { id: "monthly", label: "每月1号", cron: "0 9 1 * *" }
] as const;


const tasksPluginId = "pi-tasks", tasksApiId = "tasks";
/** Task forms, requests and polling share one project lifetime. */
export function useTaskManager(options: {
  projectId: Ref<string>; resources: Ref<ResourceItem[]>; panelVisible: Readonly<Ref<boolean>>;
  onConfigChanged: () => Promise<unknown>;
}) {

  const activeProjectId = options.projectId;
  const extensionResources = options.resources;
  let disposed = false;
  let generation = 0;
  let loadSequence = 0;
  let mutationSequence = 0;
  function beginOperation(kind: "load" | "mutation" = "mutation") {
    const projectId = activeProjectId.value, epoch = generation;
    const request = kind === "load" ? ++loadSequence : ++mutationSequence;
    if (kind === "mutation") { loadSequence++; isLoadingPlan.value = false; stopTasksPolling(); }
    return { current: () => !disposed && generation === epoch && activeProjectId.value === projectId
      && request === (kind === "load" ? loadSequence : mutationSequence) };
  }
  watch(activeProjectId, () => {
    generation++;
    stopTasksPolling();
    tasksConfig.value = null; planForm.value = createDefaultPlanForm();
    taskDraft.value = null; taskDraftTargetId.value = "";
    taskMutationId.value = ""; loopRunMutationId.value = "";
    editingTaskId.value = ""; deletingTaskId.value = ""; expandedLoopRunId.value = "";
    isLoadingPlan.value = false; isSavingPlan.value = false;
    planError.value = ""; planSaveStatus.value = ""; newTaskText.value = "";
  }, { flush: "sync" });
  onScopeDispose(() => { disposed = true; generation++; stopTasksPolling(); });
  const tasksConfig = ref<TasksConfig | null>(null);
  const selectedPlanTaskId = ref<PlanPanelId>("custom");
  const newTaskText = ref("");
  const taskDraft = ref<TaskDraft | null>(null);
  const taskDraftTargetId = ref("");
  const taskMutationId = ref("");
  const loopRunMutationId = ref("");
  const expandedLoopRunId = ref("");
  let tasksPollTimer: ReturnType<typeof setTimeout> | null = null;
  const editingTaskId = ref("");
  const taskTitleDraft = ref("");
  const deletingTaskId = ref("");
  const planForm = ref<PlanForm>(createDefaultPlanForm());
  const isLoadingPlan = ref(false);
  const isSavingPlan = ref(false);
  const planError = ref("");
  const planSaveStatus = ref("");
  const isDreamPromptEditorOpen = ref(false);

  const tasksPluginResource = computed(() => extensionResources.value.find((resource) => resource.pluginId === tasksPluginId || resource.manifest?.id === tasksPluginId) ?? null);
  const isTasksPluginEnabled = computed(() => tasksPluginResource.value?.enabled === true);
  const tasksDisabledMessage = computed(() =>
    tasksPluginResource.value
      ? "\u5f53\u524d\u9879\u76ee\u672a\u542f\u7528\u4efb\u52a1\u63d2\u4ef6\u3002\u8bf7\u5728 Skill/\u63d2\u4ef6 \u4e2d\u542f\u7528\u4efb\u52a1\u63d2\u4ef6\u5e76\u4fdd\u5b58\u91cd\u8f7d\u540e\u518d\u4f7f\u7528\u3002"
      : "\u6ca1\u6709\u626b\u63cf\u5230\u4efb\u52a1\u63d2\u4ef6\u3002"
  );
  const taskChannelOptions = computed(() => createTaskChannelOptions(extensionResources.value));

  const heartbeatTask = computed(() => tasksConfig.value?.tasks.find((task) => task.id === "heartbeat") ?? null);
  const dreamTask = computed(() => tasksConfig.value?.tasks.find((task) => task.id === "dream") ?? null);
  const customPlanTasks = computed(() => tasksConfig.value?.tasks.filter((task) => !task.builtIn) ?? []);
  const unfinishedUserTasks = computed(() => customPlanTasks.value.filter((task) => !task.completed));
  const openUserTasks = computed(() => unfinishedUserTasks.value);
  const completedUserTasks = computed(() => customPlanTasks.value.filter((task) => task.completed));
  const openTaskItems = computed(() => unfinishedUserTasks.value.filter((task) => isExecutableTask(task)));
  const recurringUserTasks = computed(() => openTaskItems.value.filter((task) => isRecurringTask(task)));
  const planRuns = computed(() => tasksConfig.value?.runs ?? []);
  const activeLoopRunByTaskId = computed(() => {
    const result = new Map<string, TaskRun>();
    for (const run of planRuns.value) {
      if (!isActiveLoopRun(run)) continue;
      const existing = result.get(run.taskId);
      if (!existing || runSortTime(run) > runSortTime(existing)) result.set(run.taskId, run);
    }
    return result;
  });
  const visibleUserTasks = computed(() => {
    if (selectedPlanTaskId.value === "open") return sortUserTasksByRunState(openTaskItems.value);
    if (selectedPlanTaskId.value === "completed") return sortUserTasksByRunState(completedUserTasks.value);
    if (selectedPlanTaskId.value === "recurring") return sortUserTasksByRunState(recurringUserTasks.value);
    return sortUserTasksByRunState(openUserTasks.value);
  });
  const isTaskDraftVisible = computed(() => Boolean(
    taskDraft.value &&
    (!taskDraftTargetId.value || visibleUserTasks.value.some((task) => task.id === taskDraftTargetId.value))
  ));
  const selectedUserTaskPanelTitle = computed(() => {
    if (selectedPlanTaskId.value === "open") return "未完成任务";
    if (selectedPlanTaskId.value === "completed") return "已完成事项";
    if (selectedPlanTaskId.value === "recurring") return "周期任务";
    return "待办事项";
  });
  const selectedUserTaskPanelCount = computed(() => visibleUserTasks.value.length);
  const isUserTaskPanel = computed(() => selectedPlanTaskId.value === "custom" || selectedPlanTaskId.value === "open" || selectedPlanTaskId.value === "completed" || selectedPlanTaskId.value === "recurring");
  const planRunStats = computed(() => ({
    total: planRuns.value.length,
    errors: planRuns.value.filter((run) => run.status === "error").length,
    success: planRuns.value.filter((run) => run.status === "success").length,
    skipped: planRuns.value.filter((run) => run.status === "skipped").length
  }));
  const hasActiveLoopRun = computed(() => activeLoopRunByTaskId.value.size > 0);
  function createDefaultPlanForm(): PlanForm {
    return {
      tickIntervalMs: 60000,
      maxDuePerTick: 1,
      displayTriggeredMessages: true,
      dryRun: false,
      heartbeat: {
        enabled: false,
        intervalMs: 15 * 60000,
        firstDelayMs: 15 * 60000,
        maxFailures: 3,
        prompt: ""
      },
      dream: {
        enabled: false,
        intervalMs: 24 * 60 * 60000,
        firstDelayMs: 24 * 60 * 60000,
        maxFailures: 3,
        govern: true,
        discover: false,
        prompt: ""
      }
    };
  }

  function createPlanForm(config: TasksConfig): PlanForm {
    const heartbeat = config.tasks.find((task) => task.id === "heartbeat");
    const dream = config.tasks.find((task) => task.id === "dream");
    const fallback = createDefaultPlanForm();
    return {
      tickIntervalMs: config.tickIntervalMs,
      maxDuePerTick: config.maxDuePerTick,
      displayTriggeredMessages: true,
      dryRun: config.dryRun,
      heartbeat: {
        enabled: heartbeat?.enabled ?? fallback.heartbeat.enabled,
        intervalMs: heartbeat?.intervalMs ?? fallback.heartbeat.intervalMs,
        firstDelayMs: heartbeat?.firstDelayMs ?? fallback.heartbeat.firstDelayMs,
        maxFailures: heartbeat?.maxFailures ?? fallback.heartbeat.maxFailures,
        prompt: heartbeat?.prompt ?? fallback.heartbeat.prompt
      },
      dream: {
        enabled: dream?.enabled ?? fallback.dream.enabled,
        intervalMs: dream?.intervalMs ?? fallback.dream.intervalMs,
        firstDelayMs: dream?.firstDelayMs ?? fallback.dream.firstDelayMs,
        maxFailures: dream?.maxFailures ?? fallback.dream.maxFailures,
        govern: dream?.govern ?? fallback.dream.govern,
        discover: dream?.discover ?? fallback.dream.discover,
        prompt: dream?.prompt ?? fallback.dream.prompt
      }
    };
  }

  function normalizePlanForm(form: PlanForm): PlanForm {
    const minute = 60000;
    return {
      tickIntervalMs: clampDurationMs(form.tickIntervalMs, 5000, 24 * 60 * minute),
      maxDuePerTick: clampIntegerInput(form.maxDuePerTick, 1, 20),
      displayTriggeredMessages: true,
      dryRun: form.dryRun,
      heartbeat: {
        enabled: form.heartbeat.enabled,
        intervalMs: clampDurationMs(form.heartbeat.intervalMs, 5000, 365 * 24 * 60 * minute),
        firstDelayMs: clampDurationMs(form.heartbeat.firstDelayMs, 0, 365 * 24 * 60 * minute),
        maxFailures: clampIntegerInput(form.heartbeat.maxFailures, 0, 100),
        prompt: form.heartbeat.prompt.trim()
      },
      dream: {
        enabled: form.dream.enabled,
        intervalMs: clampDurationMs(form.dream.intervalMs, 5000, 365 * 24 * 60 * minute),
        firstDelayMs: clampDurationMs(form.dream.firstDelayMs, 0, 365 * 24 * 60 * minute),
        maxFailures: clampIntegerInput(form.dream.maxFailures, 0, 100),
        govern: form.dream.govern,
        discover: form.dream.discover,
        prompt: form.dream.prompt.trim()
      }
    };
  }

  function planMinutes(taskId: PlanTaskId, field: "intervalMs" | "firstDelayMs"): number {
    const source = taskId === "heartbeat" ? planForm.value.heartbeat : planForm.value.dream;
    return Math.round(source[field] / 60000);
  }

  function planTickMinutes(): number {
    return Math.round(planForm.value.tickIntervalMs / 60000);
  }

  function setPlanTickMinutes(event: Event) {
    const input = event.target as HTMLInputElement | null;
    const minutes = input ? Number(input.value) : NaN;
    planForm.value.tickIntervalMs = (Number.isFinite(minutes) ? Math.max(1, Math.floor(minutes)) : 1) * 60000;
  }

  function setPlanMinutes(taskId: PlanTaskId, field: "intervalMs" | "firstDelayMs", event: Event) {
    const input = event.target as HTMLInputElement | null;
    const minutes = input ? Number(input.value) : NaN;
    const value = Number.isFinite(minutes) ? Math.max(0, Math.floor(minutes)) * 60000 : 0;
    if (taskId === "heartbeat") {
      planForm.value.heartbeat[field] = value;
    } else {
      planForm.value.dream[field] = value;
    }
  }

  function taskStatusLabel(task: TaskItem | null) {
    if (!task) return "未加载";
    if (task.completed) return "已完成";
    if (task.kind === "reminder" && task.onceAt && Date.parse(task.onceAt) <= Date.now()) return "到期";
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
    if (task.scheduleKind === "preset") return taskPresetLabel(task.schedulePreset);
    if (task.scheduleKind === "cron") return `cron：${task.scheduleCronExpr || "-"}`;
    const interval = task.intervalMs ? formatDurationLabel(task.intervalMs) : "-";
    const firstDelay = task.firstDelayMs ? formatDurationLabel(task.firstDelayMs) : "立即";
    return `每 ${interval}，首次 ${firstDelay}`;
  }

  function taskTimelineLabel(task: TaskItem) {
    if (!task.completed) return taskScheduleLabel(task);
    const started = task.createdAt ? `开始 ${formatPlanTime(task.createdAt)}` : "";
    const completed = task.completedAt ? `完成 ${formatPlanTime(task.completedAt)}` : "已完成";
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
    if (draft.scheduleKind === "once") return draft.onceAt ? formatPlanTime(draft.onceAt) : "一次性时间未识别";
    if (draft.scheduleKind === "preset") return taskPresetLabel(draft.schedulePreset);
    if (draft.scheduleKind === "cron") return `cron：${draft.cronExpr || "-"}`;
    const interval = draft.everyMs ? formatDurationLabel(draft.everyMs) : "-";
    const firstDelay = draft.firstDelayMs ? formatDurationLabel(draft.firstDelayMs) : "立即";
    return `每 ${interval}，首次 ${firstDelay}`;
  }

  function taskDraftSourceLabel(draft: TaskDraft | null) {
    if (!draft) return "";
    const source = draft.source === "ai" ? "AI 草案" : "规则兜底";
    const confidence = draft.confidence === "high" ? "高置信" : draft.confidence === "medium" ? "中置信" : "低置信";
    return `${source} · ${confidence}`;
  }

  function taskDraftEveryMinutes() {
    const everyMs = taskDraft.value?.everyMs ?? 60 * 60000;
    return Math.max(1, Math.round(everyMs / 60000));
  }

  function setTaskDraftEveryMinutes(event: Event) {
    if (!taskDraft.value) return;
    const input = event.target as HTMLInputElement | null;
    const minutes = input ? Number(input.value) : NaN;
    const value = (Number.isFinite(minutes) ? Math.max(1, Math.floor(minutes)) : 1) * 60000;
    taskDraft.value.everyMs = value;
    if (taskDraft.value.firstDelayMs === null || taskDraft.value.firstDelayMs === undefined) {
      taskDraft.value.firstDelayMs = value;
    }
  }

  function taskDraftOnceLocalValue() {
    return toDateTimeLocalValue(taskDraft.value?.onceAt ?? "");
  }

  function setTaskDraftOnceAt(event: Event) {
    if (!taskDraft.value) return;
    const input = event.target as HTMLInputElement | null;
    taskDraft.value.onceAt = fromDateTimeLocalValue(input?.value ?? "");
  }

  function setTaskDraftScheduleKind(event: Event) {
    if (!taskDraft.value) return;
    const input = event.target as HTMLSelectElement | null;
    taskDraft.value.scheduleKind = normalizeTaskScheduleKind(input?.value);
    normalizeTaskDraftSchedule();
  }

  function setTaskDraftPreset(value: TaskDraft["schedulePreset"]) {
    if (!taskDraft.value) return;
    taskDraft.value.schedulePreset = value;
    taskDraft.value.scheduleKind = "preset";
  }

  function setTaskDraftCronExpr(event: Event) {
    if (!taskDraft.value) return;
    const input = event.target as HTMLInputElement | null;
    taskDraft.value.cronExpr = input?.value ?? "";
  }

  function setTaskDraftCronTz(event: Event) {
    if (!taskDraft.value) return;
    const input = event.target as HTMLInputElement | null;
    taskDraft.value.cronTz = input?.value ?? "";
  }

  function normalizeTaskDraftSchedule() {
    const draft = taskDraft.value;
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
    draft.executionMode = normalizeTaskExecutionMode(draft.executionMode, draft.mode);
    draft.channelTarget = normalizeTaskChannelTarget(draft.channelTarget, draft.mode);
    draft.loopMaxSteps = normalizeLoopBudget(draft.loopMaxSteps, 5, 1, 20);
    draft.loopMaxMinutes = normalizeLoopBudget(draft.loopMaxMinutes, 15, 1, 180);
  }

  function normalizeTaskScheduleKind(value: unknown): TaskScheduleKind {
    if (value === "once" || value === "interval" || value === "preset" || value === "cron") return value;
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
    if (task.kind === "reminder") labels.push(taskChannelTargetLabel(task.channelTarget, task.channelTargetLabel));
    if (isRecurringTask(task)) labels.push("周期");
    if (!task.enabled && task.kind !== "todo" && !task.completed) labels.push("未启用");
    if (hasActiveTaskRun(task) || task.lastStatus === "running" || task.lastStatus === "queued") labels.push("运行中");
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
      const aRun = activeLoopRunByTaskId.value.get(a.id);
      const bRun = activeLoopRunByTaskId.value.get(b.id);
      if (aRun && bRun) return runSortTime(bRun) - runSortTime(aRun);
      if (aRun) return -1;
      if (bRun) return 1;
      return 0;
    });
  }

  function hasActiveTaskRun(task: TaskItem) {
    return activeLoopRunByTaskId.value.has(task.id);
  }

  function isExecutableTask(task: TaskItem) {
    return task.kind === "agent" || task.kind === "reminder";
  }

  function isRecurringTask(task: TaskItem) {
    return task.scheduleKind === "interval" || task.scheduleKind === "preset" || task.scheduleKind === "cron";
  }

  function taskPresetLabel(value: TaskDraft["schedulePreset"]) {
    return taskSchedulePresetOptions.find((item) => item.id === value)?.label ?? "预设";
  }

  function planRunsForTask(taskId: string) {
    return planRuns.value.filter((run) => run.taskId === taskId);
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
    return "已投递";
  }

  function runTriggerLabel(run: TaskRun) {
    return run.trigger === "manual" ? "手动" : "自动";
  }

  function runDeliveryLabel(run: TaskRun) {
    if (run.delivery === "headless") return "后台";
    if (run.delivery === "new-session") return "新会话";
    if (run.delivery === "channel") return "通道";
    if (run.delivery === "current-session") return run.displayed === false ? "当前会话-隐藏" : "当前会话";
    return "不投递";
  }

  function runStatusClass(run: TaskRun) {
    return {
      success: run.status === "success",
      error: run.status === "error",
      skipped: run.status === "skipped",
      queued: run.status === "queued",
      dry: run.status === "dry-run"
    };
  }

  function runTimeLabel(run: TaskRun) {
    return run.finishedAt ? formatPlanTime(run.finishedAt) : formatPlanTime(run.startedAt || run.createdAt);
  }

  function runDurationLabel(run: TaskRun) {
    return typeof run.durationMs === "number" ? formatDurationLabel(run.durationMs) : "-";
  }

  function runMessagePreview(run: TaskRun) {
    const text = run.message.trim().replace(/\s+/g, " ");
    return text.length > 180 ? `${text.slice(0, 180)}...` : text;
  }

  function isActiveLoopRun(run: TaskRun) {
    return run.executionMode === "loop" && run.status === "queued" && !run.finishedAt;
  }

  function runSortTime(run: TaskRun) {
    const time = Date.parse(run.startedAt || run.createdAt);
    return Number.isFinite(time) ? time : 0;
  }

  function loopRunSummary(run: TaskRun) {
    const stepCount = run.loopStepCount ?? run.loopEvents.filter((event) => event.status !== "running").length;
    const outcome = loopOutcomeLabel(run.loopOutcome);
    const control = run.loopControl === "pause" ? " · 已请求暂停" : run.loopControl === "cancel" ? " · 已请求取消" : "";
    return [`长任务`, stepCount > 0 ? `${stepCount} 轮` : "等待开始", outcome].filter(Boolean).join(" · ") + control;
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
    return expandedLoopRunId.value === run.runId;
  }

  function toggleLoopRunExpanded(run: TaskRun) {
    expandedLoopRunId.value = isLoopRunExpanded(run) ? "" : run.runId;
  }

  function canPauseLoopRun(run: TaskRun) {
    return isActiveLoopRun(run) && run.loopControl !== "pause" && run.loopControl !== "cancel";
  }

  function canResumeLoopRun(run: TaskRun) {
    return isActiveLoopRun(run) && run.loopControl === "pause";
  }

  function canCancelLoopRun(run: TaskRun) {
    return isActiveLoopRun(run) && run.loopControl !== "cancel";
  }


  async function callPluginApi<T>(pluginId: string, apiId: string, body: Record<string, unknown>): Promise<T> {
    if (disposed || !activeProjectId.value) throw new Error("Project not found");
    const response = await fetch("/api/plugin-api", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: activeProjectId.value,
        pluginId,
        apiId,
        ...body
      })
    });
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok || data.error) {
      throw new Error(data.error ?? `HTTP ${response.status}`);
    }
    return data as T;
  }

  async function loadTasksConfig(options: { silent?: boolean } = {}) {
    if (disposed || !activeProjectId.value || isSavingPlan.value || taskMutationId.value || loopRunMutationId.value) return;
    if (!isTasksPluginEnabled.value) {
      tasksConfig.value = null;
      planError.value = "";
      stopTasksPolling();
      if (!options.silent) isLoadingPlan.value = false;
      return;
    }
    if (!options.silent) {
      isLoadingPlan.value = true;
      planError.value = "";
    }
    const operation = beginOperation("load");
    try {
      const data = await callPluginApi<TasksConfig>(tasksPluginId, tasksApiId, { action: "read-config" });
      if (!operation.current()) return;
      tasksConfig.value = data;
      if (!options.silent) planForm.value = createPlanForm(data);
      if (
        (selectedPlanTaskId.value === "heartbeat" || selectedPlanTaskId.value === "dream") &&
        !data.tasks.some((task) => task.id === selectedPlanTaskId.value)
      ) {
        selectedPlanTaskId.value = "heartbeat";
      }
    } catch (error) {
      if (!operation.current()) return;
      if (!options.silent) tasksConfig.value = null;
      planError.value = error instanceof Error ? error.message : String(error);
    } finally {
      if (operation.current()) {
        if (!options.silent) isLoadingPlan.value = false;
        scheduleTasksPolling();
        scheduleTasksPolling();
      }
    }
  }

  function scheduleTasksPolling() {
    if (disposed || tasksPollTimer !== null || isSavingPlan.value || taskMutationId.value || loopRunMutationId.value) return;
    if (!isTasksPluginEnabled.value) return;
    if (!options.panelVisible.value || !hasActiveLoopRun.value) return;
    tasksPollTimer = setTimeout(() => {
      tasksPollTimer = null;
      if (!options.panelVisible.value) return;
      void loadTasksConfig({ silent: true });
    }, 3000);
  }

  function stopTasksPolling() {
    if (tasksPollTimer === null) return;
    clearTimeout(tasksPollTimer);
    tasksPollTimer = null;
  }

  function ensureTasksPluginEnabled() {
    if (disposed || isSavingPlan.value || taskMutationId.value || loopRunMutationId.value) return false;
    if (isTasksPluginEnabled.value) return true;
    planError.value = tasksDisabledMessage.value;
    return false;
  }

  async function controlLoopRun(run: TaskRun, action: LoopControlAction) {
    if (!ensureTasksPluginEnabled()) return;
    if (!activeProjectId.value || !isActiveLoopRun(run)) return;
    loopRunMutationId.value = `${run.runId}:${action}`;
    planError.value = "";
    const operation = beginOperation();
    try {
      const data = await callPluginApi<TasksConfig>(tasksPluginId, tasksApiId, {
        action: "run-control",
        runId: run.runId,
        actionValue: action
      });
      if (!operation.current()) return;
      tasksConfig.value = data;
      scheduleTasksPolling();
    } catch (error) {
      if (!operation.current()) return;
      planError.value = error instanceof Error ? error.message : String(error);
    } finally {
      if (operation.current()) {
        loopRunMutationId.value = "";
        scheduleTasksPolling();
      }
    }
  }

  async function saveTasksConfig() {
    if (!ensureTasksPluginEnabled()) return;
    if (!activeProjectId.value) return;
    isSavingPlan.value = true;
    planError.value = "";
    planSaveStatus.value = "";
    const operation = beginOperation();
    try {
      const normalized = normalizePlanForm(planForm.value);
      const payload: PlanSavePayload = { ...normalized, dream: { ...normalized.dream } };
      if (!isDreamPromptEditorOpen.value) delete payload.dream.prompt;
      const data = await callPluginApi<TasksConfig>(tasksPluginId, tasksApiId, {
        action: "write-config",
        ...payload
      });
      if (!operation.current()) return;
      tasksConfig.value = data;
      planForm.value = createPlanForm(data);
      await options.onConfigChanged();
      if (!operation.current()) return;
      planSaveStatus.value = "已保存并重载";
    } catch (error) {
      if (!operation.current()) return;
      planError.value = error instanceof Error ? error.message : String(error);
      planSaveStatus.value = "保存失败";
    } finally {
      if (operation.current()) {
        isSavingPlan.value = false;
        scheduleTasksPolling();
      }
    }
  }

  async function resetDreamPrompt() {
    if (!ensureTasksPluginEnabled()) return;
    if (!activeProjectId.value) return;
    isSavingPlan.value = true;
    planError.value = "";
    planSaveStatus.value = "";
    const operation = beginOperation();
    try {
      const data = await callPluginApi<TasksConfig>(tasksPluginId, tasksApiId, {
        action: "write-config",
        dream: { resetPrompt: true }
      });
      if (!operation.current()) return;
      tasksConfig.value = data;
      planForm.value = createPlanForm(data);
      isDreamPromptEditorOpen.value = false;
      await options.onConfigChanged();
      if (!operation.current()) return;
      planSaveStatus.value = "梦境提示词已恢复默认";
    } catch (error) {
      if (!operation.current()) return;
      planError.value = error instanceof Error ? error.message : String(error);
      planSaveStatus.value = "恢复失败";
    } finally {
      if (operation.current()) {
        isSavingPlan.value = false;
        scheduleTasksPolling();
      }
    }
  }

  function taskToDraft(task: TaskItem): TaskDraft {
    const mode: TaskDraftMode = task.kind === "reminder" ? "reminder" : task.kind === "agent" ? "agent" : "todo";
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
      notes: []
    };
  }

  function normalizeTaskDraftForForm(draft: TaskDraft, fallbackTitle: string): TaskDraft {
    const title = draft.title.trim() || fallbackTitle.trim();
    const mode: TaskDraftMode = draft.mode === "reminder" ? "reminder" : "agent";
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
      delivery: normalizeTaskDeliveryForExecution(draft.delivery, mode, executionMode),
      channelTarget: normalizeTaskChannelTarget(draft.channelTarget, mode),
      executionMode,
      loopMaxSteps: normalizeLoopBudget(draft.loopMaxSteps, 5, 1, 20),
      loopMaxMinutes: normalizeLoopBudget(draft.loopMaxMinutes, 15, 1, 180),
      prompt: title,
      notes: draft.notes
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
      scheduleKind: mode === "todo" ? "none" : normalizeTaskScheduleKind(draft.scheduleKind),
      onceAt: draft.scheduleKind === "once" ? draft.onceAt : "",
      everyMs: draft.scheduleKind === "interval" ? draft.everyMs : null,
      firstDelayMs: draft.scheduleKind === "interval" ? draft.firstDelayMs : null,
      schedulePreset: draft.scheduleKind === "preset" ? draft.schedulePreset : "",
      cronExpr: draft.scheduleKind === "cron" ? draft.cronExpr.trim() : "",
      cronTz: draft.scheduleKind === "cron" ? draft.cronTz.trim() : "",
      delivery: normalizeTaskDeliveryForExecution(draft.delivery, mode, executionMode),
      channelTarget: normalizeTaskChannelTarget(draft.channelTarget, mode),
      executionMode,
      loopMaxSteps: normalizeLoopBudget(draft.loopMaxSteps, 5, 1, 20),
      loopMaxMinutes: normalizeLoopBudget(draft.loopMaxMinutes, 15, 1, 180),
      prompt: mode === "agent" ? title : ""
    };
  }

  function normalizeTaskDelivery(value: unknown, mode: TaskDraftMode): TaskDelivery {
    if (mode === "todo") return "none";
    if (mode === "reminder") return "channel";
    if (value === "current-session" || value === "new-session") return value;
    return "headless";
  }

  function normalizeTaskExecutionMode(value: unknown, mode: TaskDraftMode): TaskDraft["executionMode"] {
    return mode === "agent" && value === "loop" ? "loop" : "single";
  }

  function normalizeTaskChannelTarget(value: unknown, mode: TaskDraftMode): TaskDraft["channelTarget"] {
    if (mode !== "reminder") return "";
    const options = taskChannelOptions.value;
    const stringValue = typeof value === "string" ? value : "";
    if (options.some((option) => option.id === stringValue)) return stringValue;
    return options[0]?.id ?? "";
  }

  function taskChannelTargetLabel(value: TaskDraft["channelTarget"], targetLabel = "") {
    const suffix = targetLabel ? `：${targetLabel}` : "";
    const channelLabel = taskChannelOptions.value.find((option) => option.id === value)?.label || value;
    return channelLabel ? `${channelLabel}提醒${suffix}` : "未指定提醒";
  }

  function normalizeTaskDeliveryForExecution(value: unknown, mode: TaskDraftMode, executionMode: TaskDraft["executionMode"]): TaskDelivery {
    const delivery = normalizeTaskDelivery(value, mode);
    return executionMode === "loop" && delivery === "current-session" ? "headless" : delivery;
  }

  function normalizeLoopBudget(value: unknown, fallback: number, min: number, max: number) {
    const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(number)));
  }

  async function createUserTask() {
    const text = newTaskText.value.trim();
    if (!ensureTasksPluginEnabled()) return;
    if (!activeProjectId.value || !text) return;
    taskMutationId.value = "create";
    planError.value = "";
    const operation = beginOperation();
    try {
      const data = await callPluginApi<TasksConfig>(tasksPluginId, tasksApiId, {
        action: "create-todo",
        text
      });
      if (!operation.current()) return;
      tasksConfig.value = data;
      newTaskText.value = "";
    } catch (error) {
      if (!operation.current()) return;
      planError.value = error instanceof Error ? error.message : String(error);
    } finally {
      if (operation.current()) {
        taskMutationId.value = "";
        scheduleTasksPolling();
      }
    }
  }

  async function createTaskDraftFromTask(task: TaskItem) {
    if (!ensureTasksPluginEnabled()) return;
    if (!activeProjectId.value || task.builtIn) return;
    if (isExecutableTask(task)) {
      taskDraftTargetId.value = task.id;
      taskDraft.value = taskToDraft(task);
      normalizeTaskDraftSchedule();
      return;
    }
    taskMutationId.value = task.id;
    taskDraftTargetId.value = task.id;
    planError.value = "";
    const operation = beginOperation();
    try {
      const data = await callPluginApi<{ draft: TaskDraft }>(tasksPluginId, tasksApiId, {
        action: "create-draft",
        text: task.title || task.id
      });
      if (!operation.current()) return;
      taskDraft.value = normalizeTaskDraftForForm(data.draft, task.title || task.id);
      normalizeTaskDraftSchedule();
    } catch (error) {
      if (!operation.current()) return;
      planError.value = error instanceof Error ? error.message : String(error);
      taskDraftTargetId.value = "";
    } finally {
      if (operation.current()) {
        taskMutationId.value = "";
        scheduleTasksPolling();
      }
    }
  }

  async function confirmTaskDraft() {
    if (!ensureTasksPluginEnabled()) return;
    if (!activeProjectId.value || !taskDraft.value) return;
    if (taskDraft.value.mode === "reminder" && taskChannelOptions.value.length === 0) {
      planError.value = "没有可用提醒通道。请先启用通道插件并完成通道配置。";
      return;
    }
    taskMutationId.value = "confirm";
    planError.value = "";
    const operation = beginOperation();
    try {
      const hasTarget = Boolean(taskDraftTargetId.value);
      const draft = prepareTaskDraftForSave(taskDraft.value);
      const data = await callPluginApi<TasksConfig>(tasksPluginId, tasksApiId, {
        action: hasTarget ? "update-task" : "create-task",
        taskId: taskDraftTargetId.value,
        draft
      });
      if (!operation.current()) return;
      tasksConfig.value = data;
      newTaskText.value = "";
      taskDraft.value = null;
      taskDraftTargetId.value = "";
    } catch (error) {
      if (!operation.current()) return;
      planError.value = error instanceof Error ? error.message : String(error);
    } finally {
      if (operation.current()) {
        taskMutationId.value = "";
        scheduleTasksPolling();
      }
    }
  }

  function cancelTaskDraft() {
    taskDraft.value = null;
    taskDraftTargetId.value = "";
  }

  async function setUserTaskCompleted(task: TaskItem, completed: boolean) {
    if (!ensureTasksPluginEnabled()) return;
    await patchUserTask(task, { completed });
  }

  function setUserTaskCompletedFromEvent(task: TaskItem, event: Event) {
    const input = event.target as HTMLInputElement | null;
    void setUserTaskCompleted(task, Boolean(input?.checked));
  }

  function startTaskTitleEdit(task: TaskItem) {
    if (!ensureTasksPluginEnabled()) return;
    if (task.builtIn) return;
    editingTaskId.value = task.id;
    taskTitleDraft.value = task.title || task.id;
  }

  function cancelTaskTitleEdit() {
    editingTaskId.value = "";
    taskTitleDraft.value = "";
  }

  async function saveTaskTitleEdit(task: TaskItem) {
    const title = taskTitleDraft.value.trim();
    if (!ensureTasksPluginEnabled()) return;
    if (!title) return;
    const revision = generation;
    await patchUserTask(task, { title });
    if (disposed || revision !== generation) return;
    cancelTaskTitleEdit();
  }

  function startDeleteUserTask(task: TaskItem) {
    if (!ensureTasksPluginEnabled()) return;
    if (task.builtIn) return;
    deletingTaskId.value = task.id;
  }

  function cancelDeleteUserTask() {
    deletingTaskId.value = "";
  }

  async function confirmDeleteUserTask(task: TaskItem) {
    if (!ensureTasksPluginEnabled()) return;
    if (!activeProjectId.value || task.builtIn) return;
    taskMutationId.value = task.id;
    planError.value = "";
    const operation = beginOperation();
    try {
      const data = await callPluginApi<TasksConfig>(tasksPluginId, tasksApiId, {
        action: "delete-task",
        taskId: task.id
      });
      if (!operation.current()) return;
      tasksConfig.value = data;
      if (deletingTaskId.value === task.id) deletingTaskId.value = "";
    } catch (error) {
      if (!operation.current()) return;
      planError.value = error instanceof Error ? error.message : String(error);
    } finally {
      if (operation.current()) {
        taskMutationId.value = "";
        scheduleTasksPolling();
      }
    }
  }

  async function patchUserTask(task: TaskItem, patch: Record<string, unknown>) {
    if (!ensureTasksPluginEnabled()) return;
    if (!activeProjectId.value || task.builtIn) return;
    taskMutationId.value = task.id;
    planError.value = "";
    const operation = beginOperation();
    try {
      const data = await callPluginApi<TasksConfig>(tasksPluginId, tasksApiId, {
        action: "update-task",
        taskId: task.id,
        ...patch
      });
      if (!operation.current()) return;
      tasksConfig.value = data;
    } catch (error) {
      if (!operation.current()) return;
      planError.value = error instanceof Error ? error.message : String(error);
    } finally {
      if (operation.current()) {
        taskMutationId.value = "";
        scheduleTasksPolling();
      }
    }
  }


  watch([options.panelVisible, hasActiveLoopRun], () => { if (options.panelVisible.value && hasActiveLoopRun.value) scheduleTasksPolling(); else stopTasksPolling(); });
  return { tasksConfig, selectedPlanTaskId, newTaskText, taskDraft, taskDraftTargetId, taskMutationId, loopRunMutationId, editingTaskId, taskTitleDraft, deletingTaskId, planForm, isLoadingPlan, isSavingPlan, planError, planSaveStatus, isDreamPromptEditorOpen, isTasksPluginEnabled, tasksDisabledMessage, taskChannelOptions, heartbeatTask, dreamTask, customPlanTasks, openUserTasks, completedUserTasks, openTaskItems, recurringUserTasks, visibleUserTasks, isTaskDraftVisible, selectedUserTaskPanelTitle, selectedUserTaskPanelCount, isUserTaskPanel, planRunStats, hasActiveLoopRun, planMinutes, planTickMinutes, setPlanTickMinutes, setPlanMinutes, taskStatusLabel, taskScheduleLabel, taskTimelineLabel, taskDraftModeLabel, taskDraftScheduleLabel, taskDraftSourceLabel, taskDraftEveryMinutes, setTaskDraftEveryMinutes, taskDraftOnceLocalValue, setTaskDraftOnceAt, setTaskDraftScheduleKind, setTaskDraftPreset, setTaskDraftCronExpr, setTaskDraftCronTz, normalizeTaskDraftSchedule, taskBadgeLabels, taskBadgeClass, hasActiveTaskRun, isExecutableTask, planRunsForTask, runStatusLabel, runTriggerLabel, runDeliveryLabel, runStatusClass, runTimeLabel, runDurationLabel, runMessagePreview, loopRunSummary, loopEventStatusLabel, loopEventPreview, isLoopRunExpanded, toggleLoopRunExpanded, canPauseLoopRun, canResumeLoopRun, canCancelLoopRun, loadTasksConfig, stopTasksPolling, controlLoopRun, saveTasksConfig, resetDreamPrompt, createUserTask, createTaskDraftFromTask, confirmTaskDraft, cancelTaskDraft, setUserTaskCompleted, setUserTaskCompletedFromEvent, startTaskTitleEdit, cancelTaskTitleEdit, saveTaskTitleEdit, startDeleteUserTask, cancelDeleteUserTask, confirmDeleteUserTask, taskSchedulePresetOptions };
}
function createTaskChannelOptions(resources: ResourceItem[]): TaskChannelOption[] {
  const result: TaskChannelOption[] = [];
  const seen = new Set<string>();
  for (const resource of resources) {
    if (!resource.enabled) continue;
    const channels = resource.manifest?.channels ?? {};
    for (const [id, channel] of Object.entries(channels)) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      result.push({ id, label: channel.label || id });
    }
  }
  return result;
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
    minute: "2-digit"
  }).format(new Date(ms));
}

function clampIntegerInput(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function clampDurationMs(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}
