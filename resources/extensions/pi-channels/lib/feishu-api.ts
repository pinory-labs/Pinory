import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";

export type JsonRecord = Record<string, unknown>;

export type ChannelModelConfig = {
  primary: string;
  fallbacks: string;
};

export type FeishuConfig = {
  autoStart: boolean;
  baseUrl: string;
  accountsUrl: string;
  appId: string;
  appSecret: string;
  verificationToken: string;
  callbackHost: string;
  callbackPort: number;
  callbackPath: string;
  groupPolicy: "ignore" | "notice" | "reply";
  groupSessionMode: "group" | "group-user";
  allowedGroups: string;
  replyPrefix: string;
  workerTimeoutMs: number;
  sessionPrefix: string;
  transport: "websocket" | "webhook";
  model: ChannelModelConfig;
};

export type FeishuOutgoingAttachment = {
  path: string;
  name?: string;
  mimeType?: string;
};

export type FeishuMessageEvent = {
  eventId: string;
  messageId: string;
  senderId: string;
  chatId: string;
  chatType: string;
  messageType: string;
  text: string;
  content: string;
  rootId: string;
  parentId: string;
  threadId: string;
  raw: JsonRecord;
};

export type FeishuSavedMessageResource = {
  status: "saved";
  path: string;
  contentType: string;
  fileName: string;
  resourceType: string;
  fileKey: string;
};

export type FeishuFailedMessageResource = {
  status: "failed";
  resourceType: string;
  fileKey: string;
  fileName: string;
  message: string;
};

export type FeishuMessageResourceResult = {
  saved: FeishuSavedMessageResource[];
  failed: FeishuFailedMessageResource[];
};

type TokenCache = {
  token: string;
  expiresAt: number;
};

type AppAccessTokenResponse = {
  code?: number;
  msg?: string;
  app_access_token?: string;
  expire?: number;
};

type FeishuApiResponse = {
  code?: number;
  msg?: string;
};

type FeishuImageUploadResponse = FeishuApiResponse & {
  data?: {
    image_key?: string;
  };
};

type FeishuFileUploadResponse = FeishuApiResponse & {
  data?: {
    file_key?: string;
  };
};

export type FeishuScanSession = {
  sessionKey: string;
  deviceCode: string;
  qrUrl: string;
  userCode: string;
  intervalSeconds: number;
  expiresAt: number;
  startedAt: number;
  accountsUrl: string;
};

export type FeishuScanResult =
  | { status: "pending"; message: string; session: FeishuScanSession }
  | { status: "success"; message: string; appId: string; appSecret: string; openId?: string; domain?: "feishu" | "lark" }
  | { status: "error"; message: string };

type AppRegistrationInitResponse = {
  supported_auth_methods?: string[];
};

type AppRegistrationBeginResponse = {
  device_code?: string;
  verification_uri_complete?: string;
  user_code?: string;
  interval?: number;
  expire_in?: number;
};

type AppRegistrationPollResponse = {
  client_id?: string;
  client_secret?: string;
  user_info?: {
    open_id?: string;
    tenant_brand?: "feishu" | "lark";
  };
  error?: string;
  error_description?: string;
};

const defaultBaseUrl = "https://open.feishu.cn";
const defaultAccountsUrl = "https://accounts.feishu.cn";
const larkBaseUrl = "https://open.larksuite.com";
const larkAccountsUrl = "https://accounts.larksuite.com";
const registrationPath = "/oauth/v1/app/registration";

