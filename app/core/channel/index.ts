import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  agentDir,
  appHomeDir,
  piCli,
  piPackageDir,
  resourcesDir,
  runtimeGitDir,
  runtimeNodeDir,
  sessionDir
} from "../paths.ts";

export type ChannelRunRecord = Record<string, unknown>;

export type ChannelTextReplyOptions = {
  cwd: string;
  channelId: string;
  participantId: string;
  prompt: string;
  timeoutMs: number;
  sessionPrefix?: string;
  workerEnv?: string;
};

export function channelDataDir(cwd: string, pluginId: string, channelId: string): string {
  return path.join(cwd, ".pi", "data", pluginId, safeId(channelId));
}

export function readProcessedMessageKeys(dir: string): Set<string> {
  const parsed = readJsonFile<string[]>(path.join(dir, "processed-messages.json"));
  return new Set(Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : []);
}

export function markMessageProcessed(dir: string, processed: Set<string>, key: string): boolean {
  if (processed.has(key)) return false;
  processed.add(key);
  while (processed.size > 500) {
    const oldest = processed.values().next().value as string | undefined;
    if (!oldest) break;
    processed.delete(oldest);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "processed-messages.json"), `${JSON.stringify([...processed], null, 2)}\n`, "utf8");
  return true;
}

export function channelMessageKey(params: {
  id?: string | number;
  seq?: string | number;
  fallback: unknown;
}): string {
  if (params.id !== undefined) return `id:${params.id}`;
  if (params.seq !== undefined) return `seq:${params.seq}`;
  return `hash:${createHash("sha1").update(JSON.stringify(params.fallback)).digest("hex")}`;
}

export function appendChannelRun(dir: string, run: ChannelRunRecord): void {
  mkdirSync(dir, { recursive: true });
  appendFileSync(path.join(dir, "runs.jsonl"), `${JSON.stringify({
    createdAt: new Date().toISOString(),
    ...run
  })}\n`, "utf8");
}

export function runChannelTextReply(options: ChannelTextReplyOptions): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const cli = resolvePiCli();
    if (!existsSync(cli)) {
      rejectPromise(new Error("PiAgent CLI 不存在"));
      return;
    }

    const sessionId = channelSessionId({
      cwd: options.cwd,
      channelId: options.channelId,
      participantId: options.participantId,
      sessionPrefix: options.sessionPrefix
    });
    const child = spawn(process.execPath, [cli, "--print", "--mode", "text", "--session-id", sessionId, options.prompt], {
      cwd: options.cwd,
      env: channelWorkerEnv(options.workerEnv),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), options.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      rejectPromise(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolvePromise(stdout.trim());
        return;
      }
      rejectPromise(new Error((stderr || stdout).slice(-1000) || `channel 回复 worker 退出：${code}`));
    });
  });
}

export function channelSessionId(params: {
  cwd: string;
  channelId: string;
  participantId: string;
  sessionPrefix?: string;
}): string {
  const prefix = params.sessionPrefix?.trim() || params.channelId;
  return `${safeId(prefix)}-${projectKey(params.cwd)}-${safeId(params.participantId)}`;
}

function channelWorkerEnv(workerEnv: string | undefined): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...(workerEnv ? { [workerEnv]: "1" } : {}),
    PATH: [
      runtimeNodeDir,
      path.join(runtimeGitDir, "bin"),
      path.join(runtimeGitDir, "cmd"),
      path.join(runtimeGitDir, "usr", "bin"),
      process.env.PATH ?? ""
    ].join(";"),
    HOME: process.env.HOME || appHomeDir,
    USERPROFILE: process.env.USERPROFILE || appHomeDir,
    PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR || agentDir,
    PI_CODING_AGENT_SESSION_DIR: process.env.PI_CODING_AGENT_SESSION_DIR || sessionDir,
    PI_PACKAGE_DIR: process.env.PI_PACKAGE_DIR || piPackageDir,
    PIAGENTUI_RESOURCES_DIR: process.env.PIAGENTUI_RESOURCES_DIR || resourcesDir,
    PIAGENTUI_MEMPALACE_COMMAND:
      process.env.PIAGENTUI_MEMPALACE_COMMAND || path.join(resourcesDir, "apps", "mempalace", "Scripts", "mempalace.exe"),
    PI_OFFLINE: process.env.PI_OFFLINE ?? "1",
    PI_SKIP_VERSION_CHECK: process.env.PI_SKIP_VERSION_CHECK ?? "1",
    FORCE_COLOR: "0"
  };
}

function resolvePiCli(): string {
  const packageDir = process.env.PI_PACKAGE_DIR || piPackageDir;
  return process.env.PI_PACKAGE_DIR ? path.join(packageDir, "dist", "cli.js") : piCli;
}

function projectKey(cwd: string): string {
  return createHash("sha1").update(path.resolve(cwd).toLowerCase()).digest("hex").slice(0, 10);
}

function safeId(value: string): string {
  return value.replace(/[^a-zA-Z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "default";
}

function readJsonFile<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}
