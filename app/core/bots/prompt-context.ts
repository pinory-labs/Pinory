import type { AssistantMessage, Context } from "@earendil-works/pi-ai";
import { estimateMessageTokens, estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai/utils/transcript";
import { getSystemMessageText } from "@earendil-works/pi-ai/utils/text";
import { sessionImageBudget } from "../../shared/media-policy.ts";
import type { ModelLike } from "../pi-types.ts";
import type { BotAttachmentBlock, BotPromptCheckpoint, BotPromptHistory } from "./context-store.ts";

type Message = Context["messages"][number];
type Limits = Pick<ModelLike, "input" | "inputLimits">;
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

export function botUserContent(text: string, blocks: readonly BotAttachmentBlock[]) {
  return {
    text: [text, ...blocks.flatMap(block => block.type === "text" ? [block.text] : [])].join("\n"),
    images: blocks.filter(block => block.type === "image"),
  };
}

/** Bound what Pi sends to the model, leaving native events and tool execution in Pi. */
export class BotPromptContext {
  private through: number;
  private readonly history: { sequence: number; user: Message; assistant: AssistantMessage }[];
  private readonly attachments: readonly BotAttachmentBlock[];
  private readonly model: Limits;
  private readonly budget: number;
  constructor(history: BotPromptHistory | undefined, attachments: readonly BotAttachmentBlock[],
    model: Limits, budget: number,
    assistant: Pick<AssistantMessage, "api" | "provider" | "model">) {
    this.through = history?.through ?? 0;
    this.attachments = attachments;
    this.model = model;
    this.budget = budget;
    this.history = (history?.turns ?? []).map((turn, index) => {
      const base = -(index + 1) * 2;
      const { text, images } = botUserContent(turn.user, turn.attachments);
      return { sequence: turn.sequence, user: { role: "user", timestamp: base,
        content: [{ type: "text", text }, ...(model.input.includes("image") ? images : [])] },
        assistant: { ...assistant, role: "assistant", content: [{ type: "text", text: turn.assistant }],
          timestamp: base - 1, usage, stopReason: "stop" } };
    });
  }

  restore() { return this.history.flatMap(turn => [turn.user, turn.assistant]); }
  checkpoint(): BotPromptCheckpoint { return { through: this.through, attachments: this.attachments }; }

  request(native: readonly Message[]): Context | undefined {
    const system = getCurrentSystemMessage(native);
    const systemPrompt = system && getSystemMessageText(system);
    const tools = system?.toolsAdded;
    const shell = { ...(systemPrompt ? { systemPrompt } : {}), ...(tools?.length ? { tools } : {}) };
    const maxBytes = this.model.inputLimits?.maxRequestBytes ?? Infinity;
    const maxImages = this.model.inputLimits?.images?.maxPerRequest ?? 32;
    const all = native.filter(message => message.role !== "system");
    const retired = new Set<number>();
    const retire = (turn: typeof this.history[number]) => { retired.add(turn.user.timestamp); retired.add(turn.assistant.timestamp); };
    const remaining = this.history.filter(turn => { if (turn.sequence <= this.through) { retire(turn); return false; } return true; });
    // Projections reuse the same messages while searching for a cutoff. Only
    // remeasure a message when deduplication changes which images it contains.
    const measure = (message: Message) => ({
      bytes: Buffer.byteLength(JSON.stringify(message)), tokens: estimateMessageTokens(message) + 8,
    });
    const measurements = new Map<Message, ReturnType<typeof measure>>();
    const headerTokens = estimateTextTokens(systemPrompt ?? "") + (tools?.length ? estimateTextTokens(JSON.stringify(tools)) : 0) + 64;
    const headerBytes = Buffer.byteLength(JSON.stringify(shell)) + 1024;
    const acceptsImages = this.model.input.includes("image");
    const project = (omitted: ReadonlySet<number>) => {
      const seen = new Set<string>();
      const messages: Message[] = [];
      let tokens = headerTokens, bytes = headerBytes, imageBytes = 0;
      for (let message of all) {
        if ((message.role === "user" || message.role === "assistant") && omitted.has(message.timestamp)) continue;
        const original = message;
        if ((message.role === "user" || message.role === "toolResult") && Array.isArray(message.content)) {
          const content = message.content.filter(block => {
            if (block.type !== "image") return true;
            if (!acceptsImages || seen.has(block.data)) return false;
            seen.add(block.data);
            imageBytes += block.data.length;
            return true;
          });
          if (!content.length || content.length !== message.content.length)
            message = { ...message, content: content.length ? content : [{ type: "text", text: "图片已在前文发送。" }] };
        }
        messages.push(message);
        const cached = original === message ? measurements.get(original) : undefined;
        const size = cached ?? measure(message);
        if (!cached && original === message) measurements.set(original, size);
        bytes += size.bytes;
        tokens += size.tokens;
      }
      return { messages, tokens, bytes, imageBytes, images: seen.size };
    };
    const fits = (value: ReturnType<typeof project>, tokens: number, bytes: number) =>
      value.tokens <= tokens && value.bytes <= bytes && value.imageBytes <= sessionImageBudget && value.images <= maxImages;
    let projected = project(retired);
    if (!fits(projected, this.budget, maxBytes)) {
      const current = project(new Set([...retired, ...remaining.flatMap(turn => [turn.user.timestamp, turn.assistant.timestamp])]));
      if (!fits(current, this.budget, maxBytes)) return;
      const targetTokens = Math.max(current.tokens, Math.floor(this.budget * 0.8));
      const targetBytes = Math.max(current.bytes, Math.floor(maxBytes * 0.8));
      let low = 1, high = remaining.length;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        const omitted = new Set([...retired, ...remaining.slice(0, middle).flatMap(turn => [turn.user.timestamp, turn.assistant.timestamp])]);
        if (fits(project(omitted), targetTokens, targetBytes)) high = middle;
        else low = middle + 1;
      }
      for (const turn of remaining.slice(0, low)) { retire(turn); this.through = turn.sequence; }
      projected = project(retired);
    }
    return { ...shell, messages: projected.messages };
  }
}
