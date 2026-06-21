import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  extractText,
  getUpdates,
  loadGetUpdatesBuf,
  notifyStart,
  notifyStop,
  readAccount,
  saveGetUpdatesBuf,
  sendTextMessage,
  type WechatAccount,
  type WechatMessage
} from "./lib/wechat-api.ts";

type JsonRecord = Record<string, unknown>;

type PluginConfig = {
  autoStart: boolean;
  replyPrefix: string;
  pollTimeoutMs: number;
  workerTimeoutMs: number;
  sessionPrefix: string;
};

type MonitorState = {
  cwd: string;
  controller: AbortController;
  running: boolean;
};

const pluginId = "pi-wechat-official";
const workerEnv = "PI_WECHAT_OFFICIAL_WORKER";
const defaultConfig: PluginConfig = {
  autoStart: true,
  replyPrefix: "",
  pollTimeoutMs: 35_000,
  workerTimeoutMs: 300_000,
  sessionPrefix: "wechat"
};

let currentMonitor: MonitorState | null = null;

export default function (pi: ExtensionAPI) {
  pi.on("session_start", async (_event, ctx) => {
    if (process.env[workerEnv]) {
      ctx.ui?.setStatus(pluginId, "微信：worker 模式，不监听");
      return;
    }
    await stopMonitor();
    const cwd = ctx.cwd ?? process.cwd();
    const config = loadConfig(cwd);
    if (!config.autoStart) {
      ctx.ui?.setStatus(pluginId, "微信：未启动");
      return;
    }
    const account = readAccount(dataDir(cwd));
    if (!account) {
      ctx.ui?.setStatus(pluginId, "微信：未绑定");
      return;
    }
    currentMonitor = {
      cwd,
      controller: new AbortController(),
      running: true
    };
    ctx.ui?.setStatus(pluginId, `微信：监听 ${account.accountId}`);
    void monitorProject(ctx, cwd, account, config, currentMonitor.controller).catch((error) => {
      ctx.ui?.setStatus(pluginId, `微信：${error instanceof Error ? error.message : String(error)}`);
    });
  });

  pi.on("session_shutdown", () => {
    void stopMonitor();
  });
}

async function monitorProject(
  ctx: ExtensionContext,
  cwd: string,
  account: WechatAccount,
  config: PluginConfig,
  controller: AbortController
): Promise<void> {
  const dir = dataDir(cwd);
  mkdirSync(dir, { recursive: true });
  let getUpdatesBuf = loadGetUpdatesBuf(dir);
  await ignoreErrors(() => notifyStart(account));
  try {
    while (!controller.signal.aborted) {
      const response = await getUpdates({
        account,
        getUpdatesBuf,
        timeoutMs: config.pollTimeoutMs,
        signal: controller.signal
      });
      if (response.get_updates_buf) {
        getUpdatesBuf = response.get_updates_buf;
        saveGetUpdatesBuf(dir, getUpdatesBuf);
      }
      if ((response.ret !== undefined && response.ret !== 0) || (response.errcode !== undefined && response.errcode !== 0)) {
        throw new Error(response.errmsg || `微信轮询失败：${response.errcode ?? response.ret}`);
      }
      for (const message of response.msgs ?? []) {
        await handleInboundMessage(ctx, cwd, account, config, message);
      }
    }
  } finally {
    await ignoreErrors(() => notifyStop(account));
    if (currentMonitor?.cwd === cwd) currentMonitor = null;
  }
}

async function handleInboundMessage(
  ctx: ExtensionContext,
  cwd: string,
  account: WechatAccount,
  config: PluginConfig,
  message: WechatMessage
): Promise<void> {
  if (message.message_type !== 1) return;
  const from = message.from_user_id?.trim();
  const text = extractText(message);
  if (!from || !text) return;
  ctx.ui?.setStatus(pluginId, `微信：收到 ${from}`);
  const reply = await runHeadlessReply(cwd, from, text, config);
  if (!reply.trim()) return;
  const output = config.replyPrefix ? `${config.replyPrefix}${reply}` : reply;
  await sendTextMessage({
    account,
    to: from,
    text: output,
    contextToken: message.context_token,
    runId: randomUUID()
  });
  ctx.ui?.setStatus(pluginId, `微信：已回复 ${from}`);
}

