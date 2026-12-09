import { closeSync, openSync, readSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { isSameOrInsideDirectory } from "./path-utils.ts";
import { reviewUndo, type ReviewWrite } from "./review-undo.ts";

export type TurnReviewOperation = "edited" | "written" | "mixed";

export type TurnReviewFile = {
  undoToken?:string;
  undone?:boolean;
  path: string;
  operation: TurnReviewOperation;
  additions: number;
  deletions: number;
  truncated: boolean;
};

export type TurnReviewSummary = {
  sessionId: string;
  files: TurnReviewFile[];
  additions: number;
  deletions: number;
  truncated: boolean;
  error?: string;
};

export type TurnReviewDiff = {
  path: string;
  content: string;
  truncated: boolean;
};

type ToolCall = {
  id: string;
  name: string;
  input: Record<string, unknown>;
  order: number;
};

type ToolResult = {
  isError: boolean;
  details?: Record<string, unknown>;
};

type MutableTurnFile = TurnReviewFile & {
  writes:ReviewWrite[];
  edited: boolean;
  written: boolean;
  sections: string[];
};

type TurnReviewSnapshot = {
  writes: Map<string,ReviewWrite[]>;
  summary: TurnReviewSummary;
  diffs: Map<string, TurnReviewDiff>;
};

type CachedTurnReview = {
  mtimeMs: number;
  size: number;
  snapshot: TurnReviewSnapshot;
};

const sessionTailMaxBytes = 16 * 1024 * 1024;
const reviewDiffMaxBytes = 1024 * 1024;
const reviewDiffMaxLines = 6_000;
const reviewCacheMaxEntries = 32;
const reviewCache = new Map<string, CachedTurnReview>();

export class TurnReviewError extends Error {}

export function readLatestTurnReview(projectDir: string, sessionId: string, sessionFile: string): TurnReviewSummary {
  const snap=readSnapshot(projectDir,sessionId,sessionFile);
  return {...snap.summary,files:snap.summary.files.map(file=>{
    let chain;
    // Review is still available when the optional restore store cannot be read.
    try { chain=reviewUndo.chain(projectDir,sessionId,file.path,snap.writes.get(file.path)??[]); }
    catch { return file; }
    return chain?{...file,...(chain.done?{undone:true}:{undoToken:chain.last})}:file;
  })};
}

export async function undoLatestTurnFile(projectDir:string,sessionId:string,sessionFile:string,path:string,token:string){
  const currentChain=()=>{
    const snapshot=readSnapshot(projectDir,sessionId,sessionFile);
    const chain=reviewUndo.chain(projectDir,sessionId,path,snapshot.writes.get(path)??[]);
    if(!chain||chain.done||chain.last!==token)throw new TurnReviewError("Undo unavailable");
    return chain;
  };
  currentChain();
  const {undoProjectFile}=await import("./security/project-files.ts");
  await undoProjectFile(projectDir,sessionId,path,()=>{
    // Approval and container startup can take time: check the turn again before touching the file.
    const chain=currentChain();
    return {before:reviewUndo.original(chain.first),expected:chain.expected};
  });
  reviewUndo.finish(token);
}

export function readLatestTurnReviewDiff(
  projectDir: string,
  sessionId: string,
  sessionFile: string,
  requestedPath: string
): TurnReviewDiff {
  const path = normalizeReviewPath(projectDir, requestedPath);
  const diff = readSnapshot(projectDir, sessionId, sessionFile).diffs.get(path);
  if (!diff) throw new TurnReviewError("该文件不在最近一轮的结构化修改记录中。");
  return diff;
}

export function emptyTurnReview(sessionId = ""): TurnReviewSummary {
  return { sessionId, files: [], additions: 0, deletions: 0, truncated: false };
}

function readSnapshot(projectDir: string, sessionId: string, sessionFile: string): TurnReviewSnapshot {
  const stats = statSync(sessionFile);
  const cacheKey = `${resolve(projectDir)}\0${sessionId}\0${resolve(sessionFile)}`;
  const cached = reviewCache.get(cacheKey);
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) return cached.snapshot;

  const snapshot = buildSnapshot(projectDir, sessionId, sessionFile, stats.size);
  reviewCache.delete(cacheKey);
  reviewCache.set(cacheKey, { mtimeMs: stats.mtimeMs, size: stats.size, snapshot });
  while (reviewCache.size > reviewCacheMaxEntries) {
    const oldest = reviewCache.keys().next().value;
    if (typeof oldest !== "string") break;
    reviewCache.delete(oldest);
  }
  return snapshot;
}

