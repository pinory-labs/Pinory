import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  turnPlanMaxItems,
  turnPlanToolName,
  type TurnPlanItem,
  type TurnPlanItemStatus
} from "../../../shared/turn-plan.ts";
import { preferJsonSchemaConstrainedSampling } from "../constrained-sampling.ts";

export type TurnPlanDetails = {
  turnPlan: {
    version: 1;
    revision: number;
    items: TurnPlanItem[];
  };
};

const statusSchema = Type.Union([
  Type.Literal("pending"),
  Type.Literal("in_progress"),
  Type.Literal("completed"),
  Type.Literal("cancelled")
]);

const turnPlanParameters = Type.Object({
  items: Type.Optional(Type.Array(Type.Object({
    id: Type.Optional(Type.String({ maxLength: 64, description: "Stable short step ID." })),
    title: Type.String({ minLength: 1, maxLength: 120, description: "Concise user-visible step title." }),
    status: Type.Optional(statusSchema)
  }), {
    maxItems: turnPlanMaxItems,
    description: "The complete current-turn plan. Omit to read it; pass an empty array to clear it."
  }))
});

export default function piAgentUiTurnPlan(pi: ExtensionAPI): void {
  let revision = 0;
  let items: TurnPlanItem[] = [];

  const reset = () => {
    items = [];
  };

  pi.on("agent_settled", reset);
  pi.on("session_start", reset);
  pi.on("session_tree", reset);
  pi.on("session_shutdown", reset);

  pi.on("before_agent_start", (event) => {
    if (!(event.systemPromptOptions.selectedTools ?? []).includes(turnPlanToolName)) return undefined;
    return {
      systemPrompt: `${event.systemPrompt}\n\nUse \`turn_plan\` only when requested or work has 3+ meaningful steps; keep 3-8 steps, at most one \`in_progress\`, update after meaningful progress, and never use it as persistent task storage.`
    };
  });

  pi.registerTool({
    name: turnPlanToolName,
    label: "Turn Plan",
    description: "Read or replace a concise 3-8 step plan for the current request.",
    parameters: turnPlanParameters,
    constrainedSampling: preferJsonSchemaConstrainedSampling,
    async execute(_toolCallId, params) {
      if (params.items !== undefined) {
        items = normalizeTurnPlanItems(params.items);
        revision += 1;
      }

      const details: TurnPlanDetails = {
        turnPlan: {
          version: 1,
          revision,
          items: items.map((item) => ({ ...item }))
        }
      };
      return {
        content: [{ type: "text", text: formatTurnPlanResult(items) }],
        details
      };
    }
  });
}

export function normalizeTurnPlanItems(value: unknown): TurnPlanItem[] {
  if (!Array.isArray(value)) return [];
  const result: TurnPlanItem[] = [];
  const usedIds = new Set<string>();
  let hasInProgress = false;

  for (const raw of value.slice(0, turnPlanMaxItems)) {
    if (!isRecord(raw)) continue;
    const title = normalizeTitle(raw.title);
    if (!title) continue;
    const requestedStatus = normalizeStatus(raw.status);
    const status = requestedStatus === "in_progress" && hasInProgress ? "pending" : requestedStatus;
    if (status === "in_progress") hasInProgress = true;
    const baseId = normalizeId(raw.id) || `step-${result.length + 1}`;
    const id = uniqueId(baseId, usedIds);
    usedIds.add(id);
    result.push({ id, title, status });
  }

  return result;
}

function formatTurnPlanResult(items: TurnPlanItem[]): string {
  if (items.length === 0) return "Turn plan cleared.";
  const completed = items.filter((item) => item.status === "completed" || item.status === "cancelled").length;
  const current = items.find((item) => item.status === "in_progress")
    ?? items.find((item) => item.status === "pending");
  return `Turn plan updated: ${completed}/${items.length}.${current ? ` Current: ${current.title}` : ""}`;
}

function normalizeTitle(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, 120) : "";
}

function normalizeId(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, "-").slice(0, 64) : "";
}

function normalizeStatus(value: unknown): TurnPlanItemStatus {
  return value === "in_progress" || value === "completed" || value === "cancelled" ? value : "pending";
}

function uniqueId(baseId: string, usedIds: Set<string>): string {
  if (!usedIds.has(baseId)) return baseId;
  let suffix = 2;
  while (usedIds.has(`${baseId}-${suffix}`)) suffix += 1;
  return `${baseId}-${suffix}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
