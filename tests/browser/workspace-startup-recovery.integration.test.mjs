import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { isolatedEnvironment, verificationBrowserLaunchOptions, verificationTemp } from "../verification/context.mjs";
import { ownerClient, saveVerificationLanguage } from "../verification/control-plane.mjs";
import { startVerificationServer } from "../verification/local-server.mjs";
import { pageZip as themeZip, testFrontend, wallpaperPng } from "../fixtures/workspace-theme.ts";

test("only explicit theme recovery resets settings; slow or failed startup stays at the original URL", { timeout: 150_000 }, async t => {
  const root = await mkdtemp(join(verificationTemp(), "pinory-entry-"));
  const server = await startVerificationServer(isolatedEnvironment(root)), { origin } = server;
  let browser;
  t.after(async () => { await browser?.close(); await server.close(); await rm(root, { recursive: true, force: true, maxRetries: 5 }); });
  const api = await ownerClient(origin), { user, session } = await (await api(origin + "/api/auth/status")).json();
  await saveVerificationLanguage(origin, api);
  const project = (await (await api(origin + "/api/projects")).json()).projects[0];
  const home = `/?projectId=${encodeURIComponent(project.id)}`;
  const sentinel = join(project.path, "recovery-test.txt"); await writeFile(sentinel, "preserve");
  const entry = (await (await fetch(origin + home)).text()).match(/<script\b[^>]*type="module"[^>]*src="([^"]+)"/)?.[1];
  assert.ok(entry, "production entry identified");
  const viewport = { width: 1100, height: 760 };
  browser = await chromium.launch(verificationBrowserLaunchOptions(viewport));
  const context = await browser.newContext({ locale: "en-US", viewport });
  await api.addBrowserSession(context);
  const page = await context.newPage(), actions = [], destinations = [];
  page.on("request", req => {
    if (req.isNavigationRequest() && req.frame() === page.mainFrame()) destinations.push(new URL(req.url()).pathname);
    if (new URL(req.url()).pathname === "/api/workspace-presentation" && req.method() === "POST")
      actions.push(req.postDataJSON()?.action);
  });
  const verifyDefault = async () => {
    await page.locator('main[data-workspace-preset="standard"]').waitFor();
    assert.equal(new URL(page.url()).searchParams.get("projectId"), project.id);
  };
  await page.goto(origin + home); await verifyDefault();
  const [own, peer] = [user.userId, "peer"].map(u => `pinory.workspace.personal.v1:${encodeURIComponent(u)}:${project.id}`);
  const otherProject = `${own}-other`;
  await page.evaluate(key => localStorage.setItem(key, "other-layout"), otherProject);
  const device = await page.evaluate(() => localStorage.getItem("pinory.workspace.device"));
  const post = async body => {
    const response = await api(origin + "/api/workspace-presentation", {method:"POST", headers:{ "Content-Type":"application/json",
      "X-Pinory-Session": session.id, "X-Pinory-Workspace-Device": device, "X-Pinory-Workspace-Project": project.id }, body:JSON.stringify(body)});
    assert.equal(response.status,200); return response.json();
  };
  const desktop = async () => {
    const { revision } = await post({action:"boot"});
    await post({action:"activate", revision, preset:"desktop", scope:"project"});
    await page.reload();
    await page.locator('main[data-workspace-preset="desktop"]').waitFor();
    await page.evaluate(([a,b]) => { localStorage.setItem(a,"{"); localStorage.setItem(b,"preserve"); }, [own,peer]);
    actions.length = destinations.length = 0;
  };
  const assertReset = async () => {
    assert.deepEqual(actions.filter(s => s === "reset"), ["reset"]);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), otherProject), "other-layout");
    assert.deepEqual(await page.evaluate(([a,b]) => [localStorage.getItem(a),localStorage.getItem(b)], [own,peer]), [null,"preserve"]);
  };
  await desktop();
  // A followed external link is not a request from the user to change their settings.
  await page.route("http://outside.invalid/", route => route.fulfill({ contentType: "text/html",
    body: `<a rel="noreferrer" href="${origin}/safe-mode">open</a>` }));
  await page.goto("http://outside.invalid/"); await page.getByRole("link").click();
  await page.getByRole("button", {name:"恢复默认主题"}).waitFor();
  assert.ok(!actions.includes("reset"));
  await page.goto(origin + "/safe-mode" + home.slice(1), { waitUntil: "commit" });
  await verifyDefault(); await assertReset();

  await desktop();
  // An interrupted entry should recover on its own, without touching layout or routing.
  await page.route("**" + entry, route => route.abort(), { times: 1 });
  await page.reload({waitUntil:"commit"});
  await page.locator('main[data-workspace-preset="desktop"]').waitFor();
  assert.equal(page.url(), origin + home);
  assert.deepEqual(destinations, ["/", "/"]);
  assert.deepEqual(actions.filter(a => a === "reset" || a === "reject"), []);
  await desktop();
  // Activate without reloading: a successful render would consume the receipt.
  const selected = await post({action:"activate", revision:(await post({action:"boot"})).revision,
    preset:"desktop", scope:"project"});
  assert.equal(selected.kind, "saved");
  assert.ok(selected.token, "project theme activation must remain pending until the frontend confirms it");
  // A second failed download must stop at manual retry, not start a reload loop.
  await page.route("**" + entry, route => route.abort(), { times: 2 });
  await page.reload({waitUntil:"commit"});
  const retryEntry = page.locator("[data-boot-retry]");
  await retryEntry.waitFor();
  assert.equal(page.url(), origin + home);
  assert.deepEqual(destinations, ["/", "/"]);
  assert.deepEqual(await page.evaluate(([a,b]) => [localStorage.getItem(a),localStorage.getItem(b)], [own,peer]), ["{","preserve"]);
  const isReceipt = req => new URL(req.url()).pathname === "/api/workspace-presentation" &&
    req.method() === "POST" && req.postDataJSON()?.action === "finish" && req.postDataJSON().token === selected.token;
  const failedFinish = page.waitForResponse(r => isReceipt(r.request()));
  await page.route("**/api/workspace-presentation", route => isReceipt(route.request())
    ? route.fulfill({status:503, json:{error:"temporarily unavailable"}}) : route.continue());
  await retryEntry.click();
  await page.locator('main[data-workspace-preset="desktop"]').waitFor();
  assert.equal((await failedFinish).status(), 503);
  await page.unroute("**/api/workspace-presentation");
  assert.deepEqual(actions.filter(a => a === "reset" || a === "reject"), []);
  assert.equal((await post({action:"boot"})).revision, selected.revision);
  assert.equal(await readFile(sentinel,"utf8"),"preserve");

  const held = Promise.withResolvers(), resume = Promise.withResolvers();
  const authHeld = Promise.withResolvers(), resumeAuth = Promise.withResolvers();
  const projectHeld = Promise.withResolvers(), resumeProject = Promise.withResolvers();
  await page.waitForFunction(() => document.documentElement.lang === "zh-CN");
  await page.route("**" + entry, async route => { held.resolve(); await resume.promise; await route.continue(); }, { times: 1 });
  await page.route("**/api/auth/status", async route => { authHeld.resolve(); await resumeAuth.promise; await route.continue(); }, { times: 1 });
  await page.route("**/api/bootstrap*", async route => { projectHeld.resolve(); await resumeProject.promise; await route.continue(); }, { times: 1 });
  await page.reload({waitUntil:"commit"}); await held.promise;
  const icon = page.locator(".boot-screen img");
  const bootPosition = () => icon.evaluate(img => {
    const { x, y } = img.getBoundingClientRect();
    return [x, y, img.nextElementSibling.getBoundingClientRect().y];
  });
  try {
    await icon.waitFor();
    await page.locator("[data-boot-message]").filter({ hasText: /^正在打开 Pinory…$/ }).waitFor();
    const initialPosition = await bootPosition();
    assert.equal(await page.locator(".boot-screen").getByRole("link").count(), 0);
    if (process.env.PINORY_STORAGE_SCREENSHOTS) {
      await mkdir(process.env.PINORY_STORAGE_SCREENSHOTS, {recursive:true});
      // The main module is intentionally held, so the document's fonts.ready
      // (which Playwright screenshots wait for) can stay pending until we release it.
      await page.locator(".boot-screen img").evaluate(img => img.decode());
      const cdp = await context.newCDPSession(page);
      try {
        const { data } = await cdp.send("Page.captureScreenshot", {format:"png"});
        await writeFile(join(process.env.PINORY_STORAGE_SCREENSHOTS,"pinory-boot.png"), Buffer.from(data,"base64"));
      } finally { await cdp.detach(); }
    }
    resume.resolve(); await authHeld.promise;
    await page.getByText("正在检查登录状态...", { exact: true }).waitFor();
    assert.deepEqual(await bootPosition(), initialPosition, "React sign-in checking does not move the startup icon or text");
    resumeAuth.resolve(); await projectHeld.promise;
    await page.getByText("正在加载工作区…", { exact: true }).waitFor();
    assert.deepEqual(await bootPosition(), initialPosition, "workspace loading keeps the same position");
  } finally { resume.resolve(); resumeAuth.resolve(); resumeProject.resolve(); }
  await page.locator('main[data-workspace-preset="desktop"]').waitFor();

  // An anonymous tab, including a browser with remembered layout keys, must stay at login.
  await desktop();
  const expected = await post({action:"boot"});
  const anon = await browser.newContext({locale:"zh-CN"});
  const guest = await anon.newPage(), attempted = [];
  guest.on("request", req => { if (new URL(req.url()).pathname === "/api/workspace-presentation") attempted.push(req.method()); });
  const slowEntry = Promise.withResolvers(), releaseEntry = Promise.withResolvers();
  await guest.route("**" + entry, async route => { slowEntry.resolve(); await releaseEntry.promise; await route.continue(); }, {times:1});
  await guest.goto(origin + home, {waitUntil:"commit"});
  await slowEntry.promise;
  try {
    await guest.locator("[data-boot-retry]").waitFor({timeout:25_000});
    assert.equal(guest.url(), origin + home);
    assert.deepEqual(attempted, []);
  } finally { releaseEntry.resolve(); }
  await guest.locator('.auth-card button[type="submit"]').waitFor();
  assert.equal(guest.url(), origin + home);
  await guest.goto(origin + "/safe-mode");
  await guest.locator('.auth-card button[type="submit"]').waitFor();
  assert.deepEqual(attempted, []);
  const noLogin = await guest.request.post(origin+"/api/workspace-presentation", {data:{action:"reset"},
    headers:{"X-Pinory-Session":session.id,"X-Pinory-Workspace-Device":device}});
  assert.equal(noLogin.status(),401);
  await guest.locator('[name=username]').fill("test-owner");
  await guest.locator('[name=password]').fill("temporary test password");
  await guest.locator('.auth-card button[type="submit"]').click();
  await guest.getByRole("button",{name:"恢复默认主题"}).waitFor();
  assert.deepEqual(attempted, [], "logging in later does not carry over an anonymous reset");
  await anon.close();

  // The page passed its status check, but its login was revoked before its reset reached the server.
  const stale = await browser.newContext({locale:"zh-CN"});
  const login = await stale.request.post(origin+"/api/auth/login", {data:{username:"test-owner",password:"temporary test password"}});
  assert.equal(login.status(),200);
  const staleId = (await (await stale.request.get(origin+"/api/auth/status")).json()).session.id;
  assert.notEqual(staleId,session.id);
  const latePage = await stale.newPage(), reached = Promise.withResolvers(), release = Promise.withResolvers();
  await latePage.addInitScript(([d,a]) => { localStorage.setItem("pinory.workspace.device",d); localStorage.setItem(a,"preserve"); }, [device,own]);
  await latePage.route("**/api/workspace-presentation", async route => { reached.resolve(); await release.promise; await route.continue(); });
  const refused = latePage.waitForResponse(res => new URL(res.url()).pathname === "/api/workspace-presentation");
  await latePage.goto(origin + "/safe-mode" + home.slice(1), {waitUntil:"commit"}); await reached.promise;
  try {
    const revoke = await api(origin+"/api/auth/sessions/revoke",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({sessionId:staleId})});
    assert.equal(revoke.status,200);
  } finally { release.resolve(); }
  assert.equal((await refused).status(),401);
  await latePage.getByRole("button",{name:"登录",exact:true}).waitFor();
  assert.equal(await latePage.evaluate(key=>localStorage.getItem(key),own),"preserve");
  assert.equal((await post({action:"boot"})).revision,expected.revision);
  await stale.close();

  const image = "assets/wall.png";
  const theme = { format:"pinory-workspace-theme", schemaVersion: 4, id:"recovery-fixture", name:"Recovery fixture",
    frontend:testFrontend, wide:{wallpaper:image} };
  const pkg = await api(origin + "/api/workspace-presentation", { method:"POST", headers:{
    "Content-Type":"application/zip", "X-Pinory-Session":session.id, "X-Pinory-Workspace-Device":device,
    "X-Pinory-Workspace-Project":project.id
  }, body:await themeZip(theme, [[image,wallpaperPng([40,50,60])]]) });
  assert.equal(pkg.status,200,await pkg.clone().text());
  const { installed:key } = await pkg.json();
  const custom = await post({action:"activate", revision:expected.revision, preset:"standard", themeKey:key, scope:"project"});
  const asset = url => url.searchParams.get("asset") === image;
  const temporarilyUnavailable = page.waitForResponse(r => asset(new URL(r.url())) && r.status() === 503);
  await page.route(asset, route => route.fulfill({status:503, body:"offline"}), {times:1});
  actions.length = destinations.length = 0;
  await page.reload(); await temporarilyUnavailable;
  await page.reload();
  await page.locator("main[data-workspace-wallpaper]").waitFor();
  assert.equal((await post({action:"boot"})).revision, custom.revision);
  const rejection = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/workspace-presentation"
    && r.request().postDataJSON()?.action === "reject");
  await page.route(asset, route => route.fulfill({status:404, json:{error:"missing asset"}}), {times:1});
  await page.reload();
  assert.equal((await rejection).status(),200);
  await verifyDefault();
  assert.equal((await post({action:"boot"})).kind,"default");
  assert.deepEqual(actions.filter(a => a === "reject" || a === "reset"), ["reject"]);
  assert.ok(!destinations.includes("/safe-mode"));
});
