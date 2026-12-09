import { text } from "./language.ts";
import { observable, runInAction } from "mobx";
import type { BotTargetOption, BotTaskTarget, TaskDraft, TaskItem, TaskRun, TaskRunStatus } from "./types";

type Api = <T>(body: Record<string, unknown>) => Promise<T>;
type AccountTask = { id: string; title: string; botName: string; changedAt: string; sendAt: string | null; nextRunAt?: string | null;
  instruction: string; destinationLabel: string | null; accountWide?: boolean } & BotTaskTarget;
type AccountRun = { id: string; taskId: string; title: string; dueAt: string; startedAt: string | null;
  admittedAt?: string | null; deliveredAt?: string | null;
  finishedAt: string | null; state: "waiting" | "queued" | "running" | "completed" | "failed" | "expired" | "cancelled" };
type AccountTasks = { targets: BotTargetOption[]; tasks: AccountTask[]; runs: AccountRun[]; warning?: string };

const status: Record<AccountRun["state"], [TaskRunStatus, Parameters<typeof text>[0]]> = {
  waiting: ["waiting", "accountTaskWaiting"],
  queued: ["queued", "accountTaskQueued"],
  running: ["running", "accountTaskRunning"],
  completed: ["success", "accountTaskDelivered"],
  failed: ["error", "accountTaskFailed"],
  expired: ["expired", "accountTaskExpired"],
  cancelled: ["cancelled", "accountTaskCancelled"],
};

/** Presentation adapter: account-backed tasks use the same Task App rows,
 * editor and history as project tasks, while retaining account authority. */
export function createTaskTargets(request: Api) {
  const state = observable({
    catalog: null as AccountTasks | null,
    error: "",
  }, {}, { deep: false });
  let sequence = 0;
  let pending: Promise<void> | undefined;
  function refresh(supersede = false) {
    if (pending && !supersede) return pending;
    const id = ++sequence;
    const read = request<AccountTasks>({ action: "list" }).then(
      catalog => { if (id === sequence) runInAction(() => { state.catalog = catalog; state.error = ""; }); },
      () => { if (id === sequence) runInAction(() => { state.error = "accountTasksUnavailable"; }); },
    ).finally(() => { if (id === sequence) pending = undefined; });
    pending = read;
    return read;
  }

  const rows = observable({
    get targets() { return state.catalog?.targets ?? []; },
    get warning() { return state.error ? text("accountTasksUnavailable") : state.catalog?.warning; },
    get runs() {
      return (state.catalog?.runs ?? []).map((row): TaskRun => ({
        runId: row.id, taskId: row.taskId, taskTitle: row.title, taskKind: "agent", trigger: "auto",
        status: status[row.state][0], message: text(status[row.state][1]), createdAt: row.dueAt,
        scheduleTimes: { dueAt: row.dueAt, admittedAt: row.admittedAt ?? undefined, deliveredAt: row.deliveredAt ?? undefined },
        startedAt: row.startedAt ?? "", finishedAt: row.finishedAt ?? "", durationMs: row.startedAt && row.finishedAt
          ? Date.parse(row.finishedAt) - Date.parse(row.startedAt) : null,
        projectCwd: "", projectKey: "", delivery: "current-session", sessionId: "",
        executionMode: "single", loopStepCount: null, loopOutcome: "", loopControl: "", loopEvents: [],
        displayed: null, exitCode: null, signal: null,
      }));
    },
    get tasks() {
      const latest = new Map<string, TaskRun>();
      for (const run of rows.runs) if (!latest.has(run.taskId)) latest.set(run.taskId, run);
      return (state.catalog?.tasks ?? []).map((row): TaskItem => {
        const run = latest.get(row.id);
        return {
          id: row.id, title: row.title, kind: "agent", createdAt: row.changedAt, completedAt: "", builtIn: false,
          enabled: row.enabled, intervalMs: null, firstDelayMs: null, onceAt: row.sendAt ?? "",
          scheduleKind: row.sendAt ? "once" : "cron", schedulePreset: "", scheduleCronExpr: "", scheduleCronTz: row.zone,
          delivery: "current-session", channelTarget: "", channelTargetLabel: "", executionMode: "single",
          conditions: {}, maxFailures: 0, loopMaxSteps: 5, loopMaxMinutes: 15, prompt: row.instruction, completed: false,
          lastRunAt: run?.startedAt || run?.createdAt || "", nextRunAt: row.nextRunAt ?? (row.enabled && !run ? row.sendAt ?? "" : ""),
          lastStatus: run?.status ?? "", lastError: run?.status === "error" || run?.status === "expired" ? run.message : "", failureCount: 0, triggerCount: 0,
          botTarget: { direction: row.direction, product: row.product, destination: row.destination, time: row.time, zone: row.zone,
            maximum: row.maximum, enabled: row.enabled, label: row.accountWide ? text("accountWideTask", { v1: String(row.botName) }) : row.destinationLabel ?? row.botName },
        };
      });
    },
  });
  return {
    rows,
    refresh,
    conversations: (product: string) => request<{ sessions: { id: string; title: string }[]; before?: string }>({ action: "conversations", product }),
    async remove(id: string) {
      await request({ action: "change", id });
      await refresh(true);
    },
    async save(id: string, draft: TaskDraft) {
      const target = draft.botTarget;
      if (!target?.product || !target.destination) throw new Error(text("chooseBotDestination"));
      if (!draft.prompt.trim()) throw new Error(text("enterBotInstruction"));
      if (draft.scheduleKind === "once" && !draft.onceAt) throw new Error(text("chooseSendTime"));
      if (draft.scheduleKind !== "once" && draft.scheduleKind !== "cron") throw new Error(text("chooseSchedule"));
      const { label: _label, ...config } = target;
      await request({ action: "save", task: { ...config, id, title: draft.title, instruction: draft.prompt,
        sendAt: draft.scheduleKind === "once" ? draft.onceAt : undefined } });
      await refresh(true);
    },
  };
}
