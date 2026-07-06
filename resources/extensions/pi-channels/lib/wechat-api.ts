import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";

export type JsonRecord = Record<string, unknown>;

export type WechatCdnMedia = {
  encrypt_query_param?: string;
  aes_key?: string;
  encrypt_type?: number;
} & JsonRecord;

export type WechatSavedMessageResource = {
  status: "saved";
  path: string;
  contentType: string;
  fileName: string;
  resourceType: "image" | "voice" | "file" | "video";
  byteLength: number;
};

export type WechatFailedMessageResource = {
  status: "failed";
  resourceType: "image" | "voice" | "file" | "video";
  fileName: string;
  message: string;
};

export type WechatMessageResourceResult = {
  saved: WechatSavedMessageResource[];
  failed: WechatFailedMessageResource[];
};

export type WechatOutgoingAttachment = {
  path: string;
  name?: string;
  mimeType?: string;
};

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
  voice_item?: {
    media?: WechatCdnMedia;
    text?: string;
    duration?: number;
    playtime?: number;
    encode_type?: number;
    file_size?: number;
  } & JsonRecord;
  image_item?: {
    media?: WechatCdnMedia;
    thumb_media?: WechatCdnMedia;
    aeskey?: string;
    aes_key?: string;
    url?: string;
    mid_size?: number;
    hd_size?: number;
    thumb_size?: number;
  } & JsonRecord;
  file_item?: {
    media?: WechatCdnMedia;
    file_name?: string;
    file_size?: number;
    len?: string;
  } & JsonRecord;
  video_item?: {
    media?: WechatCdnMedia;
    thumb_media?: WechatCdnMedia;
    video_size?: number;
    play_length?: number;
  } & JsonRecord;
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

type GetUploadUrlResponse = {
  upload_param?: string;
  thumb_upload_param?: string;
  ret?: number;
  errmsg?: string;
};

type UploadedWechatMedia = {
  downloadEncryptedQueryParam: string;
  aeskey: string;
  fileSize: number;
  fileSizeCiphertext: number;
};

const defaultBaseUrl = "https://ilinkai.weixin.qq.com";
const defaultCdnBaseUrl = "https://novac2c.cdn.weixin.qq.com/c2c";
const channelVersion = "0.1.0";
const ilinkAppId = "bot";
const ilinkClientVersion = String((0 << 24) | (1 << 16) | (0 << 8) | 0);
const wechatUploadMediaType = {
  image: 1,
  video: 2,
  file: 3
} as const;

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
    body: {
      local_token_list: existingToken ? [existingToken] : [],
      base_info: baseInfo()
    },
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
  await sendWechatMessage({ ...params, attachments: [] });
}

export async function sendWechatMessage(params: {
  account: WechatAccount;
  to: string;
  text: string;
  attachments?: WechatOutgoingAttachment[];
  groupId?: string;
  contextToken?: string;
  runId?: string;
}): Promise<void> {
  const text = params.text.trim();
  if (text) {
    await sendWechatMessageItem({
      account: params.account,
      to: params.to,
      groupId: params.groupId,
      contextToken: params.contextToken,
      runId: params.runId,
      item: { type: 1, text_item: { text } }
    });
  }
  for (const attachment of params.attachments ?? []) {
    const item = await createWechatAttachmentItem(params.account, params.to, attachment);
    await sendWechatMessageItem({
      account: params.account,
      to: params.to,
      groupId: params.groupId,
      contextToken: params.contextToken,
      runId: params.runId,
      item
    });
  }
}

async function sendWechatMessageItem(params: {
  account: WechatAccount;
  to: string;
  item: WechatMessageItem;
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
        item_list: [params.item],
        context_token: params.contextToken,
        run_id: params.runId
      },
      base_info: baseInfo()
    },
    label: "sendmessage",
    timeoutMs: 15_000
  });
}

