import type {
  Attachment,
  ChatMessage,
  ChatMessageBlock,
  ToolEntry
} from "./types.ts";

export type TokenBreakdown = {
  systemPrompt: number;
  skills: number;
  toolSchemas: number;
  recentHistory: number;
  toolResults: number;
  thinking: number;
  attachments: number;
  total: number;
};

export type TokenBreakdownInput = {
  systemPrompt?: string | null;
  messages: ChatMessage[];
  tools: ToolEntry[];
  attachments?: Attachment[];
};

const skillBlockPattern = /<skill\b[^>]*>[\s\S]*?<\/skill>/gi;

export function estimateTokenBreakdown(input: TokenBreakdownInput): TokenBreakdown {
  const breakdown: TokenBreakdown = {
    systemPrompt: estimateTextTokens(input.systemPrompt ?? ""),
    skills: 0,
    toolSchemas: input.tools
      .filter((tool) => tool.active)
      .reduce((total, tool) => total + Math.max(0, tool.schemaTokens ?? 0), 0),
    recentHistory: 0,
    toolResults: 0,
    thinking: 0,
    attachments: (input.attachments ?? []).reduce((total, attachment) => total + estimateAttachmentTokens(attachment), 0),
    total: 0
  };

  for (const message of input.messages) {
    const blocks = message.blocks ?? (Array.isArray(message.content) ? message.content : null);
    if (blocks && blocks.length > 0) {
      for (const block of blocks) classifyBlock(block, message.role, breakdown);
      continue;
    }

    const text = typeof message.content === "string" ? message.content : message.text;
    classifyText(text, message.role, breakdown);
  }

  breakdown.total = Object.entries(breakdown)
    .filter(([key]) => key !== "total")
    .reduce((total, [, value]) => total + value, 0);
  return breakdown;
}

export function estimateTextTokens(value: string): number {
  return value.length > 0 ? Math.max(1, Math.ceil(value.length / 4)) : 0;
}

function classifyBlock(block: ChatMessageBlock, role: ChatMessage["role"], breakdown: TokenBreakdown): void {
  switch (block.type) {
    case "thinking":
      breakdown.thinking += estimateTextTokens(block.thinking);
      return;
    case "image":
    case "video":
      breakdown.attachments += estimateMediaBlockTokens(block);
      return;
    case "attachment":
      breakdown.attachments += estimateTextTokens(`${block.name}${block.path ?? ""}`);
      return;
    case "toolCall":
      breakdown.recentHistory += estimateTextTokens(JSON.stringify({ tool: block.toolName, input: block.input ?? {} }));
      return;
    case "code":
      breakdown.recentHistory += estimateTextTokens(block.code);
      return;
    case "text":
      classifyText(block.text, role, breakdown);
      return;
  }
}

function classifyText(text: string, role: ChatMessage["role"], breakdown: TokenBreakdown): void {
  if (!text) return;
  if (role === "tool") {
    breakdown.toolResults += estimateTextTokens(text);
    return;
  }

  let skillTokens = 0;
  for (const match of text.matchAll(skillBlockPattern)) {
    skillTokens += estimateTextTokens(match[0]);
  }
  breakdown.skills += skillTokens;
  breakdown.recentHistory += estimateTextTokens(text.replace(skillBlockPattern, ""));
}

function estimateMediaBlockTokens(block: Extract<ChatMessageBlock, { type: "image" | "video" }>): number {
  const source = block.source;
  const data = source?.data ?? block.data ?? "";
  const url = source?.url ?? "";
  return estimateTextTokens(`${source?.media_type ?? block.mimeType ?? ""}${url}${data}`);
}

function estimateAttachmentTokens(attachment: Attachment): number {
  return estimateTextTokens(`${attachment.name}${attachment.path}${attachment.mimeType}${attachment.textContent ?? ""}${attachment.contentBase64 ?? ""}`);
}