export function normalizeFeishuConfig(raw: JsonRecord, defaults: FeishuConfig): FeishuConfig {
  return {
    autoStart: raw.autoStart === true,
    baseUrl: nonEmptyString(raw.baseUrl) ?? defaults.baseUrl,
    accountsUrl: nonEmptyString(raw.accountsUrl) ?? defaults.accountsUrl,
    appId: nonEmptyString(raw.appId) ?? defaults.appId,
    appSecret: nonEmptyString(raw.appSecret) ?? defaults.appSecret,
    verificationToken: nonEmptyString(raw.verificationToken) ?? defaults.verificationToken,
    callbackHost: nonEmptyString(raw.callbackHost) ?? defaults.callbackHost,
    callbackPort: clampInt(raw.callbackPort, 1, 65535, defaults.callbackPort),
    callbackPath: normalizeCallbackPath(nonEmptyString(raw.callbackPath) ?? defaults.callbackPath),
    groupPolicy: normalizeGroupPolicy(raw.groupPolicy, defaults.groupPolicy),
    groupSessionMode: normalizeGroupSessionMode(raw.groupSessionMode, defaults.groupSessionMode),
    allowedGroups: typeof raw.allowedGroups === "string" ? raw.allowedGroups : defaults.allowedGroups,
    replyPrefix: typeof raw.replyPrefix === "string" ? raw.replyPrefix : defaults.replyPrefix,
    workerTimeoutMs: clampInt(raw.workerTimeoutMs, 30_000, 1_800_000, defaults.workerTimeoutMs),
    sessionPrefix: nonEmptyString(raw.sessionPrefix) ?? defaults.sessionPrefix,
    transport: raw.transport === "webhook" ? "webhook" : "websocket",
    model: normalizeChannelModelConfig(raw.model, defaults.model)
  };
}

function normalizeChannelModelConfig(value: unknown, fallback: ChannelModelConfig): ChannelModelConfig {
  const raw = isRecord(value) ? value : {};
  return {
    primary: typeof raw.primary === "string" ? raw.primary.trim() : fallback.primary,
    fallbacks: typeof raw.fallbacks === "string" ? raw.fallbacks : fallback.fallbacks
  };
}

export function feishuCallbackUrl(config: FeishuConfig): string {
  return `http://${config.callbackHost}:${config.callbackPort}${config.callbackPath}`;
}

export function hasFeishuCredentials(config: FeishuConfig): boolean {
  return Boolean(config.appId && config.appSecret);
}

export function hasFeishuWebhookCredentials(config: FeishuConfig): boolean {
  return Boolean(config.appId && config.appSecret && config.verificationToken);
}

export async function startFeishuScan(dataDir: string, config: FeishuConfig): Promise<FeishuScanSession> {
  mkdirSync(join(dataDir, "scan-sessions"), { recursive: true });
  const init = await registrationPost<AppRegistrationInitResponse>(config.accountsUrl, { action: "init" });
  if (!init.supported_auth_methods?.includes("client_secret")) {
    throw new Error("当前飞书环境不支持扫码创建应用");
  }
  const begin = await registrationPost<AppRegistrationBeginResponse>(config.accountsUrl, {
    action: "begin",
    archetype: "PersonalAgent",
    auth_method: "client_secret",
    request_user_info: "open_id"
  });
  if (!begin.device_code || !begin.verification_uri_complete) {
    throw new Error("飞书没有返回可扫码的应用注册二维码");
  }
  const qrUrl = new URL(begin.verification_uri_complete);
  qrUrl.searchParams.set("from", "piagentui_onboard");
  qrUrl.searchParams.set("tp", "ob_cli_app");
  const intervalSeconds = clampInt(begin.interval, 1, 30, 5);
  const expireSeconds = clampInt(begin.expire_in, 60, 3600, 600);
  const session: FeishuScanSession = {
    sessionKey: cryptoRandomId(),
    deviceCode: begin.device_code,
    qrUrl: qrUrl.toString(),
    userCode: begin.user_code ?? "",
    intervalSeconds,
    expiresAt: Date.now() + expireSeconds * 1000,
    startedAt: Date.now(),
    accountsUrl: config.accountsUrl
  };
  writeJsonFile(scanSessionPath(dataDir, session.sessionKey), session);
  return session;
}

