import type { ChatMessageBlock, ChatThinkingContent, ChatToolCallContent } from "./types";

export type AssistantDisplayItem =
  | {
      kind: "block";
      key: string;
      block: Exclude<ChatMessageBlock, ChatToolCallContent>;
      index: number;
    }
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
  dismissible: boolean;
};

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
  let pendingTools: ChatToolCallContent[] = [];
  let pendingThinking: ChatThinkingContent[] = [];

  const flushTools = () => {
    if (pendingTools.length === 0) return;
    const first = pendingTools[0];
    items.push({
      kind: "toolGroup",
      key: `tools:${first?.toolCallId || first?.toolName || items.length}`,
      blocks: pendingTools
    });
    pendingTools = [];
  };

  const flushThinking = () => {
    if (pendingThinking.length === 0) return;
    items.push({
      kind: "thinkingGroup",
      key: `thinking:${items.length}`,
      blocks: pendingThinking
    });
    pendingThinking = [];
  };

  blocks.forEach((block, index) => {
    if (block.type === "toolCall") {
      flushThinking();
      if (isUnboundableTool(block)) {
        flushTools();
        items.push({
          kind: "toolGroup",
          key: `tools:${block.toolCallId || block.toolName || index}`,
          blocks: [block]
        });
        return;
      }
      pendingTools.push(block);
      return;
    }

    if (block.type === "thinking") {
      flushTools();
      pendingThinking.push(block);
      return;
    }

    flushTools();
    flushThinking();
    items.push({ kind: "block", key: `${block.type}:${index}`, block, index });
  });
  flushTools();
  flushThinking();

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