async function createWechatAttachmentItem(
  account: WechatAccount,
  toUserId: string,
  attachment: WechatOutgoingAttachment
): Promise<WechatMessageItem> {
  const filePath = attachment.path;
  const fileName = normalizeDownloadFileName(attachment.name || basename(filePath));
  const mimeType = attachment.mimeType || mimeTypeFromFileName(fileName);
  if (mimeType.startsWith("image/")) {
    const uploaded = await uploadWechatMedia(account, toUserId, filePath, wechatUploadMediaType.image);
    return {
      type: 2,
      image_item: {
        media: uploadedMediaReference(uploaded),
        mid_size: uploaded.fileSizeCiphertext
      }
    };
  }
  if (mimeType.startsWith("video/")) {
    const uploaded = await uploadWechatMedia(account, toUserId, filePath, wechatUploadMediaType.video);
    return {
      type: 5,
      video_item: {
        media: uploadedMediaReference(uploaded),
        video_size: uploaded.fileSizeCiphertext
      }
    };
  }
  const uploaded = await uploadWechatMedia(account, toUserId, filePath, wechatUploadMediaType.file);
  return {
    type: 4,
    file_item: {
      media: uploadedMediaReference(uploaded),
      file_name: fileName,
      len: String(uploaded.fileSize)
    }
  };
}

function uploadedMediaReference(uploaded: UploadedWechatMedia): WechatCdnMedia {
  return {
    encrypt_query_param: uploaded.downloadEncryptedQueryParam,
    aes_key: Buffer.from(uploaded.aeskey).toString("base64"),
    encrypt_type: 1
  };
}

async function uploadWechatMedia(
  account: WechatAccount,
  toUserId: string,
  filePath: string,
  mediaType: number
): Promise<UploadedWechatMedia> {
  const plaintext = readFileSync(filePath);
  const rawsize = plaintext.byteLength;
  const rawfilemd5 = createHash("md5").update(plaintext).digest("hex");
  const filekey = randomBytes(16).toString("hex");
  const aeskey = randomBytes(16);
  const uploadUrlResp = await apiPost<GetUploadUrlResponse>({
    baseUrl: account.baseUrl,
    endpoint: "ilink/bot/getuploadurl",
    token: account.token,
    body: {
      filekey,
      media_type: mediaType,
      to_user_id: toUserId,
      rawsize,
      rawfilemd5,
      filesize: aesEcbPaddedSize(rawsize),
      no_need_thumb: true,
      aeskey: aeskey.toString("hex"),
      base_info: baseInfo()
    },
    label: "getuploadurl",
    timeoutMs: 15_000
  });
  if (!uploadUrlResp.upload_param) {
    throw new Error(`wechat upload url missing: ${uploadUrlResp.errmsg ?? JSON.stringify(uploadUrlResp)}`);
  }
  const downloadParam = await uploadBufferToWechatCdn({
    buffer: plaintext,
    uploadParam: uploadUrlResp.upload_param,
    filekey,
    aeskey
  });
  return {
    downloadEncryptedQueryParam: downloadParam,
    aeskey: aeskey.toString("hex"),
    fileSize: rawsize,
    fileSizeCiphertext: aesEcbPaddedSize(rawsize)
  };
}

async function uploadBufferToWechatCdn(params: {
  buffer: Buffer;
  uploadParam: string;
  filekey: string;
  aeskey: Buffer;
}): Promise<string> {
  const ciphertext = encryptAesEcb(params.buffer, params.aeskey);
  const uploadUrl = buildCdnUploadUrl(params.uploadParam, params.filekey, defaultCdnBaseUrl);
  let lastError: Error | null = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetchWithTimeout(new URL(uploadUrl), {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: new Uint8Array(ciphertext),
        timeoutMs: 60_000
      });
      if (response.status >= 400 && response.status < 500) {
        const message = response.headers.get("x-error-message") ?? await response.text().catch(() => "");
        throw new Error(`wechat CDN upload client error ${response.status}: ${message}`);
      }
      if (response.status !== 200) {
        const message = response.headers.get("x-error-message") ?? `status ${response.status}`;
        throw new Error(`wechat CDN upload failed: ${message}`);
      }
      const downloadParam = response.headers.get("x-encrypted-param") ?? "";
      if (!downloadParam) throw new Error("wechat CDN upload response missing x-encrypted-param");
      return downloadParam;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (lastError.message.includes("client error")) break;
    }
  }
  throw lastError ?? new Error("wechat CDN upload failed");
}

