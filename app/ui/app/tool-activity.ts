import type { ChatMessageBlock, ChatThinkingContent, ChatToolCallContent } from "./types";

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
};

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
};

function isProcessItem(item: AssistantDisplayItem): boolean {
  return item.kind === "processGroup" || item.kind === "toolGroup";
}

export function shouldShowAssistantReplyDivider(items: readonly AssistantDisplayItem[], index: number): boolean {
  const finalIndex = assistantFinalReplyIndex(items);
  if (index !== finalIndex) return false;
  const item = items[index];
  return Boolean(item?.kind === "block" && item.block.type === "text");
}

export function assistantFinalReplyIndex(items: readonly AssistantDisplayItem[]): number {
  let lastProcessIndex = -1;
  items.forEach((candidate, candidateIndex) => {
    if (isProcessItem(candidate)) lastProcessIndex = candidateIndex;
  });

  const explicitFinalIndex = items.findIndex((candidate, candidateIndex) => (
    candidate.kind === "block"
      && candidate.block.type === "text"
      && candidate.block.phase === "final_answer"
      && candidateIndex > lastProcessIndex
  ));
  if (explicitFinalIndex >= 0) {
    return explicitFinalIndex > 0 ? explicitFinalIndex : -1;
  }
  return lastProcessIndex >= 0 && lastProcessIndex + 1 < items.length ? lastProcessIndex + 1 : -1;
}

export function buildAssistantTurnProcessLayout(entries: readonly AssistantTurnDisplayEntry[]): AssistantTurnProcessLayout {
  const flattenedItems: AssistantDisplayItem[] = [];
  const itemIndexesByMessageId = new Map<string, readonly number[]>();

  for (const entry of entries) {
    const indexes = entry.items.map((item) => {
      const index = flattenedItems.length;
      flattenedItems.push(item);
      return index;
    });
    itemIndexesByMessageId.set(entry.messageId, indexes);
  }

  return {
    firstMessageId: entries[0]?.messageId ?? null,
    finalIndex: assistantFinalReplyIndex(flattenedItems),
    itemIndexesByMessageId
  };
}

/** Select the whole final answer, rather than the first stored tool iteration. */
export function assistantFinalReplyBlocks(items: readonly AssistantDisplayItem[]): ChatMessageBlock[] {
  let lastProcessIndex = -1;
  items.forEach((item, index) => {
    if (isProcessItem(item)) lastProcessIndex = index;
  });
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

export function groupAssistantDisplayBlocks(blocks: readonly ChatMessageBlock[]): AssistantDisplayItem[] {
  const items: AssistantDisplayItem[] = [];
  let pendingProcess: AssistantProcessEntry[] = [];

  const flushProcess = () => {
    if (pendingProcess.length === 0) return;
    const first = pendingProcess[0];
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

  blocks.forEach((block, index) => {
    if (block.type === "toolCall") {
      if (isUnboundableTool(block)) {
        flushProcess();
        items.push({
          kind: "toolGroup",
          key: `tools:${block.toolCallId || block.toolName || index}`,
          blocks: [block]
        });
        return;
      }
      appendTool(block, index);
      return;
    }

    if (block.type === "thinking") {
      appendThinking(block, index);
      return;
    }

    flushProcess();
    items.push({ kind: "block", key: `${block.type}:${index}`, block, index });
  });
  flushProcess();

  return items;
}

export function shouldBoundToolActivities(itemCount: number, hasExpandedItem: boolean): boolean {
  return itemCount >= 3 && !hasExpandedItem;
}

export function toolActivityStatus(text: string, isError: boolean): string {
  if (!isError) return "";
  if (/MCP client timed out/i.test(text)) return "超时";
  if (/MCP tool cancelled/i.test(text)) return "已取消";
  return "失败";
}

export function displayToolActivityName(name: string): string {
  const normalized = name.trim().toLowerCase();
  const knownNames: Record<string, string> = {
    apply_patch: "修改文件",
    bash: "执行命令",
    edit: "修改文件",
    execute_code: "执行代码",
    find: "查找文件",
    grep: "搜索内容",
    image_generate: "生成图片",
    list_directory: "列出目录",
    ls: "列出目录",
    read: "读取文件",
    read_file: "读取文件",
    shell: "执行命令",
    terminal: "执行命令",
    video_generate: "生成视频",
    web_search: "搜索网页",
    write: "写入文件",
    write_file: "写入文件"
  };
  return knownNames[normalized] ?? (name.trim() || "工具调用");
}
