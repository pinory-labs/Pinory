import QRCode from "qrcode-svg";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  feishuCallbackUrl,
  hasFeishuCredentials,
  normalizeFeishuConfig,
  testFeishuAppAccessToken,
  type FeishuConfig,
  type JsonRecord
} from "../lib/feishu-api.ts";
import {
  clearAccount,
  readAccount,
  startLogin,
  waitLogin
} from "../lib/wechat-api.ts";

type PanelRequest = {
  method?: string;
  projectDir?: string;
  dataDir?: string;
  agentDir?: string;
  payload?: JsonRecord;
};

type PanelResult = {
  status: "idle" | "pending" | "success" | "error";
  channel?: "wechat" | "feishu";
  message: string;
  bound?: boolean;
  configured?: boolean;
  callbackUrl?: string;
  account?: {
    accountId: string;
    userId: string;
    savedAt: string;
  };
  qrCodeUrl?: string;
  poll?: {
    method: string;
    intervalMs: number;
    payload: JsonRecord;
  };
};

const pluginId = "pi-channels";
const feishuChannelId = "feishu";
const request = await readRequest();
const result = await handlePanelRequest(request);
process.stdout.write(JSON.stringify(result));

async function handlePanelRequest(request: PanelRequest): Promise<PanelResult> {
  const baseDataDir = readRequiredString(request.dataDir, "dataDir");
  const wechatDataDir = join(baseDataDir, "wechat");
  const feishuDataDir = join(baseDataDir, feishuChannelId);
  if (request.method === "wechat-status") {
    return wechatStatusResult(wechatDataDir);
  }
  if (request.method === "wechat-login-start") {
    const session = await startLogin(wechatDataDir);
    return {
      status: "pending",
      channel: "wechat",
      message: "请用手机微信扫码确认",
      bound: false,
      qrCodeUrl: qrDataUrl(session.qrContent),
      poll: {
        method: "wechat-login-wait",
        intervalMs: 2000,
        payload: { sessionKey: session.sessionKey }
      }
    };
  }
  if (request.method === "wechat-login-wait") {
    const sessionKey = readRequiredString(request.payload?.sessionKey, "sessionKey");
    const login = await waitLogin(wechatDataDir, sessionKey);
    if (login.status === "pending") {
      return {
        status: "pending",
        channel: "wechat",
        message: login.message,
        bound: false,
        qrCodeUrl: login.session ? qrDataUrl(login.session.qrContent) : undefined,
        poll: {
          method: "wechat-login-wait",
          intervalMs: 2000,
          payload: { sessionKey }
        }
      };
    }
    return {
      status: login.status,
      channel: "wechat",
      message: login.message,
      bound: login.status === "success" ? true : undefined,
      account: login.account ? {
        accountId: login.account.accountId,
        userId: login.account.userId ?? "",
        savedAt: login.account.savedAt
      } : undefined
    };
  }
  if (request.method === "wechat-disconnect") {
    const oldAccount = readAccount(wechatDataDir);
    clearAccount(wechatDataDir);
    return {
      status: "success",
      channel: "wechat",
      message: oldAccount ? "已解除当前项目的微信绑定" : "当前项目没有微信绑定",
      bound: false
    };
  }
  if (request.method === "feishu-status") {
    return feishuStatusResult(request);
  }
  if (request.method === "feishu-test-token") {
    const config = loadFeishuConfig(request);
    if (!hasFeishuCredentials(config)) {
      return {
        status: "error",
        channel: "feishu",
        message: "请先在插件配置里填写飞书 App ID、App Secret 和 Verification Token",
        configured: false,
        callbackUrl: feishuCallbackUrl(config)
      };
    }
    await testFeishuAppAccessToken(feishuDataDir, config);
    return {
      status: "success",
      channel: "feishu",
      message: "飞书 App 凭据可用",
      configured: true,
      callbackUrl: feishuCallbackUrl(config)
    };
  }
  return { status: "error", message: `未知配置面板方法：${request.method ?? ""}` };
}

function wechatStatusResult(dataDir: string): PanelResult {
  const account = readAccount(dataDir);
  if (!account) {
    return {
      status: "idle",
      channel: "wechat",
      message: "当前项目未绑定微信",
      bound: false
    };
  }
  return {
    status: "success",
    channel: "wechat",
    message: "当前项目已绑定微信",
    bound: true,
    account: {
      accountId: account.accountId,
      userId: account.userId ?? "",
      savedAt: account.savedAt
    }
  };
}

function feishuStatusResult(request: PanelRequest): PanelResult {
  const config = loadFeishuConfig(request);
  const configured = hasFeishuCredentials(config);
  return {
    status: configured ? "success" : "idle",
    channel: "feishu",
    message: configured
      ? `飞书回调地址：${feishuCallbackUrl(config)}`
      : "请先在插件配置里填写飞书 App ID、App Secret 和 Verification Token",
    configured,
    callbackUrl: feishuCallbackUrl(config)
  };
}

function loadFeishuConfig(request: PanelRequest): FeishuConfig {
  const defaults: FeishuConfig = {
    autoStart: false,
    baseUrl: "https://open.feishu.cn",
    appId: "",
    appSecret: "",
    verificationToken: "",
    callbackHost: "127.0.0.1",
    callbackPort: 30231,
    callbackPath: "/pi-channels/feishu",
    groupPolicy: "ignore",
    replyPrefix: "",
    workerTimeoutMs: 300_000,
    sessionPrefix: "feishu"
  };
  const agentDir = readRequiredString(request.agentDir, "agentDir");
  const projectDir = readRequiredString(request.projectDir, "projectDir");
  return normalizeFeishuConfig({
    ...defaults,
    ...channelConfig(readSettings(join(agentDir, "settings.json")), feishuChannelId),
    ...channelConfig(readSettings(join(projectDir, ".pi", "settings.json")), feishuChannelId)
  }, defaults);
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

function qrDataUrl(content: string): string {
  const svg = new QRCode({
    content,
    padding: 2,
    width: 260,
    height: 260,
    color: "#000000",
    background: "#ffffff",
    ecl: "M"
  }).svg();
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

async function readRequest(): Promise<PanelRequest> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? JSON.parse(raw) as PanelRequest : {};
}

function readRequiredString(value: unknown, label: string): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  throw new Error(`${label} 不能为空`);
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
