import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, type Dir } from "node:fs";
import { opendir } from "node:fs/promises";
import { basename, posix } from "node:path";
import { randomUUID } from "node:crypto";
import { fileVersion, replaceFileAtomic, serverFilePath } from "../../../resources/extension-runtime/server-files.ts";
import type { PinoryHostApi } from "../../../resources/extension-runtime/host-api-contract.ts";
import type { WorkspaceFileRequest, WorkspaceFileStat } from "../../../resources/extension-runtime/workspace-contract.ts";
import type { createFilePaths } from "../../../resources/extension-runtime/file-paths.ts";
import { botOutputRoot, botWorkRoot } from "./workspace-contract.ts";

const fileLimit = 15 * 1024 * 1024;
const maxSearchEntries = 20_000;
const readableRoots = [
  botWorkRoot,
  botOutputRoot,
  "/workspace/reference",
  "/workspace/input/attachments",
  "/workspace/scratch",
  "/workspace/source",
  "/workspace/extension-data",
];
const writableRoots = [botWorkRoot, botOutputRoot, "/workspace/scratch"];
const hiddenNames = new Set([".git", ".pi", "node_modules", ".pnpm-store"]);
const extensionReference = /^pinory-data:\/\//iu;
const within = (root: string, path: string) => {
  const child = posix.relative(root, path);
  return child === "" || (!posix.isAbsolute(child) && child !== ".." && !child.startsWith("../"));
};

function checkedPath(value: string | undefined, roots: readonly string[], missing = false) {
  if (typeof value !== "string" || value.length > 4096 || /[\\:\p{Cc}]/u.test(value))
    throw new Error("Bot 文件路径无效");
  const path = posix.resolve(botWorkRoot, value || ".");
  if (!roots.some(root => within(root, path))) throw new Error("此路径不在 Bot 获准访问的文件范围内");
  // The task namespace is the final boundary. This additionally rejects
  // aliases and links within the Bot's own writable tree.
  const resolved = serverFilePath("/", path, missing);
  if (resolved !== path) throw new Error("Bot 文件路径不能经过链接");
  return path;
}

type DirectoryPage = { path: string; hidden: boolean; directory: Dir; timer?: ReturnType<typeof setTimeout> };

function bounded(value: number | undefined, min: number, max: number, fallback: number) {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value!)));
}

/** Implements the shared Host API contract over an explicit Bot task view. */
export class BotWorkspaceFiles {
  private readonly pages = new Map<string, DirectoryPage>();
  private readonly readable: readonly string[];
  private readonly writable: readonly string[];
  private readonly references?: { paths: ReturnType<typeof createFilePaths>; roots: readonly string[] };

  constructor(dataRoot?: string, references?: BotWorkspaceFiles["references"]) {
    this.references = references;
    this.readable = dataRoot ? [...readableRoots, dataRoot] : readableRoots;
    this.writable = dataRoot ? [...writableRoots, dataRoot] : writableRoots;
  }

  private checkedPath(value: string | undefined, write = false, missing = false) {
    if (typeof value === "string" && value.length <= 4096 && extensionReference.test(value) && this.references)
      value = this.references.paths.hostPath(value);
    return checkedPath(value, write ? this.writable : this.readable, missing);
  }

