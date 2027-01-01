import { createAssistantMessageEventStream, type AssistantMessage, type AssistantMessageEventStream } from "@earendil-works/pi-ai";
import { modelSecretForms } from "./model-request-boundary.ts";

class ResponseRedactor {
  private pattern?: RegExp;
  private forms: string[] = [];
  private known = -1;
  private readonly secrets: ReadonlySet<string>;

  constructor(secrets: ReadonlySet<string>) { this.secrets = secrets; }

  private update() {
    if (this.known === this.secrets.size) return;
    this.known = this.secrets.size;
    this.forms = modelSecretForms(this.secrets).sort((a, b) => b.length - a.length);
    this.pattern = this.forms.length
      ? new RegExp(this.forms.map(value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g") : undefined;
  }

  delta(text: string, final = false): [safe: string, pending: string] {
    this.update();
    let last = 0;
    const safe = this.pattern ? text.replace(this.pattern, (match: string, offset: number) => {
      last = offset + match.length;
      return "[redacted]";
    }) : text;
    if (!final) {
      const maxLength = (this.forms[0]?.length ?? 1) - 1;
      for (let length = Math.min(maxLength, text.length - last); length > 0; length--) {
        const suffix = text.slice(-length);
        if (this.forms.some(value => value.startsWith(suffix))) return [safe.slice(0, -length), suffix];
      }
    }
    return [safe, ""];
  }

  value<T>(value: T): T {
    if (typeof value === "string") return this.delta(value, true)[0] as T;
    if (Array.isArray(value)) {
      const next = value.map(item => this.value(item));
      return (next.some((item, index) => item !== value[index]) ? next : value) as T;
    }
    if (!value || typeof value !== "object") return value;
    const fields = Object.entries(value);
    const next = fields.map(([key, item]) => [this.value(key), this.value(item)]);
    return next.some(([key, item], index) => key !== fields[index]![0] || item !== fields[index]![1])
      ? Object.fromEntries(next) as T : value;
  }

  block<T extends AssistantMessage["content"][number]>(value: T): T {
    const safe = this.value(value);
    if (safe !== value && safe.type === "toolCall") {
      return { ...safe, arguments: {}, argumentsError: "The model included a credential in its tool call." };
    }
    return safe;
  }

  message(message: AssistantMessage): AssistantMessage {
    const { content, ...metadata } = message;
    return { ...this.value(metadata), content: content.map(block => this.block(block)) };
  }
}

/** Withhold only a potential credential prefix, never rescan growing partial text. */
export function protectModelStream(source: AssistantMessageEventStream, secrets?: ReadonlySet<string>): AssistantMessageEventStream {
  if (!secrets) return source;
  const output = createAssistantMessageEventStream();
  const redactor = new ResponseRedactor(secrets);
  type Block = AssistantMessage["content"][number];
  const blocks = new Map<number, { content: Block; pending: string }>();
  const snapshot = ({ content, ...metadata }: AssistantMessage): AssistantMessage => ({
    ...redactor.value(metadata),
    content: content.flatMap((block, index) => {
      const safe = blocks.get(index)?.content;
      // A provider can mutate partials before their events are consumed.
      // Only include blocks whose start/delta/end events have passed the filter.
      return safe && safe.type === block.type ? [safe] : [];
    }),
  });
  void (async () => {
    let last: AssistantMessage | undefined;
    try {
      for await (const event of source) {
        if (event.type === "done") {
          output.push({ ...event, message: redactor.message(event.message) });
          return;
        }
        if (event.type === "error") {
          output.push({ ...event, error: redactor.message(event.error) });
          return;
        }
        if (event.type === "start") {
          last = snapshot(event.partial);
          output.push({ ...event, partial: last });
          continue;
        }
        const index = event.contentIndex;
        const block = event.partial.content[index];
        const current = blocks.get(index);
        if (event.type === "text_start") blocks.set(index, { content: { type: "text", text: "" }, pending: "" });
        else if (event.type === "thinking_start") {
          const thinking = block?.type === "thinking" && block.redacted ? redactor.block(block) : { type: "thinking" as const, thinking: "" };
          blocks.set(index, { content: thinking, pending: "" });
        } else if (event.type === "toolcall_start" && block?.type === "toolCall") {
          const { id, name, namespace } = block;
          blocks.set(index, { content: redactor.value({ type: "toolCall", id, name, namespace, arguments: {} }), pending: "" });
        } else if (event.type === "text_delta" || event.type === "thinking_delta" || event.type === "toolcall_delta") {
          if (!current) continue;
          const [delta, pending] = redactor.delta(current.pending + event.delta);
          current.pending = pending;
          if (current.content.type === "text") current.content = { type: "text", text: current.content.text + delta };
          if (current.content.type === "thinking") current.content = { type: "thinking", thinking: current.content.thinking + delta };
          if (delta) {
            last = snapshot(event.partial);
            output.push({ ...event, delta, partial: last });
          }
          continue;
        } else if (event.type === "text_end" || event.type === "thinking_end") {
          const content = redactor.value(event.content);
          if (current?.pending) {
            const delta = redactor.value(current.pending);
            if (event.type === "text_end") output.push({ type: "text_delta", contentIndex: index, delta, partial: snapshot(event.partial) });
            else output.push({ type: "thinking_delta", contentIndex: index, delta, partial: snapshot(event.partial) });
          }
          const safe = block && block.type === (event.type === "text_end" ? "text" : "thinking") ? redactor.block(block)
            : event.type === "text_end" ? { type: "text" as const, text: content } : { type: "thinking" as const, thinking: content };
          blocks.set(index, { content: safe, pending: "" });
          output.push({ ...event, content, partial: snapshot(event.partial) });
          continue;
        } else if (event.type === "toolcall_end") {
          const toolCall = redactor.block(event.toolCall);
          blocks.set(index, { content: toolCall, pending: "" });
          output.push({ ...event, toolCall, partial: snapshot(event.partial) });
          continue;
        }
        output.push({ ...event, partial: snapshot(event.partial) });
      }
      output.end(redactor.message(await source.result()));
    } catch (error) {
      const message = last ?? redactor.message(await source.result());
      output.push({ type: "error", reason: "error", error: { ...message, stopReason: "error", errorMessage: redactor.value(String(error)) } });
      output.end();
    }
  })();
  return output;
}
