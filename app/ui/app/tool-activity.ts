import type { ChatMessageBlock, ChatThinkingContent, ChatToolCallContent } from "./types";
import type { AssistantTimelineBlock, AssistantTimelineEvent } from "./conversation-turn";
import type { ModelFailureDetail } from "./model-failure";
import { botApiUrl } from "./bot-client.ts";
import { defaultInterfaceLanguage, interfaceText, type InterfaceMessage, type UiText } from "./interface-catalogs.ts";

const defaultText = interfaceText(defaultInterfaceLanguage);
const externalBotStatuses = new Map<string, InterfaceMessage>([
  ["completed", "externalBotReturned"], ["queued", "externalBotQueued"], ["running", "externalBotRunning"],
  ["failed", "activityFailed"], ["cancelled", "cancelled"],
]);

export type AssistantDisplayItem =
  | {
      kind: "block";
      key: string;
      block: Exclude<ChatMessageBlock, ChatToolCallContent | ChatThinkingContent>;
      index: number;
    }
  | {
      kind: "toolGroup";
      key: string;
      blocks: ChatToolCallContent[];
    }
  | {
      kind: "processGroup";
      key: string;
      entries: AssistantProcessEntry[];
    };

export type AssistantProcessEntry =
  | {
      kind: "toolGroup";
      key: string;
      blocks: ChatToolCallContent[];
    }
  | {
      kind: "thinkingGroup";
      key: string;
      blocks: ChatThinkingContent[];
    }
  | {
      kind: AssistantTimelineEvent["type"];
      key: string;
      message: AssistantTimelineEvent["message"];
    };

export type AssistantProcessViewEntry =
  | {
      kind: "toolGroup";
      key: string;
      items: ToolActivityItem[];
    }
  | {
      kind: "thinkingGroup";
      key: string;
      thoughts: string[];
      active: boolean;
    }
  | {
      kind: "compaction";
      key: string;
      detail: string;
      time: string;
    }
  | {
      kind: "modelRecovery";
      key: string;
      failure: ModelFailureDetail;
      time: string;
    };

export type ToolActivityState = "running" | "waiting" | "completed" | "failed" | "cancelled" | "timedOut";

export type ToolActivityItem = {
  id: string;
  title: string;
  preview: string;
  status: string;
  state: ToolActivityState;
  input: string;
  result: string;
  hasResult: boolean;
  resultEmpty: boolean;
  expanded: boolean;
  collaboration?: CollaborationActivity;
  externalBot?: { name: string; kind?: "own" | "external"; statusKey?: InterfaceMessage; projectId?: string;
    outputsExpireAt?: number; downloads?: { name: string; href: string }[] };
};

export function externalBotActivity(block: ChatToolCallContent, resultText = "", projectId = ""): ToolActivityItem["externalBot"] {
  if (block.toolName !== "external_bot" || !["dispatch", "wait", "cancel"].includes(String(block.input.action))) return;
  try {
    const result = JSON.parse(resultText);
    const downloads: { name: string; href: string }[] = [];
    if (projectId && result.status === "completed" && block.input.action === "wait" &&
        typeof result.product === "string" && (result.kind === "own" ?
          /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i : /^[a-z0-9][a-z0-9:._/-]{2,159}$/).test(result.product) &&
        typeof result.runId === "string" && result.runId === block.input.runId &&
        /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(result.runId) && Array.isArray(result.files)) {
      for (const file of result.files.slice(0, 32)) {
        if (typeof file?.name !== "string" || file.name.length > 240 || !Number.isInteger(file.index) || file.index < 0 || file.index > 31) continue;
        const path = result.kind === "own" ? `/${result.product}` : `/external/${encodeURIComponent(result.product)}`;
        downloads.push({ name: file.name, href: botApiUrl(projectId, `${path}/runs/${result.runId}/files/${file.index}`) });
      }
    }
    if (typeof result.bot === "string" && result.bot.length <= 100) return { name: result.bot,
      kind: result.kind === "own" ? "own" : "external",
      statusKey: block.input.action === "dispatch" ? "externalBotDispatched" : externalBotStatuses.get(result.status),
      ...(downloads.length ? { downloads, projectId,
        ...(Number.isSafeInteger(result.outputsExpireAt) && result.outputsExpireAt > 0 && result.outputsExpireAt <= 8.64e15
          ? { outputsExpireAt: result.outputsExpireAt } : {}) } : {}),
    };
  } catch { /* Failed calls display their ordinary tool error. */ }
  return { name: "" };
}

