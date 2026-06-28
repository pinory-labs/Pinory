import { once } from "node:events";
import { createInterface } from "node:readline";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import { resolveSessionPath } from "../session-reader.ts";
import { startRpcSession } from "../rpc-manager.ts";
import { runWithChannelTurnContext } from "./context.ts";

type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

type ChannelWorkerRequest = {
  id: string;
  command: "prompt" | "compact";
  cwd: string;
  sessionId: string;
  prompt?: string;
  systemPrompt?: string;
  modelPattern?: string;
};

const thinkingLevels = new Set<ThinkingLevel>(["off", "minimal", "low", "medium", "high", "xhigh"]);

async function main(): Promise<void> {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let queue = Promise.resolve();

  input.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    queue = queue.then(() => handleLine(trimmed));
  });

  await once(input, "close");
  await queue;
}

async function handleLine(line: string): Promise<void> {
  let request: ChannelWorkerRequest | undefined;
  try {
    request = parseRequest(line);
    const text = await runRequest(request);
    writeResponse({ id: request.id, ok: true, text });
  } catch (error) {
    writeResponse({
      id: request?.id ?? "",
      ok: false,
      error: error instanceof Error ? error.stack ?? error.message : String(error)
    });
  }
}

async function runRequest(request: ChannelWorkerRequest): Promise<string> {
  const sessionFile = await resolveSessionPath(request.sessionId);
  if (request.command === "compact" && !sessionFile) {
    return "当前没有可总结的会话。";
  }
  const { session } = await startRpcSession(request.sessionId, sessionFile ?? "", request.cwd, undefined, {
    newSessionId: request.sessionId
  });
  const unsubscribe = session.onEvent((event) => {
    writeResponse({ id: request.id, event: { ...event, sessionSource: "channel" } });
  });

  try {
    if (request.modelPattern) {
      await applyModelPattern(session.inner.modelRegistry as ModelRegistry, session.inner, request.modelPattern);
    }
    if (request.command === "compact") {
      const result = await session.send({ type: "compact" });
      return formatCompactResult(result);
    }
    const prompt = request.prompt;
    if (!prompt) throw new Error("Invalid channel worker field: prompt");
    await runWithChannelTurnContext(
      { systemPrompt: request.systemPrompt },
      () => session.inner.prompt(prompt, { source: "extension", expandPromptTemplates: false })
    );
    return (session.inner.getLastAssistantText() ?? "").trim();
  } finally {
    unsubscribe();
    await session.destroy();
  }
}

function formatCompactResult(result: unknown): string {
  if (!isRecord(result)) return "上下文已总结。";
  const compacted = result.compacted === true;
  const reason = typeof result.reason === "string" ? result.reason.trim() : "";
  const nestedResult = isRecord(result.result) ? result.result : result;
  const tokensBefore = typeof nestedResult.tokensBefore === "number" ? nestedResult.tokensBefore : undefined;
  const tokensAfter = typeof nestedResult.tokensAfter === "number" ? nestedResult.tokensAfter : undefined;
  const tokenText = tokensBefore !== undefined && tokensAfter !== undefined
    ? `，${tokensBefore.toLocaleString()} -> ${tokensAfter.toLocaleString()} tokens`
    : "";
  if (compacted) return `上下文已总结${tokenText}。`;
  if (reason) return `暂未总结：${reason}`;
  return "暂未总结：当前会话内容不足。";
}

async function applyModelPattern(
  modelRegistry: ModelRegistry,
  session: { setModel(model: Model<Api>): Promise<void>; setThinkingLevel(level: ThinkingLevel): void },
  pattern: string
): Promise<void> {
  const parsed = splitThinkingLevel(pattern);
  const model = await findModelByPattern(modelRegistry, parsed.modelPattern);
  if (!model) throw new Error(`Model not found: ${pattern}`);
  await session.setModel(model);
  if (parsed.thinkingLevel) session.setThinkingLevel(parsed.thinkingLevel);
}

async function findModelByPattern(modelRegistry: ModelRegistry, pattern: string): Promise<Model<Api> | undefined> {
  const providerModel = splitProviderModel(pattern);
  if (providerModel) {
    const exact = modelRegistry.find(providerModel.provider, providerModel.modelId);
    if (exact) return exact;
  }

  const available = modelRegistry.getAvailable();
  const lowerPattern = pattern.toLowerCase();
  const exactMatches = available.filter((model) =>
    model.id.toLowerCase() === lowerPattern ||
    `${model.provider}/${model.id}`.toLowerCase() === lowerPattern ||
    (model.name?.toLowerCase() === lowerPattern)
  );
  if (exactMatches.length === 1) return exactMatches[0];

  const fuzzyMatches = available.filter((model) =>
    model.id.toLowerCase().includes(lowerPattern) ||
    (model.name?.toLowerCase().includes(lowerPattern) ?? false)
  );
  return fuzzyMatches.length === 1 ? fuzzyMatches[0] : undefined;
}

function splitThinkingLevel(pattern: string): { modelPattern: string; thinkingLevel?: ThinkingLevel } {
  const trimmed = pattern.trim();
  const separatorIndex = trimmed.lastIndexOf(":");
  if (separatorIndex <= 0) return { modelPattern: trimmed };
  const suffix = trimmed.slice(separatorIndex + 1) as ThinkingLevel;
  if (!thinkingLevels.has(suffix)) return { modelPattern: trimmed };
  return {
    modelPattern: trimmed.slice(0, separatorIndex),
    thinkingLevel: suffix
  };
}

function splitProviderModel(pattern: string): { provider: string; modelId: string } | undefined {
  const separatorIndex = pattern.indexOf("/");
  if (separatorIndex <= 0 || separatorIndex >= pattern.length - 1) return undefined;
  return {
    provider: pattern.slice(0, separatorIndex),
    modelId: pattern.slice(separatorIndex + 1)
  };
}

function parseRequest(raw: string): ChannelWorkerRequest {
  const parsed = JSON.parse(raw) as unknown;
  if (!isRecord(parsed)) throw new Error("Invalid channel worker request");
  const id = readRequiredString(parsed, "id");
  const command = parsed.command === "compact" ? "compact" : "prompt";
  const cwd = readRequiredString(parsed, "cwd");
  const sessionId = readRequiredString(parsed, "sessionId");
  const prompt = command === "prompt" ? readRequiredString(parsed, "prompt") : undefined;
  const systemPrompt = command === "prompt" && typeof parsed.systemPrompt === "string" && parsed.systemPrompt.trim()
    ? parsed.systemPrompt.trim()
    : undefined;
  const modelPattern = typeof parsed.modelPattern === "string" && parsed.modelPattern.trim()
    ? parsed.modelPattern.trim()
    : undefined;
  return { id, command, cwd, sessionId, prompt, systemPrompt, modelPattern };
}

function readRequiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`Invalid channel worker field: ${key}`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function writeResponse(
  response:
    | { id: string; ok: true; text: string }
    | { id: string; ok: false; error: string }
    | { id: string; event: Record<string, unknown> }
): void {
  process.stdout.write(`${JSON.stringify(response)}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
