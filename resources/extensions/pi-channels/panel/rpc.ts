import QRCode from "qrcode-svg";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  feishuAccountsUrlForDomain,
  feishuBaseUrlForDomain,
  feishuCallbackUrl,
  hasFeishuCredentials,
  normalizeFeishuConfig,
  startFeishuScan,
  testFeishuAppAccessToken,
  waitFeishuScan,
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
  transport?: FeishuConfig["transport"];
  account?: {
    accountId: string;
    userId: string;
    savedAt: string;
  };
  qrCodeUrl?: string;
  host?: {
    needsReload?: boolean;
  };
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
      host: login.status === "success" ? { needsReload: true } : undefined,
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
      bound: false,
      host: oldAccount ? { needsReload: true } : undefined
    };
  }
  if (request.method === "feishu-status") {
    return feishuStatusResult(request);
  }
  if (request.method === "feishu-scan-start") {
    const config = loadFeishuConfig(request);
    const session = await startFeishuScan(feishuDataDir, config);
    return {
      status: "pending",
      channel: "feishu",
      message: session.userCode ? `请用手机飞书扫码确认，验证码 ${session.userCode}` : "请用手机飞书扫码确认",
      configured: false,
      callbackUrl: feishuCallbackUrl(config),
      transport: "websocket",
      qrCodeUrl: qrDataUrl(session.qrUrl),
      poll: {
        method: "feishu-scan-wait",
        intervalMs: session.intervalSeconds * 1000,
        payload: { sessionKey: session.sessionKey }
      }
    };
  }
  if (request.method === "feishu-scan-wait") {
    const sessionKey = readRequiredString(request.payload?.sessionKey, "sessionKey");
    const scan = await waitFeishuScan(feishuDataDir, sessionKey);
    if (scan.status === "pending") {
      return {
        status: "pending",
        channel: "feishu",
        message: scan.message,
        configured: false,
        transport: "websocket",
        qrCodeUrl: scan.session ? qrDataUrl(scan.session.qrUrl) : undefined,
        poll: {
          method: "feishu-scan-wait",
          intervalMs: Math.max(1000, scan.session.intervalSeconds * 1000),
          payload: { sessionKey }
        }
      };
    }
    if (scan.status === "success") {
      saveProjectFeishuBinding(request, {
        appId: scan.appId,
        appSecret: scan.appSecret,
        domain: scan.domain
      });
      const config = loadFeishuConfig(request);
      return {
        status: "success",
        channel: "feishu",
        message: "飞书扫码绑定完成。保存并重载后开始监听。",
        configured: true,
        callbackUrl: feishuCallbackUrl(config),
        transport: config.transport,
        host: { needsReload: true }
      };
    }
    return {
      status: "error",
      channel: "feishu",
      message: scan.message,
      configured: false,
      transport: "websocket"
    };
  }
  if (request.method === "feishu-test-token") {
    const config = loadFeishuConfig(request);
    if (!hasFeishuCredentials(config)) {
      return {
        status: "error",
        channel: "feishu",
        message: "请先扫码绑定，或在插件配置里填写飞书 App ID 和 App Secret",
        configured: false,
        callbackUrl: feishuCallbackUrl(config),
        transport: config.transport
      };
    }
    await testFeishuAppAccessToken(feishuDataDir, config);
    return {
      status: "success",
      channel: "feishu",
      message: "飞书 App 凭据可用",
      configured: true,
      callbackUrl: feishuCallbackUrl(config),
      transport: config.transport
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
      ? config.transport === "webhook"
        ? `飞书 Webhook：${feishuCallbackUrl(config)}`
        : "当前项目已绑定飞书，默认使用 WebSocket 监听。"
      : "当前项目未绑定飞书，可直接扫码绑定。",
    configured,
    callbackUrl: feishuCallbackUrl(config),
    transport: config.transport
  };
}

function loadFeishuConfig(request: PanelRequest): FeishuConfig {
  const defaults: FeishuConfig = {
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
    model: {
      primary: "",
      fallbacks: ""
    }
  };
  const agentDir = readRequiredString(request.agentDir, "agentDir");
  const projectDir = readRequiredString(request.projectDir, "projectDir");
  return normalizeFeishuConfig({
    ...defaults,
    ...channelConfig(readSettings(join(agentDir, "settings.json")), feishuChannelId),
    ...channelConfig(readSettings(join(projectDir, ".pi", "settings.json")), feishuChannelId)
  }, defaults);
}

function saveProjectFeishuBinding(request: PanelRequest, binding: {
  appId: string;
  appSecret: string;
  domain?: "feishu" | "lark";
}): void {
  const projectDir = readRequiredString(request.projectDir, "projectDir");
  const settingsPath = join(projectDir, ".pi", "settings.json");
  const settings = readSettings(settingsPath);
  const plugins = isRecord(settings.plugins) ? settings.plugins : {};
  const entries = isRecord(plugins.entries) ? plugins.entries : {};
  const entry = isRecord(entries[pluginId]) ? entries[pluginId] : {};
  const config = isRecord(entry.config) ? entry.config : {};
  const oldFeishu = isRecord(config[feishuChannelId]) ? config[feishuChannelId] : {};
  config[feishuChannelId] = {
    ...oldFeishu,
    autoStart: true,
    transport: "websocket",
    baseUrl: feishuBaseUrlForDomain(binding.domain),
    accountsUrl: feishuAccountsUrlForDomain(binding.domain),
    appId: binding.appId,
    appSecret: binding.appSecret
  };
  entry.config = config;
  entries[pluginId] = entry;
  plugins.entries = entries;
  settings.plugins = plugins;
  mkdirSync(join(projectDir, ".pi"), { recursive: true });
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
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