function runHeadlessReply(cwd: string, from: string, text: string, config: PluginConfig): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const cli = piCliPath();
    if (!existsSync(cli)) {
      rejectPromise(new Error("PiAgent CLI 不存在"));
      return;
    }
    const prompt = [
      "你正在通过微信官方 channel 回复用户。",
      "请直接输出要发回微信的正文，不要输出通道说明、JSON 或 Markdown 包装。",
      "",
      `微信用户：${from}`,
      "",
      text
    ].join("\n");
    const sessionId = `${config.sessionPrefix}-${safeId(projectKey(cwd))}-${safeId(from)}`;
    const child = spawn(process.execPath, [cli, "--print", "--mode", "text", "--session-id", sessionId, prompt], {
      cwd,
      env: {
        ...process.env,
        [workerEnv]: "1",
        PI_CODING_AGENT_DIR: agentDir(),
        PI_CODING_AGENT_SESSION_DIR: path.join(agentDir(), "sessions"),
        PI_PACKAGE_DIR: path.dirname(path.dirname(cli)),
        PI_OFFLINE: process.env.PI_OFFLINE ?? "1",
        PI_SKIP_VERSION_CHECK: process.env.PI_SKIP_VERSION_CHECK ?? "1",
        FORCE_COLOR: "0"
      },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), config.workerTimeoutMs);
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
      rejectPromise(new Error((stderr || stdout).slice(-1000) || `微信回复 worker 退出：${code}`));
    });
  });
}

async function stopMonitor(): Promise<void> {
  if (!currentMonitor) return;
  currentMonitor.controller.abort();
  currentMonitor.running = false;
  currentMonitor = null;
}

function loadConfig(cwd: string): PluginConfig {
  const globalSettings = readSettings(path.join(agentDir(), "settings.json"));
  const projectSettings = readSettings(path.join(cwd, ".pi", "settings.json"));
  return normalizeConfig({
    ...defaultConfig,
    ...pluginConfig(globalSettings),
    ...pluginConfig(projectSettings)
  });
}

function normalizeConfig(raw: JsonRecord): PluginConfig {
  return {
    autoStart: raw.autoStart !== false,
    replyPrefix: typeof raw.replyPrefix === "string" ? raw.replyPrefix : defaultConfig.replyPrefix,
    pollTimeoutMs: clampInt(raw.pollTimeoutMs, 5000, 120000, defaultConfig.pollTimeoutMs),
    workerTimeoutMs: clampInt(raw.workerTimeoutMs, 30000, 1800000, defaultConfig.workerTimeoutMs),
    sessionPrefix: typeof raw.sessionPrefix === "string" && raw.sessionPrefix.trim()
      ? raw.sessionPrefix.trim()
      : defaultConfig.sessionPrefix
  };
}

function pluginConfig(settings: JsonRecord): JsonRecord {
  const plugins = isRecord(settings.plugins) ? settings.plugins : {};
  const entries = isRecord(plugins.entries) ? plugins.entries : {};
  const entry = isRecord(entries[pluginId]) ? entries[pluginId] : {};
  return isRecord(entry.config) ? entry.config : {};
}

function readSettings(filePath: string): JsonRecord {
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function dataDir(cwd: string): string {
  return path.join(cwd, ".pi", "data", pluginId);
}

function agentDir(): string {
  return process.env.PI_CODING_AGENT_DIR || path.join(process.env.HOME || process.cwd(), ".pi", "agent");
}

function piCliPath(): string {
  const packageDir = process.env.PI_PACKAGE_DIR || path.join(process.cwd(), "node_modules", "@earendil-works", "pi-coding-agent");
  return path.join(packageDir, "dist", "cli.js");
}

function projectKey(cwd: string): string {
  return createHash("sha1").update(path.resolve(cwd).toLowerCase()).digest("hex").slice(0, 10);
}

function safeId(value: string): string {
  return value.replace(/[^a-zA-Z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "default";
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function ignoreErrors(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch {
    // Best effort lifecycle notice only.
  }
}
