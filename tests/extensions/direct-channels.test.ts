import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { directConfig, identify, listenDirect, ready, sendDirect } from "../../resources/extensions/pi-channels/lib/direct-channels.ts";

test("bot API identities, authorization headers and text delivery follow the selected transport", async t => {
  const calls:{url:string,init:RequestInit}[]=[];
  t.mock.method(globalThis,"fetch",async (url:string,init:RequestInit)=>{
    calls.push({url,init});
    return Response.json(url.endsWith("getMe")?{ok:true,result:{id:123,is_bot:true}}:url.endsWith("@me")?{id:"456",bot:true}:
      url.endsWith("auth.test")?{ok:true,team_id:"T",user_id:"B"}:{ok:true});
  });
  const c=directConfig({autoStart:true,token:"test",appToken:"app",allowedUsers:"1, 2"});
  for(const [i,id] of (["telegram","discord","slack"] as const).entries()) {
    assert.ok(ready(id,c));assert.ok(!ready(id,{...c,allowedUsers:[]}));
    assert.equal(await identify(id,c),["123","456","T:B"][i]);await sendDirect(id,c,"123","Hi!");
  }
  assert.deepEqual(calls.map(c=>new URL(c.url).pathname.split("/").pop()),["getMe","sendMessage","@me","messages","auth.test","chat.postMessage"]);
  assert.equal(new Headers(calls[3]!.init.headers).get("Authorization"),"Bot test");
  assert.equal(new Headers(calls[5]!.init.headers).get("Authorization"),"Bearer test");
  assert.equal(JSON.parse(calls[1]!.init.body as string).chat_id,"123");
});

test("Telegram polling filters senders and groups before dispatch, commits after durable enqueue and stops on abort", async t=>{
  const dir=mkdtempSync(join(tmpdir(),"pinory-telegram-")),cursor=join(dir,"offset"), accepted:string[]=[];
  const msg=(id:number,user:number,type:string)=>({update_id:id,message:{from:{id:user},chat:{id:user,type},text:"hello"}});
  let done!:()=>void;const received=new Promise<void>(r=>{done=r;});let calls=0;
  t.mock.method(globalThis,"fetch",async (_:string,init:RequestInit)=>{
    if(++calls===1)return Response.json({ok:true,result:[msg(0,4,"private"),msg(1,5,"group"),msg(2,5,"private")]});
    done();return new Promise((_r,reject)=>init.signal!.addEventListener("abort",()=>reject(Error("aborted")),{once:true}));
  });
  try {
    const stop=await listenDirect("telegram",directConfig({allowedUsers:"5"}),"bot",cursor,async m=>{
      assert.equal(readFileSync(cursor,"utf8"),"2");accepted.push(m.id);
    },err=>assert.fail(err));
    await received;await stop();assert.deepEqual(accepted,["2"]);assert.equal(readFileSync(cursor,"utf8"),"3");
  } finally {rmSync(dir,{recursive:true,force:true});}
});