function buildSnapshot(projectDir: string, sessionId: string, sessionFile: string, fileSize: number): TurnReviewSnapshot {
  const { messages, truncated } = readLatestTurnMessages(sessionFile, fileSize);
  const calls: ToolCall[] = [];
  const results = new Map<string, ToolResult>();

  for (const message of messages) {
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (!isRecord(block) || block.type !== "toolCall") continue;
        const id = readString(block.id) || readString(block.toolCallId);
        const name = readString(block.name) || readString(block.toolName);
        const input = readRecord(block.arguments) ?? readRecord(block.input) ?? {};
        if (id && name) calls.push({ id, name, input, order: calls.length });
      }
      continue;
    }
    if (message.role !== "toolResult") continue;
    const id = readString(message.toolCallId);
    if (!id) continue;
    results.set(id, {
      isError: message.isError === true,
      details: readRecord(message.details)
    });
  }

  const files = new Map<string, MutableTurnFile>();
  for (const call of calls.sort((left, right) => left.order - right.order)) {
    if (call.name !== "edit" && call.name !== "write") continue;
    const result = results.get(call.id);
    if (!result || result.isError) continue;
    const resource=readRecord(result.details?.file);
    if(resource && resource.scope!=="project")continue;
    const rawPath = readString(resource?.path) || readString(call.input.path);
    if (!rawPath) continue;

    let path: string;
    try {
      path = normalizeReviewPath(projectDir, rawPath);
    } catch {
      continue;
    }

    const file = files.get(path) ?? {
      path,
      operation: call.name === "edit" ? "edited" : "written",
      additions: 0,
      deletions: 0,
      truncated: false,
      edited: false,
      written: false,
      sections: [], writes:[]
    };
    file.writes.push({id:call.id,token:readString(result.details?.reviewUndo)});

    if (call.name === "edit") {
      const patch = readString(result.details?.patch) || createEditFallbackPatch(path, call.input);
      if (!patch) continue;
      const stats = countPatchLines(patch);
      file.edited = true;
      file.additions += stats.additions;
      file.deletions += stats.deletions;
      file.sections.push(sectionHeading("edit", file.sections.length + 1), patch.trimEnd());
    } else {
      const content = readString(call.input.content);
      if (content === "" && call.input.content !== "") continue;
      file.written = true;
      file.additions += countTextLines(content);
      file.sections.push(sectionHeading("write", file.sections.length + 1), createWritePatch(path, content));
    }

    file.operation = file.edited && file.written ? "mixed" : file.edited ? "edited" : "written";
    files.set(path, file);
  }

  const publicFiles: TurnReviewFile[] = [];
  const diffs = new Map<string, TurnReviewDiff>();
  for (const file of files.values()) {
    const diff = truncateDiff(file.path, file.sections.filter(Boolean).join("\n\n"));
    const publicFile: TurnReviewFile = {
      path: file.path,
      operation: file.operation,
      additions: file.additions,
      deletions: file.deletions,
      truncated: diff.truncated
    };
    publicFiles.push(publicFile);
    diffs.set(file.path, diff);
  }

  return {
    writes:new Map([...files].map(([path,file])=>[path,file.writes])),
    summary: {
      sessionId,
      files: publicFiles,
      additions: publicFiles.reduce((total, file) => total + file.additions, 0),
      deletions: publicFiles.reduce((total, file) => total + file.deletions, 0),
      truncated
    },
    diffs
  };
}

