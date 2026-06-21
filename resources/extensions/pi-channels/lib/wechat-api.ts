import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type JsonRecord = Record<string, unknown>;

export type WechatAccount = {
  accountId: string;
  rawAccountId: string;
  token: string;
  baseUrl: string;
  userId?: string;
  savedAt: string;
};

export type LoginSession = {
  sessionKey: string;
  qrcode: string;
  qrContent: string;
  startedAt: number;
  currentApiBaseUrl: string;
};

export type WechatMessageItem = {
  type?: number;
  text_item?: { text?: string };
  voice_item?: { text?: string; duration?: number };
  image_item?: JsonRecord;
  file_item?: { file_name?: string; file_size?: number } & JsonRecord;
  video_item?: JsonRecord;
  ref_msg?: {
    title?: string;
    message_item?: WechatMessageItem;
  };
};

export type WechatMessage = {
  seq?: number;
  message_id?: number;
  from_user_id?: string;
  to_user_id?: string;
  session_id?: string;
  group_id?: string;
  message_type?: number;
  message_state?: number;
  item_list?: WechatMessageItem[];
  context_token?: string;
};

export type GetUpdatesResp = {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  msgs?: WechatMessage[];
  get_updates_buf?: string;
  longpolling_timeout_ms?: number;
};

type QrCodeResponse = {
  qrcode?: string;
  qrcode_img_content?: string;
};

type QrStatusResponse = {
  status?: string;
  bot_token?: string;
  ilink_bot_id?: string;
  baseurl?: string;
  ilink_user_id?: string;
  redirect_host?: string;
};

const defaultBaseUrl = "https://ilinkai.weixin.qq.com";
const channelVersion = "0.1.0";
const ilinkAppId = "bot";
const ilinkClientVersion = String((0 << 24) | (1 << 16) | (0 << 8) | 0);

export function dataFile(dataDir: string, name: string): string {
  return join(dataDir, name);
}

export function readAccount(dataDir: string): WechatAccount | null {
  return readJsonFile<WechatAccount>(dataFile(dataDir, "account.json"));
}

export function saveAccount(dataDir: string, account: WechatAccount): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(dataFile(dataDir, "account.json"), `${JSON.stringify(account, null, 2)}\n`, "utf8");
}

export function clearAccount(dataDir: string): void {
  rmSync(dataFile(dataDir, "account.json"), { force: true });
  rmSync(dataFile(dataDir, "sync.json"), { force: true });
  rmSync(join(dataDir, "login-sessions"), { recursive: true, force: true });
}

export function loadGetUpdatesBuf(dataDir: string): string {
  return readJsonFile<{ getUpdatesBuf?: string }>(dataFile(dataDir, "sync.json"))?.getUpdatesBuf ?? "";
}

export function saveGetUpdatesBuf(dataDir: string, getUpdatesBuf: string): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(dataFile(dataDir, "sync.json"), `${JSON.stringify({ getUpdatesBuf }, null, 2)}\n`, "utf8");
}

export async function startLogin(dataDir: string): Promise<LoginSession> {
  mkdirSync(join(dataDir, "login-sessions"), { recursive: true });
  const existingToken = readAccount(dataDir)?.token;
  const response = await apiPost<QrCodeResponse>({
    baseUrl: defaultBaseUrl,
    endpoint: "ilink/bot/get_bot_qrcode?bot_type=3",
    body: { local_token_list: existingToken ? [existingToken] : [] },
    label: "get_bot_qrcode"
  });
  if (!response.qrcode || !response.qrcode_img_content) {
    throw new Error("微信没有返回二维码内容");
  }
  const session: LoginSession = {
    sessionKey: randomUUID(),
    qrcode: response.qrcode,
    qrContent: response.qrcode_img_content,
    startedAt: Date.now(),
    currentApiBaseUrl: defaultBaseUrl
  };
  writeLoginSession(dataDir, session);
  return session;
}

