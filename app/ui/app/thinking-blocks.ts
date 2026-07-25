import type { ChatMessageBlock } from "./types";

type ThinkingTextPart = {
  kind: "text" | "thinking";
  text: string;
};

const thinkingOpenPattern = /<thinking\b[^>]*>/gi;
const thinkingOpenTestPattern = /<thinking\b[^>]*>/i;
const thinkingClosePattern = /<\/thinking\s*>/i;

export function splitExplicitThinkingText(text: string): ThinkingTextPart[] {
  const parts: ThinkingTextPart[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    thinkingOpenPattern.lastIndex = cursor;
    const openMatch = thinkingOpenPattern.exec(text);
    if (!openMatch) break;

    const openIndex = openMatch.index;
    if (openIndex > cursor) parts.push({ kind: "text", text: text.slice(cursor, openIndex) });

    const contentStart = thinkingOpenPattern.lastIndex;
    const closeMatch = thinkingClosePattern.exec(text.slice(contentStart));
    if (!closeMatch) {
      parts.push({ kind: "thinking", text: text.slice(contentStart) });
      cursor = text.length;
      break;
    }

    const contentEnd = contentStart + closeMatch.index;
    parts.push({ kind: "thinking", text: text.slice(contentStart, contentEnd) });
    cursor = contentStart + closeMatch.index + closeMatch[0].length;
  }

  if (cursor < text.length) parts.push({ kind: "text", text: text.slice(cursor) });
  return parts.length > 0 ? parts : [{ kind: "text", text }];
}

export function splitExplicitThinkingBlocks(blocks: ChatMessageBlock[]): ChatMessageBlock[] {
  return blocks.flatMap((block) => {
    if (block.type !== "text" || !thinkingOpenTestPattern.test(block.text)) return [block];
    thinkingOpenPattern.lastIndex = 0;
    return splitExplicitThinkingText(block.text)
      .filter((part) => part.text.trim())
      .map((part) => part.kind === "thinking"
        ? { type: "thinking" as const, thinking: part.text.trim() }
        : { type: "text" as const, text: part.text });
  });
}