export async function waitFeishuScan(dataDir: string, sessionKey: string): Promise<FeishuScanResult> {
  const session = readJsonFile<FeishuScanSession>(scanSessionPath(dataDir, sessionKey));
  if (!session) return { status: "error", message: "飞书扫码会话不存在，请重新生成二维码" };
  if (Date.now() > session.expiresAt) {
    return { status: "error", message: "飞书二维码已过期，请重新扫码" };
  }
  let response = await registrationPost<AppRegistrationPollResponse>(session.accountsUrl, {
    action: "poll",
    device_code: session.deviceCode,
    tp: "ob_cli_app"
  });
  if (response.user_info?.tenant_brand === "lark" && session.accountsUrl !== larkAccountsUrl) {
    session.accountsUrl = larkAccountsUrl;
    writeJsonFile(scanSessionPath(dataDir, session.sessionKey), session);
    response = await registrationPost<AppRegistrationPollResponse>(session.accountsUrl, {
      action: "poll",
      device_code: session.deviceCode,
      tp: "ob_cli_app"
    });
  }
  if (response.client_id && response.client_secret) {
    return {
      status: "success",
      message: "飞书扫码绑定完成，已写入当前项目配置",
      appId: response.client_id,
      appSecret: response.client_secret,
      openId: response.user_info?.open_id,
      domain: response.user_info?.tenant_brand
    };
  }
  if (!response.error || response.error === "authorization_pending") {
    return { status: "pending", message: "请在手机飞书里确认授权", session };
  }
  if (response.error === "slow_down") {
    session.intervalSeconds += 5;
    writeJsonFile(scanSessionPath(dataDir, session.sessionKey), session);
    return { status: "pending", message: "飞书要求降低轮询频率，继续等待确认", session };
  }
  if (response.error === "access_denied") return { status: "error", message: "飞书扫码授权已拒绝" };
  if (response.error === "expired_token") return { status: "error", message: "飞书二维码已过期，请重新扫码" };
  return {
    status: "error",
    message: `${response.error}: ${response.error_description ?? "unknown"}`
  };
}

export function isFeishuUrlVerification(payload: JsonRecord): boolean {
  return readString(payload, "type") === "url_verification" ||
    readString(readRecord(payload, "event"), "type") === "url_verification" ||
    readString(readRecord(payload, "header"), "event_type") === "url_verification";
}

export function readFeishuChallenge(payload: JsonRecord): string {
  return readString(payload, "challenge") ||
    readString(readRecord(payload, "event"), "challenge");
}

export function verifyFeishuToken(payload: JsonRecord, expectedToken: string): boolean {
  if (!expectedToken) return false;
  const candidates = [
    readString(payload, "token"),
    readString(readRecord(payload, "header"), "token"),
    readString(readRecord(payload, "event"), "token")
  ];
  return candidates.includes(expectedToken);
}

export function parseFeishuMessageEvent(payload: JsonRecord): FeishuMessageEvent | null {
  const header = readRecord(payload, "header");
  const eventType = readString(header, "event_type");
  if (eventType !== "im.message.receive_v1") return null;

  const event = readRecord(payload, "event");
  const message = readRecord(event, "message");
  const sender = readRecord(event, "sender");
  const senderId = readSenderId(readRecord(sender, "sender_id"));
  const messageId = readString(message, "message_id");
  const chatId = readString(message, "chat_id");
  if (!messageId || (!senderId && !chatId)) return null;

  const messageType = readString(message, "message_type") || "unknown";
  const content = readString(message, "content");
  return {
    eventId: readString(header, "event_id") || messageId,
    messageId,
    senderId: senderId || chatId,
    chatId,
    chatType: readString(message, "chat_type") || "",
    messageType,
    text: parseFeishuContent(content, messageType),
    content,
    rootId: readString(message, "root_id"),
    parentId: readString(message, "parent_id"),
    threadId: readString(message, "thread_id"),
    raw: payload
  };
}

export async function sendFeishuTextReply(params: {
  dataDir: string;
  config: FeishuConfig;
  messageId: string;
  text: string;
}): Promise<void> {
  await sendFeishuReply({ ...params, attachments: [] });
}

export async function sendFeishuReply(params: {
  dataDir: string;
  config: FeishuConfig;
  messageId: string;
  text: string;
  attachments?: FeishuOutgoingAttachment[];
}): Promise<void> {
  const token = await getAppAccessToken(params.dataDir, params.config);
  await sendFeishuOutgoing({
    dataDir: params.dataDir,
    config: params.config,
    token,
    text: params.text,
    attachments: params.attachments ?? [],
    replyToMessageId: params.messageId
  });
}

