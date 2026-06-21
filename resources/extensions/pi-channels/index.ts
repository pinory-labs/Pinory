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
  saveFeishuMessageResources,
  sendFeishuTextReply,
  unsupportedFeishuMessageText,
  verifyFeishuToken,
  type FeishuConfig,
  type FeishuMessageEvent,
  type FeishuMessageResourceResult
} from "./lib/feishu-api.ts";
import { createFeishuWsMonitor, type FeishuWsMonitor } from "./lib/feishu-ws.ts";
import {
  extractText,
  getUpdates,
  loadGetUpdatesBuf,
  notifyStart,
  notifyStop,
  readAccount,
  saveWechatMessageResources,
  saveGetUpdatesBuf,
  sendTextMessage,
  type WechatAccount,
  type WechatMessage,
  type WechatMessageResourceResult
} from "./lib/wechat-api.ts";

type JsonRecord = Record<string, unknown>;
type GroupPolicy = "ignore" | "notice" | "reply";
type GroupSessionMode = "group" | "group-user";

type WechatConfig = {
  autoStart: boolean;
  replyPrefix: string;
  groupPolicy: GroupPolicy;
  groupSessionMode: GroupSessionMode;
  allowedGroups: string;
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
  groupPolicy: "ignore",
  groupSessionMode: "group",
  allowedGroups: "",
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
  groupSessionMode: "group",
  allowedGroups: "",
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
  const dir = wechatDataDir(cwd);
  const from = message.from_user_id?.trim();
  const groupId = message.group_id?.trim();
  const text = extractText(message);
  const mediaKind = detectWechatMediaKind(message);
  if (!from) {
    appendChannelRun(dir, {
      status: "ignored",
      reason: "missing-sender",
      accountId: account.accountId,
      messageKey
    });
    return;
  }
  const route = resolveGroupRoute({
    groupId,
    senderId: from,
    policy: config.groupPolicy,
    sessionMode: config.groupSessionMode,
    allowedGroups: config.allowedGroups
  });
  if (route.ignored) {
    if (route.notice) {
      await sendTextMessage({
        account,
        to: groupId || from,
        groupId,
        text: route.notice,
        contextToken: message.context_token,
        runId: randomUUID()
      });
    }
    appendChannelRun(dir, {
      status: "ignored",
      reason: route.reason,
      accountId: account.accountId,
      from,
      groupId,
      messageKey
    });
    ctx.ui?.setStatus(pluginId, groupId ? `微信：已忽略群聊 ${groupId}` : `微信：已忽略 ${from}`);
    return;
  }
  const mediaResources = mediaKind
    ? await collectWechatMessageResources(dir, message)
    : emptyWechatMessageResourceResult();
  const inboundText = wechatInboundText(text, mediaResources);
  if (!inboundText.trim() && mediaKind) {
    await sendTextMessage({
      account,
      to: groupId || from,
      groupId,
      text: wechatMediaUnsupportedText(mediaKind),
      contextToken: message.context_token,
      runId: randomUUID()
    });
    appendChannelRun(dir, {
      status: "ignored",
      reason: "media-not-supported",
      accountId: account.accountId,
      from,
      groupId,
      mediaKind,
      mediaSaved: mediaResources.saved.length,
      mediaFailed: mediaResources.failed.length,
      messageKey
    });
    ctx.ui?.setStatus(pluginId, `微信：已提示媒体无法处理 ${from}`);
    return;
  }
  if (!inboundText.trim()) {
    appendChannelRun(dir, {
      status: "ignored",
      reason: "empty-message",
      accountId: account.accountId,
      from,
      groupId,
      messageKey
    });
    return;
  }
  ctx.ui?.setStatus(pluginId, `微信：收到 ${from}`);
  const reply = await runWechatReply(cwd, {
    senderId: from,
    groupId,
    participantId: route.participantId,
    text: inboundText
  }, config);
  if (!reply.trim()) {
    appendChannelRun(dir, {
      status: "ignored",
      reason: "empty-reply",
      accountId: account.accountId,
      from,
      groupId,
      messageKey
    });
    return;
  }
  const output = config.replyPrefix ? `${config.replyPrefix}${reply}` : reply;
  await sendTextMessage({
    account,
    to: groupId || from,
    groupId,
    text: output,
    contextToken: message.context_token,
    runId: randomUUID()
  });
  ctx.ui?.setStatus(pluginId, `微信：已回复 ${from}`);
  appendChannelRun(dir, {
    status: "replied",
    accountId: account.accountId,
    from,
    groupId,
    participantId: route.participantId,
    messageKey,
    mediaSaved: mediaResources.saved.length,
    mediaFailed: mediaResources.failed.length,
    inputChars: inboundText.length,
    outputChars: output.length
  });
}

