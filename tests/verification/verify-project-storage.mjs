import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { isolatedEnvironment, verificationBrowserLaunchOptions } from "./context.mjs";
import { ownerClient } from "./control-plane.mjs";
import { startVerificationServer } from "./local-server.mjs";

const root = await mkdtemp(join(tmpdir(), "pinory-storage-ui-"));
const env = isolatedEnvironment(root);
const server = await startVerificationServer(env), { origin } = server;
let browser;
try {
  const client = await ownerClient(origin);
  const project = (await (await client(origin + "/api/projects")).json()).projects[0];
  await mkdir(join(project.path, "Attachments"), { recursive: true });
  await writeFile(join(project.path, "Attachments/photo"), Buffer.alloc(4096));
  const data = join(project.path, ".pi/data/skill.storage-demo"), code = join(project.path, ".pi/skills/storage-demo");
  const slot = createHash("sha256").update(JSON.stringify(["skill","storage-demo"])).digest("hex").slice(0,32);
  const deps = join(project.path,".pi/dependencies",slot), theme = join(project.path,".pi/data/theme.desktop");
  const sharedData = join(project.path,".pi/data/app.pinory-files");
  for (const path of [data,code,deps,theme,sharedData]) await mkdir(path,{recursive:true});
  await writeFile(join(code,"SKILL.md"),"---\nname: storage-demo\ndescription: Verification\n---\nExample");
  await writeFile(join(data,"data"),Buffer.alloc(2048)); await writeFile(join(deps,"package"),Buffer.alloc(1024));
  await writeFile(join(theme,"state.json"),"{}"); await writeFile(join(project.path,".pi/undefined.json"),"unknown");
  await writeFile(join(sharedData,"storage-check"),"project-only");
  for (let n = 1; n <= 16; n++) {
    const name = `sample-${String(n).padStart(2, "0")}`, path = join(project.path, ".pi/skills", name);
    await mkdir(path, { recursive: true });
    await writeFile(join(path, "SKILL.md"), `---\nname: ${name}\ndescription: Verify window overflow\n---\n`);
  }
  const route = `/api/workspace/storage?projectId=${encodeURIComponent(project.id)}`;
  const clearBody = {projectId:project.id, kind:"skill", id:"storage-demo", action:"clear", confirm:true, part:"data"};
  const post = (body, clientFn=client, headers={}) => clientFn(origin+"/api/workspace/storage", {method:"POST", headers:{"content-type":"application/json",...headers},body:JSON.stringify(body)});
  assert.ok((await fetch(origin + route)).status >= 400);
  assert.ok((await client(origin + "/api/workspace/storage?projectId=unknown-project")).status >= 400);
  const viewport = { width: 1365, height: 900 };
  browser = await chromium.launch({...verificationBrowserLaunchOptions(viewport), ignoreDefaultArgs: ["--hide-scrollbars"]});
  const page = await browser.newPage({ viewport, locale: "zh-CN" });
  await client.addBrowserSession(page.context());
  const storageRequests = [];
  page.on("request", req => { if (req.url().includes("/api/workspace/storage?")) storageRequests.push(req.url()); });
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.locator(".settings-nav summary").click();
  assert.equal(storageRequests.length, 0);
  await page.locator(".settings-nav").getByRole("button", { name: "项目存储", exact: true }).click();
  const panel = page.locator(".project-storage");
  await panel.getByText("项目文件", { exact: true }).waitFor();
  assert.equal(await panel.getByText("附件", { exact: true }).count(), 0);
  assert.doesNotMatch(await panel.innerText(), /总额度/);
  const time = await panel.locator("time").getAttribute("datetime");
  const saved = (await (await client(origin + route)).json()).storage;
  assert.equal(saved.breakdown.bytes.files, 4096);
  assert.equal(Object.hasOwn(saved.breakdown.bytes, "attachments"), false);
  assert.match(await panel.locator("dl > div").filter({has:page.getByText("项目文件", {exact:true})}).innerText(), /4 KiB/);
  assert.equal(new Date(saved.breakdown.measuredAt).toISOString(), time);
  assert.equal(saved.updating, false);
  assert.equal(await panel.locator("header button").isDisabled(), true);
  assert.ok(saved.canClear); assert.ok(saved.breakdown.unknown.examples.includes(".pi/undefined.json"));
  const pkg = saved.breakdown.packages.find(p=>p.id==="storage-demo");
  assert.equal(pkg.dataBytes,2048); assert.equal(pkg.dependencyBytes,1024); assert.equal(pkg.programBytes,(await stat(join(code,"SKILL.md"))).size);
  const shared=saved.breakdown.packages.find(p=>p.kind==="app"&&p.id==="pinory-files"); assert.equal(shared.programBytes,0); assert.equal(shared.sharedProgram,true);
  for (const invalid of [{part:"program"},{id:"../../elsewhere"},{targetPath:code},{confirm:false}])
    assert.ok((await post({...clearBody,...invalid})).status>=400);
  assert.ok((await post(clearBody,client,{origin:"https://unrelated.invalid"})).status>=400);
  const { openControlPlane } = await import("../../build/server/control-plane.js");
  const plane=openControlPlane(join(env.PINORY_HOME,".pi/pinory/control.sqlite"));
  try {
    for(const [who, ids, owns, expected] of [["member",[project.id],[],403],["foreign",[],[],404],["project-owner",[project.id],[project.id],200]]) {
      const auth=plane.identity.createExternalSession({userId:who,username:who,issuer:"https://test.invalid",subject:who,projectIds:ids,ownedProjectIds:owns},()=>"test");
      const external=(url,init)=>fetch(url,{...init,headers:{...init?.headers,cookie:`${client.cookie.split("=")[0]}=${auth.token}`}});
      const response=await post({...clearBody,kind:"theme",id:"desktop"},external);
      assert.equal(response.status,expected, `${who}: ${await response.text()}`);
    }
  } finally {plane.database.close();}
  // A reset by a second session invalidated the old snapshot.
  await client(origin+route); await client(origin+route+"&mode=wait");
  const row=panel.locator(".storage-packages details").filter({has:page.locator("summary b",{hasText:"storage-demo"})});
  await row.locator("summary").click();
  await row.getByRole("button",{name:"清除数据",exact:true}).click(); await row.getByRole("button",{name:"取消",exact:true}).click();
  await stat(join(data,"data"));
  await row.getByRole("button",{name:"清理依赖",exact:true}).click(); await row.getByRole("button",{name:"确认清理",exact:true}).click();
  await panel.getByText(saved.breakdown.volumeUnavailable
    ? /storage-demo · 已清理本机目录中的依赖/ : "storage-demo · 已完成清理").waitFor();
  await assert.rejects(stat(deps),{code:"ENOENT"}); await stat(join(data,"data"));
  await row.getByRole("button",{name:"清除数据",exact:true}).click(); await row.getByRole("button",{name:"确认清理",exact:true}).click();
  await row.getByRole("button",{name:"清除数据",exact:true}).waitFor({state:"detached"});
  await assert.rejects(stat(data),{code:"ENOENT"}); await assert.rejects(stat(theme),{code:"ENOENT"}); await stat(join(code,"SKILL.md"));
  await client(origin+route); await client(origin+route+"&mode=wait");
  const sharedClear=await post({...clearBody,kind:"app",id:"pinory-files"}); assert.equal(sharedClear.status,200,await sharedClear.text());
  await assert.rejects(stat(join(sharedData,"storage-check")),{code:"ENOENT"}); await stat(new URL("../../resources/apps/pinory-files/app.json",import.meta.url));
  assert.equal((await stat(join(project.path,"Attachments/photo"))).size,4096);

  // Exercise the desktop theme's actual floating Settings window, not just a full-page panel.
  const device = await page.evaluate(() => localStorage.getItem("pinory.workspace.device"));
  const { session } = await (await client(origin + "/api/auth/status")).json();
  const presentation = body => client(origin + "/api/workspace-presentation", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Pinory-Session": session.id, "X-Pinory-Workspace-Device": device },
    body: JSON.stringify(body) });
  const { revision } = await (await presentation({ action: "boot" })).json();
  assert.equal((await presentation({ action: "activate", preset: "desktop", revision })).status, 200);
  await page.reload();
  await page.getByRole("group", { name: "桌面任务栏" }).getByRole("button", { name: "设置", exact: true }).click();
  const nav = page.getByRole("navigation", { name: "设置页面导航" });
  await nav.waitFor();
  const menu = nav.getByLabel("选择设置", { exact: true });
  if (await menu.isVisible()) await menu.click();
  await nav.getByRole("button", { name: "项目存储", exact: true }).waitFor();
  const labels = await nav.getByRole("button").evaluateAll(els => els.map(el => (el.getAttribute("aria-label") || el.textContent).trim()));
  assert.ok(labels.indexOf("项目存储") >= 0, JSON.stringify(labels));
  assert.equal(labels[labels.indexOf("项目存储") + 1], "打开方式");
  await nav.getByRole("button", { name: "项目存储", exact: true }).click();
  await panel.locator(".storage-unknown").waitFor();
  const body = page.locator(".storage-settings-dialog > .settings-page-body");
  const header = page.locator(".storage-settings-dialog .settings-page-header");
  const screenshots = process.env.PINORY_STORAGE_SCREENSHOTS;
  if (screenshots) await mkdir(screenshots, { recursive: true });
  for (const view of [viewport, { width: 1024, height: 650 }]) {
    await page.setViewportSize(view);
    await body.evaluate(el => el.scrollTop = 0);
    const before = await header.boundingBox();
    const metrics = await body.evaluate(el => [el.clientHeight, el.scrollHeight, el.clientWidth, el.scrollWidth, getComputedStyle(el).overflowY]);
    assert.equal(metrics[4], "auto"); assert.ok(metrics[0] > 0 && metrics[1] > metrics[0]);
    assert.equal(metrics[2], metrics[3], "no horizontal overflow");
    if (screenshots) await page.screenshot({path: resolve(screenshots, `project-storage-${view.width}.png`)});
    await body.hover(); await page.mouse.wheel(0, 4000);
    await page.waitForFunction(el => el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 2, await body.elementHandle());
    assert.ok(Math.abs((await header.boundingBox()).y - before.y) < 1);
    const last = panel.locator(".storage-unknown summary");
    await last.focus(); await last.press("Enter");
    await panel.getByText(".pi/undefined.json", {exact:true}).waitFor();
    await last.press("Enter");
    console.log(`PASS desktop ${view.width}x${view.height}: ${metrics[1]} px of content scrolls inside ${metrics[0]} px; header stays visible and the last row opens.`);
  }
  console.log("PASS: cached project-only breakdown, real browser cancel/clear dependencies and data, programs preserved, malformed/foreign/member requests denied, external owner reset theme.");
} finally {
  await browser?.close();
  await server.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
