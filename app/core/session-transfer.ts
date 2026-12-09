import { AgentSession, CURRENT_SESSION_VERSION, SessionManager } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { piCli, projectRoot } from "./paths.ts";
import { createPinoryEnvironment } from "./runtime-env.ts";

export const sessionImportMaxBytes = 8 * 1024 * 1024;
const types = new Set(["message", "thinking_level_change", "model_change", "usage", "compaction", "branch_summary", "custom", "custom_message", "context_edit", "label", "session_info"]);

export class SessionImportError extends Error {}

export function validateSessionJsonl(content: string): void {
  if (Buffer.byteLength(content) > sessionImportMaxBytes) throw new SessionImportError("会话文件最多 8 MB");
  const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/).filter(line => line.trim());
  if (lines.length < 2 || lines.length > 100000) throw new SessionImportError("会话文件缺少消息或条目过多");
  let header: any;
  try { header = JSON.parse(lines[0]!); } catch { throw new SessionImportError("会话文件头不是有效 JSON"); }
  if (header?.type !== "session" || !Number.isInteger(header.version) || header.version > CURRENT_SESSION_VERSION || header.version < 3 || typeof header.id !== "string") throw new SessionImportError("只支持 Pi 3 版及以上的原生会话文件");
  const ids = new Set<string>();
  for (const line of lines.slice(1)) {
    let entry: any;
    try { entry = JSON.parse(line); } catch { throw new SessionImportError("会话条目不是有效 JSON"); }
    if (!entry || !types.has(entry.type) || typeof entry.id !== "string" || !entry.id || ids.has(entry.id) ||
        entry.parentId !== null && !ids.has(entry.parentId)) throw new SessionImportError("会话条目类型、编号或父节点无效");
    if (entry.type === "message" && !isValidMessage(entry.message)) throw new SessionImportError("会话消息格式无效");
    if (entry.type === "context_edit" && (!ids.has(entry.targetId) || entry.replacement !== null && (!entry.replacement || !Object.hasOwn(entry.replacement, "content")))) throw new SessionImportError("上下文调整记录无效");
    ids.add(entry.id);
  }
}

function isValidMessage(value: unknown): boolean {
  if (!isRecord(value) || typeof value.role !== "string" || !Number.isFinite(value.timestamp)) return false;
  if (value.role === "user" || value.role === "system") {
    return typeof value.content === "string" || isContentBlocks(value.content);
  }
  if (value.role === "assistant") {
    return isContentBlocks(value.content) && value.content.every(block => ["text", "thinking", "toolCall"].includes(block.type));
  }
  if (value.role === "toolResult") {
    return isContentBlocks(value.content) && typeof value.toolCallId === "string" && value.toolCallId.length > 0
      && typeof value.toolName === "string" && value.toolName.length > 0 && typeof value.isError === "boolean";
  }
  return false;
}

function isContentBlocks(value: unknown): value is Array<Record<string, unknown> & { type: string }> {
  return Array.isArray(value) && value.every(block => isRecord(block) && typeof block.type === "string");
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The native exporter needs only its manager; avoid starting a model runtime for file operations.
export function exportSessionJsonl(manager: SessionManager, output: string): void {
  AgentSession.prototype.exportToJsonl.call({ sessionManager: manager } as AgentSession, output);
}

const execFileAsync = promisify(execFile);

export async function exportSessionHtml(sessionFile: string, output: string): Promise<void> {
  // Run Pi's built-in exporter off the server event loop with host-selected paths.
  await execFileAsync(process.execPath, [piCli, "--export", sessionFile, output], {
    cwd: projectRoot,
    env: createPinoryEnvironment({ FORCE_COLOR: "0" }),
    timeout: 120_000,
    windowsHide: true
  });
}

export function importSessionJsonl(content: string, cwd: string, sessionDirectory: string): { sessionId: string; sessionFile: string } {
  validateSessionJsonl(content);
  mkdirSync(sessionDirectory, { recursive: true });
  const temporary = mkdtempSync(join(tmpdir(), "pinory-session-import-"));
  try {
    const source = join(temporary, "session.jsonl");
    writeFileSync(source, content.replace(/^\uFEFF/, ""), { mode: 0o600 });
    const manager = SessionManager.forkFrom(source, cwd, sessionDirectory);
    const destination = manager.getSessionFile()!;
    // Re-export natively to discard the temporary parent path and bind to the target project.
    exportSessionJsonl(manager, destination);
    return { sessionId: manager.getSessionId(), sessionFile: destination };
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}
