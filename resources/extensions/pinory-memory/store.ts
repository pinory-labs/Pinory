import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ExtensionDataDirectories } from "../../extension-runtime/extension-data.ts";

export const limits = { global: 1100, project: 1100 } as const;
export type FactScope = keyof typeof limits;
export type FactOperation = { action: "add" | "replace" | "remove"; content?: string; target?: string };
export const factLength = (content: string) => [...content.trim()].length;
export const revision = (text: string) => createHash("sha256").update(text).digest("hex");
export const projectPathKey = (path: string) => process.platform === "win32" ? path.toLowerCase() : path;
export const root = (data: ExtensionDataDirectories) => { if (!data.project) throw new Error("Project memory storage unavailable"); return data.project; };
export function factPath(data: ExtensionDataDirectories, scope: FactScope) {
  if (!Object.hasOwn(limits, scope)) throw new Error("Invalid memory scope");
  const dir = scope === "project" ? data.project : data.global;
  if (!dir) throw new Error("Memory storage unavailable: " + scope);
  return join(dir, "MEMORY.md");
}
export async function text(file: string): Promise<string> {
  try { return await readFile(file, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""; throw error; }
}
export async function atomic(file: string, content: string) {
  await mkdir(dirname(file), { recursive: true }); const temp = file + "." + randomUUID() + ".tmp";
  try { await (await open(temp, "wx")).close(); await import("node:fs/promises").then(fs => fs.writeFile(temp, content, "utf8")); await rename(temp, file); }
  finally { await rm(temp, { force: true }); }
}
/** File locks serialize native hooks, management workers and other project windows. */
export async function locked<T>(file: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  await mkdir(dirname(file), { recursive: true });
  const lock = file + ".lock"; const start = Date.now();
  for (;;) {
    signal?.throwIfAborted();
    try {
      const fd = await open(lock, "wx"); await fd.writeFile(JSON.stringify({ pid: process.pid, created: Date.now() })); await fd.close(); break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      // A live process always retains its lock, even if a model operation is slow.
      try {
        const owner = JSON.parse(await readFile(lock, "utf8"));
        try { process.kill(owner.pid, 0); }
        catch (failure) { if ((failure as NodeJS.ErrnoException).code === "ESRCH") { await rm(lock, { force: true }); continue; } }
      } catch { const info = await stat(lock).catch(() => undefined); if (!info) continue; if (Date.now() - info.mtimeMs > 120_000) { await rm(lock, { force: true }); continue; } }
      if (Date.now() - start > 5000) throw new Error("记忆正在被另一操作修改，请稍后重试");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  try { return await work(); } finally { await rm(lock, { force: true }); }
}
export async function facts(data: ExtensionDataDirectories) {
  return Object.fromEntries(await Promise.all((Object.keys(limits) as FactScope[]).map(async scope => {
    const content = await text(factPath(data, scope)), used = factLength(content);
    return [scope, { content, revision: revision(content), limit: limits[scope], used, overLimit: used > limits[scope] }];
  }))) as Record<FactScope, { content: string; revision: string; limit: number; used: number; overLimit: boolean }>;
}
/** Bound disk reads and injected text even when a file was enlarged outside the plugin. */
export async function promptFacts(data: ExtensionDataDirectories) {
  return Object.fromEntries(await Promise.all((Object.keys(limits) as FactScope[]).map(async scope => {
    let handle;
    try {
      handle = await open(factPath(data, scope), "r");
      const buffer = Buffer.alloc((limits[scope] + 2) * 4), { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const source = buffer.subarray(0, bytesRead).toString("utf8"), points = [...source.trim()];
      const truncated = points.length > limits[scope] || (await handle.stat()).size > bytesRead;
      let content = points.slice(0, limits[scope]).join("");
      // Never present half a fact as complete knowledge.
      if (truncated) content = content.slice(0, Math.max(0, content.lastIndexOf("\n"))).trim();
      return [scope, { content, truncated }];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [scope, { content: "", truncated: false }];
      throw error;
    } finally { await handle?.close(); }
  }))) as Record<FactScope, { content: string; truncated: boolean }>;
}
function applyOperation(before: string, operation: FactOperation | { action: "set"; content?: string }) {
  const content = (operation.content ?? "").trim();
  if (operation.action === "set") return content;
  if (operation.action === "add") {
    if (!content) throw new Error("Memory content is empty");
    if (before.split("\n").some(line => line.replace(/^- /, "").trim() === content)) return before.trim();
    return [before.trim(), "- " + content].filter(Boolean).join("\n");
  }
  if (!["replace", "remove"].includes(operation.action)) throw new Error("Invalid memory action");
  if (!operation.target || before.split(operation.target).length !== 2) throw new Error("修改目标必须在当前记忆中唯一匹配");
  return before.replace(operation.target, operation.action === "remove" ? "" : content).replace(/^\s*-\s*$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}
export async function writeFact(data: ExtensionDataDirectories, scope: FactScope, input: { action: "add" | "replace" | "remove" | "set" | "batch"; content?: string; target?: string; operations?: FactOperation[]; expectedRevision?: string; signal?: AbortSignal }) {
  if (!["add", "replace", "remove", "set", "batch"].includes(input.action)) throw new Error("Invalid memory action");
  if (input.action === "batch" && (!input.operations?.length || input.operations.length > 20 || input.operations.some(item => !["add", "replace", "remove"].includes(item.action)))) throw new Error("批量修改需要 1～20 项新增、替换或删除操作");
  const file = factPath(data, scope);
  return locked(file, async () => {
    input.signal?.throwIfAborted();
    const before = await text(file);
    if (input.expectedRevision !== undefined && revision(before) !== input.expectedRevision) throw new Error("记忆已发生变化，请刷新后重试");
    const operations = input.action === "batch" ? input.operations! : [input as FactOperation | { action: "set"; content?: string }];
    const after = operations.reduce(applyOperation, before).trim();
    if (factLength(after) > limits[scope]) throw new Error(`记忆容量超限：${factLength(after)}/${limits[scope]} 字符。请先合并重复或过时内容；可用一次 batch 同时整理和新增，按最终大小检查，不要反复重试新增。`);
    if (/-----BEGIN .*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,})/.test(after)) throw new Error("请勿将凭据写入记忆");
    input.signal?.throwIfAborted();
    // Canonical content includes the saved newline, so management revisions match reads.
    const saved = after ? after + "\n" : "";
    if (saved === before) return { content: saved, revision: revision(saved), changed: false };
    // Keep previous contents on disk for recovery; archives never enter the prompt.
    if (before.trim() && operations.some(operation => operation.action !== "add")) await atomic(join(dirname(file), "archive", `${Date.now()}-${randomUUID()}.md`), before);
    input.signal?.throwIfAborted();
    await atomic(file, saved);
    return { content: saved, revision: revision(saved), changed: true };
  }, input.signal);
}
export async function readJson<T>(file: string, fallback: T): Promise<T> { const value = await text(file); return value ? JSON.parse(value) as T : structuredClone(fallback); }
export async function updateJson<T>(file: string, fallback: T, change: (state: T) => T | Promise<T>) {
  return locked(file, async () => { const result = await change(await readJson(file, fallback)); await atomic(file, JSON.stringify(result, null, 2) + "\n"); return result; });
}
