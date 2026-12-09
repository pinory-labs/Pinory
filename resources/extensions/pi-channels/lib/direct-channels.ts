import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { webhookIds, isWebhook, webhookReady, identifyWebhook, sendWebhook, listenWebhook } from "./webhook-platforms.ts";

export const directChannels = ["telegram", "discord", "slack", ...webhookIds] as const;
export type DirectChannel = typeof directChannels[number];
export type DirectConfig = { autoStart: boolean; token: string; appToken: string; allowedUsers: string[];
  verifyToken: string; account: string; tenant: string; audience: string; signer: string; port: number };
export type DirectMessage = { id: string; chat: string; user: string; text: string };
export const isDirectChannel = (id: string): id is DirectChannel => directChannels.some(value => value === id);
export function directConfig(raw: Record<string, unknown> = {}): DirectConfig {
  const str = (v: unknown) => typeof v === "string" ? v.trim() : "";
  return { autoStart: raw.autoStart === true, token: str(raw.token), appToken: str(raw.appToken),
    verifyToken:str(raw.verifyToken),account:str(raw.account),tenant:str(raw.tenant),audience:str(raw.audience),signer:str(raw.signer),
    port:typeof raw.port==="number" && Number.isInteger(raw.port) && raw.port>=1024 && raw.port<=65535 ? raw.port : 0,
    allowedUsers: str(raw.allowedUsers).split(/[\s,;，]+/).filter(Boolean) };
}
export const credentialsKey = (c: DirectConfig) => createHash("sha256").update(JSON.stringify([c.token,c.appToken,c.account,c.tenant,c.audience,c.signer])).digest("hex");
export const ready = (id: DirectChannel, c: DirectConfig) => isWebhook(id)?webhookReady(id,c):!!(c.autoStart && c.token && c.allowedUsers.length && (id !== "slack" || c.appToken));

async function api(id: DirectChannel, c: DirectConfig, operation: string, body?: object, signal?: AbortSignal) {
  const url = id === "telegram" ? `https://api.telegram.org/bot${c.token}/${operation}` :
    id === "slack" ? `https://slack.com/api/${operation}` : `https://discord.com/api/v10/${operation}`;
  const response = await fetch(url, { method: body ? "POST" : "GET", redirect: "error",
    headers: { "Content-Type": "application/json", ...(id === "telegram" ? {} : { Authorization: `${id === "slack" ? "Bearer" : "Bot"} ${c.token}` }) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.any([AbortSignal.timeout(45_000), ...(signal ? [signal] : [])]) });
  if (!response.ok) throw new Error(`${id}: HTTP ${response.status}`);
  const result = await response.json();
  if (result.ok === false) throw new Error(`${id}: ${String(result.error || result.error_code || "request refused").slice(0,80)}`);
  return id === "telegram" ? result.result : result;
}
export async function identify(id: DirectChannel, c: DirectConfig) {
  if(isWebhook(id)) return identifyWebhook(id,c);
  const data = await api(id,c,id === "telegram" ? "getMe" : id === "discord" ? "users/@me" : "auth.test");
  if (id === "slack" ? !(data.team_id && data.user_id) : !(data.id && (data.bot || data.is_bot))) throw new Error(`${id}: expected bot credentials`);
  return id === "slack" ? `${data.team_id}:${data.user_id}` : String(data.id);
}
export async function sendDirect(id: DirectChannel, c: DirectConfig, chat: string, text: string) {
  if(isWebhook(id)) return sendWebhook(id,c,chat,text);
  // Even supplementary Unicode characters fit Discord's 2000 UTF-16 units per message.
  for (const content of text.match(/[\s\S]{1,1000}/gu) ?? []) {
    if (id === "telegram") await api(id,c,"sendMessage",{chat_id:chat,text:content});
    else if (id === "discord") await api(id,c,`channels/${encodeURIComponent(chat)}/messages`,{content,allowed_mentions:{parse:[]}});
    else await api(id,c,"chat.postMessage",{channel:chat,text:content,mrkdwn:false,unfurl_links:false,unfurl_media:false});
  }
}

export async function listenDirect(id: DirectChannel, c: DirectConfig, accountId: string, cursorFile: string,
  deliver: (m: DirectMessage) => Promise<void>, report: (message: string) => void) {
  if(isWebhook(id)) return listenWebhook(id,c,accountId,deliver);
  const controller = new AbortController(), signal = controller.signal;
  const accept = async (m: DirectMessage) => {
    if (!signal.aborted && m.id && m.chat && m.text.trim() && c.allowedUsers.includes(m.user)) await deliver(m);
  };
  if (id === "telegram") {
    let offset = existsSync(cursorFile) ? Number(readFileSync(cursorFile,"utf8")) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("Telegram update cursor is invalid");
    const polling = async () => {
      let retry = 1000;
      while (!signal.aborted) {
        try {
          const updates = await api(id,c,"getUpdates",{timeout:30,offset,allowed_updates:["message"]},signal);
          for (const update of updates) {
            signal.throwIfAborted();
            const m = update.message;
            if (m?.chat?.type === "private" && m.from && !m.from.is_bot && typeof m.text === "string")
              await accept({id:String(update.update_id),chat:String(m.chat.id),user:String(m.from.id),text:m.text});
            const next = update.update_id + 1;
            writeFileSync(`${cursorFile}.tmp`,String(next)); renameSync(`${cursorFile}.tmp`,cursorFile); offset = next;
          }
          retry = 1000;
        } catch (error) {
          if (signal.aborted) break;
          report(error instanceof Error ? error.message : "Polling failed");
          await delay(retry, undefined, {signal}).catch(() => {}); retry = Math.min(30_000,retry*2);
        }
      }
    };
    const task = polling(); return async () => { controller.abort(); await task; };
  }
  if (id === "discord") {
    const {Client, GatewayIntentBits, Partials, ChannelType} = await import("discord.js");
    const client = new Client({intents:[GatewayIntentBits.DirectMessages],partials:[Partials.Channel]});
    client.on("error", () => report("Discord gateway error"));
    client.on("messageCreate", m => {
      if (m.channel.type === ChannelType.DM && !m.author.bot && !m.webhookId)
        void accept({id:m.id,chat:m.channelId,user:m.author.id,text:m.content}).catch(() => report("Discord inbox write failed"));
    });
    try { await client.login(c.token); } catch { await client.destroy(); throw new Error("Discord gateway sign-in failed"); }
    return async () => { controller.abort(); await client.destroy(); };
  }
  const {SocketModeClient} = await import("@slack/socket-mode");
  const client = new SocketModeClient({appToken:c.appToken});
  client.on("error", () => report("Slack socket error"));
  client.on("slack_event", async ({type,body,ack}) => {
    try {
      const m = body.event;
      if (type === "events_api" && m?.type === "message" && m.channel_type === "im" && !m.subtype && !m.bot_id
        && typeof m.text === "string" && body.team_id === accountId.split(":")[0] && body.authorizations?.some((a: {user_id?: string}) => a.user_id === accountId.split(":")[1]))
        await accept({id:body.event_id,chat:m.channel,user:m.user,text:m.text});
      await ack();
    } catch { report("Slack event could not be acknowledged"); }
  });
  try { await client.start(); } catch { await client.disconnect(); throw new Error("Slack socket sign-in failed"); }
  return async () => { controller.abort(); await client.disconnect(); };
}