export async function sendFeishuTextMessage(params: {
  dataDir: string;
  config: FeishuConfig;
  chatId: string;
  text: string;
}): Promise<void> {
  await sendFeishuMessage({ ...params, attachments: [] });
}

export async function sendFeishuMessage(params: {
  dataDir: string;
  config: FeishuConfig;
  chatId: string;
  text: string;
  attachments?: FeishuOutgoingAttachment[];
}): Promise<void> {
  const token = await getAppAccessToken(params.dataDir, params.config);
  await sendFeishuOutgoing({
    dataDir: params.dataDir,
    config: params.config,
    token,
    text: params.text,
    attachments: params.attachments ?? [],
    chatId: params.chatId
  });
}

async function sendFeishuOutgoing(params: {
  dataDir: string;
  config: FeishuConfig;
  token: string;
  text: string;
  attachments: FeishuOutgoingAttachment[];
  chatId?: string;
  replyToMessageId?: string;
}): Promise<void> {
  const text = params.text.trim();
  if (text) {
    await sendFeishuMessagePayload({
      config: params.config,
      token: params.token,
      chatId: params.chatId,
      replyToMessageId: params.replyToMessageId,
      msgType: "text",
      content: { text }
    });
  }
  for (const attachment of params.attachments) {
    const uploaded = await uploadFeishuAttachment({
      dataDir: params.dataDir,
      config: params.config,
      token: params.token,
      attachment
    });
    await sendFeishuMessagePayload({
      config: params.config,
      token: params.token,
      chatId: params.chatId,
      replyToMessageId: params.replyToMessageId,
      msgType: uploaded.msgType,
      content: uploaded.content
    });
  }
}

async function sendFeishuMessagePayload(params: {
  config: FeishuConfig;
  token: string;
  msgType: string;
  content: JsonRecord;
  chatId?: string;
  replyToMessageId?: string;
}): Promise<void> {
  const response = await apiPost<FeishuApiResponse>({
    baseUrl: params.config.baseUrl,
    endpoint: params.replyToMessageId
      ? `open-apis/im/v1/messages/${encodeURIComponent(params.replyToMessageId)}/reply`
      : "open-apis/im/v1/messages?receive_id_type=chat_id",
    token: params.token,
    body: {
      ...(params.chatId ? { receive_id: params.chatId } : {}),
      msg_type: params.msgType,
      content: JSON.stringify(params.content)
    },
    label: params.replyToMessageId ? "feishu message reply" : "feishu message send",
    timeoutMs: 15_000
  });
  if (response.code !== undefined && response.code !== 0) {
    const action = params.replyToMessageId ? "reply" : "send";
    throw new Error(`feishu message ${action} failed: ${response.code} ${response.msg ?? ""}`.trim());
  }
}

async function uploadFeishuAttachment(params: {
  dataDir: string;
  config: FeishuConfig;
  token: string;
  attachment: FeishuOutgoingAttachment;
}): Promise<{ msgType: string; content: JsonRecord }> {
  const filePath = params.attachment.path;
  const fileName = normalizeDownloadFileName(params.attachment.name || basename(filePath));
  const mimeType = params.attachment.mimeType || mimeTypeFromFileName(fileName);
  const buffer = readFileSync(filePath);
  if (mimeType.startsWith("image/")) {
    const form = new FormData();
    form.append("image_type", "message");
    form.append("image", new Blob([new Uint8Array(buffer)], { type: mimeType }), fileName);
    const response = await apiPostForm<FeishuImageUploadResponse>({
      baseUrl: params.config.baseUrl,
      endpoint: "open-apis/im/v1/images",
      token: params.token,
      body: form,
      label: "feishu image upload",
      timeoutMs: 60_000
    });
    if (response.code !== undefined && response.code !== 0) {
      throw new Error(`feishu image upload failed: ${response.code} ${response.msg ?? ""}`.trim());
    }
    const imageKey = response.data?.image_key;
    if (!imageKey) throw new Error("feishu image upload response missing image_key");
    return { msgType: "image", content: { image_key: imageKey } };
  }

  const form = new FormData();
  form.append("file_type", feishuFileType(fileName, mimeType));
  form.append("file_name", fileName);
  form.append("file", new Blob([new Uint8Array(buffer)], { type: mimeType }), fileName);
  const response = await apiPostForm<FeishuFileUploadResponse>({
    baseUrl: params.config.baseUrl,
    endpoint: "open-apis/im/v1/files",
    token: params.token,
    body: form,
    label: "feishu file upload",
    timeoutMs: 60_000
  });
  if (response.code !== undefined && response.code !== 0) {
    throw new Error(`feishu file upload failed: ${response.code} ${response.msg ?? ""}`.trim());
  }
  const fileKey = response.data?.file_key;
  if (!fileKey) throw new Error("feishu file upload response missing file_key");
  return { msgType: "file", content: { file_key: fileKey } };
}

