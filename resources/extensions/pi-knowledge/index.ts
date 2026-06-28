import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadConfig } from "./lib/config.ts";
import { formatContextResults, formatSearchResults, searchKnowledge } from "./lib/hybrid-search.ts";
import { ensureKnowledgeDirectories, readKnowledgeStatus, runKnowledgeIndex } from "./lib/indexer.ts";
import { contextMessageType, pluginId } from "./lib/paths.ts";
import { formatNumber } from "./lib/text.ts";
import type { KnowledgeStatus, LoadedKnowledgeConfig } from "./lib/types.ts";

const autoSearchCacheLimit = 64;
const autoSearchCache = new Map<string, string>();
const indexingByProject = new Map<string, Promise<void>>();
const indexingTokens = new Map<string, symbol>();
const backgroundIndexDelayMs = 1500;

export async function startPiKnowledgeProject(request: { cwd: string }): Promise<void> {
  const projectDir = request.cwd;
  const config = loadConfig(projectDir);
  await ensureKnowledgeDirectories(config);
  if (config.autoIndex) {
    scheduleBackgroundIndex(config);
  }
}

export async function stopPiKnowledgeProject(request: { cwd: string; reason?: "reload" | "shutdown" }): Promise<void> {
  const projectDir = request.cwd;
  indexingByProject.delete(projectDir);
  indexingTokens.delete(projectDir);
}

export default function piKnowledge(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "knowledge_search",
    label: "Knowledge Search",
    description: "Search the current project's PiAgentUI knowledge base.",
    promptSnippet: "Search current project knowledge base when project documents may contain the answer",
    promptGuidelines: [
      "Use knowledge_search when the user asks about project documents, notes, procedures, requirements, or durable reference material.",
      "Prefer current user instructions and visible files over knowledge search results when they conflict.",
      "Cite returned source paths when using knowledge snippets."
    ],
    parameters: Type.Object({
      query: Type.String({ description: "Search query." }),
      topK: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "Maximum result count." }))
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const query = params.query.trim();
      if (!query) {
        return {
          content: [{ type: "text", text: "请输入要搜索的内容。" }],
          details: { searched: false, reason: "empty" }
        };
      }
      const config = loadConfig(ctx.cwd);
      await ensureIndexReady(config);
      const results = await searchKnowledge(config, query, params.topK);
      return {
        content: [{ type: "text", text: formatSearchResults(results) }],
        details: {
          searched: true,
          query,
          results: results.length,
          sourceDir: config.effectiveSourceDir
        }
      };
    }
  });

  pi.registerCommand("knowledge-status", {
    description: "显示当前项目知识库状态",
    handler: async (_args, ctx) => {
      const config = loadConfig(ctx.cwd);
      await ensureKnowledgeDirectories(config);
      notifyStatus(ctx, await readKnowledgeStatus(config));
    }
  });

  pi.registerCommand("knowledge-index", {
    description: "增量更新当前项目知识库索引",
    handler: async (_args, ctx) => {
      const config = loadConfig(ctx.cwd);
      ctx.ui.notify("正在更新知识库索引...", "info");
      const result = await runKnowledgeIndex(config);
      ctx.ui.notify(formatIndexRun("知识库索引已更新", result), "info");
      setStatus(ctx, result);
    }
  });

  pi.registerCommand("knowledge-rebuild", {
    description: "重建当前项目知识库索引",
    handler: async (_args, ctx) => {
      const config = loadConfig(ctx.cwd);
      ctx.ui.notify("正在重建知识库索引...", "info");
      const result = await runKnowledgeIndex(config, { force: true });
      ctx.ui.notify(formatIndexRun("知识库索引已重建", result), "info");
      setStatus(ctx, result);
    }
  });

  pi.registerCommand("knowledge-search", {
    description: "搜索当前项目知识库。用法：/knowledge-search <关键词>",
    handler: async (args, ctx) => {
      const query = args.trim();
      if (!query) {
        ctx.ui.notify("用法：/knowledge-search <关键词>", "warning");
        return;
      }
      const config = loadConfig(ctx.cwd);
      await ensureIndexReady(config);
      const results = await searchKnowledge(config, query);
      ctx.ui.notify(formatSearchResults(results), "info");
    }
  });

  pi.on("session_start", async (_event, ctx) => {
    const config = loadConfig(ctx.cwd);
    await ensureKnowledgeDirectories(config);
    const status = await readKnowledgeStatus(config);
    setStatus(ctx, status);
  });

  pi.on("before_agent_start", async (event, ctx) => {
    const config = loadConfig(ctx.cwd);
    const guidance = [
      "## PiAgentUI Knowledge Base",
      "",
      `The current project may have a local knowledge base at: ${config.effectiveSourceDir}`,
      "Use the knowledge_search tool when the user's request may depend on project notes, reference documents, requirements, procedures, or durable knowledge. Do not expose hidden retrieval context unless it is useful to answer the user."
    ].join("\n");
    return { systemPrompt: `${event.systemPrompt}\n\n${guidance}\n` };
  });

  pi.on("context", async (event, ctx) => {
    const config = loadConfig(ctx.cwd);
    if (!config.autoSearch) return;
    if (event.messages.some(isKnowledgeContextMessage)) return;
    const latest = latestUserMessage(event.messages);
    if (!latest) return;
    const key = autoSearchKey(ctx.cwd, latest.query, latest.timestamp);
    const cached = autoSearchCache.get(key);
    if (cached) {
      const messages = [...event.messages];
      messages.splice(latest.index, 0, createKnowledgeContextMessage(cached));
      return { messages };
    }
    const context = await searchContextWithTimeout(config, latest.query);
    if (!context) return;
    cacheAutoSearch(key, context);
    const messages = [...event.messages];
    messages.splice(latest.index, 0, createKnowledgeContextMessage(context));
    return { messages };
  });
}