function runWechatReply(
  cwd: string,
  message: {
    senderId: string;
    groupId?: string;
    participantId: string;
    text: string;
  },
  config: WechatConfig
): Promise<string> {
  const prompt = [
    "你正在通过微信官方 channel 回复用户。",
    "请直接输出要发回微信的正文，不要输出通道说明、JSON 或 Markdown 包装。",
    "",
    `微信用户：${message.senderId}`,
    message.groupId ? `微信群聊：${message.groupId}` : "",
    "",
    message.text
  ].filter(Boolean).join("\n");
  return runChannelTextReply({
    cwd,
    channelId: wechatChannelId,
    participantId: message.participantId,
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
  const groupMessage = Boolean(event.chatType && event.chatType !== "p2p");
  const route = resolveGroupRoute({
    groupId: groupMessage ? event.chatId : undefined,
    senderId: event.senderId,
    policy: config.groupPolicy,
    sessionMode: config.groupSessionMode,
    allowedGroups: config.allowedGroups
  });
  if (route.ignored) {
    if (route.notice) {
      await sendFeishuTextReply({
        dataDir: dir,
        config,
        messageId: event.messageId,
        text: route.notice
      });
    }
    appendChannelRun(dir, {
      status: "ignored",
      channel: feishuChannelId,
      reason: route.reason,
      senderId: event.senderId,
      chatId: event.chatId,
      chatType: event.chatType,
      messageKey
    });
    ctx.ui?.setStatus(pluginId, `飞书：已忽略群聊 ${event.chatId}`);
    return;
  }

  const mediaResources = event.messageType === "text"
    ? emptyFeishuMessageResourceResult()
    : await collectFeishuMessageResources(dir, config, event);
  const inboundText = feishuInboundText(event.text, mediaResources);

  if (!inboundText.trim() && event.messageType !== "text") {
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
      mediaSaved: mediaResources.saved.length,
      mediaFailed: mediaResources.failed.length,
      messageKey
    });
    ctx.ui?.setStatus(pluginId, `飞书：已提示暂不支持 ${event.messageType}`);
    return;
  }

  if (!inboundText.trim()) {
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
  const reply = await runFeishuReply(cwd, event, route.participantId, inboundText, config);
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
    participantId: route.participantId,
    messageType: event.messageType,
    mediaSaved: mediaResources.saved.length,
    mediaFailed: mediaResources.failed.length,
    messageKey,
    inputChars: inboundText.length,
    outputChars: output.length
  });
  ctx.ui?.setStatus(pluginId, `飞书：已回复 ${event.senderId}`);
}

