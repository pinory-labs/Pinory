// Real owner/session, workspace, App frames and built server. No user project is opened.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { posix } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { isolatedEnvironment,verificationReport,verificationBrowserLaunchOptions } from "./context.mjs";
import { provisionProjects,ownerClient,saveVerificationLanguage } from "./control-plane.mjs";
import { startVerificationServer } from "./local-server.mjs";
import { openControlPlane } from "../../build/server/control-plane.js";
import { ReviewUndoStore } from "../../app/core/review-undo.ts";

const root=verificationReport("document-previews"), env=isolatedEnvironment(root);
const project=join(root,"project"), id="preview-browser", sid=randomUUID(), docker=process.env.PINORY_PREVIEW_DOCKER_IMAGE;
const nativeImage=process.env.PINORY_PREVIEW_NATIVE_IMAGE?.replaceAll("\\","/");
const nativeSite=process.env.PINORY_PREVIEW_NATIVE_SITE?.replaceAll("\\","/");
const nativeRoot=process.env.PINORY_PREVIEW_NATIVE_ROOT?.replaceAll("\\","/");
if(nativeSite&&!nativeRoot)throw new Error("Declare PINORY_PREVIEW_NATIVE_ROOT for a native site");
const siteLink=docker?"pinory-site:/workspace/dist?entry=en/index.html":"pinory-site:dist?entry=en/index.html";
if((nativeImage||nativeSite)&&docker)throw new Error("Native fixtures cannot be used with an isolated project");
mkdirSync(project);
// A real PNG in the project (including its file signature), never a user attachment.
writeFileSync(join(project,"chat-picture.png"),Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=","base64"));
const writeFixture=`const fs=require('node:fs');fs.mkdirSync('dist/en',{recursive:true});fs.writeFileSync('dist/en/index.html','<h1>Preview fixture</h1><p id="result">File only</p><script src="../app.js"></script><link rel="stylesheet" href="/styles.css"><img srcset="/logo.svg 1x">');fs.writeFileSync('dist/app.js','document.getElementById("result").textContent="Local script loaded"');fs.writeFileSync('dist/styles.css','@import "/palette.css";h1{background-image:url(/logo.svg)}');fs.writeFileSync('dist/palette.css','h1{color:rgb(24,62,91)}');fs.writeFileSync('sample.svg','<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100"><rect width="160" height="100" fill="blue"/></svg>');fs.copyFileSync('sample.svg','dist/logo.svg');`;
if(docker){
  const windows=process.platform==="win32",p=windows?execFileSync("wsl",["-d","Ubuntu","--exec","wslpath","-u",project.replaceAll("\\","/")],{encoding:"utf8"}).trim():project;
  const args=["docker","run","--rm","--network","none","-i","--mount",`type=bind,src=${p},dst=/workspace`,"-w","/workspace",docker,"node","-"];
  execFileSync(windows?"wsl":args.shift(),windows?["-d","Ubuntu","--exec",...args]:args,{input:writeFixture,windowsHide:true});
}else execFileSync(process.execPath,["-"],{cwd:project,input:writeFixture,windowsHide:true});
await provisionProjects(env.PINORY_HOME,[{id,path:project,name:"Preview fixture",summary:"",executionMode:docker?"project-isolated":"host-unrestricted"}]);
const plane=openControlPlane(join(env.PINORY_HOME,".pi/pinory/control.sqlite"));
let agent;try{agent=plane.projects.find(id).assistantId;}finally{plane.database.close();}
const sessions=join(project,".pi","agents",agent,"sessions");mkdirSync(sessions,{recursive:true});
const stamp=new Date().toISOString();
const changedSid=randomUUID(), prior=new Date(Date.now()-86400000).toISOString(), changedTitle="Review fixture";
const checkpoint = new ReviewUndoStore(join(env.PINORY_HOME,".pi","pinory","review-undo"));
const reviewFile = join(project,"reviewed.txt");
writeFileSync(reviewFile,"Test change");
const undoToken = checkpoint.record(project,changedSid,"reviewed.txt","write-1",Buffer.from("Original draft").toString("base64"),Buffer.from("Test change"));
checkpoint.close();
writeFileSync(join(sessions,`2026-11-30T10-00-00-000Z_${changedSid}.jsonl`),[
  {type:"session",version:3,id:changedSid,timestamp:prior,cwd:docker?"/workspace":project},
  {type:"message",id:"r1",parentId:null,timestamp:prior,message:{role:"user",content:changedTitle,timestamp:Date.parse(prior)}},
  {type:"message",id:"r2",parentId:"r1",timestamp:prior,message:{role:"assistant",content:[{type:"toolCall",id:"write-1",name:"write",arguments:{path:"reviewed.txt",content:"Test change"}}],timestamp:Date.parse(prior)}},
  {type:"message",id:"r3",parentId:"r2",timestamp:prior,message:{role:"toolResult",toolCallId:"write-1",toolName:"write",isError:false,details:{reviewUndo:undoToken},content:[{type:"text",text:"Written"}],timestamp:Date.parse(prior)}},
].map(entry=>JSON.stringify(entry)).join("\n")+"\n");
const ordinaryPath="dist/en/report.html";
writeFileSync(join(project,ordinaryPath),'<link rel="stylesheet" href="../palette.css"><h1>Report</h1><img src="../logo.svg"><a href="../second.html?lang=en#section">Read second page</a>');
writeFileSync(join(project,"dist","second.html"),'<h1 id="section">Second page</h1><img src="./logo.svg">');
writeFileSync(join(sessions,`2026-12-01T10-00-00-000Z_${sid}.jsonl`),[
  {type:"session",version:3,id:sid,timestamp:stamp,cwd:docker?"/workspace":project},
  {type:"message",id:"m1",parentId:null,timestamp:stamp,message:{role:"user",content:"Preview fixture",timestamp:Date.now()}},
  {type:"message",id:"m2",parentId:"m1",timestamp:stamp,message:{role:"assistant",api:"openai-completions",provider:"fixture",model:"fixture",stopReason:"stop",timestamp:Date.now(),content:[{type:"text",text:`[Open fixture site](<${siteLink}>)\n\n![Test picture](chat-picture.png)`+(nativeImage?`\n\n![Native picture](<${nativeImage}>)`:"")+(nativeSite?`\n\n[Open local build](<pinory-site:${nativeRoot}?entry=${posix.relative(nativeRoot,nativeSite)}>)`:"")}],usage:{input:1,output:1,totalTokens:2,cacheRead:0,cacheWrite:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}}},
].map(x=>{
  if(x.message?.role==="assistant")x.message.content[0].text=`# Documents\n\nOpen ${ordinaryPath}\n\n`+(nativeSite?'`'+nativeSite+'`\n\n':'')+x.message.content[0].text;
  return JSON.stringify(x);
}).join("\n")+"\n");
const wslClient=process.platform==="win32" && !!docker && process.env.PINORY_PREVIEW_WSL_CLIENT==="1";
const host=wslClient?execFileSync("wsl",["-d","Ubuntu","--exec","ip","-j","route","show","default"],{encoding:"utf8"}):undefined;
const {origin,close}=await startVerificationServer(env,host?JSON.parse(host)[0].gateway:undefined);let browser,page;
try{
  const setup=wslClient?readFileSync(join(env.PINORY_HOME,'.pi','pinory','owner-setup-code'),'utf8').trim():undefined;
  const api=await ownerClient(origin,fetch,setup), post=(path,body,method="POST",headers={})=>api(origin+path,{method,headers:{"Content-Type":"application/json",...headers},body:JSON.stringify(body)});
  await saveVerificationLanguage(origin,api,"en");
  assert.ok((await post("/api/project-runtime-settings",{projectId:id,approvalMode:"trusted"},"PATCH")).ok);
  assert.ok((await post("/api/file-associations",{projectId:id,patch:{".html":"pinory-files:files"}},"PATCH")).ok);
  if(wslClient){
    execFileSync('wsl',['-d','Ubuntu','--exec','node','tests/verification/remote-site-client.mjs'],{input:JSON.stringify({origin,cookie:api.cookie,projectId:id}),stdio:['pipe','inherit','inherit'],timeout:60000,windowsHide:true});
  }
  browser=await chromium.launch(verificationBrowserLaunchOptions({width:1366,height:900}));
  const desktop=process.env.PINORY_PREVIEW_THEME==="desktop", narrow=!!process.env.PINORY_PREVIEW_NARROW;
  const ctx=await browser.newContext({locale:"en-US",viewport:narrow?{width:390,height:844}:{width:1366,height:900}});await api.addBrowserSession(ctx);
  const device="22222222222222222222222222222222";
  if(desktop){
    const status=await (await api(origin+"/api/auth/status")).json();
    const r=await post("/api/workspace-presentation",{action:"activate",preset:"desktop",revision:null},"POST",{"X-Pinory-Workspace-Device":device,"X-Pinory-Session":status.session.id});
    assert.ok(r.ok,await r.text());
  }
  await ctx.addInitScript(({id,device})=>{if(window===top){localStorage.setItem("pinory.activeProjectId",id);localStorage.setItem("pinory.workspace.device",device);}}, {id,device});
  page=await ctx.newPage();page.setDefaultTimeout(12000);
  const errors=[],opens=[];page.on("pageerror",e=>errors.push(String(e)));
  page.on("request",r=>{if(new URL(r.url()).pathname==="/api/apps/open")opens.push(r.postDataJSON()?.key);});
  await page.goto(origin);await page.locator("main.workspace").waitFor();
  const session=page.getByText("Preview fixture",{exact:true});
  const link=page.getByText("Open fixture site",{exact:true}).first();
  if(desktop && !narrow){await page.locator(".workspace-canvas-content").getByRole("button",{name:"Preview fixture",exact:true}).first().click();}
  else if(!await link.isVisible()){
    const visible=session.filter({visible:true}); if(await visible.count())await visible.last().click();
  }
  const viewer=page.locator(".document-preview-frame"), contents=page.frameLocator(".document-preview-frame").frameLocator("iframe");
  const closePreview=async()=>{
    const label=await viewer.getAttribute("title");
    await page.getByRole("button",{name:`Close · ${label}`,exact:true})
      .or(page.locator(".document-preview-slot").getByRole("button",{name:"Close",exact:true})).filter({visible:true}).first().click();
  };
  const ordinary=page.getByRole("button",{name:ordinaryPath,exact:true}).first();
  const workbench=!desktop&&!narrow;
  const draft=page.locator('.chat-panel:visible .composer-shell textarea').first();
  const review=page.locator('.right-panel-tab-select').filter({hasText:/^Review$/});
  const checkDraft=async()=>{
    await draft.waitFor();
    assert.deepEqual(await draft.evaluate(el=>[el.dataset.continuity,el.value??el.textContent]),["original","Unsent companion draft"]);
  };
  const checkCompanion=async()=>{
    await checkDraft();
    const app=await page.locator('.app-workspace-panel:visible').boundingBox();
    const chat=await page.locator('.chat-panel:visible').boundingBox();
    assert.ok(app.width>300 && chat.width>200 && chat.x>=app.x+app.width-1,JSON.stringify({app,chat}));
    assert.ok(await draft.isEditable());
    assert.equal(await review.count(),0);
  };
  if(workbench){
    await draft.fill("Unsent companion draft");
    await draft.evaluate(el=>{el.dataset.continuity="original";});
    const toolbar=page.locator('.chat-panel:visible .chat-topbar');
    const chatInspector=toolbar.locator(".right-panel-toggle");
    const checkToolbar=async()=>{
      const row=await toolbar.boundingBox();
      const sidebar=await page.locator(".sidebar:visible").boundingBox();
      assert.equal(row.y,sidebar.y);
      assert.equal(row.x,sidebar.x+sidebar.width);
      assert.equal(row.height,36);
      assert.equal(await toolbar.locator(".chat-shell-navigation:visible").count(),2);
      assert.equal(await draft.inputValue(),"Unsent companion draft");
    };
    await checkToolbar();
    await chatInspector.click();
    const inspector=page.locator('.right-panel:visible');
    await inspector.getByText('No content',{exact:true}).waitFor();
    await checkToolbar();
    assert.equal(await inspector.locator('.right-panel-empty button').count(),0);
    const sessions=page.locator('.sessions-section:visible');
    await sessions.getByText(changedTitle,{exact:true}).click();
    const changedFile=inspector.getByText('reviewed.txt',{exact:true});
    await changedFile.waitFor();
    await inspector.getByRole('button',{name:"Close · Review",exact:true}).click();
    assert.equal(await review.count(),0);
    if(!await inspector.isVisible())await chatInspector.click();
    await inspector.getByText('No content',{exact:true}).waitFor();
    await page.locator('.composer-review-chip:visible').click();
    await changedFile.waitFor();
    await changedFile.click();
    await inspector.locator(".review-diff .added").filter({hasText:"Test change"}).waitFor();
    assert.equal(await inspector.locator(".review-diff header strong").getAttribute("title"),"reviewed.txt");
    const undo=inspector.getByRole("button",{name:"Undo changes to reviewed.txt",exact:true});
    const fits = await inspector.locator(".review-panel").evaluate(panel=>{
      const old=panel.style.width;
      try {
        panel.style.width="240px";
        const row=panel.querySelector(".review-file-row").getBoundingClientRect();
        const name=panel.querySelector(".review-file-path").getBoundingClientRect();
        const button=panel.querySelector(".review-undo").getBoundingClientRect();
        return name.width>0 && name.right<=button.left && button.right<=row.right+1 && panel.scrollWidth<=panel.clientWidth;
      } finally { panel.style.width=old; }
    });
    assert.ok(fits,"File name and undo must fit side by side in a narrow inspector");
    page.once("dialog",d=>d.dismiss());
    await undo.click();
    assert.equal(readFileSync(reviewFile,"utf8"),"Test change");
    page.once("dialog",d=>d.accept());
    await undo.click();
    await inspector.getByText("Undone",{exact:true}).waitFor();
    assert.equal(readFileSync(reviewFile,"utf8"),"Original draft");
    await sessions.getByText("Preview fixture",{exact:true}).click();
    await inspector.getByText('No content',{exact:true}).waitFor();
    await checkDraft();
    await inspector.locator('.right-panel-tabs-close').click();
    assert.equal(await review.count(),0);
    console.log("PASS auxiliary follows the selected conversation; review closes and reopens on request.");
  }
  const heading=page.locator(".chat-markdown h1").filter({hasText:"Documents"}).first();
  const headingSize=await heading.evaluate(n=>parseFloat(getComputedStyle(n).fontSize));
  const bodySize=await ordinary.evaluate(n=>parseFloat(getComputedStyle(n).fontSize));
  assert.ok(headingSize>bodySize && headingSize<1.3*bodySize);
  await ordinary.click();
  const previewPath=page.locator(".document-preview-slot:visible .document-preview-title small");
  assert.equal(await previewPath.getAttribute("title"),ordinaryPath);
  assert.equal(await previewPath.textContent(),ordinaryPath);
  assert.equal(await contents.locator("img").evaluate(async img=>{await img.decode();return img.naturalWidth;}),160);
  assert.equal(await contents.locator("h1").evaluate(n=>getComputedStyle(n).color),"rgb(24, 62, 91)");
  const assetUrl=await contents.locator("img").evaluate(img=>img.src);
  const renderer=page.frameLocator(".document-preview-frame");
  const next=contents.getByRole("link",{name:"Read second page"});
  assert.equal((await api(await next.evaluate(a=>a.href))).status,404);
  await next.click();
  await contents.getByRole("heading",{name:"Second page"}).waitFor();
  assert.equal(await contents.locator("img").evaluate(async img=>{await img.decode();return img.naturalWidth;}),160);
  assert.equal(await contents.locator("body").evaluate(()=>location.search+location.hash),"?lang=en#section");
  await renderer.getByRole("button",{name:"Back",exact:true}).click();
  await contents.getByRole("heading",{name:"Report"}).waitFor();
  await renderer.getByRole("button",{name:"Forward",exact:true}).click();
  await contents.getByRole("heading",{name:"Second page"}).waitFor();
  const setLanguage=async preference=>{
    const saved=await api(origin+"/api/interface-preference",{method:"PUT",headers:{"content-type":"application/json"},
      body:JSON.stringify({scope:"global",preference})});
    assert.equal(saved.status,200,await saved.clone().text());
    await page.evaluate(()=>window.dispatchEvent(new StorageEvent("storage",{key:"pinory.interface-language-updated"})));
  };
  await contents.locator("body").evaluate(body=>{body.dataset.localeContinuity="original";});
  await setLanguage("zh-CN");
  await renderer.getByRole("button",{name:"返回",exact:true}).waitFor();
  assert.equal(await contents.locator("body").getAttribute("data-locale-continuity"),"original");
  await setLanguage("en");
  await renderer.getByRole("button",{name:"Back",exact:true}).waitFor();
  await closePreview();await viewer.waitFor({state:"detached"});
  for(let n=0;n<40&&(await api(assetUrl)).ok;n++)await new Promise(r=>setTimeout(r,25));
  assert.ok(!(await api(assetUrl)).ok);
  console.log("PASS bare path opens HTML, stylesheet and image; close revokes assets.",{bodySize,headingSize});
  if(!desktop&&!narrow){
    const media=page.locator(".message-media").filter({has:page.locator('img[alt="chat-picture.png"]')}).first();
    const enlarge=async()=>{await media.hover();await media.getByRole("button").first().click();};
    await enlarge();
    const fallback=page.locator(".image-viewer");await fallback.locator("img").evaluate(img=>img.decode());
    await fallback.getByRole("button",{name:"Close",exact:true}).click();
    assert.ok((await post("/api/file-associations",{projectId:id,patch:{".png":"pinory-files:files"}},"PATCH")).ok);
    await enlarge();
    await page.frameLocator(".document-preview-frame").locator("img").evaluate(img=>img.decode());
    assert.deepEqual(opens,[]);
    await closePreview();
    await viewer.waitFor({state:"detached"});
    console.log("PASS chat image uses its file association and retains the original viewer without a default.");
    if(nativeImage){
      await page.locator("button.message-image-fallback").filter({hasText:nativeImage.split("/").at(-1)}).first().click();
      const image=page.frameLocator(".document-preview-frame").locator("img");
      const size=await image.evaluate(async img=>{await img.decode();return [img.naturalWidth,img.naturalHeight];});
      assert.ok(size.every(n=>n>0));assert.deepEqual(opens,[]);
      await closePreview();
      await viewer.waitFor({state:"detached"});console.log("PASS native-only original opened from chat without copying it:",size);
    }
    if(nativeSite){
      await page.getByRole("button",{name:nativeSite,exact:true}).first().click();
      // Compare the actual nested frame opened by chat, not its resource URL in a tab.
      const measure=async body=>{
        const d=body.ownerDocument,w=d.defaultView,h=d.querySelector("h1"),img=d.querySelector("picture img");
        const candidate=img.parentElement.querySelector("source");
        const expected=new URL(w.matchMedia(candidate.media).matches?candidate.srcset:img.src,d.baseURI).href;
        for(let n=0;n<120 && img.currentSrc!==expected;n++)await new Promise(r=>w.requestAnimationFrame(r));
        await img.decode();const r=h.getBoundingClientRect();
        return {width:w.innerWidth,height:w.innerHeight,titlePx:parseFloat(getComputedStyle(h).fontSize),
          titleWidth:Math.round(r.width),titleHeight:Math.round(r.height),pictureWidth:img.naturalWidth,
          mobilePicture:w.matchMedia("(max-width:600px)").matches};
      };
      const comparison=await chromium.launch(verificationBrowserLaunchOptions({width:1366,height:900}));
      try{
      const direct=await comparison.newPage({viewport:{width:1366,height:900}});await direct.goto(pathToFileURL(nativeSite).href);
      const wide=await direct.locator("body").evaluate(measure);
      for(const placement of ["auxiliary","workspace"]){
        if(placement==="workspace")await page.getByLabel("Move to workspace",{exact:true}).click();
        const inside=await contents.locator("body").evaluate(measure);
        await direct.setViewportSize({width:inside.width,height:inside.height});
        const matched=await direct.locator("body").evaluate(measure);
        console.log("Homepage from chat versus direct file:",{placement,wide,inside,matched});
        assert.deepEqual(inside,matched);
      }
      }finally{await comparison.close();}
      await contents.getByRole("link",{name:/看实机演示/}).first().click();
      await contents.locator("h1#case-heading").waitFor();
      await renderer.getByRole("button",{name:"Back",exact:true}).click();
      await contents.locator("a[data-language]").first().click();
      await contents.locator('html[lang="en"]').waitFor();
      await contents.getByRole("link",{name:"App Developer Guide",exact:true}).click();
      await contents.locator("h1").filter({hasText:/build and install an app/i}).waitFor();
      await renderer.getByRole("button",{name:"Back",exact:true}).click();
      await contents.getByRole("link",{name:"App Developer Guide",exact:true}).waitFor();
      await renderer.getByRole("button",{name:"Back",exact:true}).click();
      await contents.locator('html[lang="zh-CN"]').waitFor();
      console.log("PASS real chat HTML → demo → back → English → App Developer Guide → back to Chinese.");
      const assets=await contents.locator("body").evaluate(async body=>{
        const doc=body.ownerDocument;
        if(doc.readyState!=="complete")await new Promise(resolve=>doc.defaultView.addEventListener("load",resolve,{once:true}));
        const img=doc.querySelector('img[src$=".webp"]')??doc.querySelector('img');
        await img.decode();
        const styles=[...doc.querySelectorAll('link[rel="stylesheet"]')].map(link=>({name:link.getAttribute('href'),loaded:!!link.sheet}));
        return {styles,image:img.currentSrc.split('/').pop(),width:img.naturalWidth,background:getComputedStyle(body).backgroundImage};
      });
      assert.ok(assets.styles.length && assets.styles.every(s=>s.loaded),JSON.stringify(assets));assert.ok(assets.width>0);
      await closePreview();
      await viewer.waitFor({state:"detached"});console.log("PASS chat opened external HTML with CSS and decoded image in one click",assets);
    }
  }
  await link.click();
  await contents.getByText("Local script loaded").waitFor();
  await contents.locator('body').evaluate(body=>{const d=body.ownerDocument;if(d.readyState!=="complete")return new Promise(resolve=>d.defaultView.addEventListener('load',resolve,{once:true}));});
  assert.deepEqual(opens,[]);
  assert.equal(await contents.locator("h1").evaluate(n=>getComputedStyle(n).color),"rgb(24, 62, 91)");
  assert.equal(await contents.locator("img").evaluate(async img=>{await img.decode();return img.naturalWidth;}),160);
  assert.match(await contents.locator("h1").evaluate(n=>getComputedStyle(n).backgroundImage),/preview-resource\/.+\/logo.svg/);
  const saved=await contents.locator("h1").evaluate(n=>n.dataset.marker="same-document");
  await page.getByLabel("Move to workspace",{exact:true}).click();
  await page.getByLabel("Move to auxiliary panel",{exact:true}).waitFor();
  if(workbench)await checkCompanion();
  if(narrow&&!desktop){
    const toggle=page.locator(".app-workspace-panel .right-panel-toggle");
    await toggle.click();
    await draft.waitFor();
    await page.locator(".chat-panel:visible .right-panel-tabs-close").click();
    await draft.waitFor({state:"hidden"});
  }
  assert.equal(await contents.locator("h1").getAttribute("data-marker"),saved);
  await page.getByLabel("Move to auxiliary panel",{exact:true}).click();
  await page.getByLabel("Move to workspace",{exact:true}).waitFor();
  if(workbench){await checkDraft();assert.equal(await page.locator('.app-workspace-panel:visible').count(),0);}
  assert.equal(await contents.locator("h1").getAttribute("data-marker"),saved);
  if(!narrow&&!desktop&&await link.isVisible()){await link.click();assert.equal(await viewer.count(),1);}
  const old=await viewer.getAttribute("src");
  await closePreview();
  await viewer.waitFor({state:"detached"});
  for(let n=0;n<40&&(await api(origin+old)).ok;n++)await new Promise(r=>setTimeout(r,25));
  assert.ok(!(await api(origin+old)).ok);
  if(!desktop&&!narrow&&!docker){
    const sidebar=page.locator(".sidebar"), toggle=sidebar.locator(".apps-section-toggle"), all=sidebar.locator(".apps-all-button");
    if(await toggle.getAttribute("aria-expanded")==="false")await toggle.click();
    if(await all.getAttribute("aria-pressed")==="false")await all.click();
    await sidebar.getByRole("button",{name:"Open Files",exact:true}).click();
    const files=page.frameLocator('iframe[title="Files"]');
    const rows=files.locator('.file-list-row');
    await rows.first().waitFor();
    await checkCompanion();
    await rows.filter({hasText:'dist'}).getByText('dist',{exact:true}).dblclick();
    await rows.filter({hasText:'en'}).getByText('en',{exact:true}).dblclick();
    await rows.filter({has:files.getByText('index.html',{exact:true})}).getByRole('button',{name:'Preview as site',exact:true}).click();
    const dialog=files.getByRole('dialog',{name:'Preview as site'});
    await dialog.getByRole('combobox').selectOption('en/index.html');
    await dialog.getByRole('button',{name:'Preview as site'}).click();
    await contents.getByText('Local script loaded').waitFor();
    assert.equal(await contents.locator('img').evaluate(async image=>{await image.decode();return image.naturalWidth;}),160);
    await closePreview();await viewer.waitFor({state:'detached'});
    const projectCrumb=files.locator('.file-breadcrumbs button').first();await projectCrumb.click();
    console.log('PASS Files opens an existing nested HTML document with the selected site directory.');
    await files.getByText("sample.svg",{exact:true}).first().click();
    const picture=page.frameLocator(".document-preview-frame").locator("img");
    await picture.waitFor();await picture.evaluate(img=>img.decode());
    await picture.click();assert.equal(await picture.getAttribute("class"),"actual");
    await page.getByLabel("Move to workspace",{exact:true}).click();
    assert.equal(await picture.getAttribute("class"),"actual");
    await page.locator('.app-tab-list').getByRole('button',{name:"Files",exact:true}).click();
    await rows.first().waitFor();
    await page.getByRole("button",{name:"Close Files",exact:true}).first().click();
    await page.locator('iframe[title="Files"]').waitFor({state:"detached"});
    await picture.waitFor();
    await checkCompanion();
    await page.getByLabel("Move to auxiliary panel",{exact:true}).click();
    await checkDraft();
    await picture.waitFor();assert.equal(await picture.getAttribute("class"),"actual");
    await closePreview();
    console.log("PASS Files → single-click image, zoom survives moves and closing Files.");
  }
  assert.deepEqual(errors,[]);
  console.log("PASS chat → Files preview with no main App; scoped CSS + JS; two moves retain document; close revokes URLs.",{desktop,narrow,isolated:!!docker});
}catch(error){
  if(page)for(const f of page.frames())console.error("Visible frame:",await f.evaluate(()=>({
    title:document.title,name:window.name,focus:document.activeElement?.tagName,
    heading:document.querySelector("h1")?.textContent,status:document.querySelector('[role="status"]')?.textContent
  })).catch(()=>null));throw error;
}finally{
  try { await browser?.close(); }
  finally {
    try { await close(); }
    finally {
      if (docker) {
        const { removeProjectExecutionEnvironments } = await import("../../app/core/execution-lifecycle.ts");
        await removeProjectExecutionEnvironments(project, join(env.PINORY_HOME, ".pi", "pinory"));
      }
    }
  }
}