export async function saveFeishuMessageResources(params: {
  dataDir: string;
  config: FeishuConfig;
  event: FeishuMessageEvent;
  maxBytes?: number;
}): Promise<FeishuMessageResourceResult> {
  const refs = readFeishuMessageResourceRefs(params.event.content, params.event.messageType);
  if (refs.length === 0) return { saved: [], failed: [] };
  const token = await getAppAccessToken(params.dataDir, params.config);
  const saved: FeishuSavedMessageResource[] = [];
  const failed: FeishuFailedMessageResource[] = [];
  for (const ref of refs.slice(0, 4)) {
    try {
      saved.push(await saveFeishuMessageResource({
        dataDir: params.dataDir,
        config: params.config,
        token,
        messageId: params.event.messageId,
        ref,
        maxBytes: params.maxBytes ?? 30 * 1024 * 1024
      }));
    } catch (error) {
      failed.push({
        status: "failed",
        resourceType: ref.resourceType,
        fileKey: ref.fileKey,
        fileName: ref.fileName,
        message: error instanceof Error ? error.message : String(error)
      });
    }
  }
  return { saved, failed };
}

export async function testFeishuAppAccessToken(dataDir: string, config: FeishuConfig): Promise<void> {
  await getAppAccessToken(dataDir, config, true);
}

export function feishuBaseUrlForDomain(domain: "feishu" | "lark" | undefined): string {
  return domain === "lark" ? larkBaseUrl : defaultBaseUrl;
}

export function feishuAccountsUrlForDomain(domain: "feishu" | "lark" | undefined): string {
  return domain === "lark" ? larkAccountsUrl : defaultAccountsUrl;
}

export function unsupportedFeishuMessageText(messageType: string): string {
  const label = messageType || "unknown";
  return `当前飞书通道已收到 ${label} 消息，但暂时只能把媒体信息转成文字上下文处理。`;
}

async function getAppAccessToken(dataDir: string, config: FeishuConfig, forceRefresh = false): Promise<string> {
  if (!hasFeishuCredentials(config)) {
    throw new Error("飞书 App ID 和 App Secret 需要先配置");
  }
  const cachePath = join(dataDir, "app-access-token.json");
  const cached = forceRefresh ? null : readJsonFile<TokenCache>(cachePath);
  if (cached?.token && cached.expiresAt > Date.now() + 60_000) {
    return cached.token;
  }
  const response = await apiPost<AppAccessTokenResponse>({
    baseUrl: config.baseUrl || defaultBaseUrl,
    endpoint: "open-apis/auth/v3/app_access_token/internal",
    body: {
      app_id: config.appId,
      app_secret: config.appSecret
    },
    label: "feishu app_access_token",
    timeoutMs: 15_000
  });
  if (response.code !== undefined && response.code !== 0) {
    throw new Error(`feishu app_access_token failed: ${response.code} ${response.msg ?? ""}`.trim());
  }
  if (!response.app_access_token) {
    throw new Error("飞书没有返回 app_access_token");
  }
  const expiresAt = Date.now() + Math.max(60, response.expire ?? 7200) * 1000;
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(cachePath, `${JSON.stringify({ token: response.app_access_token, expiresAt }, null, 2)}\n`, "utf8");
  return response.app_access_token;
}

