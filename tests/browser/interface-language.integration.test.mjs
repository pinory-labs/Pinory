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
import { stopVerificationServer } from "../verification/local-server.mjs";
import { buildPluginPanel } from "../../scripts/build-plugin-panels.mjs";
import { interfaceLanguageSignalKey } from "../../app/shared/interface-locales.ts";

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
  const secondProject = join(root, "other-project");
  mkdirSync(secondProject, { recursive: true });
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
      await stopVerificationServer(server);
      rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    }
  });
  const release=await verificationRelease(join(root,"release"));
  await provisionProjects(env.PINORY_HOME,[
    {id:"locale-project",path:project,name:"项目保留原名",summary:"",executionMode:"host-unrestricted"},
    {id:"other-project",path:secondProject,name:"Another project",summary:"",executionMode:"host-unrestricted"},
  ],release);
  const hostLocales = join(release, "resources", "locales");
  const sourceVersion = JSON.parse(readFileSync(join(hostLocales, "en", "language.json"), "utf8")).sourceVersion;
  function germanPack(directory, messages) {
    const path = join(directory, "de");
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "language.json"), JSON.stringify({ language: "de", name: "Deutsch", sourceVersion }));
    writeFileSync(join(path, "chat.json"), JSON.stringify(messages));
  }
  // All three packs are added after compilation, just as they are in an installation.
  germanPack(hostLocales, { draftPlaceholder: "Systementwurf" });
  germanPack(join(env.PINORY_HOME, ".pi", "locales"), { draftPlaceholder: "Globaler Entwurf" });
  writeFileSync(join(env.PINORY_HOME, ".pi", "locales", "de", "common.json"), JSON.stringify({
    safeTitle: "Sicherer Modus",
  }));
  germanPack(join(project, ".pi", "locales"), { draftPlaceholder: "Projektentwurf", opening: "Do not show this at sign-in" });
  const italian = join(project, ".pi", "locales", "it");
  mkdirSync(italian);
  writeFileSync(join(italian, "language.json"), JSON.stringify({ language: "it", name: "Italiano", sourceVersion }));
  writeFileSync(join(italian, "chat.json"), JSON.stringify({ draftPlaceholder: "Bozza" }));
  const knowledgePanel = join(release, "resources/extensions/pi-knowledge");
  const en = JSON.parse(readFileSync(join(knowledgePanel, "pinory-locales/en.json"), "utf8"));
  writeFileSync(join(knowledgePanel, "pinory-locales/de.json"), JSON.stringify({
    language: "de", sourceVersion: en.sourceVersion, messages: { update: "Index aktualisieren" }
  }));
  await buildPluginPanel(knowledgePanel);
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
  assert.equal((await fetch(`${backend}/api/interface-preference?projectId=locale-project`)).status,401);
  assert.equal((await api(`${backend}/api/interface-preference?projectId=locale-project`,{
    method:"PATCH",headers:{"content-type":"application/json","x-pinory-session":"stale"},
    body:JSON.stringify({extension:"plugin/pi-knowledge",language:"de"}),
  })).status,409);
  const globalPreference = await api(`${backend}/api/interface-preference?projectId=locale-project`);
  assert.equal(globalPreference.status,200);
  assert.equal((await globalPreference.json()).source,"system");
  assert.equal((await api(`${backend}/api/interface-preference?projectId=locale-project`,{
    method:"PUT",headers:{"content-type":"application/json"},
    body:JSON.stringify({preference:"not a locale",scope:"global"}),
  })).status,400);
  const projectPreference = await api(`${backend}/api/interface-preference?projectId=locale-project`,{
    method:"PUT",headers:{"content-type":"application/json"},
    body:JSON.stringify({preference:"de",scope:"project"}),
  });
  assert.equal(projectPreference.status,200,await projectPreference.clone().text());
  assert.equal((await (await api(`${backend}/api/interface-preference?projectId=locale-project`)).json()).source,"project");
  const bootstrap = await api(`${backend}/api/bootstrap?projectId=locale-project`).then(response => response.json());
  assert.equal(bootstrap.interfacePreference.preference, "de");
  assert.equal(bootstrap.interfacePreference.source, "project");
  assert.equal(bootstrap.interfacePreference.projectId, "locale-project");
  assert.equal((await (await api(`${backend}/api/interface-preference?projectId=locale-project&scope=global`)).json()).preference,"en");
  assert.equal((await api(`${backend}/api/interface-preference?projectId=locale-project`,{method:"DELETE"})).status,200);
  const protectedLocale = `${backend}/api/workspace/interface-locales?projectId=locale-project&language=de`;
  assert.equal((await fetch(protectedLocale)).status, 401);
  assert.equal((await api(protectedLocale)).status, 409);
  const { session } = await api(`${backend}/api/auth/status`).then(response => response.json());
  const projectHeaders = { "x-pinory-session": session.id };
  const cachedLocale = await api(protectedLocale, { headers: projectHeaders });
  const etag = cachedLocale.headers.get("etag");
  assert.ok(etag);
  assert.equal(cachedLocale.headers.get("cache-control"), "private, no-cache");
  assert.equal((await cachedLocale.json()).workspaceCatalogs.de.messages.draftPlaceholder, "Projektentwurf");
  const validator = { "if-none-match": etag };
  assert.equal((await api(protectedLocale, { headers: { ...projectHeaders, ...validator } })).status, 304);
  assert.equal((await api(protectedLocale, { headers: { ...validator, "x-pinory-session": "stale" } })).status, 409);
  assert.equal((await fetch(protectedLocale, { headers: { ...projectHeaders, ...validator } })).status, 401);
  const otherLocale = await api(protectedLocale.replace("projectId=locale-project", "projectId=other-project"), {
    headers: { ...projectHeaders, ...validator },
  });
  assert.equal(otherLocale.status, 200);
  assert.equal((await otherLocale.json()).workspaceCatalogs.de.messages.draftPlaceholder, "Globaler Entwurf");
  const publicLocale = await (await fetch(`${backend}/api/interface-locales?projectId=locale-project&language=de`)).json();
  assert.equal(publicLocale.catalogs.de.messages.draftPlaceholder, "Systementwurf");
  assert.equal(publicLocale.workspaceCatalogs.de.messages.draftPlaceholder, "Globaler Entwurf");
  assert.equal(publicLocale.workspaceCatalogs.de.messages.opening, undefined, "project catalogs never enter the unscoped endpoint");
  assert.equal(publicLocale.globalNames.it, undefined, "project-only languages are not offered as account defaults");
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
  let initialPreferenceRequests = 0;
  let initialCatalogRequests = 0;
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/interface-preference" && request.method() === "GET") initialPreferenceRequests++;
    if (path === "/api/workspace/interface-locales") initialCatalogRequests++;
  });
  await page.route("**/api/workspace/interface-locales?*", route => route.fulfill({ status: 503 }), { times: 1 });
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
  const switchFromAnotherTab = async language => {
    const saved = await api(`${backend}/api/interface-preference?projectId=locale-project`, {
      method:"PUT",headers:{"content-type":"application/json"},
      body:JSON.stringify({preference:language,scope:"global"}),
    });
    assert.equal(saved.status,200,await saved.clone().text());
    await page.evaluate(key => {
      window.dispatchEvent(new StorageEvent("storage",{key,newValue:String(Date.now())}));
    }, interfaceLanguageSignalKey);
  };
  await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/api/workspace/interface-locales" && response.ok()),
    page.goto(origin+"/?projectId=locale-project",{waitUntil:"commit"}),
  ]);
  assert.equal(initialPreferenceRequests, 0);
  assert.equal(initialCatalogRequests, 2);
  await page.locator("main[data-workspace-layout]").waitFor();
  assert.equal(await page.locator("html").getAttribute("lang"),"en");
  const composer=page.locator(".chat-panel:visible .composer");
  const chatDraft=composer.locator("textarea");
  const stats=page.locator(".chat-panel:visible .topbar-token-summary");
  const theme=page.frameLocator("iframe.workspace-frontend").frameLocator('iframe[title="Pinory"]');
  const sidebar=theme.locator(".sidebar");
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
  await switchFromAnotherTab("de");
  await composer.locator('textarea[placeholder="Projektentwurf"]').waitFor();
  await composer.getByRole("button",{name:"Attach image",exact:true}).waitFor();
  assert.equal(await chatDraft.inputValue(),"Agent draft kept during a language change.");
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
  await theme.locator("#tab-settings").click();
  const settings=theme.getByRole("navigation",{name:"Settings navigation",exact:true});
  await settings.getByRole("button",{name:"Account",exact:true}).click();
  await page.getByRole("heading",{name:"Signed-in devices",exact:true}).waitFor();
  await page.getByRole("combobox",{name:"Interface language"}).selectOption("zh-CN");
  await page.getByRole("combobox",{name:"界面语言"}).waitFor();
  await page.getByRole("heading",{name:"登录设备",exact:true}).waitFor();
  assert.equal(await page.locator("html").getAttribute("lang"),"zh-CN");
  const language = page.getByRole("combobox", { name: "界面语言", exact: true });
  const scopeSelect = page.locator("#language-scope");
  assert.equal(await scopeSelect.count(), 1, JSON.stringify(await page.locator(".account-language-row").evaluateAll(rows =>
    rows.map(row => ({ text: row.textContent, html: row.innerHTML })))));
  assert.equal(await language.locator('option[value="it"]').count(), 0, "project-only packs cannot be selected as the account default");
  await scopeSelect.selectOption("project");
  await language.locator('option[value="it"]').waitFor({ state: "attached" });
  await language.selectOption("it");
  await page.locator('html[lang="it"]').waitFor();

  const otherTab = await context.newPage();
  await otherTab.goto(origin + "/?projectId=other-project", { waitUntil: "commit" });
  await otherTab.locator('html[lang="zh-CN"] main[data-workspace-layout]').waitFor();
  assert.equal(await page.locator("html").getAttribute("lang"), "it");
  await otherTab.close();

  const secondBrowser = await browser.newContext({ viewport, locale: "fr-CA" });
  const login = await secondBrowser.request.post(`${backend}/api/auth/login`, {
    data: { username: "test-owner", password: "temporary test password" },
  });
  assert.equal(login.status(), 200);
  const secondPage = await secondBrowser.newPage();
  await secondPage.goto(origin + "/?projectId=locale-project", { waitUntil: "commit" });
  await secondPage.locator('html[lang="it"] .chat-panel').first().waitFor({ state: "attached" });
  const network = await secondBrowser.newCDPSession(secondPage);
  await network.send("Network.enable");
  const cachedUrl = `${backend}/api/workspace/interface-locales?language=it&projectId=locale-project`;
  const requests = new Map(), networkStatuses = new Map();
  network.on("Network.requestWillBeSent", ({ requestId, request }) => requests.set(requestId, request.url));
  network.on("Network.responseReceivedExtraInfo", ({ requestId, statusCode }) => networkStatuses.set(requestId, statusCode));
  const secondSession = await secondBrowser.request.get(backend + "/api/auth/status").then(response => response.json());
  assert.equal(await secondPage.evaluate(async ({ url, id }) => {
    const response = await fetch(url, { cache: "no-cache", headers: { "X-Pinory-Session": id } });
    if (!response.ok) throw new Error(`Catalog HTTP ${response.status}`);
    return (await response.json()).workspaceCatalogs.it.messages.draftPlaceholder;
  }, { url: cachedUrl, id: secondSession.session.id }), "Bozza");
  assert.ok([...requests].some(([id, url]) => url === cachedUrl && networkStatuses.get(id) === 304),
    "the browser reuses the saved dictionary after HTTP revalidation");
  await network.detach();
  await secondPage.goto(origin + "/?projectId=other-project", { waitUntil: "commit" });
  await secondPage.locator('html[lang="zh-CN"] main[data-workspace-layout]').waitFor();
  await secondBrowser.close();
  await page.route(url => url.pathname === "/api/workspace/interface-locales", route => route.fulfill({status:503}), {times:2});
  await scopeSelect.selectOption("global");
  const retryLanguage = page.locator(".account-language-row [role=alert] button");
  await retryLanguage.waitFor();
  assert.equal(await page.locator("html").getAttribute("lang"), "it", "a failed refresh preserves the displayed language");
  assert.equal(await scopeSelect.inputValue(), "global", "failure to fetch the catalog does not undo the saved choice");
  assert.equal(await scopeSelect.isDisabled(), true);
  await retryLanguage.click();
  await page.locator('html[lang="zh-CN"]').waitFor();
  assert.equal((await (await api(`${backend}/api/interface-preference?projectId=locale-project`)).json()).source, "global");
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
    const directory=theme.locator("#tab-directory");
    if (await directory.getAttribute("aria-expanded")!=="true") await directory.click();
    await sidebar.waitFor({state:"visible"});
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
  await page.locator('main[data-workspace-layout="frontend"] [data-surface="conversation"][data-placed]').waitFor();
  assert.equal(await page.locator("html").getAttribute("lang"),"zh-CN");

  const openSettings = async (label, tab) => {
    if (!await sidebar.isVisible()) {
      await page.getByRole("button",{name:/^(项目与会话|Project and conversations)$/}).click();
      await sidebar.waitFor({state:"visible"});
    }
    const menu=sidebar.locator(".settings-nav");
    const trigger=menu.getByRole("button",{name:label,exact:true});
    if (!await menu.locator("nav").isVisible()) await trigger.click({timeout:10000}).catch(async error => {
      t.diagnostic(await page.evaluate(() => JSON.stringify({
        locale:document.documentElement.lang, placed:[...document.querySelectorAll("[data-placed-view]")].map(node=>node.dataset.placedView),
        menu:document.querySelector(".settings-nav")?.innerText,
      })));
      throw error;
    });
    await menu.locator("nav").getByRole("button",{name:tab,exact:true}).click();
  };
  await openSettings("设置","主题");
  const library=page.getByRole("list",{name:"可用主题",exact:true});
  await library.getByRole("button",{name:"使用元栖桌面",exact:true}).click();
  const desktop=page.locator('main[data-workspace-preset="desktop"][data-workspace-layout="frontend"]');
  const desktopTheme=page.frameLocator("iframe.workspace-frontend").frameLocator('iframe[title="Pinory"]');
  await desktop.waitFor();
  const dock=desktopTheme.getByRole("group",{name:"桌面任务栏",exact:true});
  const agents=desktopTheme.getByRole("complementary",{name:"Agent 和 Bot",exact:true});
  await agents.waitFor();
  await agents.locator("button.person-sessions").first().click();
  const conversations=desktopTheme.getByRole("complementary",{name:"会话列表",exact:true});
  await conversations.waitFor();
  if (!await page.getByRole("combobox",{name:"界面语言"}).isVisible()) {
    const account=desktopTheme.getByRole("navigation",{name:"设置页面导航"}).getByRole("button",{name:"账户",exact:true});
    if (!await account.isVisible()) await dock.getByRole("button",{name:"设置",exact:true}).click();
    await account.click();
  }
  await page.getByRole("combobox",{name:"界面语言"}).selectOption("en");
  const sessionTrigger=desktopTheme.locator("#agents button.person-sessions").first();
  if(await sessionTrigger.getAttribute("aria-expanded")!=="true")await sessionTrigger.click();
  await desktopTheme.getByRole("complementary",{name:"Conversation list",exact:true}).waitFor();
  await desktopTheme.getByRole("complementary",{name:"Agents and Bots",exact:true}).waitFor();
  const desktopSettings = desktopTheme.getByRole("navigation",{name:"Settings navigation"});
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
      const language = page.getByRole("combobox",{name:"Extension language",exact:true});
      const endpoint = "/api/interface-preference?projectId=locale-project";
      await page.route(url => url.pathname === "/api/interface-preference", route => route.fulfill({ status:503 }), { times:1 });
      await language.selectOption("zh-CN");
      await page.getByText("Could not save the language. Try again.").waitFor();
      assert.equal(await language.inputValue(),"");
      await language.selectOption("zh-CN");
      await label(zh).waitFor();
      const otherDevice = await browser.newContext({viewport});
      const auth = await otherDevice.request.post(backend + "/api/auth/login", {
        data:{ username:"test-owner", password:"temporary test password" },
      });
      assert.equal(auth.status(),200);
      const read = async project => (await (await otherDevice.request.get(backend + endpoint.replace("locale-project", project))).json()).extensions;
      assert.deepEqual(await read("locale-project"), {"plugin/pi-knowledge":"zh-CN"});
      assert.deepEqual(await read("other-project"), {});
      await language.selectOption("");
      await label(en).waitFor();
      assert.deepEqual(await read("locale-project"), {});
      await otherDevice.close();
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
    await page.locator(".extension-config-panel-frame").evaluate(frame => {
      frame.contentWindow.postMessage({ type: "pinory:panel-locale", locale: "de-AT" }, location.origin);
    });
    await panel.locator('html[lang="de-AT"]').waitFor();
    await label(name === "Knowledge Base" ? "Index aktualisieren" : en).waitFor();
    if (name === "Knowledge Base") await label("Rebuild index").waitFor();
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
  await desktopSettings.getByRole("button",{name:"Permissions",exact:true}).click();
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
  await switchFromAnotherTab("zh-CN");
  await page.getByRole("heading",{name:"Pinory 安全模式"}).waitFor();
  const savedGerman = await api(`${backend}/api/interface-preference`, {
    method:"PUT",headers:{"content-type":"application/json"},
    body:JSON.stringify({preference:"de",scope:"global"}),
  });
  assert.equal(savedGerman.status,200,await savedGerman.clone().text());
  const freshContext = await browser.newContext({ viewport, locale: "en-US" });
  await api.addBrowserSession(freshContext);
  await freshContext.addInitScript(() => localStorage.setItem("pinory.activeProjectId", "deleted-project"));
  const freshWithStaleProject = await freshContext.newPage();
  const freshPageErrors = [];
  freshWithStaleProject.on("pageerror", error => freshPageErrors.push(error.message));
  await freshWithStaleProject.goto(origin + "/safe-mode", { waitUntil: "commit" });
  try {
    await freshWithStaleProject.getByRole("heading", { name: "Sicherer Modus" }).waitFor();
  } catch (cause) {
    const diagnostics = await freshWithStaleProject.evaluate(async () => ({
      language: document.documentElement.lang,
      body: document.body.innerText,
      preference: await fetch("/api/interface-preference", { cache: "no-store" }).then(response => response.json()),
      locales: await fetch("/api/interface-locales?language=de", { cache: "no-cache" }).then(async response => {
        const data = await response.json();
        return { selected: data.selected, systemSafeTitle: data.catalogs?.de?.messages?.safeTitle,
          globalSafeTitle: data.workspaceCatalogs?.de?.messages?.safeTitle };
      }),
    })).catch(error => ({ evaluationError: String(error) }));
    throw new Error(JSON.stringify({ diagnostics, pageErrors: freshPageErrors }), { cause });
  }
  assert.equal(await freshWithStaleProject.locator("html").getAttribute("lang"), "de");
  await freshContext.close();
  await switchFromAnotherTab("fr-CA");
  await page.getByRole("heading",{name:"Pinory safe mode"}).waitFor();
  const unsupportedBrowser = await browser.newContext({viewport,locale:"fr-CA"});
  await api.addBrowserSession(unsupportedBrowser);
  const fresh = await unsupportedBrowser.newPage();
  await fresh.goto(origin+"/safe-mode?confirm=1",{waitUntil:"commit"});
  await fresh.getByRole("heading",{name:"Pinory safe mode"}).waitFor();
  await unsupportedBrowser.close();
});
