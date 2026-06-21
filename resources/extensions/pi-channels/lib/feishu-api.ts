import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type JsonRecord = Record<string, unknown>;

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
  groupPolicy: "ignore" | "reply" | "notice";
  replyPrefix: string;
  workerTimeoutMs: number;
  sessionPrefix: string;
  transport: "websocket" | "webhook";
};

export type FeishuMessageEvent = {
  eventId: string;
  messageId: string;
  senderId: string;
  chatId: string;
  chatType: string;
  messageType: string;
  text: string;
  raw: JsonRecord;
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
    replyPrefix: typeof raw.replyPrefix === "string" ? raw.replyPrefix : defaults.replyPrefix,
    workerTimeoutMs: clampInt(raw.workerTimeoutMs, 30_000, 1_800_000, defaults.workerTimeoutMs),
    sessionPrefix: nonEmptyString(raw.sessionPrefix) ?? defaults.sessionPrefix,
    transport: raw.transport === "webhook" ? "webhook" : "websocket"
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
  return {
    eventId: readString(header, "event_id") || messageId,
    messageId,
    senderId: senderId || chatId,
    chatId,
    chatType: readString(message, "chat_type") || "",
    messageType,
    text: messageType === "text" ? parseFeishuText(readString(message, "content")) : "",
    raw: payload
  };
}

export async function sendFeishuTextReply(params: {
  dataDir: string;
  config: FeishuConfig;
  messageId: string;
  text: string;
}): Promise<void> {
  const token = await getAppAccessToken(params.dataDir, params.config);
  const response = await apiPost<FeishuApiResponse>({
    baseUrl: params.config.baseUrl,
    endpoint: `open-apis/im/v1/messages/${encodeURIComponent(params.messageId)}/reply`,
    token,
    body: {
      msg_type: "text",
      content: JSON.stringify({ text: params.text })
    },
    label: "feishu message reply",
    timeoutMs: 15_000
  });
  if (response.code !== undefined && response.code !== 0) {
    throw new Error(`feishu message reply failed: ${response.code} ${response.msg ?? ""}`.trim());
  }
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
  return `当前飞书通道暂时只支持文字消息，收到的消息类型是 ${label}。`;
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

function parseFeishuText(rawContent: string): string {
  if (!rawContent) return "";
  try {
    const parsed = JSON.parse(rawContent) as unknown;
    if (isRecord(parsed)) return readString(parsed, "text").trim();
  } catch {
    return rawContent.trim();
  }
  return "";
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