function buildCdnUploadUrl(uploadParam: string, filekey: string, cdnBaseUrl: string): string {
  return `${cdnBaseUrl}/upload?encrypted_query_param=${encodeURIComponent(uploadParam)}&filekey=${encodeURIComponent(filekey)}`;
}

function encryptAesEcb(plaintext: Buffer, key: Buffer): Buffer {
  const cipher = createCipheriv("aes-128-ecb", key, null);
  return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

function aesEcbPaddedSize(size: number): number {
  return size + (16 - (size % 16));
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

export async function saveWechatMessageResources(params: {
  dataDir: string;
  message: WechatMessage;
  maxBytes?: number;
}): Promise<WechatMessageResourceResult> {
  const refs = readWechatMessageResourceRefs(params.message);
  if (refs.length === 0) return { saved: [], failed: [] };
  const saved: WechatSavedMessageResource[] = [];
  const failed: WechatFailedMessageResource[] = [];
  for (const ref of refs.slice(0, 4)) {
    try {
      saved.push(await saveWechatMessageResource({
        dataDir: params.dataDir,
        ref,
        maxBytes: params.maxBytes ?? 30 * 1024 * 1024
      }));
    } catch (error) {
      failed.push({
        status: "failed",
        resourceType: ref.resourceType,
        fileName: ref.fileName,
        message: error instanceof Error ? error.message : String(error)
      });
    }
  }
  return { saved, failed };
}

export function extractText(message: WechatMessage): string {
  return bodyFromItemList(message.item_list).trim();
}

type WechatMessageResourceRef = {
  resourceType: "image" | "voice" | "file" | "video";
  fileName: string;
  encryptedQueryParam: string;
  aesKeyBase64: string;
};

async function saveWechatMessageResource(params: {
  dataDir: string;
  ref: WechatMessageResourceRef;
  maxBytes: number;
}): Promise<WechatSavedMessageResource> {
  const url = buildCdnDownloadUrl(params.ref.encryptedQueryParam, defaultCdnBaseUrl);
  const downloaded = await fetchCdnBytes(url, params.maxBytes);
  const decrypted = decryptAesEcb(downloaded.buffer, parseAesKey(params.ref.aesKeyBase64));
  if (decrypted.byteLength > params.maxBytes) {
    throw new Error(`微信媒体超过 ${Math.floor(params.maxBytes / 1024 / 1024)}MB`);
  }
  const fileName = normalizeDownloadFileName(params.ref.fileName);
  const mediaDir = join(params.dataDir, "media");
  mkdirSync(mediaDir, { recursive: true });
  const outputPath = join(mediaDir, `${Date.now()}-${randomUUID()}-${fileName}`);
  writeFileSync(outputPath, decrypted);
  return {
    status: "saved",
    path: outputPath,
    contentType: downloaded.contentType,
    fileName,
    resourceType: params.ref.resourceType,
    byteLength: decrypted.byteLength
  };
}

function readWechatMessageResourceRefs(message: WechatMessage): WechatMessageResourceRef[] {
  const refs: WechatMessageResourceRef[] = [];
  for (const item of message.item_list ?? []) {
    const ref = readWechatMessageResourceRef(item);
    if (ref) refs.push(ref);
  }
  return refs;
}

function readWechatMessageResourceRef(item: WechatMessageItem): WechatMessageResourceRef | null {
  if (item.type === 2 && item.image_item?.media?.encrypt_query_param) {
    const aesKeyBase64 = aesKeyBase64FromHex(item.image_item.aeskey || item.image_item.aes_key) ||
      item.image_item.media.aes_key;
    if (!aesKeyBase64) return null;
    return {
      resourceType: "image",
      fileName: `image${extensionFromUrl(item.image_item.url) || ".jpg"}`,
      encryptedQueryParam: item.image_item.media.encrypt_query_param,
      aesKeyBase64
    };
  }
  if (item.type === 3 && item.voice_item?.media?.encrypt_query_param && item.voice_item.media.aes_key) {
    return {
      resourceType: "voice",
      fileName: `voice${extensionFromVoiceEncoding(item.voice_item.encode_type)}`,
      encryptedQueryParam: item.voice_item.media.encrypt_query_param,
      aesKeyBase64: item.voice_item.media.aes_key
    };
  }
  if (item.type === 4 && item.file_item?.media?.encrypt_query_param && item.file_item.media.aes_key) {
    return {
      resourceType: "file",
      fileName: item.file_item.file_name || "file.bin",
      encryptedQueryParam: item.file_item.media.encrypt_query_param,
      aesKeyBase64: item.file_item.media.aes_key
    };
  }
  if (item.type === 5 && item.video_item?.media?.encrypt_query_param && item.video_item.media.aes_key) {
    return {
      resourceType: "video",
      fileName: "video.mp4",
      encryptedQueryParam: item.video_item.media.encrypt_query_param,
      aesKeyBase64: item.video_item.media.aes_key
    };
  }
  return null;
}

async function fetchCdnBytes(url: string, maxBytes: number): Promise<{ buffer: Buffer; contentType: string }> {
  const response = await fetchWithTimeout(new URL(url), { method: "GET", timeoutMs: 60_000 });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`微信 CDN 下载失败：HTTP ${response.status} ${body.slice(0, 240)}`.trim());
  }
  const contentLength = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error(`微信媒体超过 ${Math.floor(maxBytes / 1024 / 1024)}MB`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength > maxBytes) {
    throw new Error(`微信媒体超过 ${Math.floor(maxBytes / 1024 / 1024)}MB`);
  }
  return {
    buffer,
    contentType: response.headers.get("content-type") ?? ""
  };
}