export type CollaborationActivity = { callId: string; taskId?: string; agentIds: string[]; keys: string[]; instruction: string };

/** UI-only reference derived from the existing tool call/result, never added to model history. */
export function collaborationActivity(block: ChatToolCallContent, resultText = ""): CollaborationActivity | undefined {
  if (block.toolName !== "collaborate" || block.input.action !== "dispatch") return;
  const assignments = Array.isArray(block.input.assignments) ? block.input.assignments : [];
  let taskId = typeof block.input.taskId === "string" ? block.input.taskId : undefined;
  if (!taskId && resultText) {
    try { const result = JSON.parse(resultText); if (typeof result?.taskId === "string") taskId = result.taskId; } catch { /* Error text remains visible in the ordinary tool panel. */ }
  }
  return { callId: block.toolCallId, taskId,
    keys: assignments.flatMap(item => item && typeof item.key === "string" ? [item.key] : []),
    agentIds: [...new Set(assignments.flatMap(item => item && typeof item.agentId === "string" ? [item.agentId] : []))],
    instruction: typeof block.input.instruction === "string" ? block.input.instruction : toolActivityPreview(assignments.map(item => item?.instruction), 120) };
}

export function toolActivityPreview(input: unknown, maxLength = 120): string {
  const text = previewValue(input, 0).replace(/\s+/g, " ").trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
}

function previewValue(value: unknown, depth: number): string {
  if (typeof value === "string") return value.trim();
  if (depth > 4 || value === null || typeof value !== "object") return "";
  if (Array.isArray(value)) {
    return value.map((item) => previewValue(item, depth + 1)).filter(Boolean).join("; ");
  }
  const record = value as Record<string, unknown>;
  for (const key of ["command", "path", "file_path", "pattern", "query", "prompt", "text", "code", "url"]) {
    const text = previewValue(record[key], depth + 1);
    if (text) return text;
  }
  for (const item of Object.values(record)) {
    const text = previewValue(item, depth + 1);
    if (text) return text;
  }
  return "";
}

export type AssistantTurnDisplayEntry = {
  messageId: string;
  items: readonly AssistantDisplayItem[];
};

export type AssistantTurnProcessLayout = {
  firstMessageId: string | null;
  finalIndex: number;
  itemIndexesByMessageId: ReadonlyMap<string, readonly number[]>;
  disclosureKeysByMessageId: ReadonlyMap<string, readonly (string | number)[]>;
  latestTool: { messageId: string; itemKey: string; entryKey: string | null } | null;
};

export function isTimelineEventGroup(item: AssistantDisplayItem): boolean {
  return item.kind === "processGroup" && item.entries.every(entry => entry.kind === "compaction" || entry.kind === "modelRecovery");
}

function isProcessItem(item: AssistantDisplayItem): boolean {
  return item.kind === "processGroup" || item.kind === "toolGroup";
}

function replyBoundary(items: readonly AssistantDisplayItem[]): number {
  let leadingEventIndex = -1;
  let lastProcessIndex = -1;
  let sawReply = false;
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!;
    if (isTimelineEventGroup(item)) {
      if (!sawReply) leadingEventIndex = index;
    } else if (isProcessItem(item)) {
      lastProcessIndex = index;
    } else if (item.kind === "block" && (item.block.type !== "text" || item.block.phase !== "commentary")) {
      sawReply = true;
    }
  }
  return Math.max(lastProcessIndex, leadingEventIndex);
}

