import { accessSync, closeSync, constants, existsSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, parse, relative, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { projectRelativePath } from "./project-paths.mjs";

export class ServerFilePathError extends Error {}
export class FileWriteConflict extends Error {
  constructor() { super("文件已被修改，请重新读取后合并；当前草稿已保留"); }
}

/** Resolve server paths. Scope is decided by the host authorizer, never by this parser. */
export function serverFilePath(root: string, value: unknown, allowMissing = false): string {
  if (typeof value !== "string" || value.length > 4096 || /[\0-\x1f]/.test(value)) throw new ServerFilePathError("文件路径无效");
  if (process.platform !== "win32" && (/^[a-z]:/i.test(value) || value.startsWith("\\\\"))) throw new ServerFilePathError("这不是当前服务器的文件路径");
  const target = resolve(root, value || ".");
  if (process.platform === "win32" && (target.slice(parse(target).root.length).includes(":") || /^\\\\[?.]\\/.test(target))) throw new ServerFilePathError("请使用普通文件路径，不能使用设备或数据流路径");
  let current = parse(target).root;
  const parts = relative(current, target).split(/[\\/]/).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]!);
    try { if (lstatSync(current).isSymbolicLink()) throw new ServerFilePathError("请使用文件的实际路径，不能通过链接读写"); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (allowMissing && i === parts.length - 1 && code === "ENOENT") return target;
      if (error instanceof ServerFilePathError) throw error;
      if (code === "ENOENT" || code === "ENOTDIR") throw new ServerFilePathError("文件路径不存在");
      throw error;
    }
  }
  return realpathSync(target);
}
export function fileReference(root: string, target: string): string {
  return projectRelativePath(root, target) ?? target.replaceAll("\\", "/");
}
export const fileVersion = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Stage beside the original; a failed write never truncates the original. */
export function replaceFileAtomic(path: string, bytes: Uint8Array, expected?: string, version: (path: string) => string = path => fileVersion(readFileSync(path))) {
  const existing = existsSync(path);
  if (expected === undefined && existing) throw new FileWriteConflict();
  const check = () => {
    if (expected === undefined) return;
    const s = lstatSync(path, { throwIfNoEntry: false });
    if (!s) throw new FileWriteConflict();
    if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1) throw new Error("请使用没有硬链接的普通文件");
    if (s.size > 15 * 1024 * 1024) throw new Error("原文件已超过大小限制；当前草稿已保留");
    accessSync(path, constants.W_OK);
    if (version(path) !== expected) throw new FileWriteConflict();
  };
  check();
  const temp = join(dirname(path), `.${basename(path)}.${randomUUID()}.partial`);
  let fd: number | undefined;
  try {
    fd = openSync(temp, "wx", existing ? statSync(path).mode & 0o777 : 0o600);
    writeFileSync(fd, bytes); fsyncSync(fd); closeSync(fd); fd = undefined;
    check();
    if (expected === undefined) {
      try { linkSync(temp, path); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new FileWriteConflict();
        throw error;
      }
    }
    else renameSync(temp, path);
  } finally {
    if (fd !== undefined) closeSync(fd);
    try { unlinkSync(temp); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
}
