import QRCode from "qrcode-svg";
import {
  clearAccount,
  readAccount,
  startLogin,
  waitLogin,
  type JsonRecord
} from "../lib/wechat-api.ts";

type ActionRequest = {
  actionId?: string;
  dataDir?: string;
  payload?: JsonRecord;
};

type ActionResult = {
  status: "pending" | "success" | "error";
  message: string;
  qrCodeUrl?: string;
  poll?: {
    actionId: string;
    intervalMs: number;
    payload: JsonRecord;
  };
  details?: JsonRecord;
};

const request = await readRequest();
const result = await handleAction(request);
process.stdout.write(JSON.stringify(result));

async function handleAction(request: ActionRequest): Promise<ActionResult> {
  const dataDir = readRequiredString(request.dataDir, "dataDir");
  if (request.actionId === "wechat-login-start") {
    const session = await startLogin(dataDir);
    return {
      status: "pending",
      message: "请用手机微信扫码确认",
      qrCodeUrl: qrDataUrl(session.qrContent),
      poll: {
        actionId: "wechat-login-wait",
        intervalMs: 2000,
        payload: { sessionKey: session.sessionKey }
      }
    };
  }
  if (request.actionId === "wechat-login-wait") {
    const sessionKey = readRequiredString(request.payload?.sessionKey, "sessionKey");
    const login = await waitLogin(dataDir, sessionKey);
    if (login.status === "pending") {
      return {
        status: "pending",
        message: login.message,
        qrCodeUrl: login.session ? qrDataUrl(login.session.qrContent) : undefined,
        poll: {
          actionId: "wechat-login-wait",
          intervalMs: 2000,
          payload: { sessionKey }
        }
      };
    }
    return {
      status: login.status,
      message: login.message,
      details: login.account ? { accountId: login.account.accountId, userId: login.account.userId ?? "" } : undefined
    };
  }
  if (request.actionId === "wechat-disconnect") {
    const oldAccount = readAccount(dataDir);
    clearAccount(dataDir);
    return {
      status: "success",
      message: oldAccount ? "已解除当前项目的微信绑定" : "当前项目没有微信绑定"
    };
  }
  return { status: "error", message: `未知 action：${request.actionId ?? ""}` };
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

async function readRequest(): Promise<ActionRequest> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? JSON.parse(raw) as ActionRequest : {};
}

function readRequiredString(value: unknown, label: string): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  throw new Error(`${label} 不能为空`);
}