export function shouldShowAssistantReplyDivider(items: readonly AssistantDisplayItem[], index: number): boolean {
  const finalIndex = assistantFinalReplyIndex(items);
  if (index !== finalIndex) return false;
  const item = items[index];
  return Boolean(item?.kind === "block" && item.block.type === "text");
}

export function assistantFinalReplyIndex(items: readonly AssistantDisplayItem[]): number {
  const lastProcessIndex = replyBoundary(items);

  const explicitFinalIndex = items.findIndex((candidate, candidateIndex) => (
    candidate.kind === "block"
      && candidate.block.type === "text"
      && candidate.block.phase === "final_answer"
      && candidateIndex > lastProcessIndex
  ));
  if (explicitFinalIndex >= 0) {
    return explicitFinalIndex > 0 ? explicitFinalIndex : -1;
  }
  return lastProcessIndex < 0 ? -1
    : items.findIndex((item, index) => index > lastProcessIndex && item.kind === "block");
}

export function buildAssistantTurnProcessLayout(entries: readonly AssistantTurnDisplayEntry[]): AssistantTurnProcessLayout {
  const flattenedItems: AssistantDisplayItem[] = [];
  const itemIndexesByMessageId = new Map<string, readonly number[]>();
  const disclosureKeysByMessageId = new Map<string, readonly (string | number)[]>();
  let latestTool: AssistantTurnProcessLayout["latestTool"] = null;
  let disclosureIndex = 0;

  for (const entry of entries) {
    const disclosureKeys: (string | number)[] = [];
    const indexes = entry.items.map((item) => {
      const index = flattenedItems.length;
      flattenedItems.push(item);
      disclosureKeys.push(isTimelineEventGroup(item) ? item.key : disclosureIndex++);
      if (item.kind === "toolGroup") latestTool = { messageId: entry.messageId, itemKey: item.key, entryKey: null };
      if (item.kind === "processGroup") {
        for (let partIndex = item.entries.length - 1; partIndex >= 0; partIndex--) {
          const part = item.entries[partIndex];
          if (part.kind !== "toolGroup") continue;
          latestTool = { messageId: entry.messageId, itemKey: item.key, entryKey: part.key };
          break;
        }
      }
      return index;
    });
    itemIndexesByMessageId.set(entry.messageId, indexes);
    disclosureKeysByMessageId.set(entry.messageId, disclosureKeys);
  }

  return {
    firstMessageId: entries[0]?.messageId ?? null,
    finalIndex: assistantFinalReplyIndex(flattenedItems),
    itemIndexesByMessageId,
    disclosureKeysByMessageId,
    latestTool
  };
}

/** Keep active calls visible, or the latest row while the model uses its result. */
export function liveToolPreview(items: readonly ToolActivityItem[]): readonly ToolActivityItem[] {
  const running = items.filter(item => item.state === "running");
  return running.length ? running : items.slice(-1);
}

/** Select the whole final answer, rather than the first stored tool iteration. */
export function assistantFinalReplyBlocks(items: readonly AssistantDisplayItem[]): ChatMessageBlock[] {
  const lastProcessIndex = replyBoundary(items);
  const explicitFinalIndex = items.findIndex((item, index) => (
    index > lastProcessIndex
      && item.kind === "block"
      && item.block.type === "text"
      && item.block.phase === "final_answer"
  ));
  const startIndex = explicitFinalIndex >= 0 ? explicitFinalIndex : lastProcessIndex + 1;
  const selected = items.slice(startIndex).flatMap((item) => {
    if (item.kind !== "block") return [];
    if (item.block.type === "text" && item.block.phase === "commentary") return [];
    return [item.block];
  });
  if (selected.length > 0) return selected;
  return items.flatMap((item) => item.kind === "block" ? [item.block] : []);
}

export function assistantConversationPartCount(items: readonly AssistantDisplayItem[]): number {
  return Math.max(items.length, 1);
}

const unboundableToolNames = new Set([
  "ask_user",
  "ask_user_question",
  "clarify",
  "image_generate",
  "video_generate"
]);

function isUnboundableTool(block: ChatToolCallContent): boolean {
  return unboundableToolNames.has(block.toolName.trim().toLowerCase());
}

