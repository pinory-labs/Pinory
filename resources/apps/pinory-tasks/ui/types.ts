import type { TaskConditions } from "../runtime/lib/task-domain";
export type { TaskConditions };

export type TaskKind = "heartbeat" | "agent" | "reminder" | "todo";
export type TaskRunStatus = "waiting" | "queued" | "running" | "success" | "skipped" | "error" | "dry-run" | "expired" | "cancelled";
export type TaskScheduleKind = "none" | "once" | "interval" | "preset" | "cron";
export type TaskDelivery = "headless" | "current-session" | "new-session" | "channel" | "none";
export type TaskExecutionMode = "single" | "loop";
export type TaskChannelTarget = string;
export type TaskSchedulePreset = "every-morning" | "every-evening" | "hourly" | "weekdays" | "weekly" | "monthly";
export type LoopControlAction = "pause" | "resume" | "cancel";

export type LoopEvent = {
  runId: string;
  step: number;
  status: "running" | "success" | "error" | "waiting" | "paused" | "cancelled" | "budget-exhausted";
  message: string;
  createdAt: string;
  durationMs: number | null;
  exitCode: number | null;
  signal: string | null;
};

export type TaskItem = {
  id: string;
  title: string;
  kind: TaskKind;
  createdAt: string;
  completedAt: string;
  builtIn: boolean;
  enabled: boolean;
  intervalMs: number | null;
  firstDelayMs: number | null;
  onceAt: string;
  scheduleKind: TaskScheduleKind;
  schedulePreset: TaskSchedulePreset | "";
  scheduleCronExpr: string;
  scheduleCronTz: string;
  delivery: TaskDelivery;
  sessionTarget?: { sessionId: string; createSession: boolean };
  channelTarget: TaskChannelTarget;
  channelTargetLabel: string;
  executionMode: TaskExecutionMode;
  loopMaxSteps: number;
  loopMaxMinutes: number;
  maxFailures: number;
  conditions: TaskConditions;
  prompt: string;
  completed: boolean;
  lastRunAt: string;
  nextRunAt: string;
  lastStatus: string;
  lastError: string;
  failureCount: number;
  triggerCount: number;
  botTarget?: BotTaskTarget;
};

export type TaskRun = {
  runId: string;
  taskId: string;
  taskTitle: string;
  taskKind: TaskKind;
  trigger: "auto" | "manual";
  status: TaskRunStatus;
  message: string;
  createdAt: string;
  startedAt: string;
  finishedAt: string;
  scheduleTimes?: { dueAt: string; admittedAt?: string; deliveredAt?: string };
  durationMs: number | null;
  projectCwd: string;
  projectKey: string;
  delivery: "current-session" | "headless" | "new-session" | "channel" | "none";
  sessionId: string;
  executionMode: TaskExecutionMode;
  loopStepCount: number | null;
  loopOutcome: string;
  loopControl: LoopControlAction | "";
  loopEvents: LoopEvent[];
  displayed: boolean | null;
  exitCode: number | null;
  signal: string | null;
};

export type TasksConfig = {
  backgroundWarning?: string;
  channels: Array<{ id: string; label: string }>;
  enabled: boolean;
  maxDuePerTick: number;
  displayTriggeredMessages: boolean;
  dryRun: boolean;
  projectKey: string;
  dataDir: string;
  settingsPath: string;
  tasks: TaskItem[];
  runs: TaskRun[];
};

export type TaskDraft = {
  source: "ai" | "rules";
  originalText: string;
  title: string;
  mode: "todo" | "reminder" | "agent";
  scheduleKind: TaskScheduleKind;
  onceAt: string;
  everyMs: number | null;
  firstDelayMs: number | null;
  schedulePreset: TaskSchedulePreset | "";
  cronExpr: string;
  cronTz: string;
  delivery: TaskDelivery;
  channelTarget: TaskChannelTarget;
  executionMode: TaskExecutionMode;
  loopMaxSteps: number;
  loopMaxMinutes: number;
  prompt: string;
  confidence: "low" | "medium" | "high";
  notes: string[];
  botTarget?: BotTaskTarget;
};

export type BotTaskTarget = { direction: "send" | "push"; product: string; destination: string;
  time: string; zone: string; maximum: number; enabled: boolean; label?: string };
export type BotTargetOption = { direction: BotTaskTarget["direction"]; product: string; name: string; free: boolean };
