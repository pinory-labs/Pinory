import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  refCount: number;
  signature: string;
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

const projectMonitors = new Map<string, MonitorState>();

export default function (pi: ExtensionAPI) {
  pi.on("session_start", async (_event, ctx) => {
    if (process.env[workerEnv]) {
      ctx.ui?.setStatus(pluginId, "微信：worker 模式，不监听");
      return;
    }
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
    const startedMonitor = await startMonitor(ctx, cwd, account, config);
    ctx.ui?.setStatus(pluginId, `微信：监听 ${account.accountId}`);
    if (startedMonitor.started) {
      void monitorProject(ctx, cwd, account, config, startedMonitor.monitor).catch((error) => {
        ctx.ui?.setStatus(pluginId, `微信：${error instanceof Error ? error.message : String(error)}`);
      });
    }
  });

  pi.on("session_shutdown", (_event, ctx) => {
    if (process.env[workerEnv]) return;
    void stopMonitor(ctx.cwd ?? process.cwd());
  });
}

async function startMonitor(
  ctx: ExtensionContext,
  cwd: string,
  account: WechatAccount,
  config: PluginConfig
): Promise<{ monitor: MonitorState; started: boolean }> {
  const key = monitorKey(cwd);
  const signature = monitorSignature(account, config);
  const existing = projectMonitors.get(key);
  if (existing?.running && existing.signature === signature) {
    existing.refCount += 1;
    ctx.ui?.setStatus(pluginId, `微信：已监听 ${account.accountId}`);
    return { monitor: existing, started: false };
  }
  if (existing) {
    await stopMonitor(cwd, true);
  }
  const monitor: MonitorState = {
    cwd,
    controller: new AbortController(),
    running: true,
    refCount: 1,
    signature
  };
  projectMonitors.set(key, monitor);
  return { monitor, started: true };
}

