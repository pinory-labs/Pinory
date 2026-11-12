import { once } from "node:events";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import { resolveSessionPath } from "../session-reader.ts";
import { startRpcSession } from "../rpc-manager.ts";
import { assertPathAllowedByDirectoryRestriction } from "../directory-guard.ts";
import { runWithChannelTurnContext } from "./context.ts";
import type { ChannelAttachment, ChannelReply } from "./index.ts";
import { inProjectAgent } from "../project-agents.ts";
import { installBuiltinBrowserService } from "../../builtin-apps/browser/host-port.ts";

type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

type ChannelWorkerRequest = {
  id: string;
  command: "prompt" | "compact";
  cwd: string;
  sessionId: string;
  agentId: string;
  prompt?: string;
  systemPrompt?: string;
  modelPattern?: string;
};

const thinkingLevels = new Set<ThinkingLevel>(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

async function main(): Promise<void> {
  installBuiltinBrowserService();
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
    const reply = await runRequest(request);
    writeResponse({ id: request.id, ok: true, text: reply.text, attachments: reply.attachments });
  } catch (error) {
    writeResponse({
      id: request?.id ?? "",
      ok: false,
      error: error instanceof Error ? error.stack ?? error.message : String(error)
    });
  }
}

async function runRequest(request: ChannelWorkerRequest): Promise<ChannelReply> {
  return inProjectAgent(request.cwd, request.agentId, () => runScopedRequest(request));
}
async function runScopedRequest(request: ChannelWorkerRequest): Promise<ChannelReply> {
  const sessionFile = await resolveSessionPath(request.sessionId, request.cwd);
  if (request.command === "compact" && !sessionFile) {
    return { text: "当前没有可总结的会话。", attachments: [] };
  }
  const { session } = await startRpcSession(request.sessionId, sessionFile ?? "", request.cwd, undefined, {
    newSessionId: request.sessionId, agentId: request.agentId
  });
  const attachments = new ChannelAttachmentCollector(request.cwd);
  const unsubscribe = session.onEvent((event) => {
    attachments.addFromEvent(event as Record<string, unknown>);
    writeResponse({ id: request.id, event: { ...event, sessionSource: "channel" } });
  });

  try {
    if (request.modelPattern) {
      await applyModelPattern(session.inner.modelRuntime as ModelRuntime, session.inner, request.modelPattern);
    }
    if (request.command === "compact") {
      const result = await session.send({ type: "compact" });
      return { text: formatCompactResult(result), attachments: [] };
    }
    const prompt = request.prompt;
    if (!prompt) throw new Error("Invalid channel worker field: prompt");
    await runWithChannelTurnContext(
      { systemPrompt: request.systemPrompt },
      () => session.inner.prompt(prompt, { source: "extension", expandPromptTemplates: false })
    );
    const text = (session.inner.getLastAssistantText() ?? "").trim();
    attachments.addFromText(text, {
      includeRelativePaths: shouldAttachFilesFromText(request.prompt, text)
    });
    return { text, attachments: attachments.list() };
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
  modelRuntime: ModelRuntime,
  session: { setModel(model: Model<Api>): Promise<void>; setThinkingLevel(level: ThinkingLevel): void },
  pattern: string
): Promise<void> {
  const parsed = splitThinkingLevel(pattern);
  const model = await findModelByPattern(modelRuntime, parsed.modelPattern);
  if (!model) throw new Error(`Model not found: ${pattern}`);
  await session.setModel(model);
  if (parsed.thinkingLevel) session.setThinkingLevel(parsed.thinkingLevel);
}

async function findModelByPattern(modelRuntime: ModelRuntime, pattern: string): Promise<Model<Api> | undefined> {
  const providerModel = splitProviderModel(pattern);
  if (providerModel) {
    const exact = modelRuntime.getModel(providerModel.provider, providerModel.modelId);
    if (exact) return exact;
  }

  const available = await modelRuntime.getAvailable();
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
  const agentId = readRequiredString(parsed, "agentId");
  const prompt = command === "prompt" ? readRequiredString(parsed, "prompt") : undefined;
  const systemPrompt = command === "prompt" && typeof parsed.systemPrompt === "string" && parsed.systemPrompt.trim()
    ? parsed.systemPrompt.trim()
    : undefined;
  const modelPattern = typeof parsed.modelPattern === "string" && parsed.modelPattern.trim()
    ? parsed.modelPattern.trim()
    : undefined;
  return { id, command, cwd, agentId, sessionId, prompt, systemPrompt, modelPattern };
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
    | { id: string; ok: true; text: string; attachments?: ChannelAttachment[] }
    | { id: string; ok: false; error: string }
    | { id: string; event: Record<string, unknown> }
): void {
  process.stdout.write(`${JSON.stringify(response)}\n`);
}

class ChannelAttachmentCollector {
  private readonly cwd: string;
  private readonly attachments: ChannelAttachment[] = [];
  private readonly seen = new Set<string>();

  constructor(cwd: string) {
    this.cwd = path.resolve(cwd);
  }

  addFromEvent(event: Record<string, unknown>): void {
    if (event.type === "tool_execution_end") {
      this.addFromUnknown(event.result);
    }
    if (event.type === "tool_result") {
      this.addFromUnknown(event.details);
    }
    if (event.type === "message_end") {
      this.addFromUnknown(event.message);
    }
  }

  addFromText(text: string, options: { includeRelativePaths?: boolean } = {}): void {
    for (const rawPath of extractFilePathCandidates(text, options)) {
      this.add(rawPath);
    }
  }

  addFromUnknown(value: unknown, depth = 0): void {
    if (depth > 5 || value === null || value === undefined) return;
    if (typeof value === "string") {
      this.addFromText(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) this.addFromUnknown(item, depth + 1);
      return;
    }
    if (!isRecord(value)) return;

    for (const key of ["filePath", "outputPath", "localPath", "mediaPath", "path"]) {
      const candidate = value[key];
      if (typeof candidate === "string") {
        this.add(candidate, {
          name: readOptionalString(value, "fileName") || readOptionalString(value, "name"),
          mimeType: readOptionalString(value, "mimeType") || readOptionalString(value, "contentType")
        });
      }
    }
    for (const key of ["filePaths", "outputPaths", "localPaths", "mediaPaths", "paths", "attachments", "files", "artifacts"]) {
      this.addFromUnknown(value[key], depth + 1);
    }
    for (const key of ["details", "result", "metadata"]) {
      this.addFromUnknown(value[key], depth + 1);
    }
  }

  list(): ChannelAttachment[] {
    return this.attachments.slice(0, 8);
  }

  private add(rawPath: string, metadata: { name?: string; mimeType?: string } = {}): void {
    const filePath = resolveAllowedFilePath(this.cwd, rawPath);
    if (!filePath) return;
    let stat;
    try {
      stat = statSync(filePath);
    } catch {
      return;
    }
    if (!stat.isFile()) return;
    const key = path.normalize(filePath).toLowerCase();
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.attachments.push({
      path: filePath,
      name: metadata.name || path.basename(filePath),
      mimeType: metadata.mimeType || mimeTypeFromFileName(filePath)
    });
  }
}

function resolveAllowedFilePath(cwd: string, rawPath: string): string | null {
  const cleaned = cleanPathCandidate(rawPath);
  if (!cleaned) return null;
  let candidate = cleaned;
  if (candidate.startsWith("file://")) {
    try {
      candidate = decodeURIComponent(new URL(candidate).pathname);
      if (/^\/[A-Za-z]:\//.test(candidate)) candidate = candidate.slice(1);
    } catch {
      return null;
    }
  }
  try {
    const absolute = assertPathAllowedByDirectoryRestriction(cwd, candidate, "channel 附件");
    return existsSync(absolute) ? absolute : null;
  } catch {
    return null;
  }
}

function cleanPathCandidate(value: string): string {
  return value
    .trim()
    .replace(/^["'`<([]+/, "")
    .replace(/[>"'`)\],，。；;:]+$/u, "");
}

function extractFilePathCandidates(text: string, options: { includeRelativePaths?: boolean } = {}): string[] {
  const candidates: string[] = [];
  const pattern = /(?:file:\/\/\/?[^\s"'<>`]+|[A-Za-z]:[\\/][^\s"'<>`]+|(?:Attachments|\.pi[\\/]tmp)[\\/][^\s"'<>`]+)\.[A-Za-z0-9]{1,12}/giu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    candidates.push(match[0]);
  }
  if (options.includeRelativePaths) {
    candidates.push(...extractRelativeFilePathCandidates(text));
  }
  return candidates;
}

function extractRelativeFilePathCandidates(text: string): string[] {
  const candidates: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    candidates.push(...extractDelimitedPathCandidates(trimmed));
    candidates.push(...extractPlainRelativePathCandidates(trimmed));
  }
  return candidates;
}

function extractDelimitedPathCandidates(text: string): string[] {
  const candidates: string[] = [];
  const pattern = /[`"']([^`"'\r\n]+\.[A-Za-z0-9]{1,12})[`"']/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const value = match[1]?.trim();
    if (value) candidates.push(value);
  }
  const linkPattern = /\[[^\]\r\n]*\]\(([^)\r\n]+\.[A-Za-z0-9]{1,12})\)/gu;
  while ((match = linkPattern.exec(text)) !== null) {
    const value = match[1]?.trim();
    if (value) candidates.push(value);
  }
  return candidates;
}

function extractPlainRelativePathCandidates(text: string): string[] {
  const candidates: string[] = [];
  const pattern = /(?:^|[\s:：、，,，。；;])((?!https?:\/\/|file:\/\/)(?![A-Za-z]:[\\/])[\p{L}\p{N}_. -]+[\\/][^\r\n`"'<>|*?]+\.[A-Za-z0-9]{1,12})(?=$|[\s,，。；;])/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const value = match[1]?.trim();
    if (value) candidates.push(value);
  }
  return candidates;
}

function shouldAttachFilesFromText(prompt: string | undefined, replyText: string): boolean {
  const text = `${prompt ?? ""}\n${replyText}`;
  return /附件|发给我|发送给我|传给我|文件发|发文件|作为文件|作为附件|send (?:it|the file|files|as attachment)|attach(?:ment)?/iu.test(text);
}

function readOptionalString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function mimeTypeFromFileName(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".png") return "image/png";
  if (extension === ".jpg" || extension === ".jpeg") return "image/jpeg";
  if (extension === ".gif") return "image/gif";
  if (extension === ".webp") return "image/webp";
  if (extension === ".bmp") return "image/bmp";
  if (extension === ".mp4") return "video/mp4";
  if (extension === ".webm") return "video/webm";
  if (extension === ".mov") return "video/quicktime";
  if (extension === ".mp3") return "audio/mpeg";
  if (extension === ".wav") return "audio/wav";
  if (extension === ".ogg") return "audio/ogg";
  if (extension === ".pdf") return "application/pdf";
  if (extension === ".txt" || extension === ".md") return "text/plain";
  if (extension === ".csv") return "text/csv";
  if (extension === ".json") return "application/json";
  if (extension === ".doc") return "application/msword";
  if (extension === ".docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (extension === ".xls") return "application/vnd.ms-excel";
  if (extension === ".xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return "application/octet-stream";
}

main().catch((error: unknown) => {
  process.stderr.write(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
