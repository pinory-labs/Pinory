import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, readdirSync, unlinkSync, renameSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  getPinoryHostApi,
  type BackgroundServiceHandle,
  type BackgroundServiceStopReason,
  type BackgroundAccountBinding,
  type ExtensionServerApiRequest,
  type ChannelAttachment,
  type ChannelNotificationTarget,
  type ChannelNotifyResult,
  type ChannelSlashCommand
} from "../../extension-runtime/pinory-host.ts";
import {
  hasFeishuCredentials,
  hasFeishuWebhookCredentials,
  isFeishuUrlVerification,
  normalizeFeishuConfig,
  parseFeishuMessageEvent,
  readFeishuChallenge,
  saveFeishuMessageResources,
  sendFeishuMessage,
  sendFeishuReply,
  sendFeishuTextReply,
  unsupportedFeishuMessageText,
  verifyFeishuToken,
  type FeishuConfig,
  type FeishuMessageEvent,
  type FeishuMessageResourceResult
} from "./lib/feishu-api.ts";
import type { FeishuWsMonitor } from "./lib/feishu-ws.ts";
import { credentialsKey, directChannels, directConfig, identify, isDirectChannel, listenDirect, ready, sendDirect,
  type DirectChannel, type DirectConfig, type DirectMessage } from "./lib/direct-channels.ts";
import {
  extractText,
  getUpdates,
  loadGetUpdatesBuf,
  notifyStart,
  notifyStop,
  readAccount,
  saveWechatMessageResources,
  saveGetUpdatesBuf,
  sendWechatMessage,
  sendTextMessage,
  type WechatAccount,
  type WechatMessage,
  type WechatMessageResourceResult
} from "./lib/wechat-api.ts";

type JsonRecord = Record<string, unknown>;
type GroupPolicy = "ignore" | "notice" | "reply";
type GroupSessionMode = "group" | "group-user";
type ChannelModelConfig = {
  primary: string;
  fallbacks: string;
};

type WechatConfig = {
  autoStart: boolean;
  replyPrefix: string;
  groupPolicy: GroupPolicy;
  groupSessionMode: GroupSessionMode;
  allowedGroups: string;
  pollTimeoutMs: number;
  workerTimeoutMs: number;
  sessionPrefix: string;
  model: ChannelModelConfig;
};

type ChannelsConfig = {
  wechat: WechatConfig;
  feishu: FeishuConfig;
} & Record<DirectChannel, DirectConfig>;

type WechatMonitorState = {
  binding: BackgroundAccountBinding;
  controller: AbortController;
  running: boolean;
  signature: string;
};

type FeishuMonitorState = {
  binding: BackgroundAccountBinding;
  controller?: AbortController;
  server?: Server;
  ws?: FeishuWsMonitor;
  startTimer?: ReturnType<typeof setTimeout>;
  startTask?: Promise<void>;
  running: boolean;
  signature: string;
};

