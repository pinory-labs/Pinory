import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promptFileMaxBytes, promptFileNames, promptKinds, type PromptKind, type PromptScope, type PromptSettingsFile } from "../shared/prompt-settings.ts";

export type PromptDirectories = Record<PromptScope, string>;
export class PromptSettingsError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) { super(message); this.statusCode = statusCode; }
}

function readVariants(directory: string, kind: PromptKind) {
  const paths = [...new Set(promptFileNames[kind].map(name => join(directory, name)))];
  // Windows aliases refer to the same file. Keep one snapshot per actual destination.
  const seen = new Set<string>();
  return paths.flatMap(path => {
    const key = process.platform === "win32" ? path.toLowerCase() : path;
    if (seen.has(key)) return [];
    seen.add(key);
    let content: string | null = null;
    try { content = readFileSync(path, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    return [{ path, content }];
  });
}

function readFile(directory: string, kind: PromptKind, scope: PromptScope): PromptSettingsFile {
  const variants = readVariants(directory, kind);
  const selected = variants.find(file => file.content !== null) ?? variants[0]!;
  if (Buffer.byteLength(selected.content ?? "", "utf8") > promptFileMaxBytes) {
    throw new PromptSettingsError(413, `${selected.path} 超过 256 KB，请先在文件中精简规则。`);
  }
  return {
    kind, scope, path: selected.path, exists: selected.content !== null, content: selected.content ?? "",
    revision: createHash("sha256").update(JSON.stringify(variants)).digest("hex")
  };
}

export function readPromptSettings(directories: PromptDirectories): PromptSettingsFile[] {
  return (["builtin", "global", "project"] as const).flatMap(scope => promptKinds.map(kind => readFile(directories[scope], kind, scope)));
}

function writeAtomic(path: string, content: string): void {
  const temporary = `${path}.${randomUUID()}.partial`;
  try {
    writeFileSync(temporary, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}

/** Paths are always host-selected; validate the entire batch before changing any file. */
export function savePromptSettings(directories: PromptDirectories, input: unknown, options: { allowGlobal?: boolean } = {}): { files: PromptSettingsFile[]; globalChanged: boolean; changed: boolean } {
  if (!Array.isArray(input) || input.length > 6) throw new PromptSettingsError(400, "规则修改列表无效。");
  const keys = new Set<string>();
  const changes = input.map(value => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new PromptSettingsError(400, "规则修改无效。");
    const { kind, scope, content, revision } = value;
    if (!promptKinds.includes(kind) || !["global", "project"].includes(scope)
      || typeof content !== "string" || typeof revision !== "string") throw new PromptSettingsError(400, "只能修改项目或全局的指定规则文件。");
    if (scope === "global" && options.allowGlobal === false) throw new PromptSettingsError(403, "隔离项目只能修改当前项目规则。");
    if (Buffer.byteLength(content, "utf8") > promptFileMaxBytes) throw new PromptSettingsError(413, "每份规则最多 256 KB，请精简后保存。");
    const key = `${scope}:${kind}`;
    if (keys.has(key)) throw new PromptSettingsError(400, "同一规则不能重复提交。");
    keys.add(key);
    const file = readFile(directories[scope as PromptScope], kind as PromptKind, scope as PromptScope);
    if (revision !== file.revision) throw new PromptSettingsError(409, "规则文件已在其它位置修改，请关闭设置后重新打开，再确认修改。");
    const variants = readVariants(directories[scope as PromptScope], kind as PromptKind);
    for (const variant of variants) {
      if (existsSync(variant.path) && lstatSync(variant.path).isSymbolicLink()) throw new PromptSettingsError(400, "规则文件是链接，请直接编辑原文件。");
    }
    return { kind: kind as PromptKind, scope: scope as "global" | "project", content, file, variants };
  }).filter(change => change.content !== change.file.content || !change.content.trim() && change.file.exists);

  const applied: typeof changes = [];
  try {
    for (const change of changes) {
      applied.push(change);
      if (!change.content.trim()) {
        for (const variant of change.variants) rmSync(variant.path, { force: true });
      } else {
        mkdirSync(directories[change.scope], { recursive: true });
        writeAtomic(change.file.path, change.content);
        for (const variant of change.variants) if (variant.path !== change.file.path) rmSync(variant.path, { force: true });
      }
    }
    return { files: readPromptSettings(directories), globalChanged: changes.some(change => change.scope === "global"), changed: changes.length > 0 };
  } catch (error) {
    // Restore the batch if a later write fails, so earlier edits are not silently committed.
    const failures: unknown[] = [];
    for (const change of applied.reverse()) for (const variant of change.variants) {
      try { if (variant.content === null) rmSync(variant.path, { force: true }); else writeAtomic(variant.path, variant.content); }
      catch (failure) { failures.push(failure); }
    }
    if (failures.length) throw new AggregateError([error, ...failures], "部分规则无法恢复，请检查规则文件后重新打开设置。");
    throw error;
  }
}
