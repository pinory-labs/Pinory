import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { prepareDisplayCatalog } from "../../app/core/extension-display-catalog.ts";
import { provisionProjects } from "../fixtures/control-plane.ts";
import { ownerClient } from "../verification/control-plane.mjs";
import { isolatedEnvironment, verificationTemp, verificationBrowserLaunchOptions } from "../verification/context.mjs";
import { verificationRelease } from "../verification/release.mjs";

test("language changes update the host, open Apps and plugin panels without losing drafts or approval scope", { timeout: 180_000 }, async t => {
  const root=mkdtempSync(join(verificationTemp(),"pinory-locales-")),env=isolatedEnvironment(root);
  const project=join(root,"project"),pkg=join(project,".pi","apps","pinory-localized-example");
  const noDataId="pinory-localized-no-data", noDataPkg=join(project,".pi","apps",noDataId);
  const data=join(project,".pi","data","app.pinory-localized-example","locales");
  mkdirSync(pkg,{recursive:true});mkdirSync(data,{recursive:true});
  writeFileSync(join(project,"locale-test.txt"),"Keep this file intact.");
  const frenchPath=join(data,"fr.json");
  writeFileSync(frenchPath,JSON.stringify({language:"fr",sourceVersion:"1",messages:{title:"Exemple de langue"}}));
  const modelRequests=[];
  const texts={follow:"Suivre Pinory", draft:"Saisissez un brouillon", items:{one:"{count} entrée",other:"{count} entrées"},
    language:"Langue de l'interface",generate:"Compléter la traduction",generateHint:"Utilise le modèle du projet.",
    generating:"Traduction en cours…",generated:"Traduction enregistrée.",generationFailed:"La traduction a échoué."};
  const model=createHttpServer(async (request,response)=>{
    if(request.url!=="/v1/chat/completions"){response.writeHead(404).end();return;}
    try {
      const chunks=[];for await(const chunk of request)chunks.push(chunk);
      const body=JSON.parse(Buffer.concat(chunks).toString());
      modelRequests.push(body);
      const content=JSON.stringify(modelRequests.length===1?{title:"Do not overwrite"}:texts);
      const event=(delta,finish)=>`data: ${JSON.stringify({id:"locale-fixture",object:"chat.completion.chunk",created:1,model:"locale-fixture",
        choices:[{index:0,delta,finish_reason:finish}], ...(finish?{usage:{prompt_tokens:20,completion_tokens:5,total_tokens:25}}:{})})}\n\n`;
      response.writeHead(200,{"content-type":"text/event-stream"});
      response.end(event({role:"assistant",content},null)+event({},"stop")+"data: [DONE]\n\n");
    } catch (error) {response.destroy(error);}
  });
  model.listen(0,"127.0.0.1");await once(model,"listening");
  t.after(()=>{model.closeAllConnections();return new Promise(resolve=>model.close(resolve));});
  provisionProjects(env.PINORY_HOME,[{id:"locale-project",path:project,name:"项目保留原名",summary:"",executionMode:"host-unrestricted"}]);
  mkdirSync(join(env.PINORY_HOME,".pi"),{recursive:true});
  writeFileSync(join(env.PINORY_HOME,".pi","models.json"),JSON.stringify({providers:{fixture:{api:"openai-completions",
    baseUrl:`http://127.0.0.1:${model.address().port}/v1`,apiKey:"fixture-only",models:[{id:"locale-fixture",input:["text"],contextWindow:32000,maxTokens:4000}]}}}));
  writeFileSync(join(env.PINORY_HOME,".pi","settings.json"),JSON.stringify({defaultProvider:"fixture",defaultModel:"locale-fixture",
    plugins:{entries:Object.fromEntries(["pi-knowledge","pi-channels","pi-secrets-local","pinory-memory"].map(id=>[id,{enabled:true}]))},apps:{entries:{
    "pinory-localized-example":{enabled:true}, [noDataId]:{enabled:true}, "pinory-starbreaker":{enabled:true}, "pinory-store":{enabled:true},
  }}}));
  execFileSync(process.execPath,[resolve("docs/public/examples/localized-app/build.mjs"),pkg],{windowsHide:true});
  cpSync(pkg,noDataPkg,{recursive:true});
  const noDataManifest=JSON.parse(readFileSync(join(noDataPkg,"app.json"),"utf8"));
  noDataManifest.id=noDataId; noDataManifest.dataScopes=[];
  noDataManifest.apps[0].label="Example without data access";
  const catalogFile=join(noDataPkg,"pinory-locales","zh-CN.json"), noDataChinese=JSON.parse(readFileSync(catalogFile,"utf8"));
  noDataChinese.display.apps.main.name="无数据权限示例";
  writeFileSync(catalogFile,JSON.stringify(noDataChinese));
  prepareDisplayCatalog(noDataPkg,noDataManifest);
  writeFileSync(join(noDataPkg,"app.json"),JSON.stringify(noDataManifest));
  let browser,server,output="";
  t.after(async()=>{
    try { await browser?.close(); }
    finally {
      if(server?.exitCode===null&&server.signalCode===null){server.kill();await once(server,"exit");}
      rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    }
  });
  const release=await verificationRelease(join(root,"release"));
  const portSocket=createServer();
  portSocket.listen(0,"127.0.0.1");await once(portSocket,"listening");
  const port=portSocket.address().port;
  await new Promise(done=>portSocket.close(done));
  const backend=`http://127.0.0.1:${port}`;
  server=spawn(process.execPath,[join(release,"build/server/server.js")],{
    cwd:release,
    env:{...env,PINORY_HOST:"127.0.0.1",PINORY_PORT:String(port),PI_OFFLINE:"1",PI_SKIP_VERSION_CHECK:"1"},
    windowsHide:true,stdio:["ignore","pipe","pipe"],
  });
  for(const stream of [server.stdout,server.stderr])stream.on("data",chunk=>{output=(output+chunk).slice(-4000);});
  const deadline=Date.now()+20000;
  while(!await fetch(backend+"/api/auth/status").then(r=>r.ok).catch(()=>false)){
    assert.ok(server.exitCode===null&&Date.now()<deadline,output);await delay(100);
  }
  const api=await ownerClient(backend);
  const fixturePolicy=await api(backend+"/api/project-runtime-settings",{
    method:"PATCH",headers:{"content-type":"application/json"},
    body:JSON.stringify({projectId:"locale-project",approvalMode:"trusted"}),
  });
  assert.equal(fixturePolicy.status,200,await fixturePolicy.clone().text());
  // Exercise the same production HTML, precompressed chunks and frame routes users receive.
  const origin=backend;
  const viewport={width:1366,height:900};
  browser=await chromium.launch(verificationBrowserLaunchOptions(viewport));
  const context=await browser.newContext({viewport,locale:"en-US"});
  await api.addBrowserSession(context);
  const page=await context.newPage();
  page.on("pageerror",error=>t.diagnostic(error.message));
  const supplementRequests=[], marketRequests=[];
  page.on("response", response => {
    if (new URL(response.url()).searchParams.has("language")) supplementRequests.push(response.status());
    if (new URL(response.url()).pathname.endsWith("/_api/market")) {
      marketRequests.push(`${response.request().method()} ${response.status()}`);
    }
  });
  page.on("requestfailed", request => {
    if (new URL(request.url()).searchParams.has("language")) supplementRequests.push(request.failure()?.errorText);
    if (new URL(request.url()).pathname.endsWith("/_api/market")) {
      marketRequests.push(`${request.method()} ${request.failure()?.errorText}`);
    }
  });
  page.on("console", message => {
    if (message.type()==="error" && /\/_api\/market\b/.test(message.text())) marketRequests.push(message.text());
  });
  page.setDefaultTimeout(35000);
  // Keep the foreground modal out of composer and App draft interaction checks.
  const approval = {id:"locale-approval",createdAt:new Date().toISOString(),expiresAt:null,
    request:{capability:"process.exec",operation:"process.exec",principal:{projectId:"locale-project"},
      resource:{kind:"command",executable:"locale-test"},interactive:false}};
  const decisions=[];
  let approvalAvailable=false;
  await page.route(/\/api\/security\/approvals\?projectId=locale-project$/,route=>
    route.fulfill({json:{approvals:approvalAvailable&&!decisions.length ? [approval] : []}}));
  await page.route(/\/api\/security\/approvals\/locale-approval$/,route=>{
    assert.equal(route.request().method(),"POST");
    decisions.push(route.request().postDataJSON());
    return route.fulfill({json:{success:true}});
  });
  const switchFromAnotherTab = language => page.evaluate(value => {
    localStorage.setItem("pinory.interface-language",value);
    window.dispatchEvent(new StorageEvent("storage",{key:"pinory.interface-language"}));
  }, language);
  await page.goto(origin+"/?projectId=locale-project",{waitUntil:"commit"});
  await page.locator("main[data-workspace-layout]").waitFor();
  assert.equal(await page.locator("html").getAttribute("lang"),"en");
  const composer=page.locator(".chat-panel:visible .composer");
  const chatDraft=composer.locator("textarea");
  const stats=page.locator(".chat-panel:visible .topbar-token-summary");
  const sidebar=page.locator(".sidebar");
  await composer.getByRole("button",{name:"Attach image",exact:true}).waitFor();
  if(!await sidebar.isVisible())await page.getByRole("button",{name:"Show sidebar",exact:true}).click();
  const brandTitle=sidebar.locator(".brand-title");
  const blankBrand=page.locator(".chat-panel:visible .blank-session-brand strong");
  const newButton=sidebar.locator(".new-button");
  assert.equal(await brandTitle.innerText(),"Pinory");
  assert.equal(await blankBrand.innerText(),"Pinory");
  assert.equal(await newButton.innerText(),"new");
  assert.equal(await newButton.getAttribute("title"),"New conversation");
  await stats.getByText("Cache hit rate",{exact:true}).waitFor();
  const draftNode=await chatDraft.elementHandle();
  await chatDraft.fill("Agent draft kept during a language change.");
  assert.equal(await chatDraft.inputValue(),"Agent draft kept during a language change.",
    "draft is bound before the locale changes: "+JSON.stringify(await page.evaluate(node=>({sameNode:node===document.querySelector(".chat-panel .composer textarea"),connected:node?.isConnected}),draftNode)));
  await switchFromAnotherTab("zh-CN");
  await composer.getByRole("button",{name:"添加图片",exact:true}).waitFor();
  assert.equal(await brandTitle.innerText(),"Pinory｜元栖");
  assert.equal(await blankBrand.innerText(),"Pinory｜元栖");
  assert.equal(await newButton.innerText(),"新建");
  await stats.getByText("缓存命中率",{exact:true}).waitFor();
  assert.equal(await chatDraft.inputValue(),"Agent draft kept during a language change.",
    JSON.stringify(await page.evaluate(node=>({sameNode:node===document.querySelector(".chat-panel .composer textarea"),connected:node?.isConnected}),draftNode)));
  await switchFromAnotherTab("en");
  await composer.getByRole("button",{name:"Attach image",exact:true}).waitFor();
  assert.equal(await chatDraft.inputValue(),"Agent draft kept during a language change.");
  await chatDraft.fill("");
  if(!await sidebar.isVisible())await page.getByRole("button",{name:/^(Show sidebar|显示侧边栏)$/}).click();
  const launcher=sidebar.getByRole("region",{name:"Pinned apps"});
  const app=launcher.getByRole("button",{name:"Open Language Example",exact:true});
  if(!await app.isVisible()){
    const all=launcher.getByRole("button",{name:"All",exact:true});
    if(!await all.isVisible())await launcher.getByRole("button",{name:/Pinned apps/}).click();
    await all.click();
  }
  await app.click();
  const view=page.frameLocator('iframe[title="Language Example"], iframe[title="语言示例"]');
  await view.getByRole("heading",{name:"Language example"}).waitFor();
  await view.locator("textarea").fill("Keep this draft.");
  const settings=page.locator(".sidebar .settings-nav");
  if(!await settings.isVisible())await page.getByRole("button",{name:/^(Show sidebar|显示侧边栏)$/}).click();
  await settings.getByRole("button",{name:"Settings",exact:true}).click();
  await settings.getByRole("button",{name:"Account",exact:true}).click();
  await page.getByRole("heading",{name:"Signed-in devices",exact:true}).waitFor();
  await page.getByRole("combobox",{name:"Interface language"}).selectOption("zh-CN");
  await page.getByRole("combobox",{name:"界面语言"}).waitFor();
  await page.getByRole("heading",{name:"登录设备",exact:true}).waitFor();
  assert.equal(await page.locator("html").getAttribute("lang"),"zh-CN");
  await page.getByRole("button",{name:"关闭设置",exact:true}).click();
  await view.getByRole("heading",{name:"语言示例"}).waitFor();
  assert.equal(await view.locator("textarea").inputValue(),"Keep this draft.");
  await view.getByRole("combobox").selectOption("en");
  await view.getByRole("heading",{name:"Language example"}).waitFor();
  assert.equal(await page.locator("html").getAttribute("lang"),"zh-CN");
  await view.getByRole("combobox").selectOption("fr");
  try {
    await view.getByRole("heading",{name:"Exemple de langue"}).waitFor();
  } catch (cause) {
    throw new Error(`French supplement did not render: ${JSON.stringify(supplementRequests)}\n${output}`, {cause});
  }
  assert.equal(await view.locator("textarea").getAttribute("placeholder"),"输入一些内容，再切换语言");
  assert.equal(modelRequests.length,0,"switching languages must not call a model");
  const before=readFileSync(frenchPath,"utf8");
  const generate=view.getByRole("button",{name:"补齐缺少的译文"});
  await generate.click();
  try {
    await view.getByText(/无法生成译文/).waitFor();
    assert.equal(modelRequests.length,1);
  } catch (cause) {
    throw new Error(`Model response was not rejected as expected, requests=${modelRequests.length}, statuses=${JSON.stringify(supplementRequests)}\n${output}`, {cause});
  }
  assert.equal(readFileSync(frenchPath,"utf8"),before);
  await generate.click();
  await view.getByText("Traduction enregistrée.").waitFor();
  assert.equal(await view.locator("textarea").inputValue(),"Keep this draft.");
  assert.equal(await view.locator("textarea").getAttribute("placeholder"),texts.draft);
  const saved=JSON.parse(readFileSync(frenchPath,"utf8"));
  assert.deepEqual(saved.messages,{title:"Exemple de langue",...texts});
  for(const body of modelRequests){
    const message=body.messages.findLast(message=>message.role==="user").content;
    const prompt=JSON.parse(typeof message==="string"?message:message.map(part=>part.text).join(""));
    assert.equal(prompt.target,"fr");
    assert.deepEqual(Object.keys(prompt.source.messages).sort(),Object.keys(texts).sort());
    assert.ok(!JSON.stringify(body.messages).includes("Keep this draft."));
  }
  await view.getByRole("button",{name:texts.generate}).click();
  await view.getByText("Traduction enregistrée.").waitFor();
  assert.equal(modelRequests.length,2,"an unchanged complete catalog must not call a model");

  const openByName = async name => {
    if (!await sidebar.isVisible()) await page.getByRole("button",{name:"显示侧边栏",exact:true}).click();
    const launcher=sidebar.getByRole("region",{name:"常用应用"});
    const section=launcher.locator(".apps-section-toggle");
    const all=launcher.locator(".apps-all-button");
    await section.waitFor();
    if (await section.getAttribute("aria-expanded")==="false") await section.click();
    if (await all.getAttribute("aria-pressed")==="false") await all.click();
    await launcher.getByRole("button",{name:`打开 ${name}`,exact:true}).click();
  };
  await openByName("无数据权限示例");
  const noDataView=page.frameLocator('iframe[title="无数据权限示例"]');
  await noDataView.getByRole("heading",{name:"语言示例",exact:true}).waitFor();
  const unavailable=page.waitForResponse(response=>new URL(response.url()).searchParams.get("language")==="fr" &&
    response.request().method()==="GET" && response.status()===404);
  await noDataView.getByRole("combobox").selectOption("fr");
  await unavailable;
  await noDataView.getByRole("heading",{name:"语言示例",exact:true}).waitFor();
  assert.equal(await noDataView.locator("#generate").isHidden(),true);
  assert.equal(modelRequests.length,2,"an App without project data access does not start translation");
  await page.getByRole("button",{name:"关闭 无数据权限示例",exact:true}).click();
  await openByName("星环弹球");
  const game = page.frameLocator('iframe[title="Starbreaker"], iframe[title="星环弹球"]');
  await game.getByRole("button",{name:"开始游戏",exact:true}).click();
  await game.getByRole("button",{name:"重开",exact:true}).click();
  await game.getByRole("heading",{name:"重新开始？",exact:true}).waitFor();
  const score = await game.getByTestId("score").textContent();
  await switchFromAnotherTab("en");
  await game.getByRole("heading",{name:"Restart the game?",exact:true}).waitFor();
  await game.getByLabel(/lives? remaining/).waitFor();
  assert.equal(await game.getByTestId("score").textContent(),score);
  assert.equal(await game.locator("html").getAttribute("lang"),"en");
  await switchFromAnotherTab("zh-CN");
  await game.getByRole("button",{name:"继续这一局",exact:true}).click();
  await openByName("扩展商城");
  const store = page.frameLocator('iframe[title="Extension Store"], iframe[title="扩展商城"]');
  try { await store.getByRole("heading",{ name:"暂无可用商城" }).waitFor({timeout:15000}); }
  catch (cause) {
    const frames = await Promise.all(page.frames().map(async frame => ({
      app: await frame.frameElement().then(element=>element.getAttribute("title")).catch(()=>null),
      text: (await frame.locator("body").innerText({timeout:1000}).catch(()=> "")).slice(0,1000),
    })));
    throw new Error(`Marketplace did not load: ${JSON.stringify(marketRequests)}\n${JSON.stringify(frames)}\n${output}`, {cause});
  }
  await store.getByRole("textbox",{ name:"搜索扩展" }).fill("Retain this search");
  await switchFromAnotherTab("en");
  await store.getByRole("heading",{ name:"No marketplaces available" }).waitFor();
  assert.equal(await store.getByRole("textbox",{ name:"Search extensions" }).inputValue(),"Retain this search");
  assert.equal(await store.locator("html").getAttribute("lang"),"en");
  await switchFromAnotherTab("zh-CN");
  await store.getByRole("heading",{ name:"暂无可用商城" }).waitFor();

  await openByName("文件");
  const files = page.frameLocator('iframe[title="Files"], iframe[title="文件"]');
  await files.getByText("locale-test.txt",{exact:true}).waitFor();
  await files.getByRole("searchbox",{name:"搜索文件",exact:true}).fill("keep file search");
  await switchFromAnotherTab("en");
  assert.equal(await files.getByRole("searchbox",{name:"Search files",exact:true}).inputValue(),"keep file search");
  assert.equal(await files.locator("html").getAttribute("lang"),"en");
  await switchFromAnotherTab("zh-CN");
  await files.getByRole("searchbox",{name:"搜索文件",exact:true}).waitFor();

  await openByName("任务");
  const tasks = page.frameLocator('iframe[title="Tasks"], iframe[title="任务"]');
  try { await tasks.getByRole("button",{name:"新建任务",exact:true}).click(); }
  catch(error) { t.diagnostic(await tasks.locator("body").innerText()); t.diagnostic(output); throw error; }
  await tasks.getByRole("textbox",{name:"任务内容",exact:true}).fill("keep task draft");
  await switchFromAnotherTab("en");
  assert.equal(await tasks.getByRole("textbox",{name:"Task content",exact:true}).inputValue(),"keep task draft");
  assert.equal(await tasks.locator("html").getAttribute("lang"),"en");
  await switchFromAnotherTab("zh-CN");
  await tasks.getByRole("textbox",{name:"任务内容",exact:true}).waitFor();

  await openByName("浏览器");
  const browserApp = page.frameLocator('iframe[title="Browser"], iframe[title="浏览器"]');
  await browserApp.getByRole("button",{name:"浏览器与账号设置",exact:true}).click();
  await browserApp.getByRole("spinbutton",{name:"窗口宽度",exact:true}).fill("1630");
  await switchFromAnotherTab("en");
  assert.equal(await browserApp.getByRole("spinbutton",{name:"Window width",exact:true}).inputValue(),"1630");
  assert.equal(await browserApp.locator("html").getAttribute("lang"),"en");
  await switchFromAnotherTab("zh-CN");
  await browserApp.getByRole("spinbutton",{name:"窗口宽度",exact:true}).waitFor();
  assert.equal(modelRequests.length,2,"built-in apps never call a model merely to switch languages");

  await page.reload({waitUntil:"commit"});
  await page.locator("main[data-workspace-layout]").waitFor();
  assert.equal(await page.locator("html").getAttribute("lang"),"zh-CN");

  const openSettings = async (label, tab, expand) => {
    if (!await settings.isVisible()) await page.getByRole("button",{name:expand,exact:true}).click();
    const trigger=settings.getByRole("button",{name:label,exact:true});
    if (!(await settings.getByRole("button",{name:tab,exact:true}).isVisible())) await trigger.click();
    await settings.getByRole("button",{name:tab,exact:true}).click();
  };
  await openSettings("设置","主题","显示侧边栏");
  const library=page.getByRole("list",{name:"可用主题",exact:true});
  await library.getByRole("button",{name:"使用元栖桌面",exact:true}).click();
  const desktop=page.locator('main[data-workspace-layout="desktop"]');
  await desktop.waitFor();
  const dock=desktop.getByRole("group",{name:"桌面任务栏",exact:true});
  const recent=desktop.getByRole("region",{name:"最近会话",exact:true});
  await recent.waitFor();
  if (!await page.getByRole("combobox",{name:"界面语言"}).isVisible()) {
    const account=page.getByRole("navigation",{name:"设置页面导航"}).getByRole("button",{name:"账户",exact:true});
    if (!await account.isVisible()) await dock.getByRole("button",{name:"设置",exact:true}).click();
    await account.click();
  }
  await page.getByRole("combobox",{name:"界面语言"}).selectOption("en");
  await desktop.getByRole("region",{name:"Recent conversations",exact:true}).waitFor();
  await desktop.getByRole("navigation",{name:"Agents and Bots",exact:true}).waitFor();
  const desktopSettings = page.getByRole("navigation",{name:"Settings navigation"});
  await desktopSettings.getByRole("button",{name:"Agent",exact:true}).click();
  await page.getByRole("button",{name:"Identity and role",exact:true}).waitFor();
  await page.getByRole("button",{name:"Shared rules",exact:true}).click();
  await page.getByRole("button",{name:"Shared work rules",exact:true}).click();
  const rules = page.getByRole("textbox",{name:"Shared work rules",exact:true});
  await rules.fill("Keep this rules draft while switching the interface language");
  await switchFromAnotherTab("zh-CN");
  assert.equal(await page.getByRole("textbox",{name:"公共工作规则",exact:true}).inputValue(),
    "Keep this rules draft while switching the interface language");
  await switchFromAnotherTab("en");
  await rules.fill("");
  await desktopSettings.getByRole("button",{name:"Models",exact:true}).click();
  await page.getByRole("button",{name:"Defaults and tools",exact:true}).click();
  await page.getByRole("combobox",{name:"Default chat model",exact:true}).waitFor();
  await desktopSettings.getByRole("button",{name:"Extensions",exact:true}).click();
  await page.getByRole("button",{name:"Import app package",exact:true}).waitFor();
  await page.getByRole("button",{name:"Plugins",exact:true}).click();
  const pluginList = page.locator(".extension-manager-entries");
  for (const [name, en, zh, role] of [
    ["Knowledge Base", "Update index", "更新索引", "button"],
    ["Channels", "WeChat", "微信", "button"],
    ["Memory", "History and activity", "历史与记录", "tab"],
    ["Local credential vault", "Local credential vault", "本地凭据保险库", null],
  ]) {
    await pluginList.getByRole("button",{name,exact:true}).click();
    const panel = page.frameLocator(".extension-config-panel-frame");
    const label = value => role ? panel.getByRole(role,{name:value,exact:true}) : panel.getByText(value,{exact:true});
    await label(en).waitFor();
    const html = panel.locator("html");
    await html.evaluate(element => { element.dataset.instanceMarker = "same-document"; });
    if (name === "Knowledge Base") {
      await page.getByRole("textbox",{name:"Knowledge source folder",exact:true}).fill("Keep this configuration draft.");
    }
    if (name === "Memory") {
      await label(en).click();
      await panel.getByRole("searchbox",{name:"Search past conversations"}).fill("Keep this unsent search.");
    }
    await html.evaluate(element => {
      // A message forged within the frame (rather than by its parent) has no effect.
      const view = element.ownerDocument.defaultView;
      view.dispatchEvent(new view.MessageEvent("message",{
        source:view, origin:view.location.origin, data:{type:"pinory:panel-locale",locale:"zh-CN"},
      }));
    });
    assert.equal(await html.getAttribute("lang"),"en");
    await switchFromAnotherTab("zh-CN");
    await label(zh).waitFor();
    assert.equal(await html.getAttribute("data-instance-marker"),"same-document");
    if (name === "Knowledge Base") {
      const folder = page.getByRole("textbox",{name:"知识源目录",exact:true});
      assert.equal(await folder.inputValue(),"Keep this configuration draft.");
      await folder.fill("");
      assert.equal(await page.getByRole("button",{name:"保存并重载",exact:true}).isDisabled(),true);
      await folder.fill("Unsaved change to discard when leaving the settings.");
    }
    if (name === "Memory") assert.equal(await panel.getByRole("searchbox",{name:"搜索过去的对话"}).inputValue(),"Keep this unsent search.");
    await switchFromAnotherTab("en");
    await label(en).waitFor();
  }
  assert.equal(modelRequests.length,2,"configuration panels never call a model merely to switch languages");
  await desktopSettings.getByRole("button",{name:"Themes",exact:true}).click();
  await page.getByRole("dialog",{name:"Unsaved settings",exact:true}).getByRole("button",{name:"Discard and leave",exact:true}).click();
  await page.getByRole("list",{name:"Available themes",exact:true}).getByText("Pinory Desktop",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Soft lilac",exact:true}).waitFor();

  // The actual controller receives a project-scoped fixture without running a command.
  await page.getByRole("navigation",{name:"Settings navigation"}).getByRole("button",{name:"Permissions",exact:true}).click();
  const policy = page.locator(".permission-settings-panel");
  assert.equal(await policy.getByRole("combobox",{name:"Execution mode",exact:true}).inputValue(),"host-unrestricted");
  const approvalPanel = policy.getByRole("region",{name:"Awaiting your approval",exact:true});
  const english = approvalPanel.getByRole("combobox",{name:"Permission scope"});
  approvalAvailable=true;
  await approvalPanel.getByRole("button",{name:"Refresh",exact:true}).click();
  await english.waitFor();
  assert.deepEqual(await english.locator("option").evaluateAll(options=>options.map(option=>option.value)),["once","project"]);
  await english.selectOption("project");
  await switchFromAnotherTab("zh-CN");
  const chinese = policy.getByRole("region",{name:"等待你确认",exact:true});
  const scope = chinese.getByRole("combobox",{name:"允许范围"});
  await scope.waitFor();
  assert.deepEqual(await scope.locator("option").evaluateAll(options=>options.map(option=>option.value)),["once","project"]);
  assert.equal(await scope.inputValue(),"project");
  assert.equal(await policy.getByRole("combobox",{name:"执行模式",exact:true}).inputValue(),"host-unrestricted");
  await chinese.getByRole("button",{name:"允许",exact:true}).click();
  await chinese.getByRole("button",{name:"允许",exact:true}).waitFor({state:"hidden"});
  assert.deepEqual(decisions,[{action:"approve",scope:"project",remember:false,projectId:"locale-project"}]);
  await page.goto(origin+"/safe-mode?confirm=1",{waitUntil:"commit"});
  await page.getByRole("heading",{name:"Pinory 安全模式"}).waitFor();
  await switchFromAnotherTab("en");
  await page.getByRole("heading",{name:"Pinory safe mode"}).waitFor();
  await switchFromAnotherTab("unknown-pref");
  await page.getByRole("heading",{name:"Pinory safe mode"}).waitFor();
  const unsupportedBrowser = await browser.newContext({viewport,locale:"fr-CA"});
  await api.addBrowserSession(unsupportedBrowser);
  const fresh = await unsupportedBrowser.newPage();
  await fresh.goto(origin+"/safe-mode?confirm=1",{waitUntil:"commit"});
  await fresh.getByRole("heading",{name:"Pinory safe mode"}).waitFor();
  await unsupportedBrowser.close();
});