const pluginId = "pi-channels";
const wechatChannelId = "wechat";
const feishuChannelId = "feishu";
const workerEnv = "PI_CHANNELS_WORKER";
const genericWorkerEnv = "PINORY_CHANNEL_WORKER";
const wechatMonitorRetryBaseMs = 1000;
const wechatMonitorRetryMaxMs = 30000;
type InboundWork = { channel: "wechat" | "feishu" | DirectChannel; messageKey: string; account: BackgroundAccountBinding; message: WechatMessage | FeishuMessageEvent | DirectMessage };
const inboxDir = (cwd: string) => path.join(getPinoryHostApi(pluginId, cwd).data.default!, "inbox");
const inboundId = (channel: string, key: string) => createHash("sha256").update(`${channel}:${key}`).digest("hex");
async function registerInbound(cwd: string, id: string, work: InboundWork) {
  await getPinoryHostApi(pluginId, cwd).background.schedule({ serviceId: "inbound", planId: id, dueAt: Date.now(),
    payload: { id }, account: work.account, resourceKey: `inbound:${projectKey(cwd)}` });
}
export async function queueInbound(cwd: string, work: InboundWork): Promise<void> {
  const dir = inboxDir(cwd), id = inboundId(work.channel, work.messageKey), file = path.join(dir, `${id}.json`);
  mkdirSync(dir, { recursive: true });
  const files = readdirSync(dir).filter(name => /^[a-f0-9]{64}\.json$/.test(name));
  if (!existsSync(file) && (files.length >= 1000 || files.reduce((size, name) => size + statSync(path.join(dir, name)).size, 0) > 16 * 1024 * 1024)) throw new Error("Channel inbox is full");
  const text = JSON.stringify(work); if (Buffer.byteLength(text) > 256 * 1024) throw new Error("Channel message is too large");
  try { writeFileSync(file, text, { flag: "wx" }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  await registerInbound(cwd, id, work);
}
export async function registerChannelInbox(request: ExtensionServerApiRequest): Promise<void> {
  const cwd = request.context.projectDir, dir = inboxDir(cwd); if (!existsSync(dir)) return;
  for (const file of readdirSync(dir).filter(name => /^[a-f0-9]{64}\.json$/.test(name))) {
    try {
      const work = JSON.parse(readFileSync(path.join(dir, file), "utf8")) as InboundWork;
      if (!inboundAccountMatches(cwd, work)) { rejectInbound(dir, file); continue; }
      await registerInbound(cwd, file.slice(0, -5), work);
    }
    catch (error) { channelApi(cwd).appendRun(dir, { status: "error", reason: "inbox-registration-failed", message: String(error) }); }
  }
}
export async function runChannelInbound(request: ExtensionServerApiRequest) {
  const cwd = request.context.projectDir, id = (request.body.payload as { id?: string })?.id;
  if (!id || !/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid channel event");
  const file = path.join(inboxDir(cwd), `${id}.json`);
  if (!existsSync(file)) return;
  const work = JSON.parse(readFileSync(file, "utf8")) as InboundWork;
  request.signal?.throwIfAborted();
  try {
    const dir = channelApi(cwd).dataDir(cwd,pluginId,work.channel);
    if (isDirectChannel(work.channel) && !inboundAccountMatches(cwd,work)) return;
    if (!channelApi(cwd).claimMessage(dir, work.messageKey)) return;
    const config = loadConfig(cwd);
    if (work.channel === "wechat") {
      const account = readAccount(dir);
      if (!account || (account.rawAccountId || account.accountId) !== work.account.accountId) throw new Error("Wechat account has changed");
      await handleWechatInboundMessage(cwd, account, config.wechat, work.message as WechatMessage, work.messageKey);
    } else if (isDirectChannel(work.channel)) {
      const id = work.channel, m = work.message as DirectMessage, c = config[id];
      const participantId = `${work.account.accountId}:${m.user}`;
      const reply = await channelApi(cwd).runReply({ cwd,channelId:id,participantId,prompt:m.text,sessionPrefix:id,
        systemPrompt:`Reply to this ${id} direct message with plain text. This channel cannot deliver files.`,
        timeoutMs:300000,workerEnv });
      request.signal?.throwIfAborted();
      if (!inboundAccountMatches(cwd,work)) return;
      const text = [reply.text, reply.attachments.length ? "File delivery is unavailable on this channel." : ""].filter(Boolean).join("\n");
      await sendDirect(id,c,m.chat,text);
      channelApi(cwd).writeNotificationTarget(dir,{pluginId,channelId:id,targetId:m.chat,participantId,updatedAt:new Date().toISOString()});
    } else {
      if (config.feishu.appId !== work.account.accountId) throw new Error("Feishu account has changed");
      await handleFeishuInboundMessage(cwd, config.feishu, work.message as FeishuMessageEvent, work.messageKey);
    }
  } catch (error) {
    channelApi(cwd).appendRun(inboxDir(cwd), { status: "error", reason: "inbound-failed", messageKey: work.messageKey, message: String(error) }); throw error;
  } finally {
      try { unlinkSync(file); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
}
function inboundAccountMatches(cwd: string, work: InboundWork) {
  if (isDirectChannel(work.channel)) {
    const c = loadConfig(cwd)[work.channel], identity = directIdentity(cwd,work.channel,c);
    return !!identity && ready(work.channel,c) && work.account?.namespace === work.channel && work.account.accountId === identity
      && c.allowedUsers.includes((work.message as DirectMessage).user);
  }
  if (work.channel === "wechat") {
    const account = readAccount(wechatDataDir(cwd));
    return Boolean(account && (account.rawAccountId || account.accountId) === work.account?.accountId
      && `wechat:${new URL(account.baseUrl).host}` === work.account.namespace);
  }
  const config = loadConfig(cwd).feishu;
  return work.channel === "feishu" && config.appId === work.account?.accountId && `feishu:${new URL(config.baseUrl).host}` === work.account.namespace;
}
function rejectInbound(dir: string, file: string) {
  // Keep a bounded local diagnostic sample, never resubmit another account's work.
  const rejected = path.join(dir, "rejected"); mkdirSync(rejected, { recursive: true });
  renameSync(path.join(dir, file), path.join(rejected, file));
  const files = readdirSync(rejected).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).sort((a,b)=>statSync(path.join(rejected,b)).mtimeMs-statSync(path.join(rejected,a)).mtimeMs);
  let bytes = 0;
  for (const [index, name] of files.entries()) { bytes += statSync(path.join(rejected,name)).size; if (index >= 100 || bytes > 1024*1024) unlinkSync(path.join(rejected,name)); }
}
const bindingFile = (cwd: string) => path.join(getPinoryHostApi(pluginId, cwd).data.default!, "receiver-bindings.json");
function receiverBindings(cwd: string): BackgroundAccountBinding[] {
  const file = bindingFile(cwd); return existsSync(file) ? JSON.parse(readFileSync(file,"utf8")) : [];
}
async function bindReceiver(cwd: string, namespace: string, accountId: string) {
  const binding = await getPinoryHostApi(pluginId,cwd).background.bindAccount({namespace,accountId});
  const values = receiverBindings(cwd).filter(item=>item.namespace!==namespace || item.accountId!==accountId);
  values.push(binding); writeFileSync(bindingFile(cwd),JSON.stringify(values)); return binding;
}
async function releaseReplacedAccounts(cwd: string, config: ChannelsConfig) {
  const account=readAccount(wechatDataDir(cwd));
  const expected=[...(account?[{namespace:`wechat:${new URL(account.baseUrl).host}`,accountId:account.rawAccountId||account.accountId}]:[]),
    ...(config.feishu.appId?[{namespace:`feishu:${new URL(config.feishu.baseUrl).host}`,accountId:config.feishu.appId}]:[]),
    ...directChannels.filter(id=>ready(id,config[id])).map(id=>({namespace:id,accountId:directIdentity(cwd,id,config[id])}))];
  const kept: BackgroundAccountBinding[]=[];
  for(const binding of receiverBindings(cwd)) {
    if(expected.some(item=>item.namespace===binding.namespace&&item.accountId===binding.accountId)) kept.push(binding);
    else await getPinoryHostApi(pluginId,cwd).background.unbindAccount(binding);
  }
  writeFileSync(bindingFile(cwd),JSON.stringify(kept));
}

const defaultChannelModelConfig: ChannelModelConfig = {
  primary: "",
  fallbacks: ""
};

const defaultWechatConfig: WechatConfig = {
  autoStart: true,
  replyPrefix: "",
  groupPolicy: "ignore",
  groupSessionMode: "group",
  allowedGroups: "",
  pollTimeoutMs: 35_000,
  workerTimeoutMs: 300_000,
  sessionPrefix: "wechat",
  model: { ...defaultChannelModelConfig }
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
  transport: "websocket",
  model: { ...defaultChannelModelConfig }
};

declare global {
  var __pinoryChannelWechatMonitors: Map<string, WechatMonitorState> | undefined;
  var __pinoryChannelFeishuMonitors: Map<string, FeishuMonitorState> | undefined;
}

function wechatMonitorRegistry(): Map<string, WechatMonitorState> {
  if (!globalThis.__pinoryChannelWechatMonitors) {
    globalThis.__pinoryChannelWechatMonitors = new Map();
  }
  return globalThis.__pinoryChannelWechatMonitors;
}

function feishuMonitorRegistry(): Map<string, FeishuMonitorState> {
  if (!globalThis.__pinoryChannelFeishuMonitors) {
    globalThis.__pinoryChannelFeishuMonitors = new Map();
  }
  return globalThis.__pinoryChannelFeishuMonitors;
}

export default function (pi: ExtensionAPI) {
  pi.on("session_start", async (_event, ctx) => {
    if (isChannelReplyWorker()) {
      ctx.ui?.setStatus(pluginId, "channel: worker mode");
      return;
    }
    const statuses: string[] = [];
    ctx.ui?.setStatus(pluginId, statuses.filter(Boolean).join(" | ") || "channel: stopped");
  });

  pi.on("before_agent_start", async (event) => {
    const context = channelApi(process.cwd()).getTurnContext();
    if (!context?.systemPrompt) return undefined;
    event.systemPromptOptions.sections.pinory_channel = context.systemPrompt;
  });
}

export async function startPiChannelsProject(request: { cwd: string }): Promise<string[] | { idle: true }> {
  const cwd = request.cwd;
  if (isChannelReplyWorker()) return ["channel: worker mode"];
  const config = loadConfig(cwd);
  await releaseReplacedAccounts(cwd, config);
  if (!(config.wechat.autoStart && readAccount(wechatDataDir(cwd))) && !(config.feishu.autoStart && hasFeishuCredentials(config.feishu))
    && !directChannels.some(id => ready(id,config[id]))) return { idle: true };
  channelApi(cwd).registerNotifyHandler({
    cwd,
    pluginId,
    handler: (request) => sendProjectChannelNotification(
      request.cwd,
      request.text,
      request.channelId,
      request.target,
      request.attachments
    )
  });
  return startChannelBackgroundServices(cwd, config);
}

export async function stopPiChannelsProject(
  request: { cwd: string; reason?: BackgroundServiceStopReason; pinory?: ReturnType<typeof getPinoryHostApi> }
): Promise<void> {
  const api = request.pinory ?? getPinoryHostApi(pluginId, request.cwd);
  api.channel.unregisterNotifyHandler({ cwd: request.cwd, pluginId });
  await api.background.stopServices({
    cwd: request.cwd,
    pluginId,
    reason: request.reason ?? "shutdown"
  });
  api.channel.shutdownReplyWorkers(request.cwd);
}

async function startChannelBackgroundServices(cwd: string, config: ChannelsConfig): Promise<string[]> {
  const starts = [
    ...directChannels.filter(id => ready(id,config[id])).map(id => getPinoryHostApi(pluginId,cwd).background.startService({
      cwd,pluginId,serviceId:`${id}-listener`,signature:createHash("sha256").update(JSON.stringify(config[id])).digest("hex"),
      start: () => startDirectService(cwd,id,config[id])
    })),
    ...(config.wechat.autoStart && readAccount(wechatDataDir(cwd)) ? [
    getPinoryHostApi(pluginId, cwd).background.startService({
      cwd,
      pluginId,
      serviceId: "wechat-listener",
      signature: wechatServiceSignature(cwd, config.wechat),
      start: () => startWechatBackgroundService(cwd, config.wechat)
    })] : []),
    ...(config.feishu.autoStart && hasFeishuCredentials(config.feishu) ? [
    getPinoryHostApi(pluginId, cwd).background.startService({
      cwd,
      pluginId,
      serviceId: "feishu-listener",
      signature: feishuMonitorSignature(config.feishu),
      start: () => startFeishuBackgroundService(cwd, config.feishu)
    })] : [])
  ];
  for (const start of starts) {
    void start.catch((error: unknown) => {
      channelApi(cwd).appendRun(channelApi(cwd).dataDir(cwd, pluginId, "startup"), {
        status: "error",
        reason: "background-start-failed",
        message: error instanceof Error ? error.message : String(error)
      });
    });
  }
  return ["channel: listeners scheduled"];
}

async function startWechatBackgroundService(cwd: string, config: WechatConfig): Promise<BackgroundServiceHandle> {
  const status = await startWechatChannel(cwd, config);
  return {
    status,
    stop: () => stopWechatMonitor(cwd)
  };
}

async function startFeishuBackgroundService(cwd: string, config: FeishuConfig): Promise<BackgroundServiceHandle> {
  const status = await startFeishuChannel(cwd, config);
  return {
    status,
    stop: () => stopFeishuMonitor(cwd)
  };
}

function isChannelReplyWorker(): boolean {
  return Boolean(process.env[workerEnv] || process.env[genericWorkerEnv]);
}

async function sendProjectChannelNotification(
  cwd: string,
  text: string,
  channelId: string | undefined,
  target: ChannelNotificationTarget | undefined,
  attachments: ChannelAttachment[] | undefined
): Promise<ChannelNotifyResult> {
  const config = loadConfig(cwd);
  const deliveries: ChannelNotifyResult["deliveries"] = [];
  const targetChannelId = normalizeNotificationChannelId(channelId);
  if (!targetChannelId) {
    return { delivered: false, message: "No channel specified", deliveries };
  }
  if (targetChannelId === wechatChannelId) {
    deliveries.push(await sendWechatNotification(cwd, config.wechat, text, target, attachments));
  }
  if (targetChannelId === feishuChannelId) {
    deliveries.push(await sendFeishuNotification(cwd, config.feishu, text, target, attachments));
  }
  if (isDirectChannel(targetChannelId)) {
    const id = targetChannelId, c = config[id], account = directIdentity(cwd,id,c);
    const last = channelApi(cwd).readNotificationTarget(channelApi(cwd).dataDir(cwd,pluginId,id));
    const valid = account && ready(id,c) && isChannelTarget(target,id) && target.targetId === last?.targetId
      && last.participantId === target.participantId && c.allowedUsers.some(user => `${account}:${user}` === target.participantId);
    if (!valid || attachments?.length || !text.trim()) deliveries.push({channelId:id,status:"skipped",message:"An authorized text conversation is required"});
    else {
      try { await sendDirect(id,c,target.targetId,text); deliveries.push({channelId:id,status:"sent",targetId:target.targetId,message:"Sent"}); }
      catch { deliveries.push({channelId:id,status:"error",message:`${id} delivery failed`}); }
    }
  }
  if (deliveries.length === 0) {
    return { delivered: false, message: `Unknown channel: ${channelId ?? ""}`, deliveries };
  }
  const sent = deliveries.filter((item) => item.status === "sent");
  return {
    delivered: sent.length > 0,
    message: sent.length > 0
      ? `Sent to ${sent.map((item) => item.targetLabel || item.channelId).join(", ")}`
      : deliveries.map((item) => item.message).join("; "),
    deliveries
  };
}

function normalizeNotificationChannelId(value: string | undefined): string {
  if (value && isDirectChannel(value)) return value;
  if (value === wechatChannelId || value === feishuChannelId) return value;
  return "";
}

function mimeTypeFromFileName(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".png") return "image/png";
  if (extension === ".jpg" || extension === ".jpeg") return "image/jpeg";
  if (extension === ".gif") return "image/gif";
  if (extension === ".webp") return "image/webp";
  if (extension === ".bmp") return "image/bmp";
  if (extension === ".mp4") return "video/mp4";
  if (extension === ".webm") return "video/webm";
  if (extension === ".mov") return "video/quicktime";
  if (extension === ".mp3") return "audio/mpeg";
  if (extension === ".wav") return "audio/wav";
  if (extension === ".ogg") return "audio/ogg";
  if (extension === ".pdf") return "application/pdf";
  if (extension === ".txt" || extension === ".md") return "text/plain";
  if (extension === ".csv") return "text/csv";
  if (extension === ".json") return "application/json";
  if (extension === ".doc") return "application/msword";
  if (extension === ".docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (extension === ".xls") return "application/vnd.ms-excel";
  if (extension === ".xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return "application/octet-stream";
}

async function sendWechatNotification(
  cwd: string,
  config: WechatConfig,
  text: string,
  target: ChannelNotificationTarget | undefined,
  attachments: ChannelAttachment[] | undefined
): Promise<ChannelNotifyResult["deliveries"][number]> {
  if (!config.autoStart) {
    return { channelId: wechatChannelId, status: "skipped", message: "wechat channel disabled" };
  }
  const dir = wechatDataDir(cwd);
  const account = readAccount(dir);
  if (!account) {
    return { channelId: wechatChannelId, status: "skipped", message: "wechat not bound" };
  }
  if (!isChannelTarget(target, wechatChannelId)) {
    return { channelId: wechatChannelId, status: "skipped", message: "wechat notification target missing" };
  }
  const files = await normalizeChannelAttachments(cwd, attachments);
  try {
    await sendWechatMessage({
      account,
      to: target.targetId,
      groupId: target.groupId,
      text,
      attachments: files,
      contextToken: target.contextToken,
      runId: randomUUID()
    });
    channelApi(cwd).appendRun(dir, {
      status: "notification-sent",
      channel: wechatChannelId,
      targetId: target.targetId,
      groupId: target.groupId,
      participantId: target.participantId,
      attachments: files.length
    });
    return {
      channelId: wechatChannelId,
      status: "sent",
      message: "wechat notification sent",
      targetId: target.targetId,
      targetLabel: target.targetLabel
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    channelApi(cwd).appendRun(dir, {
      status: "error",
      channel: wechatChannelId,
      reason: "notification-failed",
      targetId: target.targetId,
      message
    });
    return { channelId: wechatChannelId, status: "error", message: `wechat send failed: ${message}`, targetId: target.targetId };
  }
}

async function sendFeishuNotification(
  cwd: string,
  config: FeishuConfig,
  text: string,
  target: ChannelNotificationTarget | undefined,
  attachments: ChannelAttachment[] | undefined
): Promise<ChannelNotifyResult["deliveries"][number]> {
  if (!config.autoStart) {
    return { channelId: feishuChannelId, status: "skipped", message: "feishu channel disabled" };
  }
  const dir = feishuDataDir(cwd);
  if (!hasFeishuCredentials(config)) {
    return { channelId: feishuChannelId, status: "skipped", message: "feishu not configured" };
  }
  if (!isChannelTarget(target, feishuChannelId)) {
    return { channelId: feishuChannelId, status: "skipped", message: "feishu notification target missing" };
  }
  const files = await normalizeChannelAttachments(cwd, attachments);
  try {
    await sendFeishuMessage({
      dataDir: dir,
      config,
      chatId: target.targetId,
      text,
      attachments: files
    });
    channelApi(cwd).appendRun(dir, {
      status: "notification-sent",
      channel: feishuChannelId,
      targetId: target.targetId,
      participantId: target.participantId,
      attachments: files.length
    });
    return {
      channelId: feishuChannelId,
      status: "sent",
      message: "feishu notification sent",
      targetId: target.targetId,
      targetLabel: target.targetLabel
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    channelApi(cwd).appendRun(dir, {
      status: "error",
      channel: feishuChannelId,
      reason: "notification-failed",
      targetId: target.targetId,
      message
    });
    return { channelId: feishuChannelId, status: "error", message: `feishu send failed: ${message}`, targetId: target.targetId };
  }
}

function isChannelTarget(target: ChannelNotificationTarget | null | undefined, channelId: string): target is ChannelNotificationTarget {
  return Boolean(target?.channelId === channelId && target.targetId.trim() && target.participantId.trim());
}

async function normalizeChannelAttachments(cwd: string, attachments: ChannelAttachment[] | undefined): Promise<ChannelAttachment[]> {
  if (!attachments?.length) return [];
  const result: ChannelAttachment[] = [];
  const seen = new Set<string>();
  for (const attachment of attachments) {
    if (!attachment?.path?.trim()) continue;
    const filePath = resolveAttachmentPath(cwd, attachment.path);
    await getPinoryHostApi(pluginId, cwd).security.enforceExecution({ source: "plugin", capability: "file-read", resourceKind: "path", resource: filePath, operation: "channel.attachment" });
    let stat;
    try {
      stat = statSync(filePath);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const key = path.normalize(filePath).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      path: filePath,
      name: attachment.name?.trim() || path.basename(filePath),
      mimeType: attachment.mimeType?.trim() || mimeTypeFromFileName(filePath)
    });
  }
  return result.slice(0, 8);
}

function resolveAttachmentPath(cwd: string, rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.startsWith("file://")) {
    try {
      let pathname = decodeURIComponent(new URL(trimmed).pathname);
      if (/^\/[A-Za-z]:\//.test(pathname)) pathname = pathname.slice(1);
      return path.resolve(pathname);
    } catch {
      return path.resolve(cwd, trimmed);
    }
  }
  return path.isAbsolute(trimmed) || path.win32.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(cwd, trimmed);
}

async function withReplyPrefix(
  cwd: string,
  reply: { text: string; attachments: ChannelAttachment[] },
  prefix: string
): Promise<{ text: string; attachments: ChannelAttachment[] }> {
  const text = prefix && reply.text ? `${prefix}${reply.text}` : reply.text;
  return {
    text,
    attachments: await normalizeChannelAttachments(cwd, reply.attachments)
  };
}

async function startWechatChannel(cwd: string, config: WechatConfig): Promise<string> {
  if (!config.autoStart) return "wechat channel disabled";
  const account = readAccount(wechatDataDir(cwd));
  if (!account) return "wechat not bound";
  const startedMonitor = await startWechatMonitor(cwd, account, config);
  if (startedMonitor.started) {
    void monitorWechatProjectWithRetry(cwd, account, config, startedMonitor.monitor);
  }
  return `wechat listener running: ${account.accountId}`;
}

async function startWechatMonitor(
  cwd: string,
  account: WechatAccount,
  config: WechatConfig
): Promise<{ monitor: WechatMonitorState; started: boolean }> {
  const key = projectKey(cwd);
  const signature = wechatMonitorSignature(account, config);
  const registry = wechatMonitorRegistry();
  const existing = registry.get(key);
  if (existing?.running && existing.signature === signature) {
    return { monitor: existing, started: false };
  }
  if (existing) {
    await stopWechatMonitor(cwd);
  }
  const binding = await bindReceiver(cwd, `wechat:${new URL(account.baseUrl).host}`, account.rawAccountId || account.accountId);
  const monitor: WechatMonitorState = {
    binding,
    controller: new AbortController(),
    running: true,
    signature
  };
  registry.set(key, monitor);
  return { monitor, started: true };
}

async function monitorWechatProjectWithRetry(
  cwd: string,
  account: WechatAccount,
  config: WechatConfig,
  monitor: WechatMonitorState
): Promise<void> {
  const dir = wechatDataDir(cwd);
  let retryCount = 0;
  while (!monitor.controller.signal.aborted) {
    channelApi(cwd).appendRun(dir, {
      status: "monitor-started",
      channel: wechatChannelId,
      accountId: account.accountId,
      retryCount
    });
    try {
      await monitorWechatProject(cwd, account, config, monitor);
      break;
    } catch (error) {
      if (monitor.controller.signal.aborted) break;
      retryCount += 1;
      const delayMs = Math.min(wechatMonitorRetryMaxMs, wechatMonitorRetryBaseMs * (2 ** Math.min(retryCount - 1, 5)));
      channelApi(cwd).appendRun(dir, {
        status: "error",
        channel: wechatChannelId,
        reason: "monitor-failed",
        retryCount,
        retryDelayMs: delayMs,
        message: error instanceof Error ? error.message : String(error)
      });
      channelApi(cwd).appendRun(dir, {
        status: "monitor-retry",
        channel: wechatChannelId,
        retryCount,
        retryDelayMs: delayMs
      });
      await waitForMonitorRetry(monitor.controller.signal, delayMs);
    }
  }
  channelApi(cwd).appendRun(dir, {
    status: "monitor-stopped",
    channel: wechatChannelId,
    accountId: account.accountId,
    aborted: monitor.controller.signal.aborted
  });
}

async function monitorWechatProject(
  cwd: string,
  account: WechatAccount,
  config: WechatConfig,
  monitor: WechatMonitorState
): Promise<void> {
  const dir = wechatDataDir(cwd);
  mkdirSync(dir, { recursive: true });
  let getUpdatesBuf = loadGetUpdatesBuf(dir);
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
      }
      if ((response.ret !== undefined && response.ret !== 0) || (response.errcode !== undefined && response.errcode !== 0)) {
        throw new Error(response.errmsg || `wechat getUpdates failed: ${response.errcode ?? response.ret}`);
      }
      for (const message of response.msgs ?? []) {
        const key = wechatMessageKey(cwd, message);
        await queueInbound(cwd, { channel: "wechat", account: monitor.binding, messageKey: key, message });
      }
      if (response.get_updates_buf) saveGetUpdatesBuf(dir, getUpdatesBuf);
    }
  } finally {
    await ignoreErrors(() => notifyStop(account));
  }
}

type ChannelSlashCommandRuntime = {
  cwd: string;
  dir: string;
  channelId: string;
  participantId: string;
  sessionPrefix: string;
  model: ChannelModelConfig;
  timeoutMs: number;
  workerEnv: string;
};

async function runChannelSlashCommand(
  runtime: ChannelSlashCommandRuntime,
  text: string
): Promise<{ reply: string; command: ChannelSlashCommand } | null> {
  const command = channelApi(runtime.cwd).parseSlashCommand(text);
  if (!command) return null;

  const sessionScope = currentChannelSessionScope(runtime.dir, runtime.sessionPrefix, runtime.participantId);
  switch (command.name) {
    case "help":
      return { command, reply: channelSlashCommandHelpText() };
    case "new":
      advanceChannelSessionScope(runtime.dir, runtime.sessionPrefix, runtime.participantId);
      return { command, reply: "new session started" };
    case "reset": {
      const reset = await channelApi(runtime.cwd).resetSession({
        cwd: runtime.cwd,
        channelId: runtime.channelId,
        participantId: runtime.participantId,
        timeoutMs: runtime.timeoutMs,
        sessionPrefix: runtime.sessionPrefix,
        sessionScope,
        workerEnv: runtime.workerEnv
      });
      return { command, reply: reset ? "current session reset" : "current session is already empty" };
    }
    case "stop":
      channelApi(runtime.cwd).shutdownReplyWorkers(runtime.cwd, runtime.workerEnv);
      return { command, reply: "current reply stopped" };
    case "compact":
      return {
        command,
        reply: await channelApi(runtime.cwd).runCompact({
          cwd: runtime.cwd,
          channelId: runtime.channelId,
          participantId: runtime.participantId,
          timeoutMs: runtime.timeoutMs,
          modelPatterns: channelModelPatterns(runtime.model),
          sessionPrefix: runtime.sessionPrefix,
          sessionScope,
          workerEnv: runtime.workerEnv
        })
      };
  }
  return null;
}

function channelSlashCommandHelpText(): string {
  return [
    "Available commands:",
    "/new start a new session",
    "/reset clear current session",
    "/stop stop current reply",
    "/compact compact current session",
    "/help show commands"
  ].join("\n");
}
async function handleWechatInboundMessage(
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
    channelApi(cwd).appendRun(dir, {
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
    channelApi(cwd).appendRun(dir, {
      status: "ignored",
      reason: route.reason,
      accountId: account.accountId,
      from,
      groupId,
      messageKey
    });
    return;
  }
  rememberWechatNotificationTarget(cwd, dir, {
    senderId: from,
    groupId,
    participantId: route.participantId,
    contextToken: message.context_token
  });
  const commandResult = await runChannelSlashCommand({
    cwd,
    dir,
    channelId: wechatChannelId,
    participantId: route.participantId,
    sessionPrefix: config.sessionPrefix,
    model: config.model,
    timeoutMs: config.workerTimeoutMs,
    workerEnv
  }, text);
  if (commandResult) {
    const output = config.replyPrefix ? `${config.replyPrefix}${commandResult.reply}` : commandResult.reply;
    await sendTextMessage({
      account,
      to: groupId || from,
      groupId,
      text: output,
      contextToken: message.context_token,
      runId: randomUUID()
    });
    channelApi(cwd).appendRun(dir, {
      status: "command",
      command: commandResult.command.name,
      accountId: account.accountId,
      from,
      groupId,
      participantId: route.participantId,
      messageKey,
      outputChars: output.length
    });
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
    channelApi(cwd).appendRun(dir, {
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
    return;
  }
  if (!inboundText.trim()) {
    channelApi(cwd).appendRun(dir, {
      status: "ignored",
      reason: "empty-message",
      accountId: account.accountId,
      from,
      groupId,
      messageKey
    });
    return;
  }
  const reply = await runWechatReply(cwd, {
    senderId: from,
    groupId,
    participantId: route.participantId,
    text: inboundText,
    sessionScope: currentChannelSessionScope(dir, config.sessionPrefix, route.participantId)
  }, config);
  const output = await withReplyPrefix(cwd, reply, config.replyPrefix);
  if (!output.text.trim() && output.attachments.length === 0) {
    channelApi(cwd).appendRun(dir, {
      status: "ignored",
      reason: "empty-reply",
      accountId: account.accountId,
      from,
      groupId,
      messageKey
    });
    return;
  }
  await sendWechatMessage({
    account,
    to: groupId || from,
    groupId,
    text: output.text,
    attachments: output.attachments,
    contextToken: message.context_token,
    runId: randomUUID()
  });
  channelApi(cwd).appendRun(dir, {
    status: "replied",
    accountId: account.accountId,
    from,
    groupId,
    participantId: route.participantId,
    messageKey,
    mediaSaved: mediaResources.saved.length,
    mediaFailed: mediaResources.failed.length,
    inputChars: inboundText.length,
    outputChars: output.text.length,
    attachments: output.attachments.length
  });
}

function runWechatReply(
  cwd: string,
  message: {
    senderId: string;
    groupId?: string;
    participantId: string;
    text: string;
    sessionScope?: string;
  },
  config: WechatConfig
): Promise<{ text: string; attachments: ChannelAttachment[] }> {
  const systemPrompt = [
    "You are replying through the WeChat official channel.",
    "Return only the message body. Do not output channel notes, JSON, or Markdown wrappers.",
    "When you need to send a project file, include its project file path in the body so PiAgentUI can deliver it as an attachment.",
    "",
    `WeChat user: ${message.senderId}`,
    message.groupId ? `WeChat group: ${message.groupId}` : ""
  ].filter(Boolean).join("\n");
  return channelApi(cwd).runReply({
    cwd,
    channelId: wechatChannelId,
    participantId: message.participantId,
    prompt: message.text,
    systemPrompt,
    modelPatterns: channelModelPatterns(config.model),
    sessionPrefix: config.sessionPrefix,
    sessionScope: message.sessionScope,
    timeoutMs: config.workerTimeoutMs,
    workerEnv
  });
}

function rememberWechatNotificationTarget(
  cwd: string,
  dir: string,
  target: {
    senderId: string;
    participantId: string;
    groupId?: string;
    contextToken?: string;
  }
): void {
  channelApi(cwd).writeNotificationTarget(dir, {
    pluginId,
    channelId: wechatChannelId,
    targetId: target.groupId || target.senderId,
    groupId: target.groupId,
    participantId: target.participantId,
    contextToken: target.contextToken,
    targetLabel: target.groupId ? `wechat group ${target.groupId}` : `wechat user ${target.senderId}`,
    updatedAt: new Date().toISOString()
  });
}

async function startFeishuChannel(cwd: string, config: FeishuConfig): Promise<string> {
  if (!config.autoStart) return "feishu channel disabled";
  if (!hasFeishuCredentials(config)) return "feishu channel not configured";
  try {
    if (config.transport === "webhook") {
      if (!hasFeishuWebhookCredentials(config)) return "feishu webhook not configured";
      await startFeishuWebhookMonitor(cwd, config);
      return `feishu webhook listening at ${config.callbackHost}:${config.callbackPort}`;
    }
    await startFeishuWsMonitor(cwd, config);
    return "feishu websocket listener scheduled";
  } catch (error) {
    channelApi(cwd).appendRun(feishuDataDir(cwd), {
      status: "error",
      channel: feishuChannelId,
      reason: "listen-failed",
      message: error instanceof Error ? error.message : String(error)
    });
    return `feishu listen failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function startFeishuWsMonitor(
  cwd: string,
  config: FeishuConfig
): Promise<{ monitor: FeishuMonitorState; started: boolean }> {
  const key = projectKey(cwd);
  const signature = feishuMonitorSignature(config);
  const registry = feishuMonitorRegistry();
  const existing = registry.get(key);
  if (existing?.running && existing.signature === signature) {
    return { monitor: existing, started: false };
  }
  if (existing) {
    await stopFeishuMonitor(cwd);
  }

  const controller = new AbortController();
  const binding = await bindReceiver(cwd, `feishu:${new URL(config.baseUrl).host}`, config.appId);
  const monitor: FeishuMonitorState = {
    binding,
    controller,
    running: true,
    signature
  };
  registry.set(key, monitor);
  monitor.startTimer = setTimeout(() => {
    if (registry.get(key) !== monitor || !monitor.running || controller.signal.aborted) return;
    monitor.startTask = (async () => {
    const { createFeishuWsMonitor } = await import("./lib/feishu-ws.ts");
    if (registry.get(key) !== monitor || !monitor.running || controller.signal.aborted) return;
    const ws = createFeishuWsMonitor({
      config,
      signal: controller.signal,
      onStatus: (message) => {
        channelApi(cwd).appendRun(feishuDataDir(cwd), {
          status: "status",
          channel: feishuChannelId,
          message
        });
      },
      onError: (error) => {
        channelApi(cwd).appendRun(feishuDataDir(cwd), {
          status: "error",
          channel: feishuChannelId,
          reason: "websocket-failed",
          message: error.message
        });
      },
      onMessage: async (event) => {
        const messageKey = feishuMessageKey(cwd, event);
        await queueInbound(cwd, { channel: "feishu", account: monitor.binding, messageKey, message: event });
      }
    });
    monitor.ws = ws;
    await ws.start();
    })().catch((error) => {
      channelApi(cwd).appendRun(feishuDataDir(cwd), {
        status: "error",
        channel: feishuChannelId,
        reason: "websocket-start-failed",
        message: error instanceof Error ? error.message : String(error)
      });
    });
  }, 500);
  monitor.startTimer.unref();
  return { monitor, started: true };
}

async function startFeishuWebhookMonitor(
  cwd: string,
  config: FeishuConfig
): Promise<{ monitor: FeishuMonitorState; started: boolean }> {
  const key = projectKey(cwd);
  const signature = feishuMonitorSignature(config);
  const registry = feishuMonitorRegistry();
  const existing = registry.get(key);
  if (existing?.running && existing.signature === signature) {
    return { monitor: existing, started: false };
  }
  if (existing) {
    await stopFeishuMonitor(cwd);
  }

  const binding = await bindReceiver(cwd, `feishu:${new URL(config.baseUrl).host}`, config.appId);
  const server = createServer((request, response) => {
    void handleFeishuHttpRequest(cwd, config, request, response).catch((error) => {
      channelApi(cwd).appendRun(feishuDataDir(cwd), {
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
    binding,
    server,
    running: true,
    signature
  };
  registry.set(key, state);
  return { monitor: state, started: true };
}

async function handleFeishuHttpRequest(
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
    channelApi(cwd).appendRun(feishuDataDir(cwd), {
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
    channelApi(cwd).appendRun(feishuDataDir(cwd), {
      status: "ignored",
      channel: feishuChannelId,
      reason: "unsupported-event",
      eventType: readNestedString(payload, ["header", "event_type"])
    });
    sendJson(response, 200, { code: 0 });
    return;
  }

  const messageKey = feishuMessageKey(cwd, event);
  const monitor = feishuMonitorRegistry().get(projectKey(cwd));
  if (!monitor) { sendJson(response, 503, { code: 1, msg: "receiver stopped" }); return; }
  await queueInbound(cwd, { channel: "feishu", account: monitor.binding, messageKey, message: event });
  sendJson(response, 200, { code: 0 });
}

async function handleFeishuInboundMessage(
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
    channelApi(cwd).appendRun(dir, {
      status: "ignored",
      channel: feishuChannelId,
      reason: route.reason,
      senderId: event.senderId,
      chatId: event.chatId,
      chatType: event.chatType,
      messageKey
    });
    return;
  }
  if (event.chatId) {
    rememberFeishuNotificationTarget(cwd, dir, event, route.participantId);
  }

  const commandResult = await runChannelSlashCommand({
    cwd,
    dir,
    channelId: feishuChannelId,
    participantId: route.participantId,
    sessionPrefix: config.sessionPrefix,
    model: config.model,
    timeoutMs: config.workerTimeoutMs,
    workerEnv
  }, event.text);
  if (commandResult) {
    const output = config.replyPrefix ? `${config.replyPrefix}${commandResult.reply}` : commandResult.reply;
    await sendFeishuTextReply({
      dataDir: dir,
      config,
      messageId: event.messageId,
      text: output
    });
    channelApi(cwd).appendRun(dir, {
      status: "command",
      channel: feishuChannelId,
      command: commandResult.command.name,
      senderId: event.senderId,
      chatId: event.chatId,
      chatType: event.chatType,
      participantId: route.participantId,
      messageKey,
      outputChars: output.length
    });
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
    channelApi(cwd).appendRun(dir, {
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
    return;
  }

  if (!inboundText.trim()) {
    channelApi(cwd).appendRun(dir, {
      status: "ignored",
      channel: feishuChannelId,
      reason: "empty-message",
      senderId: event.senderId,
      chatId: event.chatId,
      messageKey
    });
    return;
  }

  const reply = await runFeishuReply(
    cwd,
    event,
    route.participantId,
    inboundText,
    config,
    currentChannelSessionScope(dir, config.sessionPrefix, route.participantId)
  );
  const output = await withReplyPrefix(cwd, reply, config.replyPrefix);
  if (!output.text.trim() && output.attachments.length === 0) {
    channelApi(cwd).appendRun(dir, {
      status: "ignored",
      channel: feishuChannelId,
      reason: "empty-reply",
      senderId: event.senderId,
      chatId: event.chatId,
      messageKey
    });
    return;
  }
  await sendFeishuReply({
    dataDir: dir,
    config,
    messageId: event.messageId,
    text: output.text,
    attachments: output.attachments
  });
  channelApi(cwd).appendRun(dir, {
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
    outputChars: output.text.length,
    attachments: output.attachments.length
  });
}

function runFeishuReply(
  cwd: string,
  event: FeishuMessageEvent,
  participantId: string,
  inboundText: string,
  config: FeishuConfig,
  sessionScope: string | undefined
): Promise<{ text: string; attachments: ChannelAttachment[] }> {
  const systemPrompt = [
    "You are replying through the Feishu official channel.",
    "Return only the message body. Do not output channel notes, JSON, or Markdown wrappers.",
    "When you need to send a project file, include its project file path in the body so PiAgentUI can deliver it as an attachment.",
    "",
    `Feishu user: ${event.senderId}`,
    event.chatId && event.chatType !== "p2p" ? `Feishu group: ${event.chatId}` : "",
    event.chatType ? `Feishu chat type: ${event.chatType}` : "",
    event.messageType !== "text" ? `Message type: ${event.messageType}` : ""
  ].filter(Boolean).join("\n");
  return channelApi(cwd).runReply({
    cwd,
    channelId: feishuChannelId,
    participantId,
    prompt: inboundText,
    systemPrompt,
    modelPatterns: channelModelPatterns(config.model),
    sessionPrefix: config.sessionPrefix,
    sessionScope,
    timeoutMs: config.workerTimeoutMs,
    workerEnv
  });
}

function rememberFeishuNotificationTarget(cwd: string, dir: string, event: FeishuMessageEvent, participantId: string): void {
  channelApi(cwd).writeNotificationTarget(dir, {
    pluginId,
    channelId: feishuChannelId,
    targetId: event.chatId,
    participantId,
    lastMessageId: event.messageId,
    targetLabel: event.chatType && event.chatType !== "p2p" ? `feishu group ${event.chatId}` : `feishu user ${event.senderId}`,
    updatedAt: new Date().toISOString()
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
    lines.push(`[attachment: ${wechatResourceLabel(item.resourceType)} path=${item.path}${item.contentType ? ` contentType=${item.contentType}` : ""}]`);
  }
  for (const item of resources.failed) {
    lines.push(`[attachment failed: ${wechatResourceLabel(item.resourceType)} message=${item.message}]`);
  }
  return lines.join("\n");
}

function wechatResourceLabel(resourceType: string): string {
  if (resourceType === "image") return "image";
  if (resourceType === "voice") return "voice";
  if (resourceType === "video") return "video";
  return "file";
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
    lines.push(`[attachment: ${item.resourceType} path=${item.path}${item.contentType ? ` contentType=${item.contentType}` : ""}]`);
  }
  for (const item of resources.failed) {
    lines.push(`[attachment failed: ${item.resourceType || "file"} message=${item.message}]`);
  }
  return lines.join("\n");
}

async function stopWechatMonitor(cwd: string): Promise<void> {
  const key = projectKey(cwd);
  const registry = wechatMonitorRegistry();
  const monitor = registry.get(key);
  if (!monitor) return;
  monitor.controller.abort();
  monitor.running = false;
  registry.delete(key);
}

async function stopFeishuMonitor(cwd: string): Promise<void> {
  const key = projectKey(cwd);
  const registry = feishuMonitorRegistry();
  const state = registry.get(key);
  if (!state) return;
  state.running = false;
  registry.delete(key);
  if (state.startTimer) clearTimeout(state.startTimer);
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
    sessionPrefix: config.sessionPrefix,
    model: config.model
  });
}

function wechatServiceSignature(cwd: string, config: WechatConfig): string {
  const account = readAccount(wechatDataDir(cwd));
  return account ? wechatMonitorSignature(account, config) : JSON.stringify({
    autoStart: config.autoStart,
    accountId: "",
    pollTimeoutMs: config.pollTimeoutMs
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
    sessionPrefix: config.sessionPrefix,
    model: config.model
  });
}

function wechatMessageKey(cwd: string, message: WechatMessage): string {
  return channelApi(cwd).messageKey({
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

function feishuMessageKey(cwd: string, event: FeishuMessageEvent): string {
  return channelApi(cwd).messageKey({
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
  if (mediaKind === "image") return "Image received. Image analysis is not available in this channel yet.";
  if (mediaKind === "voice") return "Voice message received. Voice analysis is not available in this channel yet.";
  if (mediaKind === "video") return "Video received. Video analysis is not available in this channel yet.";
  return "File received. File analysis is not available in this channel yet.";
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
      notice: "Group messages are not enabled for this channel."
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
    .split(/[\n,;\uFF0C\u3001\uFF1B]+/g)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function loadConfig(cwd: string): ChannelsConfig {
  const state = getPinoryHostApi(pluginId, cwd).extensions.readConfigState(cwd, pluginId);
  const credentialKeys = ["baseUrl", "accountsUrl", "appId", "appSecret", "verificationToken"] as const;
  const credentials = [state.project, state.global, state.system]
    .map(layer => isRecord(layer.feishu) ? layer.feishu : {})
    .find(layer => credentialKeys.some(key => Object.hasOwn(layer, key))) ?? {};
  const feishu = isRecord(state.effective.feishu) ? { ...state.effective.feishu } : {};
  // Credentials identify one account. A partial project override must never pair
  // that project's ID/secret with credentials inherited from a different account.
  for (const key of credentialKeys) feishu[key] = credentials[key];
  return {
    // A bot credential and its allowed users are one security boundary. Never inherit the
    // token from one layer and a list of callers from a different project or installation.
    ...Object.fromEntries(directChannels.map(id => [id,directConfig(
      [state.project,state.global,state.system].map(s=>s[id]).find(v=>isRecord(v) && Object.keys(v).length) as JsonRecord | undefined
    )])) as Record<DirectChannel,DirectConfig>,
    wechat: normalizeWechatConfig({
      ...defaultWechatConfig,
      ...(isRecord(state.effective.wechat) ? state.effective.wechat : {})
    }),
    feishu: normalizeFeishuConfig({ ...defaultFeishuConfig, ...feishu }, defaultFeishuConfig)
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
      : defaultWechatConfig.sessionPrefix,
    model: normalizeChannelModelConfig(raw.model, defaultWechatConfig.model)
  };
}

function normalizeChannelModelConfig(value: unknown, fallback: ChannelModelConfig): ChannelModelConfig {
  const raw = isRecord(value) ? value : {};
  return {
    primary: typeof raw.primary === "string" ? raw.primary.trim() : fallback.primary,
    fallbacks: typeof raw.fallbacks === "string" ? raw.fallbacks : fallback.fallbacks
  };
}

function channelModelPatterns(config: ChannelModelConfig): string[] {
  return [config.primary, ...splitList(config.fallbacks)]
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeGroupPolicy(value: unknown, fallback: GroupPolicy): GroupPolicy {
  if (value === "ignore" || value === "notice" || value === "reply") return value;
  return fallback;
}

function normalizeGroupSessionMode(value: unknown, fallback: GroupSessionMode): GroupSessionMode {
  if (value === "group" || value === "group-user") return value;
  return fallback;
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

type ChannelSessionState = {
  sessions: Record<string, ChannelParticipantSessionState>;
};

type ChannelParticipantSessionState = {
  epoch: number;
  updatedAt: string;
};

function currentChannelSessionScope(dir: string, sessionPrefix: string, participantId: string): string | undefined {
  const state = readChannelSessionState(dir);
  const epoch = state.sessions[channelSessionStateKey(sessionPrefix, participantId)]?.epoch ?? 0;
  return epoch > 0 ? `s${epoch}` : undefined;
}

function advanceChannelSessionScope(dir: string, sessionPrefix: string, participantId: string): string {
  const state = readChannelSessionState(dir);
  const key = channelSessionStateKey(sessionPrefix, participantId);
  const current = state.sessions[key]?.epoch ?? 0;
  const next = current + 1;
  state.sessions[key] = {
    epoch: next,
    updatedAt: new Date().toISOString()
  };
  writeChannelSessionState(dir, state);
  return `s${next}`;
}

function readChannelSessionState(dir: string): ChannelSessionState {
  const raw = readSettings(path.join(dir, "session-state.json"));
  const rawSessions = isRecord(raw.sessions) ? raw.sessions : {};
  const sessions: Record<string, ChannelParticipantSessionState> = {};
  for (const [key, value] of Object.entries(rawSessions)) {
    if (!isRecord(value)) continue;
    const epoch = typeof value.epoch === "number" && Number.isInteger(value.epoch) && value.epoch > 0
      ? value.epoch
      : 0;
    if (epoch <= 0) continue;
    sessions[key] = {
      epoch,
      updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : ""
    };
  }
  return { sessions };
}

function writeChannelSessionState(dir: string, state: ChannelSessionState): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "session-state.json"), `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function channelSessionStateKey(sessionPrefix: string, participantId: string): string {
  return `${sessionPrefix || "default"}\n${participantId}`;
}

function wechatDataDir(cwd: string): string {
  return channelApi(cwd).dataDir(cwd, pluginId, wechatChannelId);
}

function directIdentity(cwd: string,id: DirectChannel,c: DirectConfig): string | undefined {
  const file = path.join(channelApi(cwd).dataDir(cwd,pluginId,id),"identity.json");
  const identity = readSettings(file);
  return identity.key === credentialsKey(c) && typeof identity.accountId === "string" ? identity.accountId : undefined;
}

async function startDirectService(cwd: string,id: DirectChannel,c: DirectConfig): Promise<BackgroundServiceHandle> {
  const accountId = await identify(id,c);
  const binding = await bindReceiver(cwd,id,accountId);
  const dir = channelApi(cwd).dataDir(cwd,pluginId,id);
  mkdirSync(dir,{recursive:true});
  writeFileSync(path.join(dir,"identity.json"),JSON.stringify({accountId,key:credentialsKey(c)}));
  const stop = await listenDirect(id,c,accountId,path.join(dir,`${inboundId(id,accountId)}.offset`),
    m => queueInbound(cwd,{channel:id,messageKey:inboundId(accountId,m.id),account:binding,message:m}),
    message => channelApi(cwd).appendRun(dir,{status:"error",channel:id,message}));
  return {status:`${id} listener running`,stop};
}

function feishuDataDir(cwd: string): string {
  return channelApi(cwd).dataDir(cwd, pluginId, feishuChannelId);
}

function channelApi(cwd: string) {
  return getPinoryHostApi(pluginId, cwd).channel;
}

function projectKey(cwd: string): string {
  const resolved = path.resolve(cwd);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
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
        rejectPromise(new Error("request body exceeds 2MB"));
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
    // Best effort background service notice only.
  }
}

function waitForMonitorRetry(signal: AbortSignal, delayMs: number): Promise<void> {
  return new Promise((resolvePromise) => {
    if (signal.aborted) {
      resolvePromise();
      return;
    }
    let onAbort: () => void;
    let timer: ReturnType<typeof setTimeout>;
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      resolvePromise();
    };
    onAbort = () => {
      clearTimeout(timer);
      done();
    };
    timer = setTimeout(done, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
