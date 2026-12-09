import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { createServer } from "node:net";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { exportJWK, SignJWT } from "jose";
import { directConfig, identify, listenDirect, sendDirect, type DirectMessage } from "../../resources/extensions/pi-channels/lib/direct-channels.ts";
import { webhookIds, defaultPort } from "../../resources/extensions/pi-channels/lib/webhook-platforms.ts";

const base=new URL("../../resources/extensions/pi-channels/",import.meta.url);
const manifest=JSON.parse(readFileSync(new URL("plugin.json",base),"utf8"));
const teamId="12345678-0000-4040-a000-1234567890ab", tenant="12345678-1234-4123-aaaa-1234567890ab";
const serviceUrl="https://smba.trafficmanager.net/amer/", email="bot@example.iam.gserviceaccount.com";
const signer="service-12345@gcp-sa-gsuiteaddons.iam.gserviceaccount.com", audience="https://test.example/chat";
const pair=generateKeyPairSync("rsa",{modulusLength:2048});
const key={...await exportJWK(pair.publicKey),kid:"local",alg:"RS256",endorsements:["msteams"]};
for(const id of webhookIds) test(`${id}: authenticated DM reaches inbox and reply goes to its conversation`,async t=>{
  const nativeFetch=globalThis.fetch;
  const remote:{url:string;body:any}[]=[];
  t.mock.method(globalThis,"fetch",async(url:RequestInfo|URL,opts?:RequestInit)=>{
    const href=String(url instanceof Request?url.url:url);
    if(href.endsWith("/keys") || href.endsWith("/certs")) return Response.json({keys:[key]});
    if(href.endsWith("/token")) return Response.json({access_token:"platform-access"});
    if(opts?.method==="POST"){remote.push({url:href,body:JSON.parse(String(opts.body))});return Response.json({id:"reply"});}
    return Response.json({id:"123",user_id:"123",userId:"linebot",display_phone_number:"+1"});
  });
  const reserve=createServer().listen(0,"127.0.0.1");await once(reserve,"listening");
  const addr=reserve.address();assert.ok(addr&&typeof addr==="object");const port=addr.port;await new Promise<void>(r=>reserve.close(()=>r()));
  const user=id==="googlechat"?"users/23":"42",account=id==="teams"?teamId:id==="googlechat"?email:id==="line"?"linebot":"123";
  const token=id==="googlechat"?JSON.stringify({type:"service_account",client_email:email,private_key:pair.privateKey.export({format:"pem",type:"pkcs8"}).toString()}):"token";
  const config=directConfig({token,account,tenant,appToken:"secret",verifyToken:"verify",autoStart:true,port,allowedUsers:user,audience,signer});
  assert.equal(manifest.configSchema.properties[id].properties.port.default,defaultPort(id)); assert.ok(manifest.configPanel.networkMethods.includes(`${id}-test-token`));
  assert.equal(await identify(id,config),account);
  const messages:DirectMessage[]=[];
  const stop=await listenDirect(id,config,account,"",async m=>{messages.push(m)},e=>assert.fail(e));t.after(stop);
  const url=`http://127.0.0.1:${port}/pi-channels/${id}`;
  const body=(sender:string)=>JSON.stringify(id==="whatsapp"?{object:"whatsapp_business_account",entry:[{changes:[{field:"messages",value:{metadata:{phone_number_id:account},messages:[{type:"text",id:"test",from:sender,text:{body:"Hello"}}]}}]}]}:
    id==="line"?{destination:account,events:[{type:"message",webhookEventId:"test",source:{type:"user",userId:sender},message:{type:"text",text:"Hello"}}]}:
    id==="teams"?{type:"message",channelId:"msteams",channelData:{tenant:{id:tenant}},id:"test",recipient:{id:`28:${account}`},conversation:{conversationType:"personal",id:"chat"},serviceUrl,from:{aadObjectId:sender},text:"Hello"}:
    id==="googlechat"?{chat:{messagePayload:{message:{name:"spaces/abc/messages/1",sender:{type:"HUMAN",name:sender},space:{spaceType:"DIRECT_MESSAGE",name:"spaces/abc"},text:"Hello"}}}}:
    {object:id==="messenger"?"page":"instagram",entry:[{id:account,messaging:[{recipient:{id:account},sender:{id:sender},message:{mid:"test",text:"Hello"}}]}]});
  const post=async(raw:string,valid=true)=>{
    const headers:Record<string,string>={};
    if(id==="googlechat"||id==="teams"){
      const teams=id==="teams";const jwt=await new SignJWT(teams?{serviceurl:serviceUrl}:{email:signer,email_verified:true})
        .setProtectedHeader({alg:"RS256",kid:"local"}).setNotBefore("0s").setExpirationTime("1m")
        .setIssuer(teams?"https://api.botframework.com":"https://accounts.google.com").setAudience(valid?(teams?teamId:audience):"wrong-audience").sign(pair.privateKey);
      headers.Authorization=`Bearer ${jwt}`;
    }else{
      const h=createHmac("sha256",valid?"secret":"different").update(raw);
      headers[id==="line"?"x-line-signature":"x-hub-signature-256"]=id==="line"?h.digest("base64"):`sha256=${h.digest("hex")}`;
    }
    return (await nativeFetch(url,{method:"POST",body:raw,headers})).status;
  };
  if(["whatsapp","messenger","instagram"].includes(id)){
    assert.equal((await nativeFetch(`${url}?hub.mode=subscribe&hub.verify_token=bad&hub.challenge=123`)).status,403);
    assert.equal(await (await nativeFetch(`${url}?hub.mode=subscribe&hub.verify_token=verify&hub.challenge=123`)).text(),"123");
  }
  assert.equal(await post(body(user),false),401);
  assert.equal(await post(body("unknown")),200);assert.equal(messages.length,0);
  assert.equal(await post(body(user)),200);assert.equal(messages[0]?.text,"Hello");
  await sendDirect(id,config,messages[0]!.chat,"Response");
  assert.equal(remote.length,1);
  const dest=id==="teams"?"/conversations/chat/activities":id==="googlechat"?"/spaces/abc/messages":id==="line"?"/message/push":"/123/messages";
  assert.ok(remote[0]!.url.endsWith(dest));assert.ok(JSON.stringify(remote[0]!.body).includes("Response"));
});
