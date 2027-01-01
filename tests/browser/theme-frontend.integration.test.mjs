import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, devices } from "playwright";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { build as bundle } from "esbuild";
import { createServer as vite, build, preview } from "vite";
import { hostUiPlugins, hostUiBuildOptions } from "../../scripts/host-ui-plugins.mjs";
import { buildStarter } from "../../sdk/theme/starter/build.mjs";
import { packageTheme } from "../../scripts/package-theme.mjs";
import { cp } from "node:fs/promises";
import { provisionProjects } from "../fixtures/control-plane.ts";
import { themeZip, testFrontend } from "../fixtures/workspace-theme.ts";
import { ownerClient } from "../verification/control-plane.mjs";
import { isolatedEnvironment, resizeVerificationWindow, verificationBrowserLaunchOptions, verificationTemp } from "../verification/context.mjs";
import { stopVerificationServer } from "../verification/local-server.mjs";

async function reactTheme() {
  const result = await bundle({
    stdin: { loader: "jsx", resolveDir: process.cwd(), contents: `
      import React, {useLayoutEffect, useState, useSyncExternalStore} from "react";
      import {createRoot} from "react-dom/client";
      const p = window.pinory;
      function Shell() {
        const [n, set] = useState(0);
        const [split, setSplit] = useState(false);
        const [custom, toolbar] = useState(false);
        const [composed, setComposed] = useState(false);
        const snapshot = useSyncExternalStore(p.subscribe, p.snapshot);
        useLayoutEffect(() => { p.ready(); }, []);
        return <>
          <button onClick={() => set(n+1)}>Count {n}</button>
          <button onClick={() => setSplit(!split)}>Split chat</button>
          <button onClick={() => toolbar(!custom)}>My toolbar</button>
          {custom && snapshot.chat && <button onClick={() => p.chat.action("transfer")}>Transfer</button>}
          {custom && split && <>
            <button onClick={()=>p.chat.action("image")}>Choose image</button>
            <button onClick={()=>p.system.homeScreen()}>Home screen</button>
            <button onClick={()=>snapshot.capabilities?p.capabilities.release():p.capabilities.browse()}>
              {snapshot.capabilities?"Hide skills":"Browse skills"}
            </button>
            {snapshot.capabilities?.items.map(item=><button key={item.id} aria-pressed={item.selected}
              onClick={()=>p.capabilities.toggle(item.id)}>{item.name}</button>)}
          </>}
          <button onClick={() => {setComposed(false); p.settings.open("appearance");}}>Settings</button>
          <button onClick={() => {setComposed(true); p.settings.open("appearance");}}>Custom settings</button>
          {composed && snapshot.settings ? <>
            <nav><button onClick={() => p.settings.open("account")}>Open account</button></nav>
            <main style={{height:"70vh"}} data-pinory-view="settings-content"/>
          </> : split ? <>
            <div style={{height:64}} data-pinory-view={custom?"conversation-details":"conversation-tools"}/>
            <main style={{height:"44vh"}} data-pinory-view="conversation-history"/>
            <div style={{height:210}} data-pinory-view={custom?"conversation-editor":"conversation-composer"}/>
          </> : <main style={{height:"80vh"}} data-pinory-view={custom?"conversation-body":"conversation"}/>}
        </>;
      }
      createRoot(document.querySelector("#root")).render(<Shell/>);
    ` },
    bundle: true, platform: "browser", format: "esm", write: false, minify: true, legalComments: "inline",
  });
  return themeZip({format:"pinory-workspace-theme",schemaVersion:4,id:"jsx-test",name:"JSX test",frontend:{...testFrontend,navigation:["chat","capabilities","system"]}},
    [["index.html", Buffer.from('<div id="root"></div>')], ["main.js", Buffer.from(result.outputFiles[0].contents)]]);
}

test("sandboxed theme pages compose live workspaces", { timeout: 180000 }, t => verifyWorkspaces(t));
test("project task manager on desktop and mobile", { timeout: 120000 }, t => verifyWorkspaces(t, true));

