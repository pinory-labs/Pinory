import { defaultInterfaceLanguage, interfaceText, type UiText } from "./interface-catalogs.ts";

const defaultText = interfaceText(defaultInterfaceLanguage);

export type AgentPhase =
  | { kind: "waiting_model"; stage?: string }
  | { kind: "retrying"; attempt: number; maxAttempts: number; waitUntil: number }
  | { kind: "running_tools"; tools: Array<{
      id: string;
      name: string;
      startedAt: number;
      status: "running" | "cancelling";
      message?: string;
      progress?: number;
      total?: number;
    }> }
  | null;

type AgentEvent = Record<string, unknown> & { type?: string };

/** A streamed tool block is only a proposal until execution actually starts. */
export function pendingToolActivity(phase: AgentPhase, id: string, streaming: boolean, now = Date.now(), text: UiText = defaultText): {
  state: "running" | "waiting"; status: string;
} {
  const active = phase?.kind === "running_tools" ? phase.tools.find(tool => tool.id === id) : undefined;
  return active
    ? { state: "running", status: text(active.status === "cancelling" ? "toolCancelling" : "toolRunning", {
      seconds: Math.max(0, Math.floor((now - active.startedAt) / 1000)),
    }) }
    : { state: "waiting", status: text(streaming ? "toolPending" : "toolNoResult") };
}

/** Project PiAgent lifecycle events into the single status shown by the chat UI. */
export function transitionAgentPhase(current: AgentPhase, event: AgentEvent, now = Date.now(), hiddenToolName?: string): AgentPhase {
  switch (event.type) {
    case "agent_start":
      return { kind: "waiting_model" };
    case "agent_settled":
      return null;
    case "message_start":
      return isRecord(event.message) && event.message.role === "assistant"
        ? { kind: "waiting_model" }
        : current;
    case "message_end":
      return isRecord(event.message) && event.message.role === "assistant"
        ? { kind: "waiting_model" }
        : current;
    case "message_update":
      return current;
    case "tool_execution_start": {
      if (event.toolName === hiddenToolName) return current;
      const id = typeof event.toolCallId === "string" ? event.toolCallId : `tool-${now}`;
      const name = typeof event.toolName === "string" ? event.toolName : "";
      const tools = current?.kind === "running_tools" ? [...current.tools] : [];
      if (!tools.some(tool => tool.id === id)) tools.push({ id, name, startedAt: now, status: "running" });
      return { kind: "running_tools", tools };
    }
    case "tool_execution_update": {
      if (event.toolName === hiddenToolName || current?.kind !== "running_tools") return current;
      const id = typeof event.toolCallId === "string" ? event.toolCallId : "";
      const partial = isRecord(event.partialResult) ? event.partialResult : undefined;
      const details = partial && isRecord(partial.details) && partial.details.mcp === true ? partial.details : undefined;
      if (!id || !details) return current;
      return { kind: "running_tools", tools: current.tools.map(tool => tool.id === id ? {
        ...tool,
        name: typeof details.tool === "string" ? details.tool : tool.name,
        status: details.status === "cancelling" ? "cancelling" : "running",
        message: typeof details.message === "string" ? details.message : tool.message,
        progress: typeof details.progress === "number" ? details.progress : tool.progress,
        total: typeof details.total === "number" ? details.total : tool.total
      } : tool) };
    }
    case "tool_execution_end": {
      if (event.toolName === hiddenToolName || current?.kind !== "running_tools") return current;
      const id = typeof event.toolCallId === "string" ? event.toolCallId : "";
      const tools = current.tools.filter(tool => tool.id !== id);
      return tools.length ? { kind: "running_tools", tools } : { kind: "waiting_model" };
    }
    case "auto_retry_start":
      return { kind: "retrying", attempt: finiteOr(event.attempt, 1), maxAttempts: finiteOr(event.maxAttempts, 1),
        waitUntil: now + Math.max(0, finiteOr(event.delayMs, 0)) };
    case "auto_retry_end":
      return current?.kind === "retrying" ? event.success === true ? { kind: "waiting_model" } : null : current;
    case "model_request_stage":
      return current?.kind === "waiting_model" && typeof event.stage === "string"
        ? { kind: "waiting_model", stage: event.stage }
        : current;
    default:
      return current;
  }
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