export function groupAssistantDisplayBlocks(blocks: readonly AssistantTimelineBlock[]): AssistantDisplayItem[] {
  const items: AssistantDisplayItem[] = [];
  let pendingProcess: AssistantProcessEntry[] = [];

  const flushProcess = () => {
    if (pendingProcess.length === 0) return;
    const first = pendingProcess.find(entry => entry.kind === "toolGroup" || entry.kind === "thinkingGroup") ?? pendingProcess[0];
    items.push({
      kind: "processGroup",
      key: `process:${first?.key ?? items.length}`,
      entries: pendingProcess
    });
    pendingProcess = [];
  };

  const appendTool = (block: ChatToolCallContent, index: number) => {
    const last = pendingProcess.at(-1);
    if (last?.kind === "toolGroup") {
      last.blocks.push(block);
      return;
    }
    pendingProcess.push({
      kind: "toolGroup",
      key: `tools:${block.toolCallId || block.toolName || index}`,
      blocks: [block]
    });
  };

  const appendThinking = (block: ChatThinkingContent, index: number) => {
    const last = pendingProcess.at(-1);
    if (last?.kind === "thinkingGroup") {
      last.blocks.push(block);
      return;
    }
    pendingProcess.push({
      kind: "thinkingGroup",
      key: `thinking:${index}`,
      blocks: [block]
    });
  };

  let blockIndex = 0;
  for (const block of blocks) {
    if (block.type === "compaction" || block.type === "modelRecovery") {
      pendingProcess.push({ kind: block.type, key: `${block.type}:${block.message.id}`, message: block.message });
      continue;
    }
    const index = blockIndex++;
    if (block.type === "toolCall") {
      if (isUnboundableTool(block)) {
        flushProcess();
        items.push({
          kind: "toolGroup",
          key: `tools:${block.toolCallId || block.toolName || index}`,
          blocks: [block]
        });
        continue;
      }
      appendTool(block, index);
      continue;
    }

    if (block.type === "thinking") {
      appendThinking(block, index);
      continue;
    }

    flushProcess();
    items.push({ kind: "block", key: `${block.type}:${index}`, block, index });
  }
  flushProcess();

  return items;
}

export function shouldBoundToolActivities(itemCount: number, hasExpandedItem: boolean): boolean {
  return itemCount >= 3 && !hasExpandedItem;
}

export function toolResultState(result: string, isError: boolean) {
  if (!isError) return "completed";
  if (/MCP client timed out/i.test(result)) return "timedOut";
  if (/MCP tool cancelled/i.test(result)) return "cancelled";
  return "failed";
}

const toolResultStatusKeys = { completed: undefined, timedOut: "toolTimedOut", cancelled: "cancelled", failed: "activityFailed" } as const;
export function toolActivityStatus(result: string, isError: boolean, text: UiText = defaultText): string {
  const key = toolResultStatusKeys[toolResultState(result, isError)];
  return key ? text(key) : "";
}

const toolNameKeys = new Map<string, InterfaceMessage>([
  ["apply_patch", "toolEditFiles"], ["edit", "toolEditFiles"], ["bash", "toolRunCommand"], ["shell", "toolRunCommand"],
  ["terminal", "toolRunCommand"], ["execute_code", "toolRunCode"], ["external_bot", "externalBot"],
  ["find", "toolFindFiles"], ["grep", "toolSearchContents"], ["image_generate", "toolGenerateImage"],
  ["list_directory", "toolListDirectory"], ["ls", "toolListDirectory"], ["read", "toolReadFiles"], ["read_file", "toolReadFiles"],
  ["video_generate", "toolGenerateVideo"], ["web_search", "toolSearchWeb"], ["write", "toolWriteFiles"], ["write_file", "toolWriteFiles"],
]);

export function displayToolActivityName(name: string, text: UiText = defaultText): string {
  const key = toolNameKeys.get(name.trim().toLowerCase());
  return key ? text(key) : name.trim() || text("toolCalling");
}
