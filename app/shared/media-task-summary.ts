export type MediaTaskSummary = {
  taskId: string;
  kind: "image" | "video";
  status: "running" | "cancelling" | "succeeded" | "failed" | "timed_out" | "cancelled" | "interrupted";
  phase: string;
  model?: string;
  startedAt?: string;
};

const mediaTaskStatuses = new Set<MediaTaskSummary["status"]>([
  "running",
  "cancelling",
  "succeeded",
  "failed",
  "timed_out",
  "cancelled",
  "interrupted"
]);

export function parseMediaTaskSummary(value: unknown): MediaTaskSummary | undefined {
  if (!isRecord(value) || value.mediaTask !== true) return undefined;
  const taskId = typeof value.taskId === "string" ? value.taskId.trim() : "";
  const kind = value.kind === "image" || value.kind === "video" ? value.kind : undefined;
  const status = typeof value.status === "string" && mediaTaskStatuses.has(value.status as MediaTaskSummary["status"])
    ? value.status as MediaTaskSummary["status"]
    : undefined;
  if (!taskId || !kind || !status) return undefined;
  return {
    taskId,
    kind,
    status,
    phase: typeof value.phase === "string" ? value.phase : "",
    ...(typeof value.model === "string" && value.model ? { model: value.model } : {}),
    ...(typeof value.startedAt === "string" && value.startedAt ? { startedAt: value.startedAt } : {})
  };
}

export function isActiveMediaTaskSummary(value: MediaTaskSummary): boolean {
  return value.status === "running" || value.status === "cancelling";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
