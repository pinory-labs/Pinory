import type { ChatMessageBlock } from "./types";
import { currentInterfaceText } from "./interface-messages.ts";

export function assistantSpeechText(blocks: readonly ChatMessageBlock[], fallbackText = ""): string {
  const textBlocks = blocks.filter((block): block is Extract<ChatMessageBlock, { type: "text" }> => block.type === "text");
  const finalBlocks = textBlocks.filter(block => block.phase === "final_answer");
  const selected = finalBlocks.length > 0 ? finalBlocks : textBlocks.filter(block => block.phase !== "commentary");
  const raw = selected.length > 0 ? selected.map(block => block.text).join("\n") : blocks.length === 0 ? fallbackText : "";
  return raw
    .replace(/```[\s\S]*?```/g, () => currentInterfaceText()("speechCodeOmitted"))
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/https?:\/\/\S+/g, () => currentInterfaceText()("speechLink"))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function splitSpeechText(text: string, maximum: number): string[] {
  if (!Number.isSafeInteger(maximum) || maximum < 1) throw new RangeError("maximum must be a positive integer");
  const chunks: string[] = [];
  let pending = "";
  const sentences = text.match(/[^。！？.!?\n]+[。！？.!?\n]*/gu) ?? [text];
  const pushPending = () => {
    const value = pending.trim();
    if (value) chunks.push(value);
    pending = "";
  };
  for (const sentence of sentences) {
    const value = sentence.trim();
    if (!value) continue;
    if (Array.from(value).length > maximum) {
      pushPending();
      const chars = Array.from(value);
      for (let index = 0; index < chars.length; index += maximum) chunks.push(chars.slice(index, index + maximum).join(""));
      continue;
    }
    const previous = Array.from(pending).at(-1) ?? "";
    const first = Array.from(value)[0] ?? "";
    const isCjk = (character: string) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(character);
    const separator = pending && !isCjk(previous) && !isCjk(first) ? " " : "";
    if (Array.from(pending + separator + value).length > maximum) pushPending();
    pending += pending ? `${separator}${value}` : value;
  }
  pushPending();
  return chunks;
}