function runFeishuReply(
  cwd: string,
  event: FeishuMessageEvent,
  participantId: string,
  inboundText: string,
  config: FeishuConfig
): Promise<string> {
  const prompt = [
    "你正在通过飞书官方 channel 回复用户。",
    "请直接输出要发回飞书的正文，不要输出通道说明、JSON 或 Markdown 包装。",
    "",
    `飞书用户：${event.senderId}`,
    event.chatId && event.chatType !== "p2p" ? `飞书群聊：${event.chatId}` : "",
    event.chatType ? `飞书会话类型：${event.chatType}` : "",
    event.messageType !== "text" ? `消息类型：${event.messageType}` : "",
    "",
    inboundText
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

async function collectWechatMessageResources(
  dir: string,
  message: WechatMessage
): Promise<WechatMessageResourceResult> {
  try {
    return await saveWechatMessageResources({ dataDir: dir, message });
  } catch (error) {
    return {
      saved: [],
      failed: [{
        status: "failed",
        resourceType: "file",
        fileName: "",
        message: error instanceof Error ? error.message : String(error)
      }]
    };
  }
}

function emptyWechatMessageResourceResult(): WechatMessageResourceResult {
  return { saved: [], failed: [] };
}

function wechatInboundText(text: string, resources: WechatMessageResourceResult): string {
  const lines = [text.trim()].filter(Boolean);
  for (const item of resources.saved) {
    lines.push(`[已保存${wechatResourceLabel(item.resourceType)}：${item.path}${item.contentType ? `，类型：${item.contentType}` : ""}]`);
  }
  for (const item of resources.failed) {
    lines.push(`[${wechatResourceLabel(item.resourceType)}保存失败：${item.message}]`);
  }
  return lines.join("\n");
}

function wechatResourceLabel(resourceType: string): string {
  if (resourceType === "image") return "图片";
  if (resourceType === "voice") return "语音";
  if (resourceType === "video") return "视频";
  return "文件";
}

async function collectFeishuMessageResources(
  dir: string,
  config: FeishuConfig,
  event: FeishuMessageEvent
): Promise<FeishuMessageResourceResult> {
  try {
    return await saveFeishuMessageResources({ dataDir: dir, config, event });
  } catch (error) {
    return {
      saved: [],
      failed: [{
        status: "failed",
        resourceType: event.messageType,
        fileKey: "",
        fileName: "",
        message: error instanceof Error ? error.message : String(error)
      }]
    };
  }
}

function emptyFeishuMessageResourceResult(): FeishuMessageResourceResult {
  return { saved: [], failed: [] };
}

function feishuInboundText(text: string, resources: FeishuMessageResourceResult): string {
  const lines = [text.trim()].filter(Boolean);
  for (const item of resources.saved) {
    lines.push(`[已保存${item.resourceType}：${item.path}${item.contentType ? `，类型：${item.contentType}` : ""}]`);
  }
  for (const item of resources.failed) {
    lines.push(`[${item.resourceType || "媒体"}保存失败：${item.message}]`);
  }
  return lines.join("\n");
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
    groupPolicy: config.groupPolicy,
    groupSessionMode: config.groupSessionMode,
    allowedGroups: config.allowedGroups,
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
    groupSessionMode: config.groupSessionMode,
    allowedGroups: config.allowedGroups,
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

function wechatMediaUnsupportedText(mediaKind: string): string {
  if (mediaKind === "image") return "当前微信通道已收到图片，但这条消息没有可用的下载参数或保存失败。请用文字补充说明。";
  if (mediaKind === "file") return "当前微信通道已收到文件，但这条消息没有可用的下载参数或保存失败。请用文字补充说明。";
  if (mediaKind === "video") return "当前微信通道已收到视频，但这条消息没有可用的下载参数或保存失败。请用文字补充说明。";
  if (mediaKind === "voice") return "当前微信通道已收到语音，但这条语音没有可用的转文字内容。请改用文字发送。";
  return "当前微信通道收到的消息没有可用文本或下载参数。请改用文字发送。";
}

type GroupRoute = {
  ignored: boolean;
  participantId: string;
  reason?: string;
  notice?: string;
};

function resolveGroupRoute(params: {
  groupId?: string;
  senderId: string;
  policy: GroupPolicy;
  sessionMode: GroupSessionMode;
  allowedGroups: string;
}): GroupRoute {
  if (!params.groupId) {
    return {
      ignored: false,
      participantId: params.senderId
    };
  }
  if (params.policy === "ignore") {
    return {
      ignored: true,
      participantId: groupParticipantId(params.groupId, params.senderId, params.sessionMode),
      reason: "group-ignored"
    };
  }
  if (!groupAllowed(params.allowedGroups, params.groupId)) {
    return {
      ignored: true,
      participantId: groupParticipantId(params.groupId, params.senderId, params.sessionMode),
      reason: "group-not-allowed"
    };
  }
  if (params.policy === "notice") {
    return {
      ignored: true,
      participantId: groupParticipantId(params.groupId, params.senderId, params.sessionMode),
      reason: "group-notice-only",
      notice: "当前项目已收到群聊消息，但没有启用群聊自动回复。"
    };
  }
  return {
    ignored: false,
    participantId: groupParticipantId(params.groupId, params.senderId, params.sessionMode)
  };
}

function groupParticipantId(groupId: string, senderId: string, sessionMode: GroupSessionMode): string {
  return sessionMode === "group-user" ? `group:${groupId}:user:${senderId}` : `group:${groupId}`;
}

function groupAllowed(allowedGroups: string, groupId: string): boolean {
  const allowed = splitList(allowedGroups);
  return allowed.length === 0 || allowed.includes(groupId);
}

function splitList(value: string): string[] {
  return value
    .split(/[\n,，;；]+/g)
    .map((item) => item.trim())
    .filter(Boolean);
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
    groupPolicy: normalizeGroupPolicy(raw.groupPolicy, defaultWechatConfig.groupPolicy),
    groupSessionMode: normalizeGroupSessionMode(raw.groupSessionMode, defaultWechatConfig.groupSessionMode),
    allowedGroups: typeof raw.allowedGroups === "string" ? raw.allowedGroups : defaultWechatConfig.allowedGroups,
    pollTimeoutMs: clampInt(raw.pollTimeoutMs, 5000, 120000, defaultWechatConfig.pollTimeoutMs),
    workerTimeoutMs: clampInt(raw.workerTimeoutMs, 30000, 1800000, defaultWechatConfig.workerTimeoutMs),
    sessionPrefix: typeof raw.sessionPrefix === "string" && raw.sessionPrefix.trim()
      ? raw.sessionPrefix.trim()
      : defaultWechatConfig.sessionPrefix
  };
}

function normalizeGroupPolicy(value: unknown, fallback: GroupPolicy): GroupPolicy {
  if (value === "ignore" || value === "notice" || value === "reply") return value;
  return fallback;
}

function normalizeGroupSessionMode(value: unknown, fallback: GroupSessionMode): GroupSessionMode {
  if (value === "group" || value === "group-user") return value;
  return fallback;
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