export async function waitLogin(dataDir: string, sessionKey: string): Promise<{
  status: "pending" | "success" | "error";
  message: string;
  account?: WechatAccount;
  session?: LoginSession;
}> {
  const session = readLoginSession(dataDir, sessionKey);
  if (!session) return { status: "error", message: "扫码会话不存在，请重新生成二维码" };
  if (Date.now() - session.startedAt > 5 * 60_000) {
    removeLoginSession(dataDir, sessionKey);
    return { status: "error", message: "二维码已过期，请重新扫码绑定" };
  }

  const response = await apiGet<QrStatusResponse>({
    baseUrl: session.currentApiBaseUrl,
    endpoint: `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(session.qrcode)}`,
    label: "get_qrcode_status",
    timeoutMs: 35_000
  });
  if (response.status === "wait") return { status: "pending", message: "请用手机微信扫码确认", session };
  if (response.status === "scaned") return { status: "pending", message: "已扫码，请在手机微信里确认", session };
  if (response.status === "scaned_but_redirect" && response.redirect_host) {
    const nextSession = { ...session, currentApiBaseUrl: `https://${response.redirect_host}` };
    writeLoginSession(dataDir, nextSession);
    return { status: "pending", message: "已扫码，正在切换微信线路", session: nextSession };
  }
  if (response.status === "need_verifycode") {
    return { status: "error", message: "微信要求输入验证码，当前扫码面板暂未支持，请稍后重试" };
  }
  if (response.status === "expired") {
    removeLoginSession(dataDir, sessionKey);
    return { status: "error", message: "二维码已过期，请重新扫码绑定" };
  }
  if (response.status === "binded_redirect") {
    removeLoginSession(dataDir, sessionKey);
    return { status: "success", message: "这个微信已经绑定过，保留当前本地凭据" };
  }
  if (response.status !== "confirmed") {
    return { status: "pending", message: `等待微信确认：${response.status ?? "wait"}`, session };
  }
  if (!response.bot_token || !response.ilink_bot_id) {
    return { status: "error", message: "微信确认成功，但没有返回可保存的账号凭据" };
  }
  const account: WechatAccount = {
    accountId: normalizeAccountId(response.ilink_bot_id),
    rawAccountId: response.ilink_bot_id,
    token: response.bot_token,
    baseUrl: response.baseurl || defaultBaseUrl,
    userId: response.ilink_user_id,
    savedAt: new Date().toISOString()
  };
  saveAccount(dataDir, account);
  removeLoginSession(dataDir, sessionKey);
  return { status: "success", message: "微信绑定完成，保存并重载后开始监听", account };
}

export async function notifyStart(account: WechatAccount): Promise<void> {
  await apiPost({
    baseUrl: account.baseUrl,
    endpoint: "ilink/bot/msg/notifystart",
    token: account.token,
    body: { base_info: baseInfo() },
    label: "notifystart",
    timeoutMs: 10_000
  });
}

export async function notifyStop(account: WechatAccount): Promise<void> {
  await apiPost({
    baseUrl: account.baseUrl,
    endpoint: "ilink/bot/msg/notifystop",
    token: account.token,
    body: { base_info: baseInfo() },
    label: "notifystop",
    timeoutMs: 10_000
  });
}

