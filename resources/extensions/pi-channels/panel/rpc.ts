import QRCode from "qrcode-svg";
import { join } from "node:path";
import {
  clearAccount,
  readAccount,
  startLogin,
  waitLogin,
  type JsonRecord
} from "../lib/wechat-api.ts";

type PanelRequest = {
  method?: string;
  dataDir?: string;
  payload?: JsonRecord;
};

type PanelResult = {
  status: "idle" | "pending" | "success" | "error";
  message: string;
  bound?: boolean;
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

const request = await readRequest();
const result = await handlePanelRequest(request);
process.stdout.write(JSON.stringify(result));

async function handlePanelRequest(request: PanelRequest): Promise<PanelResult> {
  const dataDir = join(readRequiredString(request.dataDir, "dataDir"), "wechat");
  if (request.method === "wechat-status") {
    return statusResult(dataDir);
  }
  if (request.method === "wechat-login-start") {
    const session = await startLogin(dataDir);
    return {
      status: "pending",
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
    const login = await waitLogin(dataDir, sessionKey);
    if (login.status === "pending") {
      return {
        status: "pending",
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
    const oldAccount = readAccount(dataDir);
    clearAccount(dataDir);
    return {
      status: "success",
      message: oldAccount ? "已解除当前项目的微信绑定" : "当前项目没有微信绑定",
      bound: false
    };
  }
  return { status: "error", message: `未知配置面板方法：${request.method ?? ""}` };
}

function statusResult(dataDir: string): PanelResult {
  const account = readAccount(dataDir);
  if (!account) {
    return {
      status: "idle",
      message: "当前项目未绑定微信",
      bound: false
    };
  }
  return {
    status: "success",
    message: "当前项目已绑定微信",
    bound: true,
    account: {
      accountId: account.accountId,
      userId: account.userId ?? "",
      savedAt: account.savedAt
    }
  };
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
