import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type MessageRecord = {
  role?: unknown;
  content?: unknown;
  errorMessage?: unknown;
  stopReason?: unknown;
  provider?: unknown;
  model?: unknown;
  api?: unknown;
  [key: string]: unknown;
};

export default function piAgentUiContextErrors(pi: ExtensionAPI): void {
  pi.on("context", (event) => {
    const messages = event.messages.map((message) => projectAssistantErrorMessage(message) as typeof message);
    return messages.some((message, index) => message !== event.messages[index]) ? { messages } : undefined;
  });
}

export function projectAssistantErrorMessage(message: unknown): unknown {
  if (!isRecord(message) || message.role !== "assistant") return message;

  const errorText = formatAssistantError(message);
  if (!errorText) return message;

  const content = message.content;
  if (Array.isArray(content)) {
    if (content.some((block) => isRecord(block) && block.type === "text" && block.text === errorText)) return message;
    return { ...message, content: [...content, { type: "text", text: errorText }] };
  }
  if (typeof content === "string") {
    if (content.includes(errorText)) return message;
    return { ...message, content: `${content}\n\n${errorText}` };
  }
  return { ...message, content: [{ type: "text", text: errorText }] };
}

export function formatAssistantError(message: unknown): string {
  if (!isRecord(message) || message.role !== "assistant") return "";
  const errorMessage = typeof message.errorMessage === "string" ? message.errorMessage.trim() : "";
  const stopReason = typeof message.stopReason === "string" ? message.stopReason.trim() : "";
  if (!errorMessage && stopReason !== "error") return "";

  const details = [
    readDetail(message.provider, "Provider"),
    readDetail(message.model, "Model"),
    readDetail(message.api, "API"),
    readDetail(stopReason, "Stop reason"),
    errorMessage ? `Error: ${errorMessage}` : "Error: no error details were returned"
  ].filter(Boolean);
  return `[Previous assistant request failed]\n${details.join("\n")}`;
}

function readDetail(value: unknown, label: string): string {
  return typeof value === "string" && value.trim() ? `${label}: ${value.trim()}` : "";
}

function isRecord(value: unknown): value is MessageRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