async function registrationPost<T>(accountsUrl: string, body: Record<string, string>): Promise<T> {
  const response = await fetchWithTimeout(new URL(registrationPath, ensureTrailingSlash(accountsUrl || defaultAccountsUrl)), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
    timeoutMs: 10_000
  });
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`飞书扫码接口返回异常：${text.slice(0, 500) || response.status}`);
  }
}

async function apiPost<T>(params: {
  baseUrl: string;
  endpoint: string;
  body: JsonRecord;
  label: string;
  token?: string;
  timeoutMs?: number;
}): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json"
  };
  if (params.token) headers.Authorization = `Bearer ${params.token}`;
  const response = await fetchWithTimeout(new URL(params.endpoint, ensureTrailingSlash(params.baseUrl || defaultBaseUrl)), {
    method: "POST",
    headers,
    body: JSON.stringify(params.body),
    timeoutMs: params.timeoutMs
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${params.label} HTTP ${response.status}: ${text.slice(0, 500)}`);
  return JSON.parse(text) as T;
}

async function apiPostForm<T>(params: {
  baseUrl: string;
  endpoint: string;
  body: FormData;
  label: string;
  token?: string;
  timeoutMs?: number;
}): Promise<T> {
  const headers: Record<string, string> = {};
  if (params.token) headers.Authorization = `Bearer ${params.token}`;
  const response = await fetchWithTimeout(new URL(params.endpoint, ensureTrailingSlash(params.baseUrl || defaultBaseUrl)), {
    method: "POST",
    headers,
    body: params.body,
    timeoutMs: params.timeoutMs
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${params.label} HTTP ${response.status}: ${text.slice(0, 500)}`);
  return JSON.parse(text) as T;
}

