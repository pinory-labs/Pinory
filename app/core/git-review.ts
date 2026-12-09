import { closeSync, lstatSync, openSync, readFileSync, readSync, rmSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { isSameOrInsideDirectory } from "./path-utils.ts";
import { authorizeExecutionAsync } from "./execution-policy.ts";
import { SecurityAuthorizationError } from "./security/broker.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { ExecutionRunner } from "./security/runner.ts";

export type GitReviewFileStatus = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";

export type GitReviewFile = {
  path: string;
  previousPath?: string;
  status: GitReviewFileStatus;
  indexStatus: string;
  worktreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  additions: number;
  deletions: number;
  binary: boolean;
};

export type GitReviewSummary = {
  repository: boolean;
  files: GitReviewFile[];
  additions: number;
  deletions: number;
  error?: string;
};

export type GitReviewDiff = {
  path: string;
  content: string;
  truncated: boolean;
};

export type GitReviewAction = "stage" | "unstage" | "revert";

type GitCommandResult = {
  code: number;
  stdout: string;
  stderr: string;
};

type GitNumstat = {
  path: string;
  additions: number;
  deletions: number;
  binary: boolean;
};

const gitCommandTimeoutMs = 15_000;
const gitCommandMaxBytes = 4 * 1024 * 1024;
const reviewDiffMaxBytes = 1024 * 1024;
const reviewDiffMaxLines = 6_000;
const untrackedCountMaxBytesPerFile = 256 * 1024;
const untrackedCountMaxTotalBytes = 1024 * 1024;

export class GitReviewError extends Error {}

export async function readGitReviewSummary(projectDir: string): Promise<GitReviewSummary> {
  let files: GitReviewFile[];
  let stagedStats: GitNumstat[];
  let unstagedStats: GitNumstat[];
  try {
    await assertGitReviewScope(projectDir);
    files = await readGitStatus(projectDir);
    [stagedStats, unstagedStats] = await Promise.all([
      readGitNumstat(projectDir, true),
      readGitNumstat(projectDir, false)
    ]);
  } catch (error) {
    const message = gitReviewErrorMessage(error);
    if (!message) throw error;
    return { repository: false, files: [], additions: 0, deletions: 0, error: message };
  }
  const statsByPath = mergeNumstats([...stagedStats, ...unstagedStats]);
  let remainingUntrackedBytes = untrackedCountMaxTotalBytes;

  for (const file of files) {
    const stats = statsByPath.get(file.path);
    if (stats) {
      file.additions = stats.additions;
      file.deletions = stats.deletions;
      file.binary = stats.binary;
      continue;
    }
    if (file.status !== "untracked" || remainingUntrackedBytes <= 0) continue;
    const count = countUntrackedTextLines(projectDir, file.path, remainingUntrackedBytes);
    file.additions = count.lines;
    file.binary = count.binary;
    remainingUntrackedBytes -= count.bytesRead;
  }

  return {
    repository: true,
    files,
    additions: files.reduce((total, file) => total + file.additions, 0),
    deletions: files.reduce((total, file) => total + file.deletions, 0)
  };
}

export async function readGitReviewDiff(projectDir: string, requestedPath: string): Promise<GitReviewDiff> {
  await assertGitReviewScope(projectDir);
  const files = await readGitStatus(projectDir);
  const path = normalizeRequestedPath(projectDir, requestedPath);
  const file = files.find((candidate) => candidate.path === path);
  if (!file) throw new GitReviewError("文件不在当前 Git 改动列表中。");

  if (file.status === "untracked") {
    return truncateDiff(path, createUntrackedDiff(projectDir, path));
  }

  const pathspecs = file.previousPath ? [file.path, file.previousPath] : [file.path];
  const sections: string[] = [];
  if (file.staged) {
    const staged = await runGitChecked(projectDir, ["diff", "--cached", "--no-ext-diff", "--no-color", "--relative", "--", ...pathspecs]);
    if (staged.stdout) sections.push(file.unstaged ? "# 已暂存\n" : "", staged.stdout.trimEnd());
  }
  if (file.unstaged || file.status === "conflicted") {
    const unstaged = await runGitChecked(projectDir, ["diff", "--no-ext-diff", "--no-color", "--relative", "--", ...pathspecs]);
    if (unstaged.stdout) sections.push(file.staged ? "# 未暂存\n" : "", unstaged.stdout.trimEnd());
  }

  return truncateDiff(path, sections.filter(Boolean).join("\n\n") || "没有可显示的文本差异。");
}

export async function applyGitReviewAction(
  projectDir: string,
  action: GitReviewAction,
  requestedPath?: string
): Promise<GitReviewSummary> {
  await assertGitReviewScope(projectDir);
  const files = await readGitStatus(projectDir);
  const file = requestedPath ? findRequestedFile(projectDir, files, requestedPath) : null;

  if (action === "stage") {
    await runGitChecked(projectDir, ["add", "-A", "--", file?.path ?? "."]);
  } else if (action === "unstage") {
    await unstageGitChanges(projectDir, file);
  } else if (action === "revert") {
    await revertGitChanges(projectDir, files, file);
  } else {
    throw new GitReviewError("不支持的 Git 审核操作。");
  }

  return readGitReviewSummary(projectDir);
}

export function parseGitPorcelainStatus(output: string): GitReviewFile[] {
  const records = output.split("\0");
  const files: GitReviewFile[] = [];
  for (let index = 0; index < records.length;) {
    const record = records[index++];
    if (!record || record.length < 3) continue;
    const indexStatus = record[0] ?? " ";
    const worktreeStatus = record[1] ?? " ";
    const path = normalizeGitPath(record.slice(3));
    const renamed = indexStatus === "R" || indexStatus === "C" || worktreeStatus === "R" || worktreeStatus === "C";
    const previousPath = renamed ? normalizeGitPath(records[index++] ?? "") : undefined;
    const status = classifyGitStatus(indexStatus, worktreeStatus);
    files.push({
      path,
      ...(previousPath ? { previousPath } : {}),
      status,
      indexStatus,
      worktreeStatus,
      staged: indexStatus !== " " && indexStatus !== "?",
      unstaged: status === "untracked" || (worktreeStatus !== " " && worktreeStatus !== "?"),
      additions: 0,
      deletions: 0,
      binary: false
    });
  }
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

export function parseGitNumstat(output: string): GitNumstat[] {
  const records = output.split("\0");
  const stats: GitNumstat[] = [];
  for (let index = 0; index < records.length;) {
    const record = records[index++];
    if (!record) continue;
    const firstTab = record.indexOf("\t");
    const secondTab = firstTab < 0 ? -1 : record.indexOf("\t", firstTab + 1);
    if (firstTab < 0 || secondTab < 0) continue;
    const addedText = record.slice(0, firstTab);
    const deletedText = record.slice(firstTab + 1, secondTab);
    let path = record.slice(secondTab + 1);
    if (!path) {
      index += 1;
      path = records[index++] ?? "";
    }
    stats.push({
      path: normalizeGitPath(path),
      additions: addedText === "-" ? 0 : Number.parseInt(addedText, 10) || 0,
      deletions: deletedText === "-" ? 0 : Number.parseInt(deletedText, 10) || 0,
      binary: addedText === "-" || deletedText === "-"
    });
  }
  return stats;
}

async function readGitStatus(projectDir: string): Promise<GitReviewFile[]> {
  const result = await runGitChecked(projectDir, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."]);
  return parseGitPorcelainStatus(result.stdout)
    .filter((file) => isSafeReviewPath(projectDir, file.path))
    .map((file) => file.previousPath && !isSafeReviewPath(projectDir, file.previousPath)
      ? { ...file, previousPath: undefined }
      : file);
}

async function readGitNumstat(projectDir: string, staged: boolean): Promise<GitNumstat[]> {
  const args = ["diff", "--numstat", "-z", "--no-ext-diff", "--relative"];
  if (staged) args.push("--cached");
  args.push("--", ".");
  const result = await runGitChecked(projectDir, args);
  return parseGitNumstat(result.stdout);
}

function mergeNumstats(stats: GitNumstat[]): Map<string, GitNumstat> {
  const merged = new Map<string, GitNumstat>();
  for (const item of stats) {
    const current = merged.get(item.path);
    if (current) {
      current.additions += item.additions;
      current.deletions += item.deletions;
      current.binary ||= item.binary;
    } else {
      merged.set(item.path, { ...item });
    }
  }
  return merged;
}

function countUntrackedTextLines(projectDir: string, path: string, remainingBytes: number): { lines: number; binary: boolean; bytesRead: number } {
  const target = resolveReviewPath(projectDir, path);
  let stats;
  try {
    stats = lstatSync(target);
  } catch {
    return { lines: 0, binary: false, bytesRead: 0 };
  }
  if (!stats.isFile() || stats.size > untrackedCountMaxBytesPerFile || stats.size > remainingBytes) {
    return { lines: 0, binary: false, bytesRead: 0 };
  }
  const data = readFileSync(target);
  if (data.includes(0)) return { lines: 0, binary: true, bytesRead: data.byteLength };
  const text = data.toString("utf8");
  const lines = text.length === 0 ? 0 : text.split(/\r?\n/).length - (text.endsWith("\n") ? 1 : 0);
  return { lines, binary: false, bytesRead: data.byteLength };
}

function createUntrackedDiff(projectDir: string, path: string): string {
  const target = resolveReviewPath(projectDir, path);
  const stats = lstatSync(target);
  if (!stats.isFile()) return `未跟踪项无法作为文本文件预览：${path}`;
  const byteLimit = Math.min(stats.size, reviewDiffMaxBytes + 1);
  const buffer = Buffer.alloc(byteLimit);
  const descriptor = openSync(target, "r");
  let bytesRead = 0;
  try {
    bytesRead = readSync(descriptor, buffer, 0, byteLimit, 0);
  } finally {
    closeSync(descriptor);
  }
  const content = buffer.subarray(0, bytesRead);
  if (content.includes(0)) return `二进制文件无法显示文本差异：${path}`;
  const text = content.toString("utf8");
  const lines = text ? text.split(/\r?\n/) : [];
  if (lines.at(-1) === "") lines.pop();
  const body = lines.map((line) => `+${line}`).join("\n");
  return `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${body}`;
}

function truncateDiff(path: string, content: string): GitReviewDiff {
  let truncated = false;
  let result = content;
  const data = Buffer.from(result, "utf8");
  if (data.byteLength > reviewDiffMaxBytes) {
    result = data.subarray(0, reviewDiffMaxBytes).toString("utf8");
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

async function unstageGitChanges(projectDir: string, file: GitReviewFile | null): Promise<void> {
  if (file && !file.staged) throw new GitReviewError("所选文件没有已暂存改动。");
  const hasHead = await gitHasHead(projectDir);
  if (hasHead) {
    const pathspecs = file?.previousPath ? [file.path, file.previousPath] : [file?.path ?? "."];
    await runGitChecked(projectDir, ["reset", "-q", "HEAD", "--", ...pathspecs]);
    return;
  }
  await runGitChecked(projectDir, ["rm", "-r", "--cached", "--ignore-unmatch", "-q", "--", file?.path ?? "."]);
}

async function revertGitChanges(projectDir: string, files: GitReviewFile[], file: GitReviewFile | null): Promise<void> {
  const selected = file ? [file] : files;
  const tracked = selected.filter((item) => item.status !== "untracked");
  const untracked = selected.filter((item) => item.status === "untracked");
  const untrackedTargets = untracked.map((item) => {
    const target = resolveReviewPath(projectDir, item.path);
    const stats = lstatSync(target);
    if (stats.isDirectory()) throw new GitReviewError(`拒绝递归删除未跟踪目录：${item.path}`);
    return target;
  });
  if (tracked.length > 0) {
    if (!await gitHasHead(projectDir)) throw new GitReviewError("仓库尚无提交，无法恢复到 HEAD。");
    const pathspecs = file
      ? file.previousPath ? [file.path, file.previousPath] : [file.path]
      : ["."];
    await runGitChecked(projectDir, ["restore", "--source=HEAD", "--staged", "--worktree", "--", ...pathspecs]);
  }
  for (const target of untrackedTargets) {
    rmSync(target, { force: true });
  }
}

async function gitHasHead(projectDir: string): Promise<boolean> {
  const result = await runGit(projectDir, ["rev-parse", "--verify", "HEAD"]);
  return result.code === 0;
}

async function assertGitReviewScope(projectDir: string): Promise<void> {
  const ignored = await runGit(projectDir, ["check-ignore", "-q", "--", "."]);
  if (ignored.code === 0) throw new GitReviewError("当前项目目录被上级 Git 仓库忽略。");
}

function findRequestedFile(projectDir: string, files: GitReviewFile[], requestedPath: string): GitReviewFile {
  const path = normalizeRequestedPath(projectDir, requestedPath);
  const file = files.find((candidate) => candidate.path === path);
  if (!file) throw new GitReviewError("文件不在当前 Git 改动列表中。");
  return file;
}

function normalizeRequestedPath(projectDir: string, requestedPath: string): string {
  const target = resolveReviewPath(projectDir, requestedPath);
  return normalizeGitPath(relative(resolve(projectDir), target));
}

function resolveReviewPath(projectDir: string, requestedPath: string): string {
  const path = requestedPath.trim();
  if (!path || isAbsolute(path) || /^[A-Za-z]:[\\/]/.test(path)) throw new GitReviewError("Git 文件路径无效。");
  const projectRoot = resolve(projectDir);
  const target = resolve(projectRoot, path);
  if (!isSameOrInsideDirectory(projectRoot, target) || target === projectRoot) throw new GitReviewError("Git 文件路径越过了项目边界。");
  return target;
}

function isSafeReviewPath(projectDir: string, path: string): boolean {
  const segments = normalizeGitPath(path).split("/").map(segment => segment.toLowerCase());
  const piIndex = segments.indexOf(".pi");
  if (piIndex >= 0 && ["pinory", "sessions", "sessions-trash", "session-index"].includes(segments[piIndex + 1] ?? "")) return false;
  try {
    resolveReviewPath(projectDir, path);
    return true;
  } catch {
    return false;
  }
}

function classifyGitStatus(indexStatus: string, worktreeStatus: string): GitReviewFileStatus {
  const pair = `${indexStatus}${worktreeStatus}`;
  if (pair === "??") return "untracked";
  if (["DD", "AU", "UD", "UA", "DU", "AA", "UU"].includes(pair) || indexStatus === "U" || worktreeStatus === "U") return "conflicted";
  if (indexStatus === "R" || indexStatus === "C" || worktreeStatus === "R" || worktreeStatus === "C") return "renamed";
  if (indexStatus === "D" || worktreeStatus === "D") return "deleted";
  if (indexStatus === "A" || worktreeStatus === "A") return "added";
  return "modified";
}

function normalizeGitPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

export function gitReviewErrorMessage(error: unknown): string | undefined {
  if (error instanceof GitReviewError || error instanceof SecurityAuthorizationError) return error.message;
  if (error instanceof Error && /\bspawn git ENOENT\b/i.test(error.message)) return "当前系统未找到 Git。";
}

async function runGitChecked(projectDir: string, args: string[]): Promise<GitCommandResult> {
  const result = await runGit(projectDir, args);
  if (result.code !== 0) {
    if (/not a git repository/i.test(result.stderr)) throw new GitReviewError("当前工作目录不是 Git 仓库。");
    if (/\bgit: (?:command not found|not found)\b/i.test(result.stderr)) throw new GitReviewError("当前系统未找到 Git。");
    console.warn("Git review command failed", { command: args[0], code: result.code, stderr: result.stderr });
    throw new GitReviewError(`Git 命令失败（${result.code}）。`);
  }
  return result;
}

function runGit(projectDir: string, args: string[]): Promise<GitCommandResult> {
  return runGitThroughSecurity(projectDir, args);
}

async function runGitThroughSecurity(projectDir: string, args: string[]): Promise<GitCommandResult> {
  const cwd = resolve(projectDir);
  const commandArgs = ["-c", "core.quotepath=false", "-c", "status.relativePaths=true", "-C", cwd, ...args];
  const authorization = await authorizeExecutionAsync({
    projectDir: cwd,
    capability: "command-execute",
    source: "rpc",
    operation: "git.review.command",
    resourceKind: "command",
    resource: "git",
    command: "git",
    constraints: {
      cwd,
      roots: [cwd],
      timeoutMs: gitCommandTimeoutMs,
      maxOutputBytes: gitCommandMaxBytes
    }
  });
  const result = await new ExecutionRunner(getSecurityRuntime(cwd).broker).run({
    executable: "git",
    arguments: commandArgs,
    cwd,
    authorization,
    constraints: authorization.result.snapshot.effectiveConstraints
  });
  if (result.timedOut) throw new GitReviewError(`Git 命令等待超过 ${gitCommandTimeoutMs}ms。`);
  if (result.truncated) throw new GitReviewError("Git 命令输出过大，已停止读取。");
  return {
    code: result.code ?? 1,
    stdout: result.stdout,
    stderr: result.stderr
  };
}