export async function getUpdates(params: {
  account: WechatAccount;
  getUpdatesBuf: string;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<GetUpdatesResp> {
  return apiPost<GetUpdatesResp>({
    baseUrl: params.account.baseUrl,
    endpoint: "ilink/bot/getupdates",
    token: params.account.token,
    body: {
      get_updates_buf: params.getUpdatesBuf,
      base_info: baseInfo()
    },
    label: "getupdates",
    timeoutMs: params.timeoutMs,
    signal: params.signal
  });
}

export async function sendTextMessage(params: {
  account: WechatAccount;
  to: string;
  text: string;
  groupId?: string;
  contextToken?: string;
  runId?: string;
}): Promise<void> {
  await apiPost({
    baseUrl: params.account.baseUrl,
    endpoint: "ilink/bot/sendmessage",
    token: params.account.token,
    body: {
      msg: {
        from_user_id: "",
        to_user_id: params.to,
        group_id: params.groupId,
        client_id: `piagentui-wechat-${randomUUID()}`,
        message_type: 2,
        message_state: 2,
        item_list: params.text ? [{ type: 1, text_item: { text: params.text } }] : undefined,
        context_token: params.contextToken,
        run_id: params.runId
      },
      base_info: baseInfo()
    },
    label: "sendmessage",
    timeoutMs: 15_000
  });
}

export function extractText(message: WechatMessage): string {
  return bodyFromItemList(message.item_list).trim();
}

function bodyFromItemList(itemList: WechatMessageItem[] | undefined): string {
  if (!itemList?.length) return "";
  for (const item of itemList) {
    if (item.type === 1 && typeof item.text_item?.text === "string") {
      const text = item.text_item.text;
      const quoted = quotedText(item);
      return quoted ? `${quoted}\n${text}` : text;
    }
    if (item.type === 3 && typeof item.voice_item?.text === "string") {
      return `[语音转文字]\n${item.voice_item.text}`;
    }
  }
  return "";
}

function quotedText(item: WechatMessageItem): string {
  const ref = item.ref_msg;
  if (!ref) return "";
  const parts = [
    ref.title,
    ref.message_item ? bodyFromItemList([ref.message_item]) : ""
  ].filter((part): part is string => typeof part === "string" && part.trim().length > 0);
  return parts.length > 0 ? `[引用: ${parts.join(" | ")}]` : "";
}

function writeLoginSession(dataDir: string, session: LoginSession): void {
  writeFileSync(loginSessionPath(dataDir, session.sessionKey), `${JSON.stringify(session, null, 2)}\n`, "utf8");
}

function readLoginSession(dataDir: string, sessionKey: string): LoginSession | null {
  return readJsonFile<LoginSession>(loginSessionPath(dataDir, sessionKey));
}

function removeLoginSession(dataDir: string, sessionKey: string): void {
  rmSync(loginSessionPath(dataDir, sessionKey), { force: true });
}

function loginSessionPath(dataDir: string, sessionKey: string): string {
  return join(dataDir, "login-sessions", `${safeFileName(sessionKey)}.json`);
}

function readJsonFile<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

async function apiGet<T>(params: {
  baseUrl: string;
  endpoint: string;
  label: string;
  timeoutMs?: number;
}): Promise<T> {
  const response = await fetchWithTimeout(new URL(params.endpoint, ensureTrailingSlash(params.baseUrl)), {
    method: "GET",
    headers: commonHeaders(),
    timeoutMs: params.timeoutMs
  });
  return parseResponse<T>(response, params.label);
}

async function apiPost<T = JsonRecord>(params: {
  baseUrl: string;
  endpoint: string;
  body: JsonRecord;
  label: string;
  token?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    AuthorizationType: "ilink_bot_token",
    "X-WECHAT-UIN": randomWechatUin(),
    ...commonHeaders()
  };
  if (params.token) headers.Authorization = `Bearer ${params.token}`;
  const response = await fetchWithTimeout(new URL(params.endpoint, ensureTrailingSlash(params.baseUrl)), {
    method: "POST",
    headers,
    body: JSON.stringify(params.body),
    timeoutMs: params.timeoutMs,
    signal: params.signal
  });
  return parseResponse<T>(response, params.label);
}

async function fetchWithTimeout(url: URL, options: RequestInit & { timeoutMs?: number }): Promise<Response> {
  const controller = options.timeoutMs || options.signal ? new AbortController() : undefined;
  const timer = options.timeoutMs && controller
    ? setTimeout(() => controller.abort(), options.timeoutMs)
    : undefined;
  const abortListener = () => controller?.abort();
  options.signal?.addEventListener("abort", abortListener, { once: true });
  try {
    return await fetch(url, {
      ...options,
      signal: controller?.signal ?? options.signal
    });
  } finally {
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener("abort", abortListener);
  }
}

async function parseResponse<T>(response: Response, label: string): Promise<T> {
  const text = await response.text();
  if (!response.ok) throw new Error(`${label} HTTP ${response.status}: ${text.slice(0, 500)}`);
  return JSON.parse(text) as T;
}

function commonHeaders(): Record<string, string> {
  return {
    "iLink-App-Id": ilinkAppId,
    "iLink-App-ClientVersion": ilinkClientVersion
  };
}

function baseInfo(): JsonRecord {
  return {
    channel_version: channelVersion,
    bot_agent: "PiAgentUI/0.1.0"
  };
}

function randomWechatUin(): string {
  const uint32 = randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(uint32), "utf8").toString("base64");
}

function ensureTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

function normalizeAccountId(value: string): string {
  return safeFileName(value.replace(/@/g, "-"));
}

function safeFileName(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "") || "default";
}
