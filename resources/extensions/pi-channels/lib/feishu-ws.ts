import * as Lark from "@larksuiteoapi/node-sdk";
import { parseFeishuContent, type FeishuConfig, type FeishuMessageEvent, type JsonRecord } from "./feishu-api.ts";

type FeishuSdkMessageEvent = {
  event_id?: string;
  sender?: {
    sender_id?: {
      union_id?: string;
      user_id?: string;
      open_id?: string;
    };
  };
  message?: {
    message_id?: string;
    chat_id?: string;
    chat_type?: string;
    message_type?: string;
    content?: string;
    root_id?: string;
    parent_id?: string;
    thread_id?: string;
  };
};

type FeishuWsMonitorParams = {
  config: FeishuConfig;
  signal: AbortSignal;
  onMessage: (event: FeishuMessageEvent) => Promise<void>;
  onStatus?: (message: string) => void;
  onError?: (error: Error) => void;
};

export type FeishuWsMonitor = {
  start: () => Promise<void>;
  close: () => void;
};

export function createFeishuWsMonitor(params: FeishuWsMonitorParams): FeishuWsMonitor {
  let client: Lark.WSClient | null = null;
  const dispatcher = new Lark.EventDispatcher({
    verificationToken: params.config.verificationToken,
    loggerLevel: Lark.LoggerLevel.error
  });
  dispatcher.register({
    "im.message.receive_v1": async (rawEvent: FeishuSdkMessageEvent) => {
      const event = normalizeSdkMessageEvent(rawEvent);
      if (!event) return;
      await params.onMessage(event).catch((error) => {
        params.onError?.(error instanceof Error ? error : new Error(String(error)));
        throw error;
      });
    }
  });

  return {
    start: async () => {
      if (params.signal.aborted) return;
      client = new Lark.WSClient({
        appId: params.config.appId,
        appSecret: params.config.appSecret,
        domain: resolveLarkDomain(params.config.baseUrl),
        loggerLevel: Lark.LoggerLevel.error,
        source: "pinory",
        onReady: () => params.onStatus?.("飞书：WebSocket 已连接"),
        onReconnecting: () => params.onStatus?.("飞书：WebSocket 重连中"),
        onReconnected: () => params.onStatus?.("飞书：WebSocket 已重连"),
        onError: (error) => params.onError?.(error)
      });
      const close = () => client?.close({ force: true });
      params.signal.addEventListener("abort", close, { once: true });
      try {
        await client.start({ eventDispatcher: dispatcher });
      } finally {
        params.signal.removeEventListener("abort", close);
      }
    },
    close: () => {
      client?.close({ force: true });
      client = null;
    }
  };
}

function normalizeSdkMessageEvent(rawEvent: FeishuSdkMessageEvent): FeishuMessageEvent | null {
  const message = rawEvent.message;
  const senderId = rawEvent.sender?.sender_id?.open_id ||
    rawEvent.sender?.sender_id?.user_id ||
    rawEvent.sender?.sender_id?.union_id ||
    "";
  const messageId = message?.message_id ?? "";
  const chatId = message?.chat_id ?? "";
  if (!messageId || (!senderId && !chatId)) return null;
  const messageType = message?.message_type || "unknown";
  const content = message?.content ?? "";
  const raw = rawEvent as JsonRecord;
  return {
    eventId: rawEvent.event_id || messageId,
    messageId,
    senderId: senderId || chatId,
    chatId,
    chatType: message?.chat_type || "",
    messageType,
    text: parseFeishuContent(content, messageType),
    content,
    rootId: message?.root_id ?? "",
    parentId: message?.parent_id ?? "",
    threadId: message?.thread_id ?? "",
    raw
  };
}

function resolveLarkDomain(baseUrl: string): Lark.Domain | string {
  if (baseUrl.includes("larksuite.com")) return Lark.Domain.Lark;
  if (baseUrl.includes("feishu.cn")) return Lark.Domain.Feishu;
  return baseUrl;
}
