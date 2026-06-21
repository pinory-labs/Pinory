import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  appendChannelRun,
  channelDataDir,
  channelMessageKey,
  markMessageProcessed,
  readProcessedMessageKeys,
  runChannelTextReply
} from "../../../app/core/channel/index.ts";
import {
  feishuCallbackUrl,
  hasFeishuCredentials,
  hasFeishuWebhookCredentials,
  isFeishuUrlVerification,
  normalizeFeishuConfig,
  parseFeishuMessageEvent,
  readFeishuChallenge,
  sendFeishuTextReply,
  unsupportedFeishuMessageText,
  verifyFeishuToken,
  type FeishuConfig,
  type FeishuMessageEvent
} from "./lib/feishu-api.ts";
import { createFeishuWsMonitor, type FeishuWsMonitor } from "./lib/feishu-ws.ts";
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

type WechatConfig = {
  autoStart: boolean;
  replyPrefix: string;
  pollTimeoutMs: number;
  workerTimeoutMs: number;
  sessionPrefix: string;
};

type ChannelsConfig = {
  wechat: WechatConfig;
  feishu: FeishuConfig;
};

type WechatMonitorState = {
  controller: AbortController;
  running: boolean;
  refCount: number;
  signature: string;
};

type FeishuMonitorState = {
  controller?: AbortController;
  server?: Server;
  ws?: FeishuWsMonitor;
  running: boolean;
  refCount: number;
  signature: string;
};

const pluginId = "pi-channels";
const wechatChannelId = "wechat";
const feishuChannelId = "feishu";
const workerEnv = "PI_CHANNELS_WORKER";

const defaultWechatConfig: WechatConfig = {
  autoStart: true,
  replyPrefix: "",
  pollTimeoutMs: 35_000,
  workerTimeoutMs: 300_000,
  sessionPrefix: "wechat"
};

const defaultFeishuConfig: FeishuConfig = {
  autoStart: false,
  baseUrl: "https://open.feishu.cn",
  accountsUrl: "https://accounts.feishu.cn",
  appId: "",
  appSecret: "",
  verificationToken: "",
  callbackHost: "127.0.0.1",
  callbackPort: 30231,
  callbackPath: "/pi-channels/feishu",
  groupPolicy: "ignore",
  replyPrefix: "",
  workerTimeoutMs: 300_000,
  sessionPrefix: "feishu",
  transport: "websocket"
};

const wechatMonitors = new Map<string, WechatMonitorState>();
const feishuMonitors = new Map<string, FeishuMonitorState>();

export default function (pi: ExtensionAPI) {
  pi.on("session_start", async (_event, ctx) => {
    if (process.env[workerEnv]) {
      ctx.ui?.setStatus(pluginId, "通道：worker 模式，不监听");
      return;
    }
    const cwd = ctx.cwd ?? process.cwd();
    const config = loadConfig(cwd);
    const statuses = await Promise.all([
      startWechatChannel(ctx, cwd, config.wechat),
      startFeishuChannel(ctx, cwd, config.feishu)
    ]);
    ctx.ui?.setStatus(pluginId, statuses.filter(Boolean).join(" | ") || "通道：未启动");
  });

  pi.on("session_shutdown", (_event, ctx) => {
    if (process.env[workerEnv]) return;
    const cwd = ctx.cwd ?? process.cwd();
    void stopWechatMonitor(cwd);
    void stopFeishuMonitor(cwd);
  });
}

async function startWechatChannel(ctx: ExtensionContext, cwd: string, config: WechatConfig): Promise<string> {
  if (!config.autoStart) return "微信：未启动";
  const account = readAccount(wechatDataDir(cwd));
  if (!account) return "微信：未绑定";
  const startedMonitor = await startWechatMonitor(ctx, cwd, account, config);
  if (startedMonitor.started) {
    void monitorWechatProject(ctx, cwd, account, config, startedMonitor.monitor).catch((error) => {
      ctx.ui?.setStatus(pluginId, `微信：${error instanceof Error ? error.message : String(error)}`);
    });
  }
  return `微信：监听 ${account.accountId}`;
}