async function monitorProject(
  ctx: ExtensionContext,
  cwd: string,
  account: WechatAccount,
  config: PluginConfig,
  monitor: MonitorState
): Promise<void> {
  const dir = dataDir(cwd);
  mkdirSync(dir, { recursive: true });
  let getUpdatesBuf = loadGetUpdatesBuf(dir);
  const processedMessages = loadProcessedMessages(dir);
  await ignoreErrors(() => notifyStart(account));
  try {
    while (!monitor.controller.signal.aborted) {
      const response = await getUpdates({
        account,
        getUpdatesBuf,
        timeoutMs: config.pollTimeoutMs,
        signal: monitor.controller.signal
      });
      if (response.get_updates_buf) {
        getUpdatesBuf = response.get_updates_buf;
        saveGetUpdatesBuf(dir, getUpdatesBuf);
      }
      if ((response.ret !== undefined && response.ret !== 0) || (response.errcode !== undefined && response.errcode !== 0)) {
        throw new Error(response.errmsg || `微信轮询失败：${response.errcode ?? response.ret}`);
      }
      for (const message of response.msgs ?? []) {
        if (!markMessageProcessed(dir, processedMessages, message)) continue;
        await handleInboundMessage(ctx, cwd, account, config, message);
      }
    }
  } finally {
    await ignoreErrors(() => notifyStop(account));
    const key = monitorKey(cwd);
    if (projectMonitors.get(key) === monitor) projectMonitors.delete(key);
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
  const groupId = message.group_id?.trim();
  if (groupId) {
    appendRun(dataDir(cwd), {
      status: "ignored",
      reason: "group-not-supported",
      accountId: account.accountId,
      from,
      groupId,
      messageKey: messageKey(message)
    });
    ctx.ui?.setStatus(pluginId, `微信：已忽略群聊 ${groupId}`);
    return;
  }
  const text = extractText(message);
  const mediaKind = detectMediaKind(message);
  if (!from) {
    appendRun(dataDir(cwd), {
      status: "ignored",
      reason: "missing-sender",
      accountId: account.accountId,
      messageKey: messageKey(message)
    });
    return;
  }
  if (!text && mediaKind) {
    await sendTextMessage({
      account,
      to: from,
      text: "当前微信通道暂时只支持文字消息，图片、语音、文件和视频会在后续版本支持。",
      contextToken: message.context_token,
      runId: randomUUID()
    });
    appendRun(dataDir(cwd), {
      status: "ignored",
      reason: "media-not-supported",
      accountId: account.accountId,
      from,
      mediaKind,
      messageKey: messageKey(message)
    });
    ctx.ui?.setStatus(pluginId, `微信：已提示媒体暂不支持 ${from}`);
    return;
  }
  if (!text) {
    appendRun(dataDir(cwd), {
      status: "ignored",
      reason: "empty-message",
      accountId: account.accountId,
      from,
      messageKey: messageKey(message)
    });
    return;
  }
  ctx.ui?.setStatus(pluginId, `微信：收到 ${from}`);
  const reply = await runHeadlessReply(cwd, from, text, config);
  if (!reply.trim()) {
    appendRun(dataDir(cwd), {
      status: "ignored",
      reason: "empty-reply",
      accountId: account.accountId,
      from,
      messageKey: messageKey(message)
    });
    return;
  }
  const output = config.replyPrefix ? `${config.replyPrefix}${reply}` : reply;
  await sendTextMessage({
    account,
    to: from,
    text: output,
    contextToken: message.context_token,
    runId: randomUUID()
  });
  ctx.ui?.setStatus(pluginId, `微信：已回复 ${from}`);
  appendRun(dataDir(cwd), {
    status: "replied",
    accountId: account.accountId,
    from,
    messageKey: messageKey(message),
    inputChars: text.length,
    outputChars: output.length
  });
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

async function stopMonitor(cwd: string, force = false): Promise<void> {
  const key = monitorKey(cwd);
  const monitor = projectMonitors.get(key);
  if (!monitor) return;
  if (!force) {
    monitor.refCount -= 1;
    if (monitor.refCount > 0) return;
  }
  monitor.controller.abort();
  monitor.running = false;
  projectMonitors.delete(key);
}

function monitorKey(cwd: string): string {
  return path.resolve(cwd).toLowerCase();
}

function monitorSignature(account: WechatAccount, config: PluginConfig): string {
  return JSON.stringify({
    accountId: account.accountId,
    token: account.token.slice(-8),
    baseUrl: account.baseUrl,
    autoStart: config.autoStart,
    replyPrefix: config.replyPrefix,
    pollTimeoutMs: config.pollTimeoutMs,
    workerTimeoutMs: config.workerTimeoutMs,
    sessionPrefix: config.sessionPrefix
  });
}

function loadProcessedMessages(dir: string): Set<string> {
  const parsed = readJsonFile<string[]>(path.join(dir, "processed-messages.json"));
  return new Set(Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : []);
}

function markMessageProcessed(dir: string, processed: Set<string>, message: WechatMessage): boolean {
  const key = messageKey(message);
  if (processed.has(key)) return false;
  processed.add(key);
  while (processed.size > 500) {
    const oldest = processed.values().next().value as string | undefined;
    if (!oldest) break;
    processed.delete(oldest);
  }
  writeFileSync(path.join(dir, "processed-messages.json"), `${JSON.stringify([...processed], null, 2)}\n`, "utf8");
  return true;
}

function messageKey(message: WechatMessage): string {
  if (message.message_id !== undefined) return `id:${message.message_id}`;
  if (message.seq !== undefined) return `seq:${message.seq}`;
  return `hash:${createHash("sha1").update(JSON.stringify({
    from: message.from_user_id,
    to: message.to_user_id,
    group: message.group_id,
    session: message.session_id,
    type: message.message_type,
    state: message.message_state,
    items: message.item_list
  })).digest("hex")}`;
}

function detectMediaKind(message: WechatMessage): string {
  for (const item of message.item_list ?? []) {
    if (item.type === 2) return "image";
    if (item.type === 3) return "voice";
    if (item.type === 4) return "file";
    if (item.type === 5) return "video";
  }
  return "";
}

function appendRun(dir: string, run: JsonRecord): void {
  mkdirSync(dir, { recursive: true });
  appendFileSync(path.join(dir, "runs.jsonl"), `${JSON.stringify({
    createdAt: new Date().toISOString(),
    ...run
  })}\n`, "utf8");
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

function readJsonFile<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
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