  private canWrite(path: string) { return this.writable.some(root => within(root, path)); }
  private canDelete(path: string) { return this.canWrite(path) && !this.writable.includes(path); }
  private stat(path: string): WorkspaceFileStat {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) throw new Error("Bot 文件范围不允许链接");
    return {
      path, name: basename(path), directory: info.isDirectory(), size: info.size,
      modifiedAt: info.mtime.toISOString(), canWrite: this.canWrite(path), canDelete: this.canDelete(path),
    };
  }

  readonly request: PinoryHostApi["files"]["request"] = async input => {
    if (input.action === "locations") {
      return { locations: readableRoots.filter(path => existsSync(path)).map((path, index) => ({
        id: `bot-${index + 1}`,
        name: path === botWorkRoot ? "Bot 工程" : path === botOutputRoot ? "交付文件"
          : path === "/workspace/reference" ? "参考资料" : path === "/workspace/input/attachments" ? "本次附件"
            : path === "/workspace/scratch" ? "临时文件" : path === "/workspace/source" ? "作者授权文件夹"
              : "作者授权的扩展数据",
        path,
        type: "folder" as const,
        access: this.canWrite(path) ? "edit" as const : "read" as const,
      })) };
    }
    if (input.action === "inspect") {
      const paths = input.paths ?? [input.path ?? ""];
      if (paths.length > 500) throw new Error("文件列表无效");
      return { entries: paths.map(value => {
        try {
          const path = this.checkedPath(value);
          lstatSync(path);
          return { path: value, canRead: true, canWrite: this.canWrite(path), canDelete: this.canDelete(path) };
        } catch { return { path: value, canRead: false, canWrite: false, canDelete: false }; }
      }) };
    }
    if (input.action === "list") return this.list(input);
    if (input.action === "search") return this.search(input);
    if (input.action === "stat") return this.stat(this.checkedPath(input.path));
    if (input.action === "read" || input.action === "readBinary") return this.read(input);
    if (input.action === "commit") {
      const path = this.checkedPath(input.path, true, true);
      if ((input.text === undefined) === (input.contentBase64 === undefined))
        throw new Error("请选择文本内容或二进制内容");
      if (input.expectedVersion !== undefined && typeof input.expectedVersion !== "string")
        throw new Error("Bot 文件版本无效");
      if (input.contentBase64 !== undefined && (input.contentBase64.length > fileLimit * 1.4
          || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.contentBase64)))
        throw new Error("Bot 二进制文件内容无效");
      const content = Buffer.from(input.text ?? input.contentBase64!, input.text !== undefined ? "utf8" : "base64");
      if (content.byteLength > fileLimit) throw new Error("Bot 文件超过 15 MiB");
      const version = fileVersion(content);
      replaceFileAtomic(path, content, input.expectedVersion);
      return { status: "saved", path, version };
    }
    if (input.action === "mkdir" || input.action === "move" || input.action === "delete")
      return this.mutate(input);
    throw new Error("Bot 文件操作不受支持");
  };

  requestPath(value: string) { return this.checkedPath(value, false, true); }
  uploadPath(value: string) { return this.checkedPath(value, true, true); }
  referencePath(value: string) {
    const path = this.requestPath(value);
    // Bot-only input and output mounts have task paths rather than persistent
    // project references. Own project and extension data use the standard SDK.
    if (this.references && (within(botWorkRoot, path) || this.references.roots.some(root => within(root, path))))
      return this.references.paths.referencePath(path);
    return path;
  }

  async close() {
    const pages = [...this.pages.keys()];
    await Promise.all(pages.map(key => this.closePage(key)));
  }

  private async list(input: WorkspaceFileRequest) {
    const path = this.checkedPath(input.path);
    if (!lstatSync(path).isDirectory()) throw new Error("请选择一个文件夹");
    const limit = bounded(input.limit, 1, 500, 200);
    const hidden = input.showHidden === true;
    let page: DirectoryPage;
    if (input.cursor !== undefined) {
      const previous = this.pages.get(input.cursor);
      if (!previous || previous.path !== path || previous.hidden !== hidden)
        throw new Error("Bot 文件游标已失效，请重新打开文件夹");
      this.pages.delete(input.cursor);
      clearTimeout(previous.timer);
      page = previous;
    } else {
      if (this.pages.size >= 32) await this.closePage(this.pages.keys().next().value!);
      page = { path, hidden, directory: await opendir(path) };
    }
    try {
      const entries: WorkspaceFileStat[] = [];
      let scanned = 0, ended = false;
      while (entries.length < limit && scanned < limit * 4) {
        const entry = await page.directory.read();
        if (!entry) { ended = true; break; }
        scanned++;
        if (entry.isSymbolicLink() || hiddenNames.has(entry.name.toLowerCase())
            || !hidden && entry.name.startsWith(".")) continue;
        try { entries.push(this.stat(this.checkedPath(posix.join(path, entry.name)))); }
        catch { /* A link or revoked path is invisible in this view. */ }
      }
      const exhausted = ended;
      const result = {
        ...this.stat(path),
        entries,
        operations: { createFile: true, upload: true, search: true, recursiveDelete: true },
      };
      if (exhausted) {
        await page.directory.close();
        return result;
      }
      const cursor = randomUUID();
      this.pages.set(cursor, page);
      page.timer = setTimeout(() => { void this.closePage(cursor); }, 20_000);
      page.timer.unref();
      return { ...result, nextCursor: cursor };
    } catch (error) {
      await page.directory.close().catch(() => {});
      throw error;
    }
  }

  private async closePage(cursor: string) {
    const page = this.pages.get(cursor);
    if (!page) return;
    this.pages.delete(cursor);
    clearTimeout(page.timer);
    await page.directory.close().catch(() => {});
  }

  private async search(input: WorkspaceFileRequest) {
    if (typeof input.query !== "string") throw new Error("缺少搜索内容");
    const root = this.checkedPath(input.path);
    if (!lstatSync(root).isDirectory()) throw new Error("请选择一个文件夹");
    const needle = input.query.trim().toLocaleLowerCase();
    const limit = bounded(input.limit, 1, 200, 200);
    const pending = [root], entries: WorkspaceFileStat[] = [];
    const deadline = Date.now() + 500;
    let scanned = 0, truncated = false;
    while (pending.length && !truncated) {
      const directoryPath = pending.pop()!;
      const directory = await opendir(directoryPath);
      try {
        for await (const entry of directory) {
          if (Date.now() >= deadline || scanned >= maxSearchEntries) { truncated = true; break; }
          scanned++;
          if (entry.isSymbolicLink() || hiddenNames.has(entry.name.toLowerCase())
              || input.showHidden !== true && entry.name.startsWith(".")) continue;
          const child = posix.join(directoryPath, entry.name);
          try {
            const item = this.stat(this.checkedPath(child));
            if (!needle || entry.name.toLocaleLowerCase().includes(needle)) entries.push(item);
            if (entries.length >= limit) { truncated = true; break; }
            if (entry.isDirectory()) pending.push(child);
          } catch { /* Entries outside the active read view are not searchable. */ }
        }
      } finally { await directory.close().catch(() => {}); }
    }
    return { entries, scanned, truncated };
  }

  private read(input: WorkspaceFileRequest) {
    const path = this.checkedPath(input.path);
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const before = fstatSync(fd);
      const pathInfo = lstatSync(path);
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > fileLimit
          || pathInfo.isSymbolicLink() || pathInfo.ino !== before.ino || pathInfo.dev !== before.dev)
        throw new Error("Bot 单次读取上限为 15 MiB，且只支持普通文件");
      const content = Buffer.alloc(before.size);
      let offset = 0;
      while (offset < content.length) {
        const read = readSync(fd, content, offset, content.length - offset, offset);
        if (!read) throw new Error("Bot 文件在读取时发生变化");
        offset += read;
      }
      const after = fstatSync(fd);
      if (after.ino !== before.ino || after.dev !== before.dev || after.size !== before.size || after.mtimeMs !== before.mtimeMs)
        throw new Error("Bot 文件在读取时发生变化");
      const metadata = { path, name: basename(path), size: content.byteLength, version: fileVersion(content) };
      return input.action === "readBinary"
        ? { ...metadata, contentBase64: content.toString("base64") }
        : { ...metadata, text: content.toString("utf8") };
    } finally { closeSync(fd); }
  }

  private mutate(input: WorkspaceFileRequest) {
    const values = input.paths ?? [input.path ?? ""];
    if (!values.length || values.length > 100 || values.some(path => typeof path !== "string" || !path))
      throw new Error("请选择 1 至 100 个 Bot 文件或文件夹");
    const paths = [...new Set(values.map(path => this.checkedPath(path, true, input.action === "mkdir")))];
    if (input.action === "mkdir") {
      for (const path of paths) mkdirSync(path);
      return { paths };
    }
    if (paths.some(path => !this.canDelete(path))) throw new Error("不能移动或删除 Bot 文件空间根目录");
    if (input.action === "delete") {
      const roots = paths.filter(path => !paths.some(other => other !== path && within(other, path)));
      for (const path of roots) rmSync(path, { recursive: true });
      return { paths: roots };
    }
    if (typeof input.destination !== "string") throw new Error("缺少目标文件夹");
    if (input.name !== undefined && paths.length !== 1) throw new Error("一次只能重命名一个 Bot 文件");
    const destination = this.checkedPath(input.destination, true);
    if (!lstatSync(destination).isDirectory()) throw new Error("目标不是 Bot 文件夹");
    const moves = paths.map(source => {
      const name = input.name ?? basename(source);
      if (!name.trim() || /[/\\:\p{Cc}]/u.test(name) || [".", ".."].includes(name))
        throw new Error("Bot 文件名称无效");
      const target = this.checkedPath(posix.join(destination, name), true, true);
      if (within(source, target)) throw new Error("不能把文件夹移动到自身里面");
      if (existsSync(target)) throw new Error("目标已经存在");
      return { source, target };
    });
    if (new Set(moves.map(move => move.target)).size !== moves.length) throw new Error("目标文件名重复");
    const completed: typeof moves = [];
    try {
      for (const move of moves) {
        renameSync(move.source, move.target);
        completed.push(move);
      }
    } catch (error) {
      for (const move of completed.reverse()) {
        try { renameSync(move.target, move.source); } catch { /* Preserve the original filesystem error. */ }
      }
      throw error;
    }
    return { paths: moves.map(move => move.target) };
  }
}

export const botFileUploadLimit = fileLimit;