async function startWechatMonitor(
  ctx: ExtensionContext,
  cwd: string,
  account: WechatAccount,
  config: WechatConfig
): Promise<{ monitor: WechatMonitorState; started: boolean }> {
  const key = projectKey(cwd);
  const signature = wechatMonitorSignature(account, config);
  const existing = wechatMonitors.get(key);
  if (existing?.running && existing.signature === signature) {
    existing.refCount += 1;
    ctx.ui?.setStatus(pluginId, `微信：已监听 ${account.accountId}`);
    return { monitor: existing, started: false };
  }
  if (existing) {
    await stopWechatMonitor(cwd, true);
  }
  const monitor: WechatMonitorState = {
    controller: new AbortController(),
    running: true,
    refCount: 1,
    signature
  };
  wechatMonitors.set(key, monitor);
  return { monitor, started: true };
}

async function monitorWechatProject(
  ctx: ExtensionContext,
  cwd: string,
  account: WechatAccount,
  config: WechatConfig,
  monitor: WechatMonitorState
): Promise<void> {
  const dir = wechatDataDir(cwd);
  mkdirSync(dir, { recursive: true });
  let getUpdatesBuf = loadGetUpdatesBuf(dir);
  const processedMessages = readProcessedMessageKeys(dir);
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
        const key = wechatMessageKey(message);
        if (!markMessageProcessed(dir, processedMessages, key)) continue;
        await handleWechatInboundMessage(ctx, cwd, account, config, message, key);
      }
    }
  } finally {
    await ignoreErrors(() => notifyStop(account));
    const key = projectKey(cwd);
    if (wechatMonitors.get(key) === monitor) wechatMonitors.delete(key);
  }
}