function buildCdnDownloadUrl(encryptedQueryParam: string, cdnBaseUrl: string): string {
  return `${cdnBaseUrl}/download?encrypted_query_param=${encodeURIComponent(encryptedQueryParam)}`;
}

function parseAesKey(aesKeyBase64: string): Buffer {
  const decoded = Buffer.from(aesKeyBase64, "base64");
  if (decoded.length === 16) return decoded;
  if (decoded.length === 32 && /^[0-9a-fA-F]{32}$/.test(decoded.toString("ascii"))) {
    return Buffer.from(decoded.toString("ascii"), "hex");
  }
  throw new Error(`微信媒体 aes_key 长度异常：${decoded.length}`);
}

function decryptAesEcb(ciphertext: Buffer, key: Buffer): Buffer {
  const decipher = createDecipheriv("aes-128-ecb", key, null);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function aesKeyBase64FromHex(value: string | undefined): string {
  if (!value || !/^[0-9a-fA-F]{32}$/.test(value)) return "";
  return Buffer.from(value, "hex").toString("base64");
}

function extensionFromUrl(url: string | undefined): string {
  if (!url) return "";
  try {
    const pathname = new URL(url).pathname;
    const match = pathname.match(/\.[a-zA-Z0-9]{1,8}$/);
    return match?.[0] ?? "";
  } catch {
    const match = url.match(/\.[a-zA-Z0-9]{1,8}(?:\?|#|$)/);
    return match?.[0].replace(/[?#].*$/, "") ?? "";
  }
}

function extensionFromVoiceEncoding(value: number | undefined): string {
  if (value === 5) return ".amr";
  if (value === 6) return ".silk";
  if (value === 7) return ".mp3";
  if (value === 8) return ".ogg";
  return ".audio";
}

function normalizeDownloadFileName(value: string): string {
  return value.trim().replace(/[<>:"/\\|?*\x00-\x1F]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 120) || "resource.bin";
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
