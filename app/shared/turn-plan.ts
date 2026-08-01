export const turnPlanToolName = "turn_plan";
export const turnPlanMaxItems = 8;

export type TurnPlanItemStatus = "pending" | "in_progress" | "completed" | "cancelled";

export type TurnPlanItem = {
  id: string;
  title: string;
  status: TurnPlanItemStatus;
};

export type TurnPlanState = {
  version: 1;
  revision: number;
  items: TurnPlanItem[];
};

export function parseTurnPlanResult(value: unknown): TurnPlanState | undefined {
  if (!isRecord(value) || !isRecord(value.details) || !isRecord(value.details.turnPlan)) return undefined;
  const raw = value.details.turnPlan;
  if (raw.version !== 1 || !Array.isArray(raw.items)) return undefined;
  const items = raw.items.slice(0, turnPlanMaxItems).map(parseTurnPlanItem).filter(isTurnPlanItem);
  if (items.length !== raw.items.length) return undefined;
  const revision = typeof raw.revision === "number" && Number.isFinite(raw.revision) ? raw.revision : 0;
  return { version: 1, revision, items };
}

function parseTurnPlanItem(value: unknown): TurnPlanItem | undefined {
  if (!isRecord(value)) return undefined;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  const title = typeof value.title === "string" ? value.title.trim() : "";
  const status = value.status;
  if (!id || !title || !isTurnPlanStatus(status)) return undefined;
  return { id, title, status };
}

function isTurnPlanStatus(value: unknown): value is TurnPlanItemStatus {
  return value === "pending" || value === "in_progress" || value === "completed" || value === "cancelled";
}

function isTurnPlanItem(value: TurnPlanItem | undefined): value is TurnPlanItem {
  return value !== undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