async function verifyWorkspaces(t, taskManagerOnly = false) {
  const dir=mkdtempSync(join(verificationTemp(),"pinory-frontend-"));
  const env=isolatedEnvironment(dir);
  const project=join(dir,"project");
  const isolated=join(dir,"isolated");
  const plugin=join(project,".pi","extensions","test-inspector");
  mkdirSync(plugin,{recursive:true});
  mkdirSync(join(isolated,".pi"),{recursive:true});
  writeFileSync(join(project,"drawer-note.txt"),"A file in the phone drawer.");
  writeFileSync(join(project,"drawer-image.png"),Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=","base64"));
  writeFileSync(join(project,"drawer-vector.svg"),'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 16"><rect width="24" height="16" fill="#008866"/></svg>');
  writeFileSync(join(isolated,".pi","settings.json"),JSON.stringify({
    apps:{entries:{"pinory-tasks":{enabled:false,backgroundEnabled:false}}},
  }));
  writeFileSync(join(plugin,"plugin.json"),JSON.stringify({id:"test-inspector",uiPanels:[
    {placement:"right",id:"details",label:"Fixture panel",entry:"panel.html"},
  ]}));
  writeFileSync(join(plugin,"panel.html"),"<p>Fixture panel</p>");
  writeFileSync(join(project,".pi","settings.json"),JSON.stringify({plugins:{entries:{"test-inspector":{enabled:true}}}}));
  provisionProjects(env.PINORY_HOME,[
    {id:"theme-test",name:"Design",path:project,summary:"",executionMode:"host-unrestricted"},
    {id:"theme-isolated",name:"Isolated",path:isolated,summary:"",executionMode:"project-isolated"},
  ]);
  writeFileSync(join(env.PINORY_HOME,".pi/settings.json"),JSON.stringify({
    plugins:{entries:{"pi-channels":{enabled:false},"pi-knowledge":{enabled:false}}},
    apps:{entries:{"pinory-tasks":{enabled:true,backgroundEnabled:true,config:{dryRun:true}},"pinory-starbreaker":{enabled:true}}},
  }));
  const socket=createServer().listen(0,"127.0.0.1");
  await once(socket,"listening");
  const port=socket.address().port;
  await new Promise(done=>socket.close(done));
  const backend=`http://127.0.0.1:${port}`;
  const child=spawn(process.execPath,[resolve("app/server/server.ts")],{windowsHide:true,stdio:["ignore","pipe","pipe"],
    env:{...env,PINORY_PORT:String(port),PINORY_HOST:"127.0.0.1",PI_OFFLINE:"1",PI_SKIP_VERSION_CHECK:"1"}});
  let log="",web,browser,page;
  const errors=[];
  for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk=>{log=(log+chunk).slice(-1400);});
  t.after(async()=>{
    try { await browser?.close(); }
    finally {
      if (web) await web.close();
      await stopVerificationServer(child);
      rmSync(dir,{force:true,recursive:true,maxRetries:10,retryDelay:120});
    }
  });
  const shot=async name=>{
    if (process.env.PINORY_THEME_SHOTS) await page.screenshot({path:join(process.env.PINORY_THEME_SHOTS,`${name}.png`)});
  };
  try {
    for(let i=0;i<250;i++){
      if(await fetch(backend+"/api/auth/status").then(r=>r.ok).catch(()=>false)) break;
      if(child.exitCode!==null) throw Error("Test server stopped");
      await delay(150);
    }
    const api=await ownerClient(backend);
    const server={host:"127.0.0.1",port:0,hmr:false,cors:false,watch:null,proxy:{"/api":{target:backend,ws:true,xfwd:true}}};
    const config={configFile:false,plugins:hostUiPlugins(),cacheDir:join(dir,"cache"),logLevel:"warn",server};
    if(process.env.PINORY_THEME_PRODUCTION) {
      config.build={...hostUiBuildOptions(process.cwd()),outDir:join(dir,"dist"),emptyOutDir:true};
      await build(config);
      web=await preview({...config,preview:server});
    } else {
      web=await vite(config);
      await web.listen();
    }
    const viewport={width:1366,height:880};
    const launch=async (viewport,mobile=false,standalone=false,projectId="theme-test",prepare)=>{
    const preference=await api(backend+"/api/interface-preference",{
      method:"PUT",headers:{"content-type":"application/json"},
      body:JSON.stringify({preference:"zh-CN",scope:"global"}),
    });
    assert.equal(preference.status,200,await preference.clone().text());
    browser=await chromium.launch(verificationBrowserLaunchOptions(viewport));
    const ctx=await browser.newContext({viewport,locale:"zh-CN",isMobile:mobile,hasTouch:mobile,
      userAgent:mobile?devices["Pixel 7"].userAgent:undefined});
    if(mobile)await ctx.addInitScript(()=>Object.defineProperty(navigator,"userAgentData",{value:{mobile:true}}));
    if(standalone)await ctx.addInitScript(()=>Object.defineProperty(navigator,"standalone",{value:true}));
    await api.addBrowserSession(ctx);
    page=await ctx.newPage();
    page.on("pageerror",error=>errors.push(error.message));
    page.on("console",message=>{ if(["error","warning"].includes(message.type())) t.diagnostic(message.text().slice(0,300)); });
    page.setDefaultTimeout(15000);
    if(prepare) await prepare(page);
    else if(!mobile)await page.route("**/api/bootstrap*",route=>route.fulfill({status:503,json:{error:"Unavailable"}}),{times:1});
    await page.goto(`http://127.0.0.1:${web.httpServer.address().port}/?projectId=${projectId}`,{waitUntil:"commit"});
    return page.frameLocator("iframe.workspace-frontend").frameLocator("iframe");
    };
    const rotatePhone=async (viewport,insets)=>{
      await resizeVerificationWindow(page, viewport);
      await page.addStyleTag({content:`:root { ${insets} }`});
    };
    const landscape=()=>rotatePhone({width:844,height:390},
      "--ui-safe-top:0px; --ui-safe-left:47px; --ui-safe-right:47px; --ui-safe-bottom:21px;");
    const standardScript = /\/(?:resources\/themes\/standard\/main|assets\/main-[\w-]+)\.js(?:\?|$)/;
    if (taskManagerOnly) {
      const endpoint = "/api/workspace/processes?projectId=theme-test";
      assert.equal((await fetch(backend + endpoint)).status, 401);
      assert.equal((await api(backend + endpoint)).status, 200);
      assert.equal((await api(backend + "/api/workspace/processes?projectId=missing")).status, 404);
      const { session } = await api(backend + "/api/auth/status").then(r => r.json());
      const presentation = async payload => {
        const result = await api(backend + "/api/workspace-presentation", { method: "POST", headers: {
          "Content-Type": "application/json", "X-Pinory-Session": session.id,
          "X-Pinory-Workspace-Device": "37c8c06f4e904920a8947ddc4a3d810a", "X-Pinory-Workspace-Project": "theme-test"
        }, body: JSON.stringify(payload) });
        assert.equal(result.status, 200, await result.clone().text());
        return result.json();
      };
      const start = await presentation({ action: "boot" });
      const setPreset = async preset => {
        const current = await presentation({ action: "boot" });
        if (current.preset !== preset) await presentation({ action: "activate", scope: "global", preset, revision: current.revision });
      };
      try {
        for (const preset of ["standard", "desktop"]) {
          await setPreset(preset);
          for (const mobile of [false, true]) {
            const first = "c6bf1ee3-414e-440e-b4d7-93a825254b12", second = "c6bf1ee3-414e-440e-b4d7-93a825254b13";
            const base = { kind: "command", namespace: "host", startedAt: Date.now(), state: "running" };
            const tasks = [{ ...base, id: first, label: "Command A" }, { ...base, id: second, label: "Command B" }];
            const stops = [];
            let samples = 0;
            try {
              const theme = await launch(mobile ? { width: 390, height: 844 } : viewport, mobile, mobile, "theme-test", tab =>
                tab.route("**/api/workspace/processes?*", async route => {
                  assert.equal(new URL(route.request().url()).searchParams.get("projectId"), "theme-test");
                  const body = route.request().postDataJSON();
                  if (!body) return route.fulfill({ json: { processes: tasks } });
                  if (body.action === "stop") {
                    stops.push(body);
                    tasks.splice(tasks.findIndex(task => task.id === body.id), 1);
                    return route.fulfill({ json: { id: body.id, status: "stopped" } });
                  }
                  samples++;
                  return route.fulfill({ json: { samples: tasks.map(task => ({ id: task.id, sampledAt: Date.now(),
                    cpuTimeMs: 100 * samples, rssBytes: 32 * 1048576, membership: "stable", processCount: 2,
                    ...(body.expanded.includes(task.id) && { children: [{ pid: 720, parentPid: 700, name: "child.exe", rssBytes: 1048576 }] })
                  })) } });
                }));
              await page.locator(`[data-workspace-preset="${preset}"]`).waitFor();
              if (!mobile && preset === "desktop") await theme.locator("#agents .person-open").first().click();
              const hostLauncher = preset === "standard" || mobile;
              const managerSurface = page;
              const launcher = (hostLauncher ? page : theme).getByRole("button", { name: "项目任务管理器", exact: true });
              if (mobile) {
                assert.equal(await theme.getByRole("button", { name: "项目任务管理器", exact: true }).count(), 0,
                  "the phone Web App theme navigation should not add a process-manager button");
              }
              assert.equal(samples, 0);
              await launcher.click();
              const panel = managerSurface.getByRole("dialog", { name: "项目任务管理器" });
              const group = panel.getByRole("row", { name: /Command A/ }).first();
              await group.getByText("32 MiB").waitFor();
              assert.equal(await managerSurface.locator(".theme-process-manager").count(), 1,
                "the shared manager should be rendered in the host layer");
              assert.equal(await theme.locator(".theme-process-manager").count(), 0,
                "the same manager must not render in both the host and theme");
              assert.equal(await panel.evaluate(node => {
                const probe = document.createElement("div");
                probe.style.backgroundColor = "var(--surface, var(--ui-surface, #fff))";
                node.parentElement.append(probe);
                const expected = getComputedStyle(probe).backgroundColor;
                probe.remove();
                return getComputedStyle(node).backgroundColor === expected;
              }), true, "the optional panel should take its surface color from the active theme");
              const rect = await panel.boundingBox();
              await shot(`${preset}-${mobile ? "phone" : "wide"}-task-manager`);
              if (mobile) assert.equal(rect.y + rect.height, 844, JSON.stringify({
                panel: rect, themeFrame: await page.locator("iframe.workspace-frontend").boundingBox(),
                viewport: await page.evaluate(() => ({ width: innerWidth, height: innerHeight })),
              }));
              assert.ok(rect.x >= 0 && rect.width <= (mobile ? 390 : viewport.width));
              await group.getByRole("button", { name: /Command A/ }).click();
              const child = panel.getByRole("row", { name: /child.exe/ });
              await child.waitFor();
              assert.equal(await child.getByRole("button").count(), 0);
              assert.ok((await child.boundingBox()).y > (await group.boundingBox()).y);
              await group.getByRole("button", { name: /Command A/ }).click();
              await child.waitFor({ state: "detached" });
              await group.getByRole("button", { name: "停止本次" }).click();
              await panel.getByRole("button", { name: "停止本次" }).filter({ hasText: "停止本次" }).click();
              await group.waitFor({ state: "detached" });
              await panel.getByText("Command B").waitFor();
              assert.deepEqual(stops, [{ action: "stop", id: first, cancelActive: true }]);
              await panel.getByRole("button", { name: "关闭", exact: true }).click();
              const stoppedSamplingAt = samples;
              await panel.waitFor({ state: "detached" });
              await delay(3200);
              assert.equal(samples, stoppedSamplingAt);
            } finally { await browser?.close(); }
          }
        }
      } finally { await setPreset(start.preset ?? "standard"); }
      return;
    }
    await t.test("the open sidebar refreshes after external App installation and removal", async () => {
      const id = "sidebar-refresh", label = "Sidebar Refresh Fixture";
      const sourcePath = join(project, id);
      mkdirSync(sourcePath);
      writeFileSync(join(sourcePath, "app.json"), JSON.stringify({ id, name: label, version: "1.0.0", dataScopes: ["project"],
        apps: [{ id: "main", label, connection: "page", instanceScope: "project", entry: "index.html", iconAsset: "icon.svg", dataScopes: ["project"] }] }));
      writeFileSync(join(sourcePath, "index.html"), "<!doctype html><title>Sidebar test</title>");
      writeFileSync(join(sourcePath, "icon.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>');
      const mutation = { projectId: "theme-test", kind: "app", scope: "project" };
      const post = async (path, extra) => {
        const response = await api(backend + path, { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...mutation, ...extra }) });
        const data = await response.json();
        assert.equal(response.status, 200, JSON.stringify(data));
        return data;
      };
      try {
        const requests = [];
        const theme = await launch(viewport, false, false, "theme-test", async tab => {
          tab.on("request", request => requests.push(request));
        });
        const launcher = theme.getByRole("region", { name: "常用应用" });
        await launcher.getByRole("button", { name: "全部", exact: true }).click();
        const button = launcher.getByRole("button", { name: `打开 ${label}`, exact: true });
        assert.equal(await button.count(), 0);
        const entry = requests.findIndex(request => request.resourceType() === "fetch" && standardScript.test(request.url()));
        const catalog = requests.findIndex(request => new URL(request.url()).pathname === "/api/apps/catalog");
        assert.ok(entry >= 0 && catalog > entry, "the theme entry should be requested before the project App catalog");

        await post("/api/resources/import/apply", { sourcePath });
        await button.waitFor();
        const { plan } = await post("/api/resources/uninstall-plan", { packageId: id });
        await post("/api/resources/uninstall", { packageId: id, resourceId: plan.resourceId });
        await button.waitFor({ state: "detached" });
        assert.equal(requests.filter(request => new URL(request.url()).pathname === "/api/bootstrap").length, 1);
      } finally { await browser?.close(); }
    });
    await t.test("a reload keeps the startup screen until the theme layout is placed", async () => {
      const held = Promise.withResolvers(), resume = Promise.withResolvers();
      try {
        const theme = await launch(viewport, false, false, "theme-test", async () => {});
        await theme.locator(".theme-directory").waitFor();
        await page.route(standardScript, async route => {
          if (route.request().resourceType() !== "fetch") return route.continue();
          held.resolve();
          await resume.promise;
          await route.continue();
        });
        await page.reload({ waitUntil: "commit" });
        const cover = page.locator(".workspace-startup-cover");
        await cover.getByRole("status").waitFor();
        await held.promise;
        await cover.getByText("正在加载工作区…").waitFor();
        resume.resolve();
        await cover.waitFor({ state: "detached" });
        assert.ok(await page.locator('[data-surface="conversation"][data-placed]').isVisible(),
          "the chat surface must be placed when the startup screen is removed");
      } finally { resume.resolve(); await browser?.close(); }
    });
    await t.test("a failed signed-in entry download can be retried without resetting theme settings", async () => {
      const entry = /\/(?:app\/ui\/react\/WorkspaceHost\.tsx|assets\/WorkspaceHost-[\w-]+\.js)(?:\?|$)/;
      const actions = [];
      try {
        await launch(viewport, false, false, "theme-test", async tab => {
          tab.on("request", request => {
            if (new URL(request.url()).pathname === "/api/workspace-presentation" && request.method() === "POST")
              actions.push(request.postDataJSON().action);
          });
          await tab.route(entry, route => route.abort(), { times: 1 });
        });
        const address = page.url();
        const failure = page.locator(".boot-screen");
        await failure.getByRole("alert").waitFor();
        await failure.getByRole("button").click();
        await page.locator('[data-surface="conversation"][data-placed]').waitFor();
        assert.equal(page.url(), address);
        assert.ok(!actions.includes("reset") && !actions.includes("reject"));
      } finally { await browser?.close(); }
    });
    await t.test("installed phone Web App has flush safe areas and working drawers", async () => {
      const phone=await launch({width:390,height:844},true,true);
      try {
        const toolbar=phone.locator(".workbench-toolbar");
        await toolbar.waitFor({timeout:35000});
        const toolbarBottom=async()=>toolbar.evaluate(node=>node.getBoundingClientRect().bottom);
        assert.equal(await toolbarBottom(),844);
        assert.equal(await phone.locator("#directory").evaluate(node=>node.getBoundingClientRect().bottom),844);
        await page.addStyleTag({content:":root { --ui-safe-top: 47px; --ui-safe-bottom: 34px; }"});
        const composer=page.locator(".composer-shell .composer");
        const chatTop=page.locator(".chat-topbar");
        await composer.waitFor();
        await page.waitForFunction(()=>{
          const top=document.querySelector(".chat-topbar")?.getBoundingClientRect().top;
          const form=document.querySelector(".composer-shell .composer")?.getBoundingClientRect().bottom;
          const chat=document.querySelector('[data-surface="conversation"]')?.getBoundingClientRect().bottom;
          return top===47 && chat-form===1 && chat===764;
        });
        const bar=await toolbar.boundingBox();
        const form=await composer.boundingBox();
        assert.equal(bar.y-(form.y+form.height),1);
        assert.equal(bar.y+bar.height,844);
        assert.equal(bar.height,80);
        assert.equal(await toolbar.evaluate(node=>getComputedStyle(node).paddingBottom),"20px");
        const menu=await phone.locator("#directory").boundingBox();
        assert.equal(menu.x,8);
        assert.equal(menu.width,52);
        assert.equal(menu.y+menu.height,844-20);
        assert.equal((await phone.locator("#directory svg").boundingBox()).width,24);
        const surface=await toolbar.evaluate(node=>getComputedStyle(node).backgroundColor);
        const shell=await page.locator(".app-shell").evaluate(node=>getComputedStyle(node).backgroundColor);
        assert.equal(shell,surface);
        assert.equal(await phone.locator("#toolbar-inspector:visible").count(),0);
        await shot("phone-web-app");
        const editor=composer.locator("textarea");
        await editor.fill("Keep this draft");
        const drawer=phone.locator('.theme-directory');
        await phone.locator("#directory").tap();
        await drawer.waitFor();
        assert.equal((await drawer.boundingBox()).x,0);
        const footer=await drawer.locator(".sidebar-footer").boundingBox();
        assert.equal(bar.y-footer.y-footer.height,4);
        assert.ok(await chatTop.isVisible());
        await shot("phone-web-app-left");
        await page.locator('[data-placed-view="directory-backdrop"]').tap({position:{x:373,y:100}});
        await drawer.waitFor({state:"hidden"});
        await page.locator('[data-placed-view="directory-backdrop"]').waitFor({state:"hidden"});
        const inspector=page.locator('[data-surface="inspector"][data-placed]');
        await inspector.waitFor({state:"hidden"});
        assert.equal(await editor.inputValue(),"Keep this draft");
        await page.setViewportSize({width:320,height:680});
        await page.waitForFunction(()=>document.querySelector('[data-surface="conversation"]')?.clientWidth===320);
        assert.ok(await toolbar.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
        assert.equal((await phone.locator("#directory").boundingBox()).width,52);
        assert.equal(await phone.locator("#pins").evaluate(node=>getComputedStyle(node).overflowX),"auto");
        await landscape();
        await page.waitForFunction(()=>{
          const box=document.querySelector('[data-surface="conversation"]')?.getBoundingClientRect();
          return box?.x===47 && box.width===750 && box.bottom===310;
        });
        assert.equal(await toolbarBottom(),390);
        const rotatedMenu=await phone.locator("#directory").boundingBox();
        assert.equal(rotatedMenu.y+rotatedMenu.height,390-20);
        await shot("phone-web-app-landscape");
        assert.equal(await phone.locator("#toolbar-inspector:visible").count(),0);
        assert.equal(await editor.inputValue(),"Keep this draft");
      } finally {
        await browser.close();
      }
    });
    await t.test("both phone Web App themes open file and image previews in the chat drawer", async phoneTest => {
      const {session}=await api(backend+"/api/auth/status").then(r=>r.json());
      const presentation=async payload=>{
        const result=await api(backend+"/api/workspace-presentation",{method:"POST",headers:{
          "Content-Type":"application/json","X-Pinory-Session":session.id,
          "X-Pinory-Workspace-Device":"37c8c06f4e904920a8947ddc4a3d810a","X-Pinory-Workspace-Project":"theme-test",
        },body:JSON.stringify(payload)});
        assert.equal(result.status,200,await result.clone().text());
        return result.json();
      };
      const initial=await presentation({action:"boot"});
      const initialPreset=initial.preset??"standard";
      try {
        for (const preset of ["standard","desktop"]) {
          phoneTest.diagnostic(`Checking the ${preset} phone layout`);
          if(preset!==initialPreset)await presentation({action:"activate",scope:"global",preset,revision:(await presentation({action:"boot"})).revision});
          const phone=await launch({width:390,height:844},true,true);
          try {
            await page.locator(`[data-workspace-preset="${preset}"]`).waitFor();
            await phone.locator("#directory").tap();
            const apps=phone.getByRole("region",{name:"常用应用"});
            await apps.waitFor();
            const openFiles=apps.getByRole("button",{name:"打开 文件",exact:true});
            if(!await openFiles.isVisible())await apps.getByRole("button",{name:"全部",exact:true}).tap();
            await openFiles.tap();
            const files=page.locator("[data-app-surface][data-placed] iframe").contentFrame();
            const chat=page.locator('[data-surface="conversation"][data-placed]');
            const inspector=page.locator('[data-surface="inspector"][data-placed]');
            const backdrop=page.locator('[data-placed-view="inspector-backdrop"]');
            const chatButton=phone.locator("#conversation");
            await chatButton.waitFor();
            assert.equal(await phone.locator("#toolbar-inspector:visible").count(),0);
            const openPreview=async name=>{
              await files.getByText(name,{exact:true}).tap();
              await backdrop.waitFor();
              await inspector.locator('.right-panel-tab-select[aria-pressed="true"]').getByText(name,{exact:true}).waitFor();
              const bounds=await inspector.boundingBox();
              assert.ok(bounds.x>0);
              assert.equal(bounds.x+bounds.width,390);
              return page.frameLocator(`iframe.document-preview-frame[title="${name}"]`);
            };
            const note=await openPreview("drawer-note.txt");
            await note.getByText("A file in the phone drawer.",{exact:true}).waitFor();
            await backdrop.tap({position:{x:15,y:100}});
            await inspector.waitFor({state:"hidden"});
            const image=await openPreview("drawer-image.png");
            await image.locator("img").waitFor();
            assert.ok(await image.locator("img").evaluate(async img=>{await img.decode();return img.naturalWidth>0;}));
            await backdrop.tap({position:{x:15,y:100}});
            await inspector.waitFor({state:"hidden"});
            const vector=await openPreview("drawer-vector.svg");
            assert.ok(await vector.locator("img").evaluate(async img=>{await img.decode();return img.naturalWidth>0;}));
            await shot(`${preset}-phone-preview`);
            await inspector.locator('button[title="打开会话"]').tap();
            const draft=chat.locator(".composer-shell textarea").first();
            await draft.fill("Keep this draft");
            await chat.getByRole("button",{name:"Fixture panel",exact:true}).tap();
            await inspector.locator('.right-panel-tab-select[aria-pressed="true"]').getByText("Fixture panel").waitFor();
            await inspector.getByRole("button",{name:"drawer-image.png",exact:true}).tap();
            await inspector.locator('.right-panel-tab-select[aria-pressed="true"]').getByText("drawer-image.png").waitFor();
            await inspector.locator('button[title="打开会话"]').tap();
            assert.equal(await draft.inputValue(),"Keep this draft");
            await chatButton.tap();
            await chat.waitFor({state:"hidden"});
            await chatButton.tap();
            assert.equal(await draft.inputValue(),"Keep this draft");
          } finally { await browser.close(); }
        }
      } finally {
        const current=await presentation({action:"boot"});
        if((current.preset??"standard")!==initialPreset)await presentation({action:"activate",scope:"global",preset:initialPreset,revision:current.revision});
      }
    });
    await t.test("installed phone Web App saves a shared theme from a personal isolated project", async () => {
      const phone=await launch({width:390,height:844},true,true,"theme-isolated");
      try {
        await phone.locator("#directory").waitFor();
        assert.equal(await phone.locator("#toolbar-inspector:visible").count(),0);
        await phone.locator("#directory").tap();
        const sidebar=phone.locator('.theme-directory');
        await sidebar.locator(".settings-nav summary").tap();
        await sidebar.getByRole("button",{name:"主题",exact:true}).tap();
        const desktop=page.locator(".workspace-theme-library-item").filter({hasText:"元栖桌面"});
        const scope=page.locator(".workspace-theme-scope");
        assert.equal(await scope.locator('button[aria-pressed="true"]').innerText(),"跟随全局");
        const save=page.waitForResponse(r=>r.request().method()==="POST" && r.url().endsWith("/api/workspace-presentation") &&
          r.request().postDataJSON()?.action==="activate");
        await desktop.getByRole("button",{name:"使用元栖桌面",exact:true}).tap();
        const response=await save;
        assert.equal(response.status(),200);
        assert.equal((await response.json()).scope,"global");
        const {session}=await api(backend+"/api/auth/status").then(r=>r.json());
        const other=async payload=>{
          const result=await api(backend+"/api/workspace-presentation",{method:"POST",headers:{
            "Content-Type":"application/json","X-Pinory-Session":session.id,
            "X-Pinory-Workspace-Device":"37c8c06f4e904920a8947ddc4a3d810a","X-Pinory-Workspace-Project":"theme-test",
          },body:JSON.stringify(payload)});
          assert.equal(result.status,200,await result.clone().text());
          return result.json();
        };
        const inherited=await other({action:"boot"});
        try {
          assert.equal(inherited.preset,"desktop");
          assert.equal(inherited.scope,"global");
          await page.locator('[data-workspace-preset="desktop"]').waitFor();
          await phone.locator(".mobile .workbench-toolbar #directory").waitFor();
          await page.reload();
          await page.locator('[data-workspace-preset="desktop"]').waitFor();
          await phone.locator(".mobile .workbench-toolbar #settings").waitFor();
          await phone.locator("#directory").filter({hasText:"会话列表"}).waitFor();
          assert.equal(await phone.locator("#apps,#conversation,#close").count(),0);
          await page.addStyleTag({content:":root { --ui-safe-top:47px; --ui-safe-bottom:34px; }"});
          const toolbar=phone.locator(".workbench-toolbar");
          await page.waitForFunction(()=>document.querySelector('[data-surface="conversation"]')?.getBoundingClientRect().top===47);
          const bar=await toolbar.boundingBox();
          assert.equal(bar.height,80);
          assert.equal(await toolbar.evaluate(node=>getComputedStyle(node).paddingBottom),"20px");
          assert.equal(bar.y+bar.height,844);
          assert.equal(await phone.locator("article,#tasks").count(),0);
          await shot("desktop-installed-phone");
        } finally {
          await other({action:"activate",scope:"global",preset:"standard",revision:inherited.revision});
        }
      } finally {
        await browser.close();
      }
    });
    await t.test("narrow settings use the navigation label without repeating it in the form", async () => {
      const phone=await launch({width:390,height:844},true);
      try {
        await page.locator('[data-surface="conversation"][data-placed]').waitFor();
        await page.waitForFunction(()=>document.documentElement.lang==="zh-CN");
        await phone.locator(".workbench-toolbar").waitFor();
        await phone.locator("#toolbar-inspector").waitFor({state:"hidden"});
        await phone.locator("button#settings").tap();
        const settingsNav=phone.getByRole("navigation",{name:"设置页面导航"});
        const panel=page.locator('[data-placed-view="settings-content"]');
        await panel.waitFor();
        const menu=settingsNav.getByLabel("选择设置",{exact:true});
        if(await menu.isVisible())await menu.tap();
        await settingsNav.getByRole("button",{name:"主题",exact:true}).tap();
        await panel.getByRole("heading",{name:"可用主题",exact:true}).waitFor();
        assert.equal(await panel.getByRole("heading",{name:"主题",exact:true}).count(),0);
        await page.getByRole("button",{name:"关闭设置",exact:true}).tap();
        await panel.waitFor({state:"hidden"});
      } finally {
        await browser.close();
      }
    });
    const {agentId}=await api(backend+"/api/bootstrap?projectId=theme-test").then(r=>r.json());
    const created=await api(backend+"/api/agents?projectId=theme-test",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({name:"策划助手",description:"整理项目进度"})});
    assert.equal(created.status,201,await created.clone().text());
    const {agent:planner}=await created.json();
    mkdirSync(join(project,"preview-fixture"),{recursive:true});
    writeFileSync(join(project,"preview-fixture","index.html"),"<h1>Desktop preview fixture</h1>");
    const sidebarTitle="Default theme conversation";
    for (const [id,title] of [[agentId,"讨论设计细节"],[agentId,"整理下周的任务"],
      [planner.id,"整理项目进度"],[agentId,sidebarTitle]]) {
      const session=SessionManager.create(project,join(project,".pi/agents",id,"sessions"));
      session.appendMessage({role:"user",content:title,timestamp:Date.now()});
      const text="已记录。"+(title==="整理下周的任务"?"\n\n[桌面预览](<pinory-site:preview-fixture?entry=index.html>)":"");
      session.appendMessage({role:"assistant",content:[{type:"text",text}],api:"openai-completions",
        provider:"fixture",model:"fixture",stopReason:"stop",timestamp:Date.now(),
        usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});
    }
    const switchPhoneConversation=async (phone,title)=>{
      const directory=phone.locator('.theme-directory');
      const row=directory.locator(".session-main").filter({hasText:title});
      const history=page.locator('[data-surface="conversation"][data-placed]');
      let resume;
      const gate=new Promise(resolve=>{resume=resolve;});
      const pending=/\/api\/sessions\/[^/?]+\?.*\bview=chat\b/;
      const holdHistory=async route=>{await gate;await route.continue().catch(()=>{});};
      await directory.waitFor({state:"hidden"});
      await page.locator('[data-placed-view="directory-backdrop"]').waitFor({state:"hidden"});
      await phone.locator('#directory[aria-expanded="false"]').tap();
      await row.waitFor();
      assert.equal(await row.getAttribute("aria-current"),null,"choose a different conversation");
      const {width,height}=await row.boundingBox();
      await page.route(pending,holdHistory);
      try {
        await Promise.all([page.waitForRequest(pending,{timeout:4000}),
          row.tap({position:{x:width-12,y:height/2}})]);
        await directory.waitFor({state:"hidden"});
        await history.waitFor({timeout:3000});
      } finally {
        resume();
        await page.unroute(pending,holdHistory);
      }
      await history.getByText(title,{exact:true}).waitFor();
    };
    await t.test("entry does not wait for language or history and reconnects without replacing the workspace", async () => {
      const requests=[];
      let unblock;
      const gate=new Promise(resolve=>{unblock=resolve;});
      const waitFor=async (route)=>{await gate;await route.continue().catch(()=>{});};
      try {
        const workbench=await launch(viewport,false,false,"theme-test",async page=>{
          page.on("request",request=>{
            const path=new URL(request.url()).pathname;
            if(path.startsWith("/api/")) requests.push({path,method:request.method(),body:request.postData()});
          });
          await page.route("**/api/workspace/interface-locales?*",waitFor);
          await page.route(/\/api\/sessions\/[^/?]+\?.*\bview=chat\b/,waitFor);
          await page.route(/\/api\/models\?/,waitFor);
          await page.route("**/api/auth/status",route=>route.fulfill({status:503}));
          await page.unroute("**/api/auth/status");
          await page.route("**/api/agent/*/events?*",route=>route.fulfill({status:503}));
        });
        const editor=page.locator(".composer-shell textarea").first();
        await editor.waitFor({timeout:35000});
        await page.getByText("Loading models…",{exact:true}).first().waitFor();
        assert.equal(await page.locator("html").getAttribute("lang"),"en");
        assert.equal(requests.filter(entry=>entry.path==="/api/bootstrap").length,1);
        assert.ok(!requests.some(entry=>entry.path==="/api/workspace-presentation" && entry.body?.includes('"action":"boot"')));
        assert.ok(!requests.some(entry=>entry.path==="/api/prompt-files" || entry.path==="/api/project-files" ||
          entry.method==="POST" && /^\/api\/agent\/[^/]+$/.test(entry.path)));
        const notice=page.locator(".workspace-connection-notice");
        await notice.filter({hasText:"Chat updates paused. Reconnecting"}).waitFor();
        await page.route("**/api/auth/status",route=>route.fulfill({status:503}));
        await editor.fill("Keep this draft");
        await page.evaluate(()=>{window.dispatchEvent(new Event("offline"));window.dispatchEvent(new Event("focus"));});
        await notice.filter({hasText:"Connection to Pinory lost. Reconnecting"}).waitFor();
        assert.equal(await editor.inputValue(),"Keep this draft");
        await page.unroute("**/api/auth/status");
        await page.unroute("**/api/agent/*/events?*");
        unblock();
        await page.evaluate(()=>window.dispatchEvent(new Event("online")));
        await notice.waitFor({state:"hidden"});
        await page.waitForFunction(()=>document.documentElement.lang==="zh-CN");
        assert.equal(await editor.inputValue(),"Keep this draft");
        assert.equal(requests.filter(entry=>entry.path==="/api/bootstrap").length,1);
        const launcher=workbench.getByRole("region",{name:"常用应用"});
        const game=launcher.getByRole("button",{name:"打开 星环弹球",exact:true});
        if(!await game.isVisible()) await launcher.getByRole("button",{name:"全部",exact:true}).click();
        await game.click();
        const app=page.locator('iframe[title="星环弹球"]');
        await app.waitFor();
        await app.evaluate(frame=>{frame.dataset.connectionTest="retained";});
        await page.evaluate(()=>window.dispatchEvent(new Event("offline")));
        await notice.waitFor();
        assert.equal(await app.getAttribute("data-connection-test"),"retained");
        await page.evaluate(()=>window.dispatchEvent(new Event("online")));
        await notice.waitFor({state:"hidden"});
        assert.equal(await app.getAttribute("data-connection-test"),"retained");
      } finally { unblock(); await browser?.close(); }
    });
    await t.test("the workbench keeps its columns and draft while a failed theme reconnects", async () => {
      let unavailable=true, attempts=0;
      let startupAsset, releaseAsset;
      const assetGate=new Promise(resolve=>{releaseAsset=resolve;});
      const script=standardScript;
      try {
        await launch(viewport,false,false,"theme-test",async page=>{
          await page.clock.install();
          await page.addInitScript(()=>{
            window.themeTestHidden=true;
            Object.defineProperty(document,"visibilityState",{get:()=>window.themeTestHidden?"hidden":"visible"});
          });
          startupAsset=page.waitForRequest(request=>request.resourceType()==="fetch"&&script.test(request.url()));
          await page.route(script,async route=>{
            if(route.request().resourceType()!=="fetch") return route.continue();
            if(++attempts===1) await assetGate;
            return unavailable ? route.fulfill({status:503}) : route.continue();
          });
        });
        const fallback=page.locator('.workspace[data-workspace-layout="workbench"]');
        await startupAsset;
        await page.locator(".workspace-startup-cover").getByRole("status").waitFor();
        await page.clock.fastForward(7000);
        assert.equal(await fallback.count(),0,"a background tab must not time out while its theme cannot paint");
        await page.evaluate(()=>{
          window.themeTestHidden=false;
          document.dispatchEvent(new Event("visibilitychange"));
        });
        releaseAsset();
        await fallback.waitFor();
        assert.equal(await page.locator(".workspace-startup-cover").count(),0);
        assert.equal(attempts,2,"retry the failed asset once before offering the workbench");
        await fallback.locator(".session-main").filter({hasText:"整理下周的任务"}).click();
        const chat=fallback.locator(".chat-panel");
        const workbench=await fallback.boundingBox();
        const left=await fallback.locator(".sidebar").boundingBox();
        const fillsPrimary=async (locator,rightEdge=workbench.x+workbench.width)=>{
          const middle=await locator.boundingBox();
          assert.ok(middle && Math.abs(middle.x-left.x-left.width)<2 && Math.abs(middle.x+middle.width-rightEdge)<2,
            `the workbench content must fill its column: ${JSON.stringify({left,middle,rightEdge})}`);
        };
        await fillsPrimary(chat);
        await chat.getByText("已记录。",{exact:true}).waitFor();
        await chat.getByRole("button",{name:"显示右侧栏",exact:true}).click();
        const inspector=fallback.locator(".right-panel");
        await inspector.waitFor();
        const divider=await fallback.locator(".right-panel-resizer").boundingBox();
        await fillsPrimary(chat,divider.x);
        assert.equal((await inspector.boundingBox()).x,divider.x+divider.width);
        await inspector.locator(".right-panel-tabs-close").click();
        await fallback.locator(".sidebar .sidebar-footer").getByRole("button",{name:"模型",exact:true}).click();
        const settings=fallback.locator(".pinory-settings");
        await settings.waitFor();
        await fillsPrimary(settings);
        await settings.getByRole("button",{name:"关闭设置",exact:true}).click();
        const editor=page.locator(".composer-shell textarea").first();
        await editor.fill("Keep the workbench draft");
        await page.evaluate(()=>window.dispatchEvent(new Event("offline")));
        await page.locator(".workspace-connection-notice").waitFor();
        unavailable=false;
        await page.evaluate(()=>window.dispatchEvent(new Event("online")));
        await page.locator('[data-workspace-layout="frontend"] [data-surface="conversation"][data-placed]').waitFor();
        assert.equal(attempts,3);
        assert.equal(await editor.inputValue(),"Keep the workbench draft");
      } finally { releaseAsset(); await browser?.close(); }
    });
    const frame=await launch(viewport);
    await page.locator(".boot-screen [role=alert]").filter({hasText:"503"}).waitFor({timeout:35000});
    await page.locator(".boot-screen button").click();
    const editor=page.locator(".composer-shell textarea").first();
    const sidebar=frame.locator('.theme-directory');
    await sidebar.waitFor({timeout:35000});
    const wideTitle=sidebar.locator(".session-title-line strong").filter({hasText:sidebarTitle});
    await wideTitle.waitFor();
    const row=wideTitle.locator("xpath=ancestor::div[contains(@class, 'session-item')]");
    await wideTitle.scrollIntoViewIfNeeded();
    await page.mouse.move(800,120);
    await shot("standard-session-layout");
    const fits=()=>wideTitle.evaluate(title=>title.scrollWidth<=title.clientWidth);
    assert.ok(await fits(),"hidden session controls should leave room for the title");
    const idleHeight=await row.evaluate(node=>node.offsetHeight);
    await row.hover({position:{x:15,y:15}});
    assert.equal(await row.locator(".session-hover-actions").evaluate(node=>getComputedStyle(node).opacity),"1");
    assert.equal(await row.evaluate(node=>node.offsetHeight),idleHeight);
    assert.equal(await wideTitle.evaluate(node=>getComputedStyle(node).textOverflow),"ellipsis");
    await page.mouse.move(800,120);
    await frame.locator(".sidebar-top .brand-button").hover();
    assert.ok(await fits(), await row.evaluate(node=>JSON.stringify({hover:node.matches(":hover"),focus:node.matches(":focus-within"),
      actions:getComputedStyle(node.querySelector(".session-hover-actions")).position})));
    await row.locator(".session-main").focus();
    await page.keyboard.press("Tab");
    assert.ok(await row.locator(".session-hover-actions").evaluate(node=>
      node.contains(document.activeElement) && getComputedStyle(node).opacity==="1"));
    const sidebarSplit = sidebar.getByRole("separator", { name: "会话列表", exact: true });
    const appSectionToggle = sidebar.locator(".apps-section-toggle");
    if (await appSectionToggle.getAttribute("aria-expanded") === "false") await appSectionToggle.click();
    const sessionSection = sidebar.locator(".sessions-section");
    const beforeResize = await sessionSection.boundingBox();
    const splitBox = await sidebarSplit.boundingBox();
    const splitX = splitBox.x + splitBox.width / 2, splitY = splitBox.y + splitBox.height / 2;
    await page.mouse.move(splitX, splitY);
    await page.mouse.down();
    await page.mouse.move(splitX, splitY + 56, { steps: 4 });
    await page.mouse.up();
    assert.ok((await sessionSection.boundingBox()).height > beforeResize.height + 30);
    await sidebarSplit.press("Home");
    assert.equal(await sidebarSplit.getAttribute("aria-valuenow"), "25");
    await appSectionToggle.click();
    await sidebarSplit.waitFor({ state: "detached" });
    await appSectionToggle.click();
    assert.equal(await sidebarSplit.getAttribute("aria-valuenow"), "25");
    for (let i = 0; i < 5; i++) await sidebarSplit.press("ArrowDown");
    assert.equal(await sidebarSplit.getAttribute("aria-valuenow"), "50");
    const directoryMenu = page.locator('[data-surface="directory-menu"][data-placed]');
    await sidebar.getByRole("button", {name:"项目菜单",exact:true}).click();
    await directoryMenu.locator(".project-menu-item").filter({hasText:"Design"}).waitFor();
    assert.ok((await directoryMenu.innerText()).includes(project));
    assert.ok(!await sidebar.evaluate((_node,path)=>JSON.stringify(window.pinory.directory.state()).includes(path),project));
    await directoryMenu.getByRole("button", {name:"使用指定目录添加项目",exact:true}).click();
    await directoryMenu.getByPlaceholder("工作目录路径").waitFor();
    await directoryMenu.getByRole("button", {name:"取消",exact:true}).click();
    await directoryMenu.locator(".project-menu-row").filter({hasText:"Isolated"}).getByRole("button", {name:"删除项目",exact:true}).click();
    await directoryMenu.getByRole("button", {name:"保留数据",exact:true}).waitFor();
    await directoryMenu.getByRole("button", {name:"取消",exact:true}).click();
    await sidebar.getByRole("button", {name:"Agent 菜单",exact:true}).click();
    await directoryMenu.getByRole("button", {name:"新建 Agent",exact:true}).click();
    await directoryMenu.getByLabel("职责", {exact:true}).waitFor();
    await directoryMenu.getByRole("button", {name:"取消",exact:true}).click();
    await sidebar.getByRole("button", {name:"Agent 菜单",exact:true}).click();
    await directoryMenu.waitFor({state:"hidden"});
    await row.hover();
    await row.getByRole("button", {name:"固定会话",exact:true}).click();
    await sidebar.locator(".workspace-pinned-sessions").getByText(sidebarTitle, {exact:true}).waitFor();
    await row.getByRole("button", {name:"取消固定会话",exact:true}).click();
    await row.getByRole("button", {name:"改名",exact:true}).click();
    const sessionEditor = page.locator('[data-surface="directory-session-editor"][data-placed]');
    const renameInput = sessionEditor.getByRole("textbox");
    await renameInput.waitFor();
    assert.equal(await renameInput.inputValue(), sidebarTitle);
    const editorBox = await sessionEditor.boundingBox();
    const rowBox = await sidebar.locator('.session-item:has([data-pinory-view="directory-session-editor"])').boundingBox();
    assert.equal(editorBox.y, rowBox.y);
    assert.equal(editorBox.height, rowBox.height);
    assert.ok(editorBox.x >= rowBox.x && editorBox.x + editorBox.width === rowBox.x + rowBox.width);
    await renameInput.press("Escape");
    await sessionEditor.waitFor({state:"hidden"});
    const empty=await page.context().newPage();
    await empty.route("**/api/bootstrap*",async route=>{
      const response=await route.fetch();
      await route.fulfill({response,json:{...await response.json(),projectId:"",projects:[],sessions:[],agents:[],files:[]}});
    });
    await empty.goto(page.url());
    await empty.frameLocator('.workspace-frontend').frameLocator('iframe').locator('.theme-directory .project-picker-section').waitFor({timeout:10000});
    await empty.close();
    await page.bringToFront();
    const conversation=sidebar.locator(".session-main").filter({hasText:"整理下周的任务"});
    await conversation.click();
    await sidebar.locator('.session-main[aria-current="true"]').filter({hasText:"整理下周的任务"}).waitFor();
    await page.getByText("已记录。",{exact:true}).first().waitFor();
    const layoutSaved=()=>page.waitForResponse(res=>res.url().includes("workspace-presentation/data")&&
      res.request().postDataJSON()?.action==="save"&&res.ok(),{timeout:5000});
    await frame.locator("body").evaluate(()=>new Promise(resolve=>{
      const p=window.pinory;
      if(p.snapshot().writable) return resolve();
      const stop=p.subscribe(s=>{if(s.writable){stop();resolve();}});
    }),undefined,{timeout:5000});
    const directoryEdge=frame.locator("[data-edge=left]");
    await Promise.all([layoutSaved(),directoryEdge.press("ArrowRight")]);
    const directoryWidth=await directoryEdge.getAttribute("aria-valuenow");
    await editor.fill("Private draft");
    await shot("standard");
    const isolation=await frame.locator("body").evaluate(()=>{
      let host=false;
      try { host=!!parent.document; } catch {}
      return [host,JSON.stringify(window.pinory.snapshot()).includes("Private draft"),window.pinory.sessions.create(),
        window.pinory.projects.list().some(project=>"path" in project),window.pinory.sessions.list().some(row=>"file" in row)];
    });
    assert.deepEqual(isolation,[false,false,false,false,false]);
    const attempted=[];
    await page.route("https://offline.invalid/**",route=>{attempted.push(route.request().url());return route.abort();});
    assert.equal(await frame.locator("body").evaluate(async()=>{
      const blocked=await fetch("https://offline.invalid/probe").then(()=>false,()=>true);
      return blocked;
    }),true);
    assert.deepEqual(attempted,[]);
    await sidebar.locator(".settings-nav summary").click();
    await sidebar.getByRole("button",{name:"主题",exact:true}).click();
    const settingsTab=page.locator(".settings-tab button:first-child");
    await settingsTab.waitFor();
    const settingsPane=page.locator('[data-surface="settings"][data-placed]');
    await settingsPane.locator(".workspace-theme-library-item").first().waitFor();
    const settingsRegion=settingsPane.locator("section.settings-page");
    assert.equal(await settingsRegion.evaluate(element=>document.activeElement===element),true);
    assert.equal(await settingsRegion.evaluate(element=>getComputedStyle(element).outlineStyle),"none");
    const workbenchSettingsNav=frame.getByRole("navigation",{name:"设置页面导航"});
    await workbenchSettingsNav.getByRole("button",{name:"主题",exact:true}).waitFor();
    assert.equal(await settingsPane.locator("nav.settings-page-navigation").count(),0);
    assert.equal(await settingsPane.locator(".settings-page-header").count(),0);
    await settingsPane.getByRole("heading",{name:"可用主题",exact:true}).waitFor();
    await workbenchSettingsNav.getByRole("button",{name:"打开方式",exact:true}).click();
    await settingsPane.getByRole("region",{name:"打开方式",exact:true}).waitFor();
    await settingsPane.getByText("尚未设置默认打开方式。",{exact:true}).waitFor();
    assert.equal(await settingsPane.getByRole("heading",{name:"默认打开方式",exact:true}).count(),0);
    await workbenchSettingsNav.getByRole("button",{name:"主题",exact:true}).click();
    await settingsPane.getByRole("heading",{name:"可用主题",exact:true}).waitFor();
    const bounds=await settingsPane.boundingBox();
    assert.ok(bounds.x >= (await sidebar.boundingBox()).width && bounds.x+ bounds.width <= (await editor.boundingBox()).x);
    assert.equal(await sidebar.locator(".settings-nav[open]").count(),0);
    await shot("standard-settings");
    const rightToggle=frame.locator("#tab-right-panel");
    assert.equal(await page.locator('[data-surface="tabs"] .right-panel-toggle').count(),0);
    await rightToggle.focus();
    await rightToggle.press("Enter");
    await editor.waitFor({state:"hidden"});
    await rightToggle.press("Enter");
    await editor.waitFor();
    const leftToggle=frame.locator("#tab-directory");
    await leftToggle.click();
    await sidebar.waitFor({state:"hidden"});
    await leftToggle.click();
    await sidebar.waitFor();
    await page.locator(".workspace-theme-library-item").filter({hasText:"元栖桌面"}).locator(".workspace-theme-use").click();
    await frame.locator("#tasks").waitFor();
    await page.locator('[data-surface="settings"][data-placed]').waitFor();
    const themeDocument=await frame.locator("body").elementHandle();
    const language=page.locator(".workspace-customization-row select").first();
    await language.selectOption("en");
    await frame.locator('html[lang="en"]').waitFor();
    await frame.getByRole("navigation",{name:"Settings navigation"}).getByRole("button",{name:"Themes",exact:true}).waitFor();
    await language.selectOption("");
    await frame.locator('html[lang="zh-CN"]').waitFor();
    assert.ok(await themeDocument.evaluate(node=>node.isConnected));
    await shot("settings");
    await frame.locator("article").getByTitle("关闭",{exact:true}).click();
    await settingsPane.waitFor({state:"hidden"});
    assert.deepEqual(await frame.locator("#tasks > button").evaluateAll(nodes=>nodes.map(n=>n.id)),["apps","settings","auxiliary"]);
    assert.equal(await frame.locator("#recent").count(),0);
    await frame.getByRole("button",{name:"切换项目",exact:true}).click();
    await frame.locator("#projects").getByTitle("Isolated").waitFor();
    const projects=frame.locator("#projects");
    await projects.locator(".directory-row").filter({hasText:"Isolated"}).getByTitle("改名").click();
    await projects.getByRole("textbox",{name:"改名"}).fill("Isolated sandbox");
    await projects.getByTitle("保存").click();
    await projects.getByTitle("Isolated sandbox").waitFor();
    await page.keyboard.press("Escape");
    await frame.locator("#projects").waitFor({state:"detached"});
    await shot("desktop-home");
    const agent=frame.locator('#agents .person-open[aria-pressed="true"]');
    const assistants=frame.locator("#agents");
    const sessions=frame.locator("#sessions");
    const agentHistory=agent.locator("xpath=..").locator(".person-sessions");
    await agent.hover();
    await page.waitForTimeout(250);
    const hoverState=await frame.locator("body").evaluate(()=>({
      open:document.querySelector('#agents .person-open[aria-pressed="true"]')?.getAttribute("aria-expanded"),
      sessions:document.querySelector("#sessions")?.innerText,
      directory:window.pinory.snapshot().directory,
    }));
    assert.equal(hoverState.sessions,undefined,"hovering an assistant never opens its conversation list");
    await agentHistory.click();
    await sessions.getByText("整理下周的任务").waitFor();
    assert.equal(await agentHistory.getAttribute("aria-expanded"),"true");
    assert.equal((await sessions.boundingBox()).y,(await assistants.boundingBox()).y);
    assert.equal(await assistants.locator(".list-heading").count(),0);
    assert.equal(await assistants.locator(".workspace-heading .agent-manager").count(),1);
    assert.equal(await assistants.locator(".person-history").count(),0);
    await shot("desktop-sessions");
    await agentHistory.click();
    await sessions.waitFor({state:"detached"});
    await agentHistory.click();
    await sessions.waitFor();
    await page.mouse.move(viewport.width-20,viewport.height-20);
    await sessions.waitFor({state:"detached"});
    await assistants.getByRole("button",{name:"管理助手"}).click();
    const management=frame.locator("#assistants");
    await management.waitFor();
    assert.equal((await management.boundingBox()).y,(await assistants.boundingBox()).y);
    await management.getByTitle("策划助手").waitFor();
    for (const [before,after] of [["策划助手","项目策划"],["项目策划","策划助手"]]) {
      await management.locator(".directory-row").filter({hasText:before}).getByTitle("改名").click();
      await management.getByRole("textbox",{name:"改名"}).fill(after);
      await management.getByTitle("保存").click();
      await management.getByTitle(after,{exact:true}).waitFor();
    }
    await management.getByText("新建助手").click();
    const role=management.getByRole("textbox",{name:"助手职责"});
    await management.getByRole("textbox",{name:"助手名称"}).fill("临时助手");
    await management.getByTitle("保存").click();
    assert.equal(await role.evaluate(el=>el.validity.valueMissing),true);
    await role.fill("核对发布流程");
    await management.getByTitle("保存").click();
    const temporaryAgent=management.locator(".directory-row").filter({hasText:"临时助手"});
    await temporaryAgent.getByText("核对发布流程",{exact:true}).waitFor();
    await temporaryAgent.getByTitle("删除").click();
    await page.locator(".theme-action").getByRole("button",{name:"确认删除",exact:true}).click();
    await temporaryAgent.waitFor({state:"detached"});
    await management.getByText("新建助手").click();
    await management.getByRole("textbox",{name:"助手名称"}).press("Escape");
    await management.getByText("新建助手").waitFor();
    await management.getByTitle("关闭",{exact:true}).click();
    await sidebar.waitFor({state:"hidden"});
    const plannerButton=assistants.getByTitle("策划助手",{exact:true});
    const plannerHistory=plannerButton.locator("xpath=..").locator(".person-sessions");
    await page.route("**/api/sessions?**",route=>{
      assert.equal(new URL(route.request().url()).searchParams.get("agentId"),planner.id);
      return route.fulfill({json:{sessions:Array.from({length:104},(_,i)=>({
        id:`history-${i}`,title:`History ${i}`,projectId:"theme-test",agentId:planner.id,depth:0,
      }))}});
    },{times:1});
    await plannerButton.evaluate(button=>{
      button.addEventListener("pointerover",()=>{
        button.dataset.hoverWrite=String(window.pinory.sessions.rename("invalid-owner","missing-session","Rejected"));
      },{once:true});
    });
    await plannerButton.hover();
    await page.waitForTimeout(250);
    assert.equal(await sessions.count(),0,"hovering another assistant leaves the picker closed");
    await plannerHistory.click();
    await sessions.getByTitle("History 0",{exact:true}).waitFor();
    assert.equal(await plannerButton.getAttribute("data-hover-write"),"false");
    assert.equal(await sessions.locator(".directory-row").count(),50);
    await sessions.getByText("显示更早会话").click();
    await sessions.getByTitle("History 50",{exact:true}).waitFor();
    await sessions.getByText("显示更早会话").click();
    await sessions.getByTitle("History 103").waitFor();
    assert.equal(await sessions.locator(".directory-row").count(),4);
    await sessions.getByRole("searchbox").waitFor();
    await sessions.getByText("显示较新会话").click();
    await sessions.getByTitle("History 50",{exact:true}).waitFor();
    await sessions.getByRole("searchbox").fill("History 103");
    await sessions.getByTitle("History 103").waitFor();
    assert.equal(await sessions.locator(".directory-row").count(),1);
    // An untrusted input cannot dispatch a command. Keep the filter and allow a real retry.
    await sessions.getByRole("searchbox").evaluate(input=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"History 97");
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await sessions.getByRole("button",{name:"重试"}).click();
    await sessions.getByTitle("History 97").waitFor();
    await page.keyboard.press("Escape");
    await sessions.waitFor({state:"detached"});
    assert.equal(await plannerButton.getAttribute("aria-pressed"),"false");
    await agentHistory.click();
    await sessions.getByRole("button",{name:"管理会话"}).click();
    await sessions.locator("[data-managing]").waitFor();
    const otherSession=sessions.locator(".directory-row").filter({hasText:"讨论设计细节"});
    await otherSession.hover();
    await otherSession.getByTitle("固定会话",{exact:true}).click();
    await otherSession.getByTitle("取消固定会话").click();
    await otherSession.getByTitle("固定会话",{exact:true}).waitFor();
    await otherSession.getByTitle("改名").click();
    const rename=sessions.getByRole("textbox",{name:"改名"});
    await rename.fill("讨论新版设计");
    await rename.press("Enter");
    const renamed=sessions.locator(".directory-row").filter({hasText:"讨论新版设计"});
    await renamed.getByTitle("删除").click();
    const confirmation=page.locator(".theme-action");
    await confirmation.getByRole("button",{name:"取消"}).click();
    await renamed.getByTitle("删除").click();
    await confirmation.getByRole("button",{name:"删除",exact:true}).click();
    await sessions.getByText("讨论新版设计").waitFor({state:"detached"});
    await sessions.getByText("整理下周的任务").click();
    await sidebar.waitFor({state:"hidden"});
    await editor.waitFor();
    assert.equal(await editor.inputValue(),"Private draft");
    const auxiliary=frame.locator(".auxiliary");
    const dock=auxiliary.getByRole("separator");
    await auxiliary.getByTitle("弹出为窗口").click();
    const chat=frame.locator("article").filter({has:frame.locator('[data-pinory-view="conversation-content"]')});
    const before=await chat.boundingBox();
    const edge=await chat.locator('[data-edge="e"]').boundingBox();
    await page.mouse.move(edge.x+edge.width-1,edge.y+80);
    await page.mouse.down();
    await page.mouse.move(edge.x+70,edge.y+80,{steps:6});
    await Promise.all([layoutSaved(),page.mouse.up()]);
    const resized=await chat.boundingBox();
    assert.ok(resized.width>before.width+40);
    await chat.getByTitle("关闭",{exact:true}).click();
    await chat.waitFor({state:"detached"});
    await frame.locator("#chat").waitFor({state:"detached"});
    await agentHistory.click();
    await sessions.getByText("整理下周的任务").click();
    await auxiliary.getByTitle("弹出为窗口").click();
    assert.ok(Math.abs((await chat.boundingBox()).width-resized.width)<1);
    assert.equal(await editor.inputValue(),"Private draft");
    await chat.getByTitle("最大化").click();
    assert.deepEqual(await chat.boundingBox(),{x:0,y:0,...viewport});
    assert.equal(await frame.locator("#tasks").count(),0);
    await chat.getByTitle("还原",{exact:true}).click();
    await chat.getByTitle("最小化",{exact:true}).click();
    await frame.locator("#chat").click();
    await chat.waitFor();
    await frame.locator("#chat").click();
    await chat.waitFor({state:"detached"});
    await agentHistory.click();
    await sessions.waitFor();
    await page.keyboard.press("Escape");
    await sessions.waitFor({state:"detached"});
    assert.ok(await agentHistory.evaluate(el=>document.activeElement===el));
    await agent.click();
    await sessions.waitFor({state:"detached"});
    await dock.waitFor();
    await frame.locator(".auxiliary header").getByText("整理下周的任务").waitFor();
    const dockBefore=await auxiliary.boundingBox();
    assert.equal(dockBefore.x+dockBefore.width,viewport.width);
    await Promise.all([layoutSaved(),dock.press("ArrowLeft")]);
    const dockAfter=await auxiliary.boundingBox();
    assert.equal(dockAfter.width,dockBefore.width+24);
    assert.equal(await editor.inputValue(),"Private draft");
    await auxiliary.getByTitle("弹出为窗口").click();
    assert.equal((await chat.boundingBox()).width,resized.width);
    const title=await chat.locator("header > span").boundingBox();
    const y=title.y+title.height/2;
    await page.mouse.move(title.x+title.width/2,y);
    await page.mouse.down();
    await page.mouse.move(viewport.width-18,y,{steps:28});
    await page.mouse.up();
    await dock.waitFor();
    assert.deepEqual(await auxiliary.boundingBox(),dockAfter);
    await auxiliary.getByTitle("弹出为窗口").click();
    await chat.getByTitle("靠右停放").click();
    assert.deepEqual(await auxiliary.boundingBox(),dockAfter);
    await frame.locator("#apps").click();
    await frame.locator("#results img").first().waitFor();
    for (const name of ["文件","浏览器","任务"]) {
      const entry=frame.locator("#results > div").filter({has:frame.getByRole("button",{name,exact:true})});
      await entry.getByTitle("固定到桌面",{exact:true}).click();
      await entry.getByTitle("取消固定到桌面",{exact:true}).waitFor();
      await frame.locator("#icons").getByTitle(name,{exact:true}).waitFor();
    }
    await page.keyboard.press("Escape");
    await frame.locator("#launcher").waitFor({state:"detached"});
    const icons=frame.locator("#icons");
    const fileIcon=icons.getByTitle("文件",{exact:true});
    const browserIcon=icons.getByTitle("浏览器",{exact:true});
    const start=await fileIcon.boundingBox();
    const neighbour=await browserIcon.boundingBox();
    assert.ok(start.y>=(await frame.locator("#agents").boundingBox()).height);
    const dragIcon=async (x,y,save)=>{
      const rect=await fileIcon.boundingBox();
      await page.mouse.move(rect.x+32,rect.y+28);
      await page.mouse.down();
      await page.mouse.move(x+32,y+28,{steps:14});
      await icons.locator("[data-moving]").waitFor();
      if(save) await Promise.all([layoutSaved(),page.mouse.up()]);
      else await page.mouse.up();
    };
    await dragIcon(neighbour.x,neighbour.y,false);
    assert.deepEqual(await fileIcon.boundingBox(),start);
    await dragIcon(20,20,false);
    assert.deepEqual(await fileIcon.boundingBox(),start);
    await dragIcon(22,547,true);
    const moved=await fileIcon.boundingBox();
    assert.equal(moved.x,20);
    assert.ok(moved.y>500);
    assert.deepEqual(await browserIcon.boundingBox(),neighbour);
    await fileIcon.press("Alt+ArrowRight");
    assert.ok((await fileIcon.boundingBox()).x>moved.x);
    await fileIcon.press("Escape");
    assert.deepEqual(await fileIcon.boundingBox(),moved);
    await fileIcon.press("Alt+ArrowRight");
    await Promise.all([layoutSaved(),fileIcon.press("Enter")]);
    const finalIcon=await fileIcon.boundingBox();
    assert.ok(finalIcon.x>moved.x);
    assert.equal(await frame.locator("#running button").count(),0);
    const fresh=await page.context().newPage();
    try {
      await fresh.goto(page.url());
      await fresh.bringToFront();
      const desktop=fresh.frameLocator("iframe.workspace-frontend").frameLocator("iframe");
      const restored=desktop.locator("#icons").getByTitle("文件",{exact:true});
      await restored.waitFor();
      await restored.evaluate(el=>new Promise(resolve=>{
        const p=window.pinory;
        if(p.snapshot().writable) return resolve();
        const stop=p.subscribe(s=>{if(s.writable){stop();resolve();}});
      }));
      await restored.evaluate(el=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      assert.deepEqual(await restored.boundingBox(),finalIcon);
      const desktopPlanner=desktop.locator("#agents").getByTitle("策划助手",{exact:true});
      await desktopPlanner.click();
      await desktop.locator(".auxiliary header").getByText("策划助手 · 整理项目进度").waitFor();
      assert.equal(await desktop.locator("#sessions").count(),0);
      await fresh.locator('[data-surface="conversation"][data-placed] textarea').first().waitFor();
    } finally {
      await fresh.close();
      await page.bringToFront();
    }
    await frame.locator("#apps").click();
    await shot("apps");
    const appSearch=frame.getByRole("searchbox");
    await appSearch.press("ArrowDown");
    await frame.locator("#results button:first-child:focus").waitFor();
    await page.keyboard.press("ArrowRight");
    await frame.locator("#results > div:nth-child(2) button:first-child:focus").waitFor();
    await page.keyboard.press("ArrowUp");
    assert.ok(await appSearch.evaluate(input=>input===document.activeElement));
    await appSearch.fill("pinory-tasks");
    await frame.locator("#results").getByRole("button",{name:"任务",exact:true}).waitFor();
    await frame.getByRole("searchbox").fill("任务");
    await shot("launcher");
    await frame.locator("#results").getByRole("button",{name:"任务",exact:true}).click();
    const app=page.locator("[data-app-surface][data-placed] iframe").first();
    await app.waitFor({timeout:25000});
    await app.contentFrame().locator("main").waitFor({timeout:25000});
    await app.contentFrame().getByRole("button",{name:"新建任务",exact:true}).waitFor();
    await app.contentFrame().getByText("暂无任务。",{exact:true}).first().waitFor();
    const appWindow=frame.locator('article:has([data-pinory-view^="app:"])');
    const appRect=await appWindow.boundingBox();
    assert.equal(await appWindow.getByTitle("靠右停放").count(),0);
    assert.ok(appRect.x+appRect.width<=dockAfter.x);
    assert.ok(await editor.isVisible());
    assert.equal(await editor.inputValue(),"Private draft");
    await shot("yuanqi");
    const handle=await app.elementHandle();
    await frame.getByTitle("显示桌面",{exact:true}).click();
    await app.waitFor({state:"hidden"});
    await agentHistory.click();
    await sessions.getByRole("searchbox").waitFor();
    await frame.getByTitle("恢复窗口",{exact:true}).click();
    await sessions.waitFor({state:"detached"});
    await app.waitFor();
    assert.deepEqual(await appWindow.boundingBox(),appRect);
    assert.ok(await handle.evaluate(node=>node.isConnected));
    assert.equal(await editor.inputValue(),"Private draft");
    await frame.locator("#running button").first().click();
    await app.waitFor({state:"hidden"});
    await auxiliary.getByTitle("隐藏辅助栏").click();
    await auxiliary.waitFor({state:"detached"});
    assert.deepEqual(await fileIcon.boundingBox(),finalIcon);
    await frame.locator("#running button").first().click();
    await app.waitFor();
    await shot("desktop-app");
    await assistants.getByRole("button",{name:"管理助手"}).click();
    const refresh=management.getByRole("button",{name:"刷新工作台"});
    await Promise.all([
      page.waitForResponse(response=>new URL(response.url()).pathname==="/api/projects" && response.ok(),{timeout:8000}),
      refresh.click(),
    ]);
    await management.locator('button[aria-busy="false"]').waitFor();
    assert.equal(await editor.inputValue(),"Private draft");
    assert.equal(await frame.locator("body").evaluate(()=>window.pinory.projects.list().find(item=>item.active)?.name),"Design");
    assert.equal(await frame.locator("body").evaluate(()=>window.pinory.agents.list().find(item=>item.active)?.name),"Design");
    await management.getByTitle("关闭",{exact:true}).click();
    assert.ok(await handle.evaluate(node=>node.isConnected));
    await frame.locator("#chat").click();
    await dock.waitFor();
    const tabs=auxiliary.getByRole("tablist");
    assert.equal(await auxiliary.getByRole("button",{name:"工具",exact:true}).count(),0);
    await tabs.getByRole("tab",{name:"Fixture panel",exact:true}).click();
    await page.locator('[data-placed-view="inspector-content"]').waitFor();
    assert.equal(await page.locator('[data-placed-view="inspector-content"] .right-panel-tabs').count(),0);
    await tabs.getByRole("tab",{name:"聊天",exact:true}).click();
    await page.getByText("桌面预览",{exact:true}).click();
    await page.getByRole("dialog",{name:"选择应用"}).getByRole("button",{name:"Files",exact:true}).click();
    const documentTab=tabs.getByRole("tab",{name:"index.html",exact:true});
    await documentTab.waitFor();
    assert.equal(await documentTab.getAttribute("aria-selected"),"true");
    await page.frameLocator(".document-preview-frame").frameLocator("iframe").getByText("Desktop preview fixture").waitFor();
    await tabs.getByRole("tab",{name:"聊天",exact:true}).click();
    assert.equal(await editor.inputValue(),"Private draft");
    await documentTab.click();
    await tabs.getByRole("button",{name:"关闭 · index.html",exact:true}).click();
    await documentTab.waitFor({state:"detached"});
    await tabs.getByRole("tab",{name:"聊天",exact:true}).click();
    await dock.waitFor();
    assert.equal(await editor.inputValue(),"Private draft");
    await frame.locator("#auxiliary").click();
    await dock.waitFor({state:"hidden"});
    await frame.locator("#auxiliary").click();
    await page.locator('[data-placed-view="inspector-content"]').waitFor();
    await frame.locator("#chat").click();
    await auxiliary.getByTitle("弹出为窗口").click();
    await page.locator('[data-placed-view="inspector-content"]').waitFor();
    await chat.waitFor();
    await frame.locator("#auxiliary").click();
    await auxiliary.waitFor({state:"detached"});
    assert.ok(await handle.evaluate(node=>node.isConnected));
    await frame.locator("#settings").click();
    await page.locator('[data-surface="settings"][data-placed]').waitFor();
    await frame.getByRole("navigation",{name:"设置页面导航"}).getByRole("button",{name:"主题",exact:true}).click();
    await page.locator(".workspace-theme-library-item").filter({hasText:"pinory默认"}).locator(".workspace-theme-use").click();
    await frame.locator("main [data-edge=middle]").waitFor({state:"attached"});
    await settingsTab.waitFor();
    await shot("settings-and-app");
    const appTab=page.locator(".app-tab-list").getByRole("button",{name:"任务",exact:true});
    await appTab.click();
    await settingsPane.waitFor({state:"hidden"});
    assert.ok(await handle.evaluate(node=>node.isConnected && node.clientWidth>200));
    await settingsTab.click();
    await settingsPane.waitFor();
    await page.locator(".workspace-theme-library-item").first().waitFor();
    await page.getByRole("button",{name:"关闭设置",exact:true}).click();
    if (!await editor.isVisible()) {
      await rightToggle.focus();
      await rightToggle.press("Enter");
    }
    await editor.waitFor();
    await page.locator('[data-surface="applications"][data-placed] iframe').first().waitFor();
    assert.ok(await handle.evaluate(node=>node.isConnected && node.getBoundingClientRect().width>200 &&
      node.getBoundingClientRect().height>500 && node.getBoundingClientRect().top>=35));
    assert.equal(await editor.inputValue(),"Private draft");
    const split=frame.locator("main [data-edge=middle]");
    const width=Number(await split.getAttribute("aria-valuenow"));
    await Promise.all([layoutSaved(),split.press("ArrowRight")]);
    assert.ok(Number(await split.getAttribute("aria-valuenow"))<width);
    await shot("split");
    if (process.env.PINORY_THEME_SHOTS) {
      await editor.fill("");
      await shot("workbench-app");
      await editor.fill("Private draft");
    }
    if(!await sidebar.isVisible())await leftToggle.click();
    await directoryEdge.waitFor();
    assert.equal(await directoryEdge.getAttribute("aria-valuenow"),directoryWidth);
    assert.ok(Math.abs((await sidebar.boundingBox()).width-Number(directoryWidth))<1);
    await sidebar.locator(".settings-nav summary").click();
    await sidebar.getByRole("button",{name:"主题",exact:true}).click();
    for(const [folder,name,id] of [["workbench","清爽工作台","quiet-workbench"],["desktop","河畔桌面","river-desktop"],["cards","原野卡片","field-notes"]]){
      const input=page.locator('input[accept*=".zip"]');
      await input.setInputFiles(resolve("docs/public/examples/workspace-themes/"+folder+".zip"));
      const card=page.locator('.workspace-theme-library-item[data-layer="project"]').filter({hasText:name});
      await card.locator(".workspace-theme-use").click();
      if(folder==="workbench")await page.locator(".workspace-theme-scope-actions button").last().click();
      await frame.locator(`html[data-theme="${id}"]`).waitFor({state:"attached"});
      await page.locator('[data-surface="settings"][data-placed]').waitFor();
      await page.waitForFunction(()=>document.querySelector("iframe.workspace-frontend")?.inert &&
        document.querySelector('[data-surface="settings"]').clientHeight===document.querySelector(".workspace-desktop-stage").clientHeight);
      await page.getByRole("button",{name:"关闭设置",exact:true}).click();
      assert.equal(await frame.locator("body").evaluate(()=>window.pinory.t("name")),name);
      if (folder==="cards") {
        const body=frame.locator("body");
        assert.equal(await body.evaluate(()=>window.pinory.projects.list()[0]?.name),"Design");
        await frame.locator("nav button").filter({hasText:"策划助手"}).click();
        await frame.locator("nav button").filter({hasText:"整理项目进度"}).waitFor();
        const data=await body.evaluate(()=>window.pinory.snapshot());
        assert.equal(data.management,undefined);
        assert.equal(data.directory.items[0].canEdit,false);
        assert.equal(data.agents.find(a=>a.name==="策划助手").active,false);
        assert.ok(!JSON.stringify(data).includes("Private draft") && !JSON.stringify(data).includes("pinory-frontend-"));
        await body.evaluate(()=>{
          const p=window.pinory;
          const test=document.createElement("button");
          test.id="denied";
          test.textContent="Check scope";
          test.onclick=()=>p.sessions.rename(p.sessions.directory().owner,p.sessions.directory().items[0].id,"Rejected");
          const stop=p.subscribe((_,event)=>{
            if (event.type==="operation" && event.command==="sessions.rename") {
              test.dataset.ok=String(event.ok);
              stop();
            }
          });
          document.querySelector("header").append(test);
        });
        await frame.locator("#denied").click();
        await frame.locator('#denied[data-ok="false"]').waitFor();
        await frame.locator("#denied").evaluate(node=>node.remove());
        await frame.locator("#home").click();
        await frame.locator("nav button").filter({hasText:"整理下周的任务"}).waitFor();
      }
      await shot(folder);
      if(folder==="desktop"){
        const slider=frame.locator("input");
        await slider.focus();
        await Promise.all([page.waitForResponse(res=>res.url().includes("workspace-presentation/data")&&res.ok(),{timeout:5000}),
          slider.press("ArrowRight")]);
      }
      await frame.getByRole("button",{name:"设置",exact:true}).click();
      await page.locator('[data-surface="settings"][data-placed]').waitFor();
      assert.equal(await editor.inputValue(),"Private draft");
      assert.equal(await handle.evaluate(node=>node.isConnected),true);
    }
    const upload=page.locator('input[accept*=".zip"]');
    const starter=join(dir,"my-desk");
    await cp(resolve("sdk/theme/starter/theme"),starter,{recursive:true});
    await buildStarter(starter);
    await upload.setInputFiles({name:"my-desk.zip",mimeType:"application/zip",buffer:await packageTheme(starter)});
    await page.locator(".workspace-theme-library-item").filter({hasText:"我的工作台"}).locator(".workspace-theme-use").click();
    await frame.locator('html[data-theme="my-desk"]').waitFor({state:"attached"});
    await page.getByRole("button",{name:"关闭设置",exact:true}).click();
    await frame.locator('#pins [title="任务"]').click();
    await page.locator('[data-surface="applications"][data-placed] iframe').first().waitFor();
    assert.ok(await handle.evaluate(node=>node.isConnected));
    await frame.locator('.workbench-toolbar [title="对话"]').click();
    await editor.waitFor();
    assert.equal(await editor.inputValue(),"Private draft");
    await frame.locator('.workbench-toolbar [title="设置"]').click();
    await page.locator(".workspace-theme-library-item").first().waitFor();
    const reactPackage={name:"react.zip",mimeType:"application/zip",buffer:await reactTheme()};
    await upload.setInputFiles(reactPackage);
    await page.locator(".workspace-theme-library-item").filter({hasText:"JSX test"}).locator(".workspace-theme-use").click();
    await frame.locator('html[data-theme="jsx-test"]').waitFor({state:"attached"});
    await page.getByRole("button",{name:"关闭设置",exact:true}).click();
    await frame.getByRole("button",{name:"Count 0"}).click();
    await frame.getByRole("button",{name:"Count 1"}).waitFor();
    await editor.waitFor();
    assert.equal(await editor.inputValue(),"Private draft");
    const persistentEditor=await editor.elementHandle();
    await frame.getByText("My toolbar").click();
    await page.locator('[data-placed-view="conversation-body"]').waitFor();
    assert.equal(await page.locator(".chat-topbar").first().isVisible(),false);
    assert.ok(await frame.locator("body").evaluate(()=>window.pinory.system.status().brand.length>0));
    await frame.getByText("Transfer",{exact:true}).click();
    await page.getByRole("dialog",{name:"导入与导出会话"}).getByRole("button",{name:"取消"}).click();
    await frame.getByText("My toolbar").click();
    await page.locator('[data-placed-view="conversation"]').waitFor();
    assert.equal(await editor.inputValue(),"Private draft");
    await frame.getByRole("button",{name:"Split chat"}).click();
    for(const part of ["tools","history","composer"])
      await page.locator(`[data-placed-view="conversation-${part}"]`).waitFor();
    assert.ok(await persistentEditor.evaluate(node=>node.isConnected && node.offsetWidth>250));
    assert.equal(await editor.inputValue(),"Private draft");
    assert.equal(await frame.locator("body").evaluate(()=>JSON.stringify(window.pinory.snapshot()).includes("Private draft")),false);
    let catalogs=0;
    await page.route("**/api/capabilities?*",route=>{
      catalogs++;
      const skill={kind:"skill",id:"skill:example",skillName:"Sample skill",label:"Sample skill",description:"PRIVATE_CATALOG_DATA",
        pluginId:"sample",manualOnly:false,availability:"available",toolSets:["PRIVATE_TOOL_SET"]};
      return route.fulfill({json:{capabilities:[skill,{...skill,id:"plugin:example",kind:"plugin",label:"Duplicate plugin"}]}});
    });
    await frame.getByText("My toolbar").click();
    await page.locator('[data-placed-view="conversation-editor"]').waitFor();
    await page.locator('[data-placed-view="conversation-details"]').waitFor();
    await page.locator('[data-placed-view="conversation-editor"] .composer-footer').waitFor({state:"detached"});
    await page.locator('[data-placed-view="conversation-editor"] .voice-mode-button').waitFor();
    assert.ok(await persistentEditor.evaluate(node=>node.isConnected && node.offsetWidth>250));
    assert.equal(catalogs,0);
    await frame.locator("body").evaluate(()=>{
      const p=window.pinory;
      document.body.dataset.updated="no";
      const stop=p.watch(["capabilities"],()=>{ document.body.dataset.updated="yes"; stop(); });
    });
    await frame.getByText("Browse skills").click();
    await frame.locator('body[data-updated="yes"]').waitFor();
    const sample=frame.getByRole("button",{name:"Sample skill",exact:true});
    await sample.click();
    await frame.getByRole("button",{name:"Sample skill",pressed:true}).waitFor();
    assert.deepEqual(await frame.locator("body").evaluate(()=>{
      const p=window.pinory;
      return [p.capabilities.directory().items.length, /PRIVATE_|Private draft/.test(JSON.stringify(p.snapshot())),
        p.models.tools().length, p.apps.launcher()===undefined, p.settings.status().busy];
    }),[1,false,0,true,false]);
    await sample.click();
    await frame.getByRole("button",{name:"Sample skill",pressed:false}).waitFor();
    await frame.getByText("Hide skills").click();
    await sample.waitFor({state:"detached"});
    await frame.getByText("Browse skills").click();
    await sample.waitFor();
    assert.equal(catalogs,1);
    await frame.getByText("Hide skills").click();
    const [chooser]=await Promise.all([page.waitForEvent("filechooser",{timeout:5000}),frame.getByText("Choose image").click()]);
    assert.equal(await chooser.element().getAttribute("accept"),"image/*");
    await chooser.setFiles([]);
    await frame.getByText("Home screen").click();
    await page.locator(".home-screen-guide").waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".home-screen-guide").waitFor({state:"hidden"});
    await frame.getByText("My toolbar").click();
    await page.locator('[data-placed-view="conversation-composer"] .composer-footer .composer-tool-button').first().waitFor();
    assert.equal(await editor.inputValue(),"Private draft");
    await frame.getByRole("button",{name:"Split chat"}).click();
    await page.locator('[data-placed-view="conversation"]').waitFor();
    assert.ok(await persistentEditor.evaluate(node=>node.isConnected));
    await frame.getByRole("button",{name:"Custom settings"}).click();
    await page.locator('[data-placed-view="settings-content"]').waitFor();
    assert.equal(await settingsPane.locator("nav.settings-page-navigation").count(),0);
    assert.ok(await frame.locator("body").evaluate(()=>window.pinory.settings.pages().some(page=>page.id==="appearance" && page.active)));
    await frame.getByRole("button",{name:"Open account"}).click();
    await page.locator('[data-placed-view="settings"] nav.settings-page-navigation').waitFor();
    await settingsPane.getByRole("heading",{name:"账户信息",exact:true}).waitFor();
    assert.equal(await settingsPane.getByRole("heading",{name:"账户",exact:true}).count(),0);
    assert.equal(await page.locator("iframe.workspace-frontend").evaluate(node=>node.inert),true);
    await page.getByRole("button",{name:"关闭设置",exact:true}).click();
    await frame.getByRole("button",{name:"Settings",exact:true}).click();
    await page.locator('[data-surface="settings"][data-placed]').waitFor();
    const reactDocument=await frame.locator("body").elementHandle();
    for(const file of [resolve("docs/public/examples/workspace-themes/cards.zip"),reactPackage]) {
      page.once("dialog",dialog=>dialog.accept());
      const installed=page.waitForResponse(r=>r.url().includes("workspace-presentation")&&r.ok()&&
        r.request().headers()["content-type"]==="application/zip");
      await upload.setInputFiles(file);
      await installed;
      await page.getByText("已更新主题，项目布局已保留。",{exact:true}).waitFor();
      if(file!==reactPackage){
        assert.ok(await reactDocument.evaluate(node=>node.isConnected));
        await frame.getByRole("button",{name:"Count 1"}).waitFor();
      } else {
        await frame.getByRole("button",{name:"Count 0"}).waitFor();
        assert.equal(await editor.inputValue(),"Private draft");
        assert.ok(await handle.evaluate(node=>node.isConnected));
      }
    }
    const rejected=page.waitForResponse(r=>r.url().includes("workspace-presentation")&&r.request().method()==="POST"&&
      r.request().headers()["content-type"]==="application/json"&&r.request().postDataJSON().action==="reject");
    const temporary=await page.context().newPage();
    const resets=[];
    temporary.on("request",r=>{
      if(r.url().endsWith("/api/workspace-presentation")&&r.method()==="POST"&&
        ["reject","reset"].includes(r.postDataJSON()?.action)) resets.push(r.postDataJSON().action);
    });
    await temporary.route("**/api/workspace-presentation?*asset=main.js",route=>route.fulfill({status:503}),{times:1});
    await temporary.goto(page.url());
    const tempFrame=temporary.frameLocator("iframe.workspace-frontend").frameLocator("iframe");
    await tempFrame.locator("main [data-edge=middle]").waitFor({state:"attached"});
    await temporary.reload();
    await tempFrame.getByRole("button",{name:"Count 0"}).waitFor();
    assert.deepEqual(resets,[]);
    await temporary.close();
    await page.bringToFront();
    const broken=await themeZip({format:"pinory-workspace-theme",schemaVersion:4,id:"invalid-layout",name:"Invalid layout",frontend:testFrontend},[
      ["index.html",Buffer.from('<main data-pinory-view="conversation" style="height:50px"></main>'.repeat(2))],
      ["main.js",Buffer.from("window.pinory.ready()")]]);
    await page.locator('input[accept*=".zip"]').setInputFiles({name:"bad.zip",mimeType:"application/zip",buffer:broken});
    await page.locator(".workspace-theme-library-item").filter({hasText:"Invalid layout"}).locator(".workspace-theme-use").click();
    assert.ok((await rejected).ok());
    await frame.locator("main [data-edge=middle]").waitFor({state:"attached"});
    await page.getByRole("button",{name:"关闭设置",exact:true}).click();
    await frame.locator("body").evaluate(()=>new Promise(resolve=>{
      const p=window.pinory;
      if(p.snapshot().writable) return resolve();
      const stop=p.subscribe(s=>{if(s.writable){stop();resolve();}});
    }),undefined,{timeout:5000});
    await Promise.all([layoutSaved(),split.press("ArrowLeft")]);
    assert.equal(await editor.inputValue(),"Private draft");
    assert.ok(await handle.evaluate(node=>node.isConnected));
    if(!await sidebar.isVisible())await leftToggle.click();
    await sidebar.locator(".settings-nav summary").click();
    await sidebar.getByRole("button",{name:"主题",exact:true}).click();
    await settingsTab.waitFor();
    await appTab.click();
    await settingsPane.waitFor({state:"hidden"});
    await page.getByRole("button",{name:"关闭 任务",exact:true}).click();
    await settingsPane.waitFor();
    await settingsTab.waitFor();
    assert.ok(await settingsTab.evaluate(button=>button.getAttribute("aria-pressed")==="true"));
    await page.getByRole("button",{name:"关闭设置",exact:true}).click();
    await editor.waitFor();
    await browser.close();
    const pwa=await launch({width:390,height:844},true,true);
    await page.locator('[data-surface="conversation"][data-placed]').waitFor();
    await page.addStyleTag({content:":root { --ui-safe-top: 47px; --ui-safe-bottom: 34px; }"});
    await page.waitForFunction(()=>document.querySelector('[data-surface="conversation"]').getBoundingClientRect().y===47);
    await pwa.locator("#directory").tap();
    const launcher=pwa.getByRole("region",{name:"常用应用"});
    const launchGame=launcher.getByRole("button",{name:"打开 星环弹球",exact:true});
    if (!await launchGame.isVisible()) await launcher.getByRole("button",{name:"全部",exact:true}).tap();
    await launchGame.tap();
    const fullscreenGame=page.locator(".app-host.mobile-app-immersive iframe").first();
    await fullscreenGame.waitFor({timeout:25000});
    const gameHandle=await fullscreenGame.elementHandle();
    const canvas=fullscreenGame.contentFrame().locator("canvas").first();
    await canvas.waitFor();
    assert.deepEqual(await fullscreenGame.boundingBox(),{x:0,y:0,width:390,height:844});
    assert.equal(await pwa.locator(".workbench-toolbar").count(),0);
    assert.ok((await page.locator(".mobile-app-host-capsule").boundingBox()).y>=47);
    assert.ok(await canvas.evaluate(node=>{
      const pixels=node.getContext("2d").getImageData(0,0,node.width,node.height).data;
      return new Set(new Uint32Array(pixels.buffer)).size>10;
    }));
    await shot("web-app-fullscreen");
    await page.locator(".mobile-app-host-more").tap();
    await page.getByRole("menuitem",{name:"打开聊天 / Agent"}).tap();
    await page.locator('[data-placed-view="inspector-backdrop"]').waitFor();
    const immersiveChat=page.locator('[data-surface="conversation"][data-placed]');
    assert.equal((await immersiveChat.boundingBox()).x,48);
    assert.deepEqual(await fullscreenGame.boundingBox(),{x:0,y:0,width:390,height:844});
    const closeChat=page.getByRole("button",{name:"关闭会话",exact:true});
    assert.ok((await closeChat.boundingBox()).y>=47);
    await shot("web-app-fullscreen-chat");
    await closeChat.tap();
    await immersiveChat.waitFor({state:"hidden"});
    await landscape();
    await page.waitForFunction(()=>document.querySelector(".app-host.mobile-app-immersive iframe")?.clientWidth===844);
    assert.deepEqual(await fullscreenGame.boundingBox(),{x:0,y:0,width:844,height:390});
    const capsule=await page.locator(".mobile-app-host-capsule").boundingBox();
    assert.ok(capsule.x+capsule.width<=797);
    await shot("web-app-fullscreen-landscape");
    await rotatePhone({width:390,height:844},"--ui-safe-top:47px; --ui-safe-left:0px; --ui-safe-right:0px; --ui-safe-bottom:34px;");
    await page.waitForFunction(()=>document.querySelector(".app-host.mobile-app-immersive iframe")?.clientWidth===390);
    await page.locator(".mobile-app-host-more").tap();
    await page.getByRole("menuitem",{name:"返回工作区",exact:true}).tap();
    const inlineGame=page.locator("[data-app-surface][data-placed] iframe").first();
    await inlineGame.waitFor();
    assert.ok(await gameHandle.evaluate(node=>node.isConnected));
    await pwa.locator("#close").waitFor();
    assert.equal(await page.locator(".app-workspace-tabs:visible").count(),0);
    assert.ok(await pwa.locator("nav").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    const activeIcon=pwa.locator('#pins [aria-pressed="true"] img');
    await activeIcon.waitFor();
    const icon=await activeIcon.boundingBox();
    assert.equal(icon.width,32);
    assert.equal(icon.height,32);
    const activePin=await pwa.locator('#pins button[aria-pressed="true"]').boundingBox();
    assert.equal(activePin.y+activePin.height,844-20);
    const close=await pwa.locator("#close").boundingBox();
    assert.equal(close.y+close.height,844-20);
    assert.equal((await pwa.locator("#conversation").boundingBox()).x-close.x-close.width,5);
    await inlineGame.contentFrame().locator("canvas").first().waitFor();
    await shot("web-app");
    await rotatePhone({width:320,height:680},"--ui-safe-bottom:34px;");
    await page.waitForFunction(()=>document.querySelector("[data-app-surface][data-placed]")?.clientWidth===320);
    assert.ok(await pwa.locator("#pins").evaluate(node=>{
      node.scrollLeft=0;
      node.scrollLeft=node.scrollWidth;
      return node.scrollLeft>0 && node.lastElementChild.getBoundingClientRect().right<=node.getBoundingClientRect().right+1;
    }));
    await shot("web-app-pins");
    await rotatePhone({width:390,height:844},"--ui-safe-bottom:34px;");
    await page.waitForFunction(()=>document.querySelector("[data-app-surface][data-placed]")?.clientWidth===390);
    await pwa.locator("#conversation").tap();
    const chatDrawer=page.locator('[data-surface="conversation"][data-placed]');
    const draft=chatDrawer.locator(".composer-shell textarea").first();
    await draft.fill("Game notes");
    const chatBounds=await chatDrawer.boundingBox();
    assert.equal(chatBounds.x+chatBounds.width,390);
    assert.ok(chatBounds.x>=42);
    assert.ok(await inlineGame.isVisible());
    await shot("web-app-chat");
    await page.locator('[data-placed-view="inspector-backdrop"]').tap({position:{x:15,y:100}});
    await chatDrawer.waitFor({state:"hidden"});
    await pwa.locator("#conversation").tap();
    await draft.waitFor();
    assert.equal(await draft.inputValue(),"Game notes");
    await pwa.locator("#conversation").tap();
    await chatDrawer.waitFor({state:"hidden"});
    await inlineGame.waitFor();
    assert.ok(await gameHandle.evaluate(node=>node.isConnected));
    await pwa.locator("#directory").tap();
    await pwa.locator('.theme-directory').waitFor();
    await pwa.locator(".sidebar-close-button").tap();
    await pwa.locator('.theme-directory').waitFor({state:"hidden"});
    await inlineGame.waitFor();
    assert.ok(await gameHandle.evaluate(node=>node.isConnected && node.clientWidth>300));
    await pwa.locator("#close").tap();
    await inlineGame.waitFor({state:"detached"});
    await browser.close();
    // Match Chromium's native window to each device for sandboxed frame hit testing.
    const wide=await launch({width:1190,height:780},true,true);
    const sideChat=page.locator('[data-surface="conversation"][data-placed]');
    await sideChat.waitFor();
    await wide.locator("#pins").getByTitle("任务",{exact:true}).tap();
    const wideApp=page.locator('[data-surface="applications"][data-placed] iframe').first();
    await wideApp.waitFor({timeout:25000});
    const wideHandle=await wideApp.elementHandle();
    await wide.locator('#conversation[aria-pressed="true"]').tap();
    await sideChat.waitFor({state:"hidden"});
    await wide.locator('#conversation[aria-pressed="false"]').tap();
    await sideChat.waitFor();
    assert.ok(await wideHandle.evaluate(node=>node.isConnected && node.clientWidth>300));
    await browser.close();
    const phone=await launch({width:390,height:844},true);
    await phone.locator(".workbench-toolbar").waitFor();
    assert.ok(await phone.locator(".workbench-toolbar").evaluate(node=>node.scrollWidth<=node.clientWidth+1));
    await phone.locator("button#directory").tap();
    const phoneDirectory = phone.locator('.theme-directory');
    await phoneDirectory.waitFor();
    const phoneSplit = phoneDirectory.getByRole("separator", { name: "会话列表", exact: true });
    const phoneAppSectionToggle = phoneDirectory.locator(".apps-section-toggle");
    if (await phoneAppSectionToggle.getAttribute("aria-expanded") === "false") await phoneAppSectionToggle.tap();
    const phoneSplitBox = await phoneSplit.boundingBox();
    const touchX = phoneSplitBox.x + phoneSplitBox.width / 2, touchY = phoneSplitBox.y + phoneSplitBox.height / 2;
    const touchSession = await page.context().newCDPSession(page);
    try {
      await touchSession.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: touchX, y: touchY }] });
      await touchSession.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: touchX, y: touchY - 56 }] });
      await touchSession.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } finally { await touchSession.detach(); }
    assert.ok((await phoneSplit.boundingBox()).y < phoneSplitBox.y - 30);
    await shot("mobile-directory");
    await phone.locator(".sidebar-close-button").tap();
    await switchPhoneConversation(phone,sidebarTitle);
    const mobileEditor=page.locator(".composer-shell textarea").first();
    await mobileEditor.waitFor();
    await shot("mobile");
    assert.equal(await phone.locator("#toolbar-inspector:visible").count(),0,"The auxiliary shortcut is hidden while no App page is open");
    assert.ok((await mobileEditor.boundingBox()).width>150);
    await phone.locator("button#settings").tap();
    await page.locator('[data-surface="settings"][data-placed]').waitFor();
    const settingsNav=phone.getByRole("navigation",{name:"设置页面导航"});
    const menu=settingsNav.getByLabel("选择设置",{exact:true});
    if(await menu.isVisible())await menu.tap();
    await settingsNav.getByRole("button",{name:"主题",exact:true}).tap();
    await page.locator(".workspace-theme-library-item").filter({hasText:"元栖桌面"}).locator(".workspace-theme-use").tap();
    await phone.locator(".mobile .workbench-toolbar #close").waitFor();
    await page.getByRole("button",{name:"关闭设置",exact:true}).tap();
    await mobileEditor.waitFor();
    assert.equal(await phone.locator("article,#tasks").count(),0);
    await mobileEditor.fill("Mobile draft");
    assert.equal(await phone.locator("#toolbar-inspector:visible").count(),0,"The desktop theme also hides the shortcut on the conversation page");
    await phone.locator("#pins").getByTitle("任务",{exact:true}).tap();
    const tasks=page.locator(".workspace-app-view iframe").contentFrame();
    await tasks.getByRole("button",{name:"新建任务",exact:true}).waitFor();
    await tasks.getByText("暂无任务。",{exact:true}).first().waitFor();
    await phone.locator("#toolbar-inspector").waitFor({state:"visible"});
    await phone.locator("#toolbar-inspector").tap();
    await page.locator('[data-placed-view="inspector"]').waitFor();
    await phone.locator("#directory").tap();
    await page.locator('[data-placed-view="inspector"]').waitFor({state:"hidden"});
    await phone.locator(".sidebar-close-button").tap();
    assert.equal(await mobileEditor.inputValue(),"Mobile draft");
    assert.equal(await page.locator(".app-workspace-tabs:visible").count(),0);
    assert.equal(await phone.locator("#directory").innerText(),"会话列表");
    assert.equal(await phone.locator("#conversation").innerText(),"当前对话");
    assert.equal(await phone.locator("#apps,#settings").count(),0);
    await phone.locator("#close").waitFor();
    await shot("mobile-yuanqi");
    await phone.locator("#directory").tap();
    await phone.locator(".sidebar-close-button").tap();
    await tasks.getByRole("button",{name:"新建任务",exact:true}).waitFor();
    await phone.locator("#conversation").tap();
    await mobileEditor.waitFor();
    assert.equal(await mobileEditor.inputValue(),"Mobile draft");
    await phone.locator('#conversation[aria-expanded=true]').waitFor();
    await page.locator('[data-placed-view="inspector-backdrop"]').waitFor();
    await page.locator("[data-app-surface][data-placed] iframe").first().waitFor();
    await phone.locator("#conversation").tap();
    await mobileEditor.waitFor({state:"hidden"});
    await tasks.getByRole("button",{name:"新建任务",exact:true}).waitFor();
    await rotatePhone({width:320,height:680},"--ui-safe-bottom:0px");
    await page.waitForFunction(()=>document.querySelector('[data-app-surface][data-placed]')?.clientWidth===320);
    assert.ok((await phone.locator("#pins").boundingBox()).width>=52);
    assert.ok(await phone.locator(".workbench-toolbar").evaluate(node=>node.scrollWidth<=node.clientWidth+1));
    await shot("mobile-yuanqi-small");
    await rotatePhone({width:390,height:844},"--ui-safe-bottom:0px");
    await page.waitForFunction(()=>document.querySelector('[data-app-surface][data-placed]')?.clientWidth===390);
    await phone.locator("#directory").tap();
    const phoneApps=phone.getByRole("region",{name:"常用应用"});
    await phoneApps.getByRole("button",{name:"取消固定 任务",exact:true}).tap();
    const phoneGame=phoneApps.getByRole("button",{name:"打开 星环弹球",exact:true});
    if (!await phoneGame.isVisible()) await phoneApps.getByRole("button",{name:"全部",exact:true}).tap();
    await phoneGame.tap();
    const more=page.locator(".mobile-app-host-more:visible");
    await more.waitFor({timeout:25000});
    const game=await page.locator(".app-host.mobile-app-immersive:visible iframe").elementHandle();
    assert.deepEqual(await game.boundingBox(),{x:0,y:0,width:390,height:844});
    assert.equal(await phone.locator(".workbench-toolbar").count(),0);
    await more.tap();
    await page.getByRole("menuitem",{name:"打开聊天 / Agent"}).tap();
    await mobileEditor.waitFor();
    await page.locator('[data-placed-view="inspector-backdrop"]').waitFor();
    assert.equal((await page.locator('[data-surface="conversation"][data-placed]').boundingBox()).x,48);
    assert.equal(await mobileEditor.inputValue(),"Mobile draft");
    await shot("immersive-chat");
    await page.getByRole("button",{name:"关闭会话",exact:true}).tap();
    await more.waitFor();
    assert.ok(await game.evaluate(node=>node.isConnected && node.clientWidth>300));
    await more.tap();
    await page.getByRole("menuitem",{name:"返回工作区",exact:true}).tap();
    await phone.locator(".workbench-toolbar").waitFor();
    await page.waitForFunction(()=>document.querySelector(".app-host.mobile-app-immersive")===null);
    assert.ok(await game.evaluate(node=>node.isConnected));
    const backgroundTask=phone.locator("#pins").getByTitle("任务",{exact:true});
    await backgroundTask.tap();
    await phone.locator('#pins [aria-pressed="true"][title="任务"]').waitFor();
    assert.ok(await game.evaluate(node=>node.isConnected));
    await switchPhoneConversation(phone,"整理下周的任务");
    await phone.locator("#conversation").tap();
    await mobileEditor.waitFor({state:"hidden"});
    await phone.locator("#close").tap();
    await backgroundTask.waitFor({state:"detached"});
    assert.deepEqual(errors,[]);
  } catch(error) {
    t.diagnostic(log);
    if(page) {
      await shot("failed").catch(()=>{});
      for(const f of page.frames()) if (f.parentFrame()?.parentFrame()===page.mainFrame()) t.diagnostic(JSON.stringify(await f.evaluate(()=>{
        const {narrow,immersive,settings,sidebar,tabs,companion}=window.pinory.snapshot();
        return {narrow,immersive,settings,sidebar,tabs,companion,slots:[...document.querySelectorAll("[data-pinory-view]:not([hidden])")].map(n=>n.dataset.pinoryView)};
      }).catch(()=>null)));
      t.diagnostic((await page.locator("body").innerText().catch(() => "<page closed before diagnostics>")).slice(-650));
    }
    t.diagnostic(JSON.stringify(errors));
    throw error;
  }
}