async function fetchWithTimeout(url: URL, options: RequestInit & { timeoutMs?: number }): Promise<Response> {
  const controller = options.timeoutMs ? new AbortController() : undefined;
  const timer = options.timeoutMs && controller
    ? setTimeout(() => controller.abort(), options.timeoutMs)
    : undefined;
  try {
    return await fetch(url, {
      ...options,
      signal: controller?.signal
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function parseFeishuContent(rawContent: string, messageType: string): string {
  if (!rawContent) return "";
  try {
    const parsed = JSON.parse(rawContent) as unknown;
    if (!isRecord(parsed)) return rawContent.trim();
    if (messageType === "text") return readString(parsed, "text").trim();
    if (messageType === "post") return parseFeishuPostText(parsed).trim();
    if (messageType === "audio") {
      const speechToText = readString(parsed, "speech_to_text").trim();
      return speechToText ? `[语音转文字]\n${speechToText}` : mediaPlaceholder(parsed, "音频");
    }
    if (messageType === "image") return mediaPlaceholder(parsed, "图片");
    if (messageType === "file") return mediaPlaceholder(parsed, "文件");
    if (messageType === "video" || messageType === "media") return mediaPlaceholder(parsed, "视频");
    if (messageType === "sticker") return mediaPlaceholder(parsed, "表情");
    if (messageType === "share_chat") {
      return readString(parsed, "body") ||
        readString(parsed, "summary") ||
        (readString(parsed, "share_chat_id") ? `[转发会话: ${readString(parsed, "share_chat_id")}]` : "[转发会话]");
    }
    if (messageType === "merge_forward") return "[合并转发消息]";
  } catch {
    return rawContent.trim();
  }
  return rawContent.trim();
}

type FeishuMessageResourceRef = {
  fileKey: string;
  fileName: string;
  resourceType: string;
  apiTypes: string[];
};

async function saveFeishuMessageResource(params: {
  dataDir: string;
  config: FeishuConfig;
  token: string;
  messageId: string;
  ref: FeishuMessageResourceRef;
  maxBytes: number;
}): Promise<FeishuSavedMessageResource> {
  const attempts = params.ref.apiTypes.length > 0 ? params.ref.apiTypes : ["file"];
  let lastError: Error | null = null;
  for (const apiType of attempts) {
    try {
      return await saveFeishuMessageResourceWithType({
        ...params,
        apiType
      });
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }
  throw lastError ?? new Error("飞书资源下载失败");
}

async function saveFeishuMessageResourceWithType(params: {
  dataDir: string;
  config: FeishuConfig;
  token: string;
  messageId: string;
  ref: FeishuMessageResourceRef;
  maxBytes: number;
  apiType: string;
}): Promise<FeishuSavedMessageResource> {
  const url = new URL(
    `open-apis/im/v1/messages/${encodeURIComponent(params.messageId)}/resources/${encodeURIComponent(params.ref.fileKey)}`,
    ensureTrailingSlash(params.config.baseUrl || defaultBaseUrl)
  );
  url.searchParams.set("type", params.apiType);
  const response = await fetchWithTimeout(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${params.token}` },
    timeoutMs: 60_000
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`飞书资源下载失败：HTTP ${response.status} ${body.slice(0, 240)}`.trim());
  }
  const contentLength = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(contentLength) && contentLength > params.maxBytes) {
    throw new Error(`飞书资源超过 ${Math.floor(params.maxBytes / 1024 / 1024)}MB`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength > params.maxBytes) {
    throw new Error(`飞书资源超过 ${Math.floor(params.maxBytes / 1024 / 1024)}MB`);
  }
  const contentType = response.headers.get("content-type") ?? "";
  const fileName = normalizeDownloadFileName(
    params.ref.fileName ||
      readContentDispositionFileName(response.headers.get("content-disposition") ?? "") ||
      `${params.ref.resourceType}-${randomUUID()}${extensionFromContentType(contentType)}`
  );
  const mediaDir = join(params.dataDir, "media");
  mkdirSync(mediaDir, { recursive: true });
  const outputPath = join(mediaDir, `${Date.now()}-${randomUUID()}-${fileName}`);
  writeFileSync(outputPath, buffer);
  return {
    status: "saved",
    path: outputPath,
    contentType,
    fileName,
    resourceType: params.ref.resourceType,
    fileKey: params.ref.fileKey
  };
}

function readFeishuMessageResourceRefs(rawContent: string, messageType: string): FeishuMessageResourceRef[] {
  if (!rawContent) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent) as unknown;
  } catch {
    return [];
  }
  if (!isRecord(parsed)) return [];
  const fileName = readString(parsed, "file_name") || readString(parsed, "name");
  const imageKey = readString(parsed, "image_key");
  const fileKey = readString(parsed, "file_key");
  if (messageType === "image" && imageKey) {
    return [{ fileKey: imageKey, fileName, resourceType: "image", apiTypes: ["image"] }];
  }
  if ((messageType === "file" || messageType === "audio" || messageType === "sticker") && fileKey) {
    return [{ fileKey, fileName, resourceType: messageType, apiTypes: ["file"] }];
  }
  if ((messageType === "video" || messageType === "media") && fileKey) {
    return [{ fileKey, fileName, resourceType: "video", apiTypes: ["file", "media"] }];
  }
  return [];
}

function readContentDispositionFileName(value: string): string {
  const utf8Match = value.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^"(.*)"$/, "$1"));
    } catch {
      return utf8Match[1].trim().replace(/^"(.*)"$/, "$1");
    }
  }
  return value.match(/filename="?([^";]+)"?/i)?.[1]?.trim() ?? "";
}

function normalizeDownloadFileName(value: string): string {
  return value.trim().replace(/[<>:"/\\|?*\x00-\x1F]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 120) || "resource.bin";
}

function extensionFromContentType(contentType: string): string {
  const normalized = contentType.split(";")[0]?.trim().toLowerCase();
  if (normalized === "image/png") return ".png";
  if (normalized === "image/jpeg") return ".jpg";
  if (normalized === "image/gif") return ".gif";
  if (normalized === "image/webp") return ".webp";
  if (normalized === "audio/mpeg") return ".mp3";
  if (normalized === "audio/ogg") return ".ogg";
  if (normalized === "video/mp4") return ".mp4";
  if (normalized === "application/pdf") return ".pdf";
  return ".bin";
}

function feishuFileType(fileName: string, mimeType: string): string {
  const extension = extname(fileName).toLowerCase();
  if (extension === ".opus" || mimeType === "audio/opus") return "opus";
  if (extension === ".mp4" || mimeType === "video/mp4") return "mp4";
  if (extension === ".pdf" || mimeType === "application/pdf") return "pdf";
  if (extension === ".doc" || extension === ".docx") return "doc";
  if (extension === ".xls" || extension === ".xlsx") return "xls";
  if (extension === ".ppt" || extension === ".pptx") return "ppt";
  return "stream";
}

function mimeTypeFromFileName(filePath: string): string {
  const extension = extname(filePath).toLowerCase();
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
  if (extension === ".opus") return "audio/opus";
  if (extension === ".pdf") return "application/pdf";
  if (extension === ".txt" || extension === ".md") return "text/plain";
  if (extension === ".csv") return "text/csv";
  if (extension === ".json") return "application/json";
  if (extension === ".doc") return "application/msword";
  if (extension === ".docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (extension === ".xls") return "application/vnd.ms-excel";
  if (extension === ".xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (extension === ".ppt") return "application/vnd.ms-powerpoint";
  if (extension === ".pptx") return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  return "application/octet-stream";
}

function parseFeishuPostText(record: JsonRecord): string {
  const content = record.content;
  if (!Array.isArray(content)) return "";
  const lines: string[] = [];
  for (const row of content) {
    if (!Array.isArray(row)) continue;
    const parts: string[] = [];
    for (const item of row) {
      if (!isRecord(item)) continue;
      const tag = readString(item, "tag");
      if (tag === "text" || tag === "a" || tag === "at") {
        const text = readString(item, "text") || readString(item, "name");
        if (text.trim()) parts.push(text.trim());
      } else if (tag === "img") {
        parts.push("[图片]");
      } else if (tag === "media") {
        parts.push("[媒体]");
      }
    }
    if (parts.length > 0) lines.push(parts.join(""));
  }
  return lines.join("\n");
}

function mediaPlaceholder(record: JsonRecord, label: string): string {
  const fileName = readString(record, "file_name") || readString(record, "name");
  const imageKey = readString(record, "image_key");
  const fileKey = readString(record, "file_key");
  const keyText = imageKey || fileKey ? `，资源 key：${imageKey || fileKey}` : "";
  return fileName ? `[${label}: ${fileName}${keyText}]` : `[${label}${keyText}]`;
}

function readSenderId(senderId: JsonRecord): string {
  return readString(senderId, "open_id") ||
    readString(senderId, "user_id") ||
    readString(senderId, "union_id");
}

function normalizeCallbackPath(value: string): string {
  const trimmed = value.trim() || "/pi-channels/feishu";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function normalizeGroupPolicy(value: unknown, fallback: FeishuConfig["groupPolicy"]): FeishuConfig["groupPolicy"] {
  if (value === "ignore" || value === "reply" || value === "notice") return value;
  return fallback;
}

function normalizeGroupSessionMode(
  value: unknown,
  fallback: FeishuConfig["groupSessionMode"]
): FeishuConfig["groupSessionMode"] {
  if (value === "group" || value === "group-user") return value;
  return fallback;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function ensureTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

function readString(record: JsonRecord, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}

function readRecord(record: JsonRecord, key: string): JsonRecord {
  const value = record[key];
  return isRecord(value) ? value : {};
}

function readJsonFile<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJsonFile(filePath: string, value: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function scanSessionPath(dataDir: string, sessionKey: string): string {
  return join(dataDir, "scan-sessions", `${sessionKey.replace(/[^a-zA-Z0-9_.-]+/g, "-")}.json`);
}

function cryptoRandomId(): string {
  return randomUUID();
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