function readLatestTurnMessages(sessionFile: string, fileSize: number): { messages: Record<string, unknown>[]; truncated: boolean } {
  const byteLength = Math.min(fileSize, sessionTailMaxBytes);
  const start = fileSize - byteLength;
  const buffer = Buffer.alloc(byteLength);
  const descriptor = openSync(sessionFile, "r");
  let bytesRead = 0;
  try {
    bytesRead = readSync(descriptor, buffer, 0, byteLength, start);
  } finally {
    closeSync(descriptor);
  }

  let text = buffer.subarray(0, bytesRead).toString("utf8");
  if (start > 0) {
    const firstNewline = text.indexOf("\n");
    text = firstNewline >= 0 ? text.slice(firstNewline + 1) : "";
  }

  const messages = text
    .split(/\r?\n/)
    .filter(Boolean)
    .map(parseSessionMessage)
    .filter((message): message is Record<string, unknown> => message !== null);
  let userIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      userIndex = index;
      break;
    }
  }

  return {
    messages: userIndex >= 0 ? messages.slice(userIndex + 1) : [],
    truncated: start > 0 && userIndex < 0
  };
}

function parseSessionMessage(line: string): Record<string, unknown> | null {
  try {
    const entry = JSON.parse(line) as unknown;
    if (!isRecord(entry)) return null;
    if (isRecord(entry.message)) return entry.message;
    return typeof entry.role === "string" ? entry : null;
  } catch {
    return null;
  }
}

function normalizeReviewPath(projectDir: string, requestedPath: string): string {
  const rawPath = requestedPath.trim();
  if (!rawPath) throw new TurnReviewError("文件路径为空。");
  const projectRoot = resolve(projectDir);
  const target = isAbsolute(rawPath) || /^[A-Za-z]:[\\/]/.test(rawPath)
    ? resolve(rawPath)
    : resolve(projectRoot, rawPath);
  if (target === projectRoot || !isSameOrInsideDirectory(projectRoot, target)) {
    throw new TurnReviewError("文件路径越过了项目边界。");
  }
  return relative(projectRoot, target).replace(/\\/g, "/");
}

function createEditFallbackPatch(path: string, input: Record<string, unknown>): string {
  if (!Array.isArray(input.edits)) return "";
  const sections: string[] = [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`];
  let index = 0;
  for (const value of input.edits) {
    if (!isRecord(value)) continue;
    const oldText = readString(value.oldText);
    const newText = readString(value.newText);
    sections.push(`@@ edit ${++index} @@`);
    sections.push(...oldText.split(/\r?\n/).map((line) => `-${line}`));
    sections.push(...newText.split(/\r?\n/).map((line) => `+${line}`));
  }
  return index > 0 ? sections.join("\n") : "";
}

function createWritePatch(path: string, content: string): string {
  const lines = content ? content.split(/\r?\n/) : [];
  if (lines.at(-1) === "") lines.pop();
  return [
    `# write 只记录本次写入后的内容，不伪造写入前版本`,
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ written content @@`,
    ...lines.map((line) => `+${line}`)
  ].join("\n");
}

function sectionHeading(tool: "edit" | "write", index: number): string {
  return `# ${index}. ${tool}`;
}

function countPatchLines(patch: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) additions += 1;
    if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
  }
  return { additions, deletions };
}

function countTextLines(content: string): number {
  if (!content) return 0;
  return content.split(/\r?\n/).length - (content.endsWith("\n") ? 1 : 0);
}

function truncateDiff(path: string, content: string): TurnReviewDiff {
  let result = content;
  let truncated = false;
  const bytes = Buffer.from(result, "utf8");
  if (bytes.byteLength > reviewDiffMaxBytes) {
    result = bytes.subarray(0, reviewDiffMaxBytes).toString("utf8");
    truncated = true;
  }
  const lines = result.split("\n");
  if (lines.length > reviewDiffMaxLines) {
    result = lines.slice(0, reviewDiffMaxLines).join("\n");
    truncated = true;
  }
  if (truncated) result += "\n\n... 差异过大，已截断 ...";
  return { path, content: result, truncated };
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