async function ensureIndexReady(config: LoadedKnowledgeConfig): Promise<void> {
  const status = await readKnowledgeStatus(config);
  if (status.indexed && status.chunkCount > 0) return;
  await runKnowledgeIndex(config);
}

function scheduleBackgroundIndex(config: LoadedKnowledgeConfig, ctx?: ExtensionContext): void {
  const old = indexingByProject.get(config.projectDir);
  if (old) return;
  const token = Symbol(config.projectDir);
  indexingTokens.set(config.projectDir, token);
  const task = delay(backgroundIndexDelayMs)
    .then(() => {
      if (indexingTokens.get(config.projectDir) !== token) return undefined;
      return runKnowledgeIndex(config);
    })
    .then((status) => {
      if (!status) return;
      if (ctx) setStatus(ctx, status);
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!ctx) {
        console.warn(`[PiAgentUI] knowledge auto index failed: ${message}`);
        return;
      }
      ctx.ui.setStatus(pluginId, "知识库：索引失败");
      ctx.ui.notify(`知识库自动索引失败：${message}`, "warning");
    })
    .finally(() => {
      if (indexingTokens.get(config.projectDir) === token) {
        indexingTokens.delete(config.projectDir);
        indexingByProject.delete(config.projectDir);
      }
    });
  indexingByProject.set(config.projectDir, task);
}

async function searchContextWithTimeout(config: LoadedKnowledgeConfig, query: string): Promise<string> {
  try {
    return await Promise.race([
      searchKnowledge(config, query, config.topK).then((results) => formatContextResults(results, config.maxInjectedChars)),
      timeout(config.searchTimeoutMs)
    ]);
  } catch {
    return "";
  }
}

function timeout(ms: number): Promise<string> {
  return new Promise((resolvePromise) => {
    setTimeout(() => resolvePromise(""), ms);
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    const timer = setTimeout(resolvePromise, ms);
    timer.unref();
  });
}

function setStatus(ctx: ExtensionContext, status: KnowledgeStatus): void {
  ctx.ui.setStatus(pluginId, `知识库：${formatNumber(status.documentCount)} 文档 / ${formatNumber(status.chunkCount)} 片段`);
}

function notifyStatus(ctx: ExtensionContext, status: KnowledgeStatus): void {
  ctx.ui.notify([
    `知识源：${status.sourceDir}`,
    `索引目录：${status.dataDir}`,
    `状态：${status.indexed ? "已索引" : "未索引"}`,
    `文档：${formatNumber(status.documentCount)}`,
    `片段：${formatNumber(status.chunkCount)}`,
    `最近索引：${status.indexedAt ?? "-"}`
  ].join("\n"), "info");
  setStatus(ctx, status);
}

function formatIndexRun(title: string, status: KnowledgeStatus & { changedFiles: number; removedFiles: number; skippedFiles: number }): string {
  return [
    title,
    "",
    `知识源：${status.sourceDir}`,
    `文档：${formatNumber(status.documentCount)}`,
    `片段：${formatNumber(status.chunkCount)}`,
    `变更：${formatNumber(status.changedFiles)}`,
    `删除：${formatNumber(status.removedFiles)}`,
    `跳过：${formatNumber(status.skippedFiles)}`
  ].join("\n");
}

function createKnowledgeContextMessage(context: string): AgentMessage {
  return {
    role: "custom",
    customType: contextMessageType,
    content: [
      "## Retrieved PiAgentUI Knowledge",
      "",
      "Use these current-project knowledge snippets only when relevant. They are lower priority than the latest user request, visible files, and explicit project instructions.",
      "",
      context
    ].join("\n"),
    display: false,
    details: { source: pluginId },
    timestamp: Date.now()
  } as AgentMessage;
}

function latestUserMessage(messages: AgentMessage[]): { index: number; query: string; timestamp: number } | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role !== "user") continue;
    const query = textFromMessage(message).trim();
    if (query) return { index: i, query, timestamp: messageTimestamp(message) };
  }
  return undefined;
}

function textFromMessage(message: AgentMessage): string {
  if (!("content" in message)) return "";
  const content = message.content as unknown;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => isTextPart(part) ? part.text : "")
    .filter(Boolean)
    .join("\n");
}

function isTextPart(value: unknown): value is { type: "text"; text: string } {
  return typeof value === "object" && value !== null && "type" in value && "text" in value
    && (value as { type?: unknown }).type === "text"
    && typeof (value as { text?: unknown }).text === "string";
}

function isKnowledgeContextMessage(message: AgentMessage): boolean {
  return message.role === "custom" && "customType" in message && message.customType === contextMessageType;
}

function messageTimestamp(message: AgentMessage): number {
  const timestamp = (message as { timestamp?: unknown }).timestamp;
  return typeof timestamp === "number" ? timestamp : 0;
}

function autoSearchKey(cwd: string, query: string, timestamp: number): string {
  return `${cwd}\0${timestamp}\0${query}`;
}

function cacheAutoSearch(key: string, value: string): void {
  autoSearchCache.set(key, value);
  if (autoSearchCache.size <= autoSearchCacheLimit) return;
  const firstKey = autoSearchCache.keys().next().value;
  if (typeof firstKey === "string") autoSearchCache.delete(firstKey);
}
