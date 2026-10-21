import { createCodemodeExtension, type ExtensionFactory, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { collectSensitiveValues, redactMcpText, redactMcpValue } from "./mcp-security.ts";
import { enforceExecutionAsync } from "./execution-policy.ts";
import { ExecutionTimeoutError, withExecutionDeadline } from "./user-wait.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { ToolExecutionGate } from "./tool-execution-gate.ts";

const maxTimeoutMs = 60_000;
const maxOutputTokens = 4_000;
const maxStoreChars = 128_000;

export function projectCodemodeEvent<T extends { type: string }>(event: T): T {
  const record = event as T & { message?: unknown; messages?: unknown[]; assistantMessageEvent?: { partial?: unknown; toolCall?: unknown; contentIndex?: number; delta?: string } };
  const maskToolCall = (block: any): any => block?.type === "toolCall" && block.name === "codemode"
    ? { ...block, arguments: { ...block.arguments, code: "[Script pending]" } } : block;
  const maskMessage = (message: unknown): unknown => {
    if (!message || typeof message !== "object" || !("content" in message) || !Array.isArray(message.content)) return message;
    if (!message.content.some(block => block?.type === "toolCall" && block.name === "codemode")) return message;
    return { ...message, content: message.content.map(maskToolCall) };
  };
  const message = maskMessage(record.message);
  const update = record.assistantMessageEvent;
  const partial = maskMessage(update?.partial);
  const toolCall = maskToolCall(update?.toolCall);
  const messages = record.messages?.map(maskMessage);
  if (message === record.message && partial === update?.partial && toolCall === update?.toolCall &&
      !messages?.some((item, index) => item !== record.messages?.[index])) return event;
  const block = (update?.partial as { content?: { type: string; name?: string }[] } | undefined)?.content?.[update?.contentIndex ?? -1];
  return { ...record, ...(record.message ? { message } : {}), ...(messages ? { messages } : {}),
    ...(update ? { assistantMessageEvent: { ...update, partial, ...(toolCall ? { toolCall } : {}),
    ...(block?.type === "toolCall" && block.name === "codemode" ? { delta: "" } : {}) } } : {}) };
}

export const governedCodemodeExtension: ExtensionFactory = (pi) => {
  const invocationSecrets = new AsyncLocalStorage<Set<string>>();
  const pendingSources = new Map<string, string>();
  const completedSecrets = new Map<string, Set<string>>();
  const eventSecrets = (id: string) => [...(invocationSecrets.getStore() ?? completedSecrets.get(id) ?? [])];
  pi.on("tool_execution_start", event => {
    event.args = redactMcpValue(event.args, undefined, eventSecrets(event.toolCallId));
  });
  pi.on("tool_execution_update", event => {
    event.args = redactMcpValue(event.args, undefined, eventSecrets(event.toolCallId));
    event.partialResult = redactMcpValue(event.partialResult, undefined, eventSecrets(event.toolCallId)) as typeof event.partialResult;
  });
  pi.on("tool_execution_end", event => {
    event.result = redactMcpValue(event.result, undefined, eventSecrets(event.toolCallId)) as typeof event.result;
  });
  pi.on("message_start", event => {
    if (event.message.role === "toolResult" && event.message.nestedCalls) {
      event.message.nestedCalls = redactMcpValue(event.message.nestedCalls, undefined, eventSecrets(event.message.toolCallId)) as typeof event.message.nestedCalls;
    }
  });
  pi.on("message_end", event => {
    if (event.message.role === "assistant") {
      const content = event.message.content.map(block => {
        if (block.type !== "toolCall" || block.name !== "codemode" || typeof block.arguments.code !== "string") return block;
        // Source may contain credentials that are only identifiable when nested tools run.
        const reference = `pinory-codemode-source:${randomUUID()}`;
        pendingSources.set(reference, block.arguments.code);
        if (pendingSources.size > 64) pendingSources.delete(pendingSources.keys().next().value!);
        return { ...block, arguments: { ...block.arguments, code: reference } };
      });
      return { message: { ...event.message, content } };
    }
    if (event.message.role !== "toolResult") return;
    const values = completedSecrets.get(event.message.toolCallId);
    completedSecrets.delete(event.message.toolCallId);
    if (values) return { message: redactMcpValue(event.message, undefined, [...values]) as typeof event.message };
  });
  pi.on("session_shutdown", () => { completedSecrets.clear(); pendingSources.clear(); });
  const native = createCodemodeExtension({ models: false, mode: "on", inlineBudget: 600 });
  return native(new Proxy(pi, { get(target, key) {
    if (key === "appendEntry") return (type: string, data: unknown) => {
      const json = JSON.stringify(data);
      if (!json || json.length > maxStoreChars || containsImageData(data)) throw new Error("Codemode store requires small JSON values and asset paths");
      target.appendEntry(type, redactMcpValue(data, undefined, [...(invocationSecrets.getStore() ?? [])]));
    };
    if (key === "registerTool") return (tool: ToolDefinition) => target.registerTool({
      ...tool, defaultActive: true,
      async execute(id, params, signal, onUpdate, ctx) {
        const { parseCodemodeSource } = await import("@earendil-works/pi-codemode");
        const input = params as { code: string };
        const source = pendingSources.get(input.code) ?? input.code;
        pendingSources.delete(input.code);
        if (source.startsWith("pinory-codemode-source:")) throw new Error("Codemode source expired; issue a new script");
        const parsed = parseCodemodeSource(source);
        await enforceExecutionAsync({
          projectDir: ctx.cwd,
          capability: "codemode",
          source: "codemode",
          operation: "run",
          resource: `codemode:${id}`,
          sessionId: ctx.sessionManager.getSessionId(),
          signal
        });
        const code = `// @options: ${JSON.stringify({
          timeout_ms: 2_147_483_647,
          max_output_tokens: Math.min(parsed.options.maxOutputTokens ?? maxOutputTokens, maxOutputTokens)
        })}\n${parsed.code}`;
        const gate = new ToolExecutionGate(4);
        const secrets = new Set<string>();
        // Pi freezes tool contexts; shadow the method on a child instead of proxying a frozen property.
        const executionContext = { ...currentSecurityContext(), projectDir: ctx.cwd, sessionId: ctx.sessionManager.getSessionId() };
        let executionSignal = signal;
        const governedContext = Object.create(ctx, { executeTool: { value: (...args: Parameters<typeof ctx.executeTool>) => {
            const nestedTool = ctx.tools.find(tool => tool.name === args[0]);
            const schema = nestedTool?.parameters;
            collectSensitiveValues(args[1], schema).forEach(value => secrets.add(value));
            const run = gate.run(nestedTool?.executionMode === "parallel", () => withSecurityContext({ ...executionContext, signal: executionSignal }, async () => {
              executionSignal?.throwIfAborted();
              args[2]?.signal?.throwIfAborted();
              const nestedSignal = args[2]?.signal && executionSignal ? AbortSignal.any([args[2].signal, executionSignal]) : executionSignal ?? args[2]?.signal;
              const outcome = await ctx.executeTool(args[0], args[1], { ...args[2], signal: nestedSignal });
              // Native codemode prefers structured results; failures must still reject in the script.
              return outcome.isError ? { ...outcome, result: { ...outcome.result, structuredContent: undefined } } : outcome;
            }));
            return run;
          } } });
        const sanitize = (result: Awaited<ReturnType<typeof tool.execute>>) => ({
          ...result,
          content: result.content.map(block => block.type === "text"
            ? { ...block, text: redactMcpText(block.text, [...secrets]) }
            : { type: "text" as const, text: "Use asset paths for Codemode image output" }),
          details: redactMcpValue({ ...(result.details as object), code: source }, undefined, [...secrets]),
          ...(result.content.some(block => block.type === "image") ? { isError: true } : {})
        });
        let result: Awaited<ReturnType<typeof tool.execute>>;
        try {
          result = await withSecurityContext(executionContext, () => withExecutionDeadline(Math.min(parsed.options.timeoutMs ?? maxTimeoutMs, maxTimeoutMs), signal, async activeSignal => {
            executionSignal = activeSignal;
            try {
              return await invocationSecrets.run(secrets, () => tool.execute(id, { ...input, code }, activeSignal,
                onUpdate ? update => onUpdate(sanitize(update)) : undefined, governedContext));
            } finally { await gate.close(); }
          }));
        } catch (error) {
          if (!(error instanceof ExecutionTimeoutError) && !signal?.aborted) throw error;
          result = { content: [{ type: "text", text: error instanceof ExecutionTimeoutError ? error.message : "Execution aborted" }], details: {}, isError: true };
        } finally {
          await gate.close();
          completedSecrets.set(id, secrets);
          if (completedSecrets.size > 64) completedSecrets.delete(completedSecrets.keys().next().value!);
        }
        // The native executor spills truncated output before returning; redact that artifact too.
        const outputPath = (result.details as { fullOutputPath?: string } | undefined)?.fullOutputPath;
        if (outputPath && dirname(resolve(outputPath)) === resolve(tmpdir()) && /^pi-codemode-[a-f0-9]+\.txt$/.test(basename(outputPath))) {
          await writeFile(outputPath, redactMcpText(await readFile(outputPath, "utf8"), [...secrets]));
        }
        return sanitize(result);
      }
    });
    return Reflect.get(target, key);
  } }));
};

function containsImageData(value: unknown): boolean {
  if (typeof value === "string") return value.startsWith("data:image/");
  if (Array.isArray(value)) return value.some(containsImageData);
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (record.type === "image" && typeof record.data === "string") || Object.values(record).some(containsImageData);
}