async function handleWechatInboundMessage(
  ctx: ExtensionContext,
  cwd: string,
  account: WechatAccount,
  config: WechatConfig,
  message: WechatMessage,
  messageKey: string
): Promise<void> {
  if (message.message_type !== 1) return;
  const from = message.from_user_id?.trim();
  const groupId = message.group_id?.trim();
  if (groupId) {
    appendChannelRun(wechatDataDir(cwd), {
      status: "ignored",
      reason: "group-not-supported",
      accountId: account.accountId,
      from,
      groupId,
      messageKey
    });
    ctx.ui?.setStatus(pluginId, `微信：已忽略群聊 ${groupId}`);
    return;
  }
  const text = extractText(message);
  const mediaKind = detectWechatMediaKind(message);
  if (!from) {
    appendChannelRun(wechatDataDir(cwd), {
      status: "ignored",
      reason: "missing-sender",
      accountId: account.accountId,
      messageKey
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
    appendChannelRun(wechatDataDir(cwd), {
      status: "ignored",
      reason: "media-not-supported",
      accountId: account.accountId,
      from,
      mediaKind,
      messageKey
    });
    ctx.ui?.setStatus(pluginId, `微信：已提示媒体暂不支持 ${from}`);
    return;
  }
  if (!text) {
    appendChannelRun(wechatDataDir(cwd), {
      status: "ignored",
      reason: "empty-message",
      accountId: account.accountId,
      from,
      messageKey
    });
    return;
  }
  ctx.ui?.setStatus(pluginId, `微信：收到 ${from}`);
  const reply = await runWechatReply(cwd, from, text, config);
  if (!reply.trim()) {
    appendChannelRun(wechatDataDir(cwd), {
      status: "ignored",
      reason: "empty-reply",
      accountId: account.accountId,
      from,
      messageKey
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
  appendChannelRun(wechatDataDir(cwd), {
    status: "replied",
    accountId: account.accountId,
    from,
    messageKey,
    inputChars: text.length,
    outputChars: output.length
  });
}

function runWechatReply(cwd: string, from: string, text: string, config: WechatConfig): Promise<string> {
  const prompt = [
    "你正在通过微信官方 channel 回复用户。",
    "请直接输出要发回微信的正文，不要输出通道说明、JSON 或 Markdown 包装。",
    "",
    `微信用户：${from}`,
    "",
    text
  ].join("\n");
  return runChannelTextReply({
    cwd,
    channelId: wechatChannelId,
    participantId: from,
    prompt,
    sessionPrefix: config.sessionPrefix,
    timeoutMs: config.workerTimeoutMs,
    workerEnv
  });
}

async function startFeishuChannel(ctx: ExtensionContext, cwd: string, config: FeishuConfig): Promise<string> {
  if (!config.autoStart) return "飞书：未启动";
  if (!hasFeishuCredentials(config)) return "飞书：未配置";
  try {
    if (config.transport === "webhook") {
      if (!hasFeishuWebhookCredentials(config)) return "飞书：Webhook 未配置";
      const startedMonitor = await startFeishuWebhookMonitor(ctx, cwd, config);
      if (startedMonitor.started) {
        ctx.ui?.setStatus(pluginId, `飞书：Webhook ${feishuCallbackUrl(config)}`);
      }
      return `飞书：Webhook ${config.callbackHost}:${config.callbackPort}`;
    }
    const startedMonitor = await startFeishuWsMonitor(ctx, cwd, config);
    if (startedMonitor.started) {
      ctx.ui?.setStatus(pluginId, "飞书：WebSocket 连接中");
    }
    return "飞书：WebSocket";
  } catch (error) {
    appendChannelRun(feishuDataDir(cwd), {
      status: "error",
      channel: feishuChannelId,
      reason: "listen-failed",
      message: error instanceof Error ? error.message : String(error)
    });
    return `飞书：启动失败`;
  }
}

async function startFeishuWsMonitor(
  ctx: ExtensionContext,
  cwd: string,
  config: FeishuConfig
): Promise<{ monitor: FeishuMonitorState; started: boolean }> {
  const key = projectKey(cwd);
  const signature = feishuMonitorSignature(config);
  const existing = feishuMonitors.get(key);
  if (existing?.running && existing.signature === signature) {
    existing.refCount += 1;
    ctx.ui?.setStatus(pluginId, "飞书：WebSocket 已启动");
    return { monitor: existing, started: false };
  }
  if (existing) {
    await stopFeishuMonitor(cwd, true);
  }

  const controller = new AbortController();
  const ws = createFeishuWsMonitor({
    config,
    signal: controller.signal,
    onStatus: (message) => ctx.ui?.setStatus(pluginId, message),
    onError: (error) => {
      appendChannelRun(feishuDataDir(cwd), {
        status: "error",
        channel: feishuChannelId,
        reason: "websocket-failed",
        message: error.message
      });
      ctx.ui?.setStatus(pluginId, `飞书：${error.message}`);
    },
    onMessage: async (event) => {
      const dir = feishuDataDir(cwd);
      const processedMessages = readProcessedMessageKeys(dir);
      const messageKey = feishuMessageKey(event);
      if (markMessageProcessed(dir, processedMessages, messageKey)) {
        await handleFeishuInboundMessage(ctx, cwd, config, event, messageKey);
      }
    }
  });
  const monitor: FeishuMonitorState = {
    controller,
    ws,
    running: true,
    refCount: 1,
    signature
  };
  feishuMonitors.set(key, monitor);
  void ws.start().catch((error) => {
    appendChannelRun(feishuDataDir(cwd), {
      status: "error",
      channel: feishuChannelId,
      reason: "websocket-start-failed",
      message: error instanceof Error ? error.message : String(error)
    });
    ctx.ui?.setStatus(pluginId, `飞书：${error instanceof Error ? error.message : String(error)}`);
  });
  return { monitor, started: true };
}

async function startFeishuWebhookMonitor(
  ctx: ExtensionContext,
  cwd: string,
  config: FeishuConfig
): Promise<{ monitor: FeishuMonitorState; started: boolean }> {
  const key = projectKey(cwd);
  const signature = feishuMonitorSignature(config);
  const existing = feishuMonitors.get(key);
  if (existing?.running && existing.signature === signature) {
    existing.refCount += 1;
    ctx.ui?.setStatus(pluginId, `飞书：已监听 ${feishuCallbackUrl(config)}`);
    return { monitor: existing, started: false };
  }
  if (existing) {
    await stopFeishuMonitor(cwd, true);
  }

  const server = createServer((request, response) => {
    void handleFeishuHttpRequest(ctx, cwd, config, request, response).catch((error) => {
      appendChannelRun(feishuDataDir(cwd), {
        status: "error",
        channel: feishuChannelId,
        reason: "http-request-failed",
        message: error instanceof Error ? error.message : String(error)
      });
      sendJson(response, 500, { code: 1, msg: error instanceof Error ? error.message : String(error) });
    });
  });

  await listen(server, config.callbackPort, config.callbackHost);
  const state: FeishuMonitorState = {
    server,
    running: true,
    refCount: 1,
    signature
  };
  feishuMonitors.set(key, state);
  return { monitor: state, started: true };
}

async function handleFeishuHttpRequest(
  ctx: ExtensionContext,
  cwd: string,
  config: FeishuConfig,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? `${config.callbackHost}:${config.callbackPort}`}`);
  if (url.pathname !== config.callbackPath) {
    sendJson(response, 404, { code: 1, msg: "not found" });
    return;
  }
  if (request.method === "GET") {
    sendJson(response, 200, { code: 0, msg: "PiAgentUI Feishu channel is listening" });
    return;
  }
  if (request.method !== "POST") {
    sendJson(response, 405, { code: 1, msg: "method not allowed" });
    return;
  }

  const payload = await readHttpJsonBody(request);
  if (!verifyFeishuToken(payload, config.verificationToken)) {
    appendChannelRun(feishuDataDir(cwd), {
      status: "rejected",
      channel: feishuChannelId,
      reason: "bad-token"
    });
    sendJson(response, 403, { code: 1, msg: "bad token" });
    return;
  }

  if (isFeishuUrlVerification(payload)) {
    sendJson(response, 200, { challenge: readFeishuChallenge(payload) });
    return;
  }

  const event = parseFeishuMessageEvent(payload);
  if (!event) {
    appendChannelRun(feishuDataDir(cwd), {
      status: "ignored",
      channel: feishuChannelId,
      reason: "unsupported-event",
      eventType: readNestedString(payload, ["header", "event_type"])
    });
    sendJson(response, 200, { code: 0 });
    return;
  }

  const dir = feishuDataDir(cwd);
  const processedMessages = readProcessedMessageKeys(dir);
  const messageKey = feishuMessageKey(event);
  if (markMessageProcessed(dir, processedMessages, messageKey)) {
    void handleFeishuInboundMessage(ctx, cwd, config, event, messageKey).catch((error) => {
      appendChannelRun(dir, {
        status: "error",
        channel: feishuChannelId,
        reason: "reply-failed",
        messageId: event.messageId,
        message: error instanceof Error ? error.message : String(error)
      });
      ctx.ui?.setStatus(pluginId, `飞书：${error instanceof Error ? error.message : String(error)}`);
    });
  }
  sendJson(response, 200, { code: 0 });
}

async function handleFeishuInboundMessage(
  ctx: ExtensionContext,
  cwd: string,
  config: FeishuConfig,
  event: FeishuMessageEvent,
  messageKey: string
): Promise<void> {
  const dir = feishuDataDir(cwd);
  const groupMessage = event.chatType && event.chatType !== "p2p";
  if (groupMessage && config.groupPolicy !== "reply") {
    if (config.groupPolicy === "notice") {
      await sendFeishuTextReply({
        dataDir: dir,
        config,
        messageId: event.messageId,
        text: "当前飞书通道暂时没有启用群聊回复。"
      });
    }
    appendChannelRun(dir, {
      status: "ignored",
      channel: feishuChannelId,
      reason: "group-not-enabled",
      chatId: event.chatId,
      chatType: event.chatType,
      messageKey
    });
    ctx.ui?.setStatus(pluginId, `飞书：已忽略群聊 ${event.chatId}`);
    return;
  }

  if (event.messageType !== "text") {
    await sendFeishuTextReply({
      dataDir: dir,
      config,
      messageId: event.messageId,
      text: unsupportedFeishuMessageText(event.messageType)
    });
    appendChannelRun(dir, {
      status: "ignored",
      channel: feishuChannelId,
      reason: "media-not-supported",
      messageType: event.messageType,
      senderId: event.senderId,
      chatId: event.chatId,
      messageKey
    });
    ctx.ui?.setStatus(pluginId, `飞书：已提示暂不支持 ${event.messageType}`);
    return;
  }

  if (!event.text.trim()) {
    appendChannelRun(dir, {
      status: "ignored",
      channel: feishuChannelId,
      reason: "empty-message",
      senderId: event.senderId,
      chatId: event.chatId,
      messageKey
    });
    return;
  }

  ctx.ui?.setStatus(pluginId, `飞书：收到 ${event.senderId}`);
  const reply = await runFeishuReply(cwd, event, config);
  if (!reply.trim()) {
    appendChannelRun(dir, {
      status: "ignored",
      channel: feishuChannelId,
      reason: "empty-reply",
      senderId: event.senderId,
      chatId: event.chatId,
      messageKey
    });
    return;
  }
  const output = config.replyPrefix ? `${config.replyPrefix}${reply}` : reply;
  await sendFeishuTextReply({
    dataDir: dir,
    config,
    messageId: event.messageId,
    text: output
  });
  appendChannelRun(dir, {
    status: "replied",
    channel: feishuChannelId,
    senderId: event.senderId,
    chatId: event.chatId,
    chatType: event.chatType,
    messageKey,
    inputChars: event.text.length,
    outputChars: output.length
  });
  ctx.ui?.setStatus(pluginId, `飞书：已回复 ${event.senderId}`);
}

function runFeishuReply(cwd: string, event: FeishuMessageEvent, config: FeishuConfig): Promise<string> {
  const participantId = event.chatType && event.chatType !== "p2p" ? event.chatId : event.senderId;
  const prompt = [
    "你正在通过飞书官方 channel 回复用户。",
    "请直接输出要发回飞书的正文，不要输出通道说明、JSON 或 Markdown 包装。",
    "",
    `飞书用户：${event.senderId}`,
    event.chatType ? `飞书会话类型：${event.chatType}` : "",
    "",
    event.text
  ].filter(Boolean).join("\n");
  return runChannelTextReply({
    cwd,
    channelId: feishuChannelId,
    participantId,
    prompt,
    sessionPrefix: config.sessionPrefix,
    timeoutMs: config.workerTimeoutMs,
    workerEnv
  });
}

async function stopWechatMonitor(cwd: string, force = false): Promise<void> {
  const key = projectKey(cwd);
  const monitor = wechatMonitors.get(key);
  if (!monitor) return;
  if (!force) {
    monitor.refCount -= 1;
    if (monitor.refCount > 0) return;
  }
  monitor.controller.abort();
  monitor.running = false;
  wechatMonitors.delete(key);
}

async function stopFeishuMonitor(cwd: string, force = false): Promise<void> {
  const key = projectKey(cwd);
  const state = feishuMonitors.get(key);
  if (!state) return;
  if (!force) {
    state.refCount -= 1;
    if (state.refCount > 0) return;
  }
  state.running = false;
  feishuMonitors.delete(key);
  state.controller?.abort();
  state.ws?.close();
  if (state.server) await closeServer(state.server);
}

function wechatMonitorSignature(account: WechatAccount, config: WechatConfig): string {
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

function feishuMonitorSignature(config: FeishuConfig): string {
  return JSON.stringify({
    transport: config.transport,
    appId: config.appId,
    appSecret: config.appSecret.slice(-8),
    baseUrl: config.baseUrl,
    verificationToken: config.verificationToken.slice(-8),
    callbackHost: config.callbackHost,
    callbackPort: config.callbackPort,
    callbackPath: config.callbackPath,
    groupPolicy: config.groupPolicy,
    replyPrefix: config.replyPrefix,
    workerTimeoutMs: config.workerTimeoutMs,
    sessionPrefix: config.sessionPrefix
  });
}

function wechatMessageKey(message: WechatMessage): string {
  return channelMessageKey({
    id: message.message_id,
    seq: message.seq,
    fallback: {
      from: message.from_user_id,
      to: message.to_user_id,
      group: message.group_id,
      session: message.session_id,
      type: message.message_type,
      state: message.message_state,
      items: message.item_list
    }
  });
}

function feishuMessageKey(event: FeishuMessageEvent): string {
  return channelMessageKey({
    id: event.eventId || event.messageId,
    fallback: event.raw
  });
}

function detectWechatMediaKind(message: WechatMessage): string {
  for (const item of message.item_list ?? []) {
    if (item.type === 2) return "image";
    if (item.type === 3) return "voice";
    if (item.type === 4) return "file";
    if (item.type === 5) return "video";
  }
  return "";
}

function loadConfig(cwd: string): ChannelsConfig {
  const globalSettings = readSettings(path.join(agentDir(), "settings.json"));
  const projectSettings = readSettings(path.join(cwd, ".pi", "settings.json"));
  return {
    wechat: normalizeWechatConfig({
      ...defaultWechatConfig,
      ...channelConfig(globalSettings, wechatChannelId),
      ...channelConfig(projectSettings, wechatChannelId)
    }),
    feishu: normalizeFeishuConfig({
      ...defaultFeishuConfig,
      ...channelConfig(globalSettings, feishuChannelId),
      ...channelConfig(projectSettings, feishuChannelId)
    }, defaultFeishuConfig)
  };
}

function normalizeWechatConfig(raw: JsonRecord): WechatConfig {
  return {
    autoStart: raw.autoStart !== false,
    replyPrefix: typeof raw.replyPrefix === "string" ? raw.replyPrefix : defaultWechatConfig.replyPrefix,
    pollTimeoutMs: clampInt(raw.pollTimeoutMs, 5000, 120000, defaultWechatConfig.pollTimeoutMs),
    workerTimeoutMs: clampInt(raw.workerTimeoutMs, 30000, 1800000, defaultWechatConfig.workerTimeoutMs),
    sessionPrefix: typeof raw.sessionPrefix === "string" && raw.sessionPrefix.trim()
      ? raw.sessionPrefix.trim()
      : defaultWechatConfig.sessionPrefix
  };
}

function channelConfig(settings: JsonRecord, channelId: string): JsonRecord {
  const plugins = isRecord(settings.plugins) ? settings.plugins : {};
  const entries = isRecord(plugins.entries) ? plugins.entries : {};
  const entry = isRecord(entries[pluginId]) ? entries[pluginId] : {};
  const config = isRecord(entry.config) ? entry.config : {};
  return isRecord(config[channelId]) ? config[channelId] : {};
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

function wechatDataDir(cwd: string): string {
  return channelDataDir(cwd, pluginId, wechatChannelId);
}

function feishuDataDir(cwd: string): string {
  return channelDataDir(cwd, pluginId, feishuChannelId);
}

function agentDir(): string {
  return process.env.PI_CODING_AGENT_DIR || path.join(process.env.HOME || process.cwd(), ".pi", "agent");
}

function projectKey(cwd: string): string {
  return path.resolve(cwd).toLowerCase();
}

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      rejectPromise(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolvePromise();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolvePromise) => {
    server.close(() => resolvePromise());
  });
}

function sendJson(response: ServerResponse, status: number, body: JsonRecord): void {
  if (response.headersSent) return;
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8"
  });
  response.end(JSON.stringify(body));
}

function readHttpJsonBody(request: IncomingMessage): Promise<JsonRecord> {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        rejectPromise(new Error("飞书回调请求体超过 2MB"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        if (!raw) {
          resolvePromise({});
          return;
        }
        const parsed = JSON.parse(raw) as unknown;
        resolvePromise(isRecord(parsed) ? parsed : {});
      } catch (error) {
        rejectPromise(error instanceof Error ? error : new Error(String(error)));
      }
    });
    request.on("error", rejectPromise);
  });
}

function readNestedString(record: JsonRecord, keys: string[]): string {
  let current: unknown = record;
  for (const key of keys) {
    if (!isRecord(current)) return "";
    current = current[key];
  }
  return typeof current === "string" ? current : "";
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
