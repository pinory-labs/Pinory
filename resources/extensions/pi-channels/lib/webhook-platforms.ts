import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { DirectConfig, DirectMessage } from "./direct-channels.ts";

export const webhookIds = ["whatsapp", "messenger", "instagram", "line", "teams", "googlechat"] as const;
export type WebhookId = typeof webhookIds[number];
export const isWebhook = (id: string): id is WebhookId => webhookIds.some(value => value === id);
export const defaultPort = (id: WebhookId) => 30232 + webhookIds.indexOf(id);
const meta = (id: WebhookId) => ["whatsapp","messenger","instagram"].includes(id);
const graph = (id: WebhookId) => `https://graph.${id === "instagram" ? "instagram" : "facebook"}.com/v25.0`;
const googleTokenUrl = "https://oauth2.googleapis.com/token";
const guid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const digits = /^\d+$/;
function equal(left: string, right: string) {
  const a=Buffer.from(left), b=Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a,b);
}
export function webhookReady(id: WebhookId,c: DirectConfig) {
  if (!c.token || !c.allowedUsers.length || !c.autoStart) return false;
  if (meta(id)) return !!(c.appToken && c.verifyToken && digits.test(c.account));
  if (id === "line") return !!c.appToken;
  if (id === "teams") return guid.test(c.account) && guid.test(c.tenant);
  return /^https:\/\/[^\s?#]+$/.test(c.audience) && /^(?:service-\d+@gcp-sa-gsuiteaddons\.iam|chat@system)\.gserviceaccount\.com$/.test(c.signer);
}
async function json(url: string, init: RequestInit) {
  const res=await fetch(url,{...init,redirect:"error",signal:AbortSignal.timeout(15_000)});
  if(!res.ok) throw new Error(`${new URL(url).hostname}: HTTP ${res.status}`);
  return res.json();
}
const bearer=(token:string)=>({Authorization:`Bearer ${token}`});
function googleCredentials(c: DirectConfig) {
  const key=JSON.parse(c.token);
  if(key.type!=="service_account" || !/^[\w.+-]+@[\w.-]+\.gserviceaccount\.com$/.test(key.client_email) || !key.private_key) throw new Error("Invalid service account key");
  return key;
}
async function access(id: WebhookId,c: DirectConfig) {
  if(id!=="teams" && id!=="googlechat") return c.token;
  let url:string, params:Record<string,string>;
  if(id==="teams") {
    if(!guid.test(c.tenant)||!guid.test(c.account)) throw new Error("Invalid Microsoft tenant or application ID");
    url=`https://login.microsoftonline.com/${c.tenant}/oauth2/v2.0/token`;
    params={client_id:c.account,client_secret:c.token,scope:"https://api.botframework.com/.default",grant_type:"client_credentials"};
  } else {
    const {SignJWT,importPKCS8}=await import("jose"), key=googleCredentials(c);
    url=googleTokenUrl;
    const assertion=await new SignJWT({scope:"https://www.googleapis.com/auth/chat.bot"}).setProtectedHeader({alg:"RS256",kid:key.private_key_id})
      .setIssuer(key.client_email).setAudience(url).setIssuedAt().setExpirationTime("5m").sign(await importPKCS8(key.private_key,"RS256"));
    params={grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion};
  }
  const data=await json(url,{method:"POST",body:new URLSearchParams(params)});
  if(typeof data.access_token!=="string" || !data.access_token) throw new Error("No access token returned");
  return data.access_token as string;
}
export async function identifyWebhook(id:WebhookId,c:DirectConfig):Promise<string> {
  const headers=bearer(await access(id,c));
  if(id==="teams") return c.account;
  if(id==="googlechat") return googleCredentials(c).client_email;
  if(id==="line") {
    const me=await json("https://api.line.me/v2/bot/info",{headers});
    if(typeof me.userId==="string" && me.userId) return me.userId;
  } else if(digits.test(c.account)) {
    const path=id==="whatsapp"?`${c.account}?fields=id,display_phone_number`:id==="instagram"?"me?fields=user_id,username":"me?fields=id";
    const me=await json(`${graph(id)}/${path}`,{headers});
    if((id==="instagram"?me.user_id:me.id)===c.account && (id!=="whatsapp"||me.display_phone_number)) return c.account;
  }
  throw new Error(`${id}: credentials do not match the receiving account`);
}

function connectorBase(raw:string) {
  const u=new URL(raw);
  if(u.protocol!=="https:" || u.username || u.password || u.port || u.search || u.hash ||
    !(u.hostname==="smba.trafficmanager.net" || u.hostname.endsWith(".botframework.com") || u.hostname==="smba.infra.gcc.teams.microsoft.com"))
    throw new Error("Unsupported Microsoft Teams service URL");
  return u.href.replace(/\/?$/,"/");
}
export async function sendWebhook(id:WebhookId,c:DirectConfig,chat:string,text:string) {
  const headers={...bearer(await access(id,c)),"Content-Type":"application/json"};
  // Instagram limits text payloads in bytes, including multi-byte emoji.
  const chunks:string[]=[]; let chunk="",bytes=0;
  for(const char of text) {const n=Buffer.byteLength(char); if(bytes+n>950){chunks.push(chunk);chunk="";bytes=0;} chunk+=char;bytes+=n;}
  if(chunk) chunks.push(chunk);
  for(const content of chunks) {
    let url:string,body:object;
    if(id==="teams") {
      const [base,conversation]=JSON.parse(chat);
      if(typeof base!=="string" || typeof conversation!=="string" || !conversation) throw new Error("Invalid Teams conversation");
      url=`${connectorBase(base)}v3/conversations/${encodeURIComponent(conversation)}/activities`;
      body={type:"message",text:content,textFormat:"plain"};
    } else if(id==="googlechat") {
      if(!/^spaces\/[\w-]+$/.test(chat)) throw new Error("Invalid Google Chat space");
      url=`https://chat.googleapis.com/v1/${chat}/messages`; body={text:content};
    } else if(id==="line") {
      url="https://api.line.me/v2/bot/message/push"; body={to:chat,messages:[{type:"text",text:content}]};
    } else {
      if(!digits.test(c.account)) throw new Error("Invalid Meta account");
      url=`${graph(id)}/${c.account}/messages`;
      body=id==="whatsapp"?{messaging_product:"whatsapp",to:chat,type:"text",text:{body:content}}:
        {recipient:{id:chat},message:{text:content},...(id==="messenger"?{messaging_type:"RESPONSE"}:{})};
    }
    await json(url,{method:"POST",headers,body:JSON.stringify(body)});
  }
}

// Platform events are untrusted until authenticate has checked the exact wire body.
export function extractMessages(id:WebhookId,account:string,c:DirectConfig,event:any):DirectMessage[] {
  const out:DirectMessage[]=[];
  const add=(key:unknown,user:unknown,chat:unknown,text:unknown)=>{
    if(typeof key==="string"&&key && typeof user==="string" && c.allowedUsers.includes(user)
      && typeof chat==="string"&&chat && typeof text==="string"&&text.trim()) out.push({id:key,user,chat,text});
  };
  if(id==="line" && event.destination===account) {
    for(const m of event.events??[]) if(m.type==="message" && m.source?.type==="user" && m.message?.type==="text")
      add(m.webhookEventId,m.source.userId,m.source.userId,m.message.text);
  } else if(id==="teams" && event.channelId==="msteams" && event.type==="message" && event.conversation?.conversationType==="personal"
    && event.channelData?.tenant?.id===c.tenant && event.recipient?.id?.replace(/^28:/,"")===account && event.conversation.id) {
    add(event.id,event.from?.aadObjectId,JSON.stringify([connectorBase(event.serviceUrl),event.conversation.id]),event.text);
  } else if(id==="googlechat") {
    const m=event.chat?.messagePayload?.message??(event.type==="MESSAGE"?event.message:undefined);
    if(m?.sender?.type==="HUMAN" && (m.space?.spaceType==="DIRECT_MESSAGE"||m.space?.type==="DM") && /^spaces\/[\w-]+$/.test(m.space.name))
      add(m.name,m.sender.name,m.space.name,m.text);
  } else if(id==="whatsapp" && event.object==="whatsapp_business_account") {
    for(const entry of event.entry??[]) for(const change of entry.changes??[]) if(change.field==="messages" && change.value?.metadata?.phone_number_id===account)
      for(const m of change.value.messages??[]) if(m.type==="text"&&!m.group_id) add(m.id,m.from,m.from,m.text?.body);
  } else if((id==="messenger"&&event.object==="page")||(id==="instagram"&&event.object==="instagram")) {
    for(const entry of event.entry??[]) if(entry.id===account) for(const m of entry.messaging??[])
      if(m.recipient?.id===account && m.sender?.id!==account && !m.message?.is_echo)
        add(m.message?.mid,m.sender?.id,m.sender?.id,m.message?.text);
  }
  return out;
}

async function identityVerifier(id:WebhookId,c:DirectConfig) {
  if(id!=="teams"&&id!=="googlechat") return;
  const {createRemoteJWKSet,jwtVerify}=await import("jose");
  const teams=id==="teams";
  const keys=createRemoteJWKSet(new URL(teams?"https://login.botframework.com/v1/.well-known/keys":"https://www.googleapis.com/oauth2/v3/certs"));
  return async (authorization:string,event:any) => {
    if(!/^Bearer [^\s]+$/i.test(authorization)) return false;
    const {payload,protectedHeader}=await jwtVerify(authorization.slice(7),keys,{algorithms:["RS256"],
      issuer:teams?"https://api.botframework.com":["https://accounts.google.com","accounts.google.com"],
      audience:teams?c.account:c.audience,requiredClaims:teams?["exp","nbf","serviceurl"]:["exp","email","email_verified"]});
    if(!teams) return payload.email===c.signer && payload.email_verified===true;
    const key=keys.jwks()?.keys.find(k=>k.kid===protectedHeader.kid);
    const endorsements=key && "endorsements" in key ? key.endorsements : undefined;
    return payload.serviceurl===event.serviceUrl && event.channelId==="msteams" &&
      Array.isArray(endorsements) && endorsements.includes("msteams");
  };
}
export async function listenWebhook(id:WebhookId,c:DirectConfig,account:string,deliver:(m:DirectMessage)=>Promise<void>) {
  if(!webhookReady(id,c)) throw new Error(`${id}: incomplete listener configuration`);
  const verifyJwt=await identityVerifier(id,c);
  const route=`/pi-channels/${id}`;
  const server=createServer({requestTimeout:15_000,headersTimeout:10_000},async(req,res)=>{
    const finish=(code:number,body="")=>{res.writeHead(code,{"Content-Type":"text/plain","Cache-Control":"no-store"});res.end(body);};
    try {
      const url=new URL(req.url??"/","http://localhost");
      if(url.pathname!==route) return finish(404);
      if(req.method==="GET" && meta(id)) {
        const q=url.searchParams;
        return q.get("hub.mode")==="subscribe" && equal(c.verifyToken,q.get("hub.verify_token")??"")
          ? finish(200,q.get("hub.challenge")??""):finish(403);
      }
      if(req.method!=="POST") return finish(405);
      let size=0; const chunks:Buffer[]=[];
      for await(const part of req){size+=part.length;if(size>1024*1024)return finish(413);chunks.push(part);}
      const raw=Buffer.concat(chunks);
      if(!verifyJwt) {
        const mac=createHmac("sha256",c.appToken).update(raw);
        const expected=id==="line"?mac.digest("base64"):`sha256=${mac.digest("hex")}`;
        if(!equal(String(req.headers[id==="line"?"x-line-signature":"x-hub-signature-256"]??""),expected)) return finish(401);
      }
      let event;
      try {event=JSON.parse(raw.toString("utf8"));} catch {return finish(400);}
      if(verifyJwt && !(await verifyJwt(req.headers.authorization??"",event).catch(()=>false))) return finish(401);
      for(const m of extractMessages(id,account,c,event)) await deliver(m);
      if(id==="googlechat"){res.writeHead(200,{"Content-Type":"application/json"});res.end("{}");return;}
      finish(200);
    } catch {finish(503);}
  });
  server.maxConnections=32;
  await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(c.port||defaultPort(id),"127.0.0.1",resolve);});
  return ()=>new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));
}
