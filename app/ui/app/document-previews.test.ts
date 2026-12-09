import test from "node:test";
import assert from "node:assert/strict";
import { DocumentPreviews, type PreviewLease } from "./document-previews.ts";
const file={path:"dist/en/index.html",name:"index.html",type:"file" as const,mimeType:"text/html",size:5,targets:[],associationType:".html"};
const lease=(token:string):PreviewLease=>({token,rendererUrl:"/renderer/",url:"/document/",name:file.name,mimeType:file.mimeType,size:5});
test("reopen focuses the same renderer; moving and hiding do not reacquire its lease",async()=>{
  const released:string[]=[];let opens=0;
  const views=new DocumentPreviews(async()=>lease(String(++opens)),v=>released.push(v.token));
  views.open("p","gallery:main",file,"auxiliary");await Promise.resolve();
  const id=views.auxiliary;views.move(id,"workspace");views.workspace="";
  views.open("p","gallery:main",{...file,fragment:"prices"},"auxiliary");
  assert.equal(views.workspace,id);assert.equal(views.tabs[0]?.file.fragment,"prices");assert.equal(opens,1);assert.deepEqual(released,[]);
  views.close(id);assert.deepEqual(released,["1"]);
});
test("a late open or retry cannot resurrect a closed preview or replace the current lease",async()=>{
  const requests:{signal:AbortSignal;done:(v:PreviewLease)=>void}[]=[],released:string[]=[];
  const views=new DocumentPreviews((_,signal)=>new Promise(done=>requests.push({signal,done})),v=>released.push(v.token));
  views.open("p","gallery:main",file,"workspace");const id=views.workspace;
  views.load(id);assert.ok(requests[0]!.signal.aborted);
  requests[1]!.done(lease("site"));requests[0]!.done(lease("old"));await Promise.resolve();
  assert.equal(views.tabs[0]?.lease?.token,"site");assert.deepEqual(released,["old"]);
  views.invalidate(id,"old","stale revoke");assert.equal(views.tabs[0]?.lease?.token,"site");
  views.load(id);views.reset();requests[2]!.done(lease("late"));await Promise.resolve();
  assert.equal(views.tabs.length,0);assert.deepEqual(released,["old","site","late"]);
});
test("the selected renderer can suggest one initial placement, never override the caller or a manual move",async()=>{
  const views=new DocumentPreviews(async()=>lease("live"),()=>{});
  views.open("p","gallery:main",file,"auxiliary");await Promise.resolve();const id=views.auxiliary;
  views.suggest(id,"live","workspace");assert.equal(views.workspace,id);
  views.suggest(id,"live","auxiliary");assert.equal(views.workspace,id);
  views.move(id,"auxiliary");views.suggest(id,"live","workspace");assert.equal(views.auxiliary,id);
  views.reset();views.open("p","gallery:main",{...file,placement:"auxiliary"},"auxiliary");await Promise.resolve();
  views.suggest(views.auxiliary,"live","workspace");assert.equal(views.workspace,"");
});
test("closing an active auxiliary preview selects the previous preview",async()=>{
  const views=new DocumentPreviews(async()=>lease("live"),()=>{});
  views.open("p","gallery:main",{...file,path:"first.html",name:"first.html"},"auxiliary");
  await Promise.resolve();const first=views.auxiliary;
  views.open("p","gallery:main",{...file,path:"second.html",name:"second.html"},"auxiliary");
  await Promise.resolve();const second=views.auxiliary;
  assert.notEqual(first,second);
  views.close(second);
  assert.equal(views.auxiliary,first);
  assert.deepEqual(views.selection,{id:first,placement:"auxiliary"});
});
