import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { ContextPruningStats } from "../shared/context-pruning.ts";

/** Large historical tool output can be shortened only when the full result is reloadable. */
export const DEFAULT_MIN_TOOL_RESULT_CHARS = 12_000;
export const DEFAULT_RECENT_TOOL_RESULTS_TO_KEEP = 2;
export const DEFAULT_TOOL_RESULT_EXCERPT_CHARS = 1_600;

export type HistoricalToolResultPruneOptions = {
  minChars?: number;
  recentToolResultsToKeep?: number;
  excerptChars?: number;
  artifactIsAvailable?: (path: string) => boolean | Promise<boolean>;
  archiveResult?: (text: string) => string | undefined | Promise<string | undefined>;
  onPruned?: (stats: HistoricalToolResultPruneStats | null) => void;
};

export type HistoricalToolResultPruneStats = ContextPruningStats;

type ContextTransformAgent = {
  transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>;
};

/** Install the policy at Pi's model-request boundary without changing stored history. */
export function installLargeToolResultPruning(
  agent: ContextTransformAgent,
  enabled: () => boolean,
  options: HistoricalToolResultPruneOptions = {}
): void {
  const previous = agent.transformContext;
  agent.transformContext = async (messages, signal) => {
    let transformed = messages;
    let stats: HistoricalToolResultPruneStats | null = null;
    try {
      transformed = await previous?.(messages, signal) ?? messages;
      if (!enabled()) return transformed;
      const result = await pruneLargeHistoricalToolResults(transformed, options);
      stats = result.stats;
      return result.messages;
    } catch {
      // Pi's transform contract requires a safe fallback rather than a failed request.
      return transformed;
    } finally {
      // Reporting must not alter the model request if a subscriber fails.
      try { options.onPruned?.(stats); } catch { /* best effort */ }
    }
  };
}

/**
 * Create a request-only projection. Session history is never mutated. Recent outputs,
 * failed outputs, and outputs without a reloadable artifact reference are left intact.
 */
export async function pruneLargeHistoricalToolResults(
  messages: AgentMessage[],
  options: HistoricalToolResultPruneOptions = {}
): Promise<{ messages: AgentMessage[]; stats: HistoricalToolResultPruneStats }> {
  const minChars = positiveInteger(options.minChars, DEFAULT_MIN_TOOL_RESULT_CHARS);
  const recentToKeep = nonNegativeInteger(options.recentToolResultsToKeep, DEFAULT_RECENT_TOOL_RESULTS_TO_KEEP);
  const excerptChars = Math.max(2, positiveInteger(options.excerptChars, DEFAULT_TOOL_RESULT_EXCERPT_CHARS));
  const lastUserIndex = findLastUserIndex(messages);
  const historicalToolResultIndices: number[] = [];
  for (let index = 0; index < lastUserIndex; index += 1) {
    if (messages[index]?.role === "toolResult") historicalToolResultIndices.push(index);
  }
  const protectedRecent = new Set(historicalToolResultIndices.slice(Math.max(0, historicalToolResultIndices.length - recentToKeep)));
  let changedResults = 0;
  let originalTextChars = 0;
  let projectedTextChars = 0;
  let projected: AgentMessage[] | undefined;

  for (const index of historicalToolResultIndices) {
    if (protectedRecent.has(index)) continue;
    const message = messages[index];
    if (!message || message.role !== "toolResult" || message.isError) continue;
    const text = message.content.filter(block => block.type === "text").map(block => block.text).join("\n");
    if (text.length < minChars) continue;
    let artifactPath: string | undefined;
    try {
      artifactPath = reloadableArtifactPath(message.details);
      if (artifactPath && options.artifactIsAvailable && !await options.artifactIsAvailable(artifactPath)) artifactPath = undefined;
      // Ordinary reads, commands, and scripts have no MCP artifact. Save the exact
      // historical text rather than rereading a source file that may have changed.
      artifactPath ??= await options.archiveResult?.(text);
    } catch {
      // An unavailable archive must not discard this result or prevent other pruning.
      continue;
    }
    if (!artifactPath) continue;

    const excerpt = headTailExcerpt(text, excerptChars);
    const replacement = [
      `[较早的工具结果已压缩；省略的原文可从 ${artifactPath} 分段读取。原文约 ${text.length} 字符。]`,
      excerpt
    ].filter(Boolean).join("\n\n");
    if (replacement.length >= text.length) continue;
    const content: ToolResultMessage["content"] = message.content.filter(block => block.type !== "text");
    content.unshift({ type: "text", text: replacement });
    if (!projected) projected = [...messages];
    projected[index] = { ...message, content };
    changedResults += 1;
    originalTextChars += text.length;
    projectedTextChars += replacement.length;
  }

  return {
    messages: projected ?? messages,
    stats: { changedResults, originalTextChars, projectedTextChars }
  };
}

function findLastUserIndex(messages: AgentMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return index;
  }
  return messages.length;
}

function reloadableArtifactPath(details: unknown): string | undefined {
  if (!isRecord(details)) return undefined;
  const value = details.mcpResultArtifactPath;
  if (typeof value !== "string") return undefined;
  const path = value.trim();
  return /^\.pi\/tmp\/mcp-results\/mcp-result-[0-9a-f-]{36}\.json$/i.test(path) ? path : undefined;
}

function headTailExcerpt(value: string, maxChars: number): string {
  const points = Array.from(value);
  if (points.length <= maxChars) return value;
  const headCount = Math.floor(maxChars / 2);
  const tailCount = maxChars - headCount;
  const removed = points.length - maxChars;
  return `${points.slice(0, headCount).join("")}\n…中间 ${removed} 个字符已省略…\n${points.slice(-tailCount).join("")}`;
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function nonNegativeInteger(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
