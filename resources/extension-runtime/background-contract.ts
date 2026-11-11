/** Scheduling never establishes MCP connections or starts an Agent implicitly. */
export type BackgroundPlanInput = {
  serviceId: string;
  planId: string;
  dueAt?: number;
  payload?: Record<string, unknown>;
  /** Opt in only when repeating this operation cannot duplicate external effects. */
  retry?: "safe" | "never";
  resourceKey?: string;
  /** Events from a receiver carry the binding generation obtained before listening. */
  account?: BackgroundAccountBinding;
};
/** A resolved call is not necessarily a registered plan: users can disable background work. */
export type BackgroundScheduleResult =
  | { scheduled: true }
  | { scheduled: false; reasonCode: "BACKGROUND_DISABLED" };
import type { AgentWork } from "./agent-contract.ts";
export type BackgroundContinuation = { stepId: string; state: Record<string, unknown>; work: AgentWork };
export type BackgroundPlanResult = {
  nextRunAt?: number | null;
  /** Return after starting a durable Agent step. The handler and its Worker
   * can exit; the host re-enters run with continuation when the receipt ends. */
  waitFor?: { requestId: string; timeoutMs?: number };
};
export type BackgroundExecution = {
  planId: string; executionId: string; scheduledAt: number; attempt: number;
  payload: Record<string, unknown>;
  continuation?: BackgroundContinuation;
};
export type BackgroundAccountInput = { namespace: string; accountId: string };
export type BackgroundAccountBinding = BackgroundAccountInput & { projectDir: string; generation: number };
