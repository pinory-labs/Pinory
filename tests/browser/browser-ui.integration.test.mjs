import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { build } from "esbuild";
import { chromium } from "playwright";
import { WebSocketServer } from "ws";
import { checkAppValue } from "../../app/core/apps/validation.ts";
import { verificationBrowserExecutable, verificationTemp } from "../verification/context.mjs";

test("browser settings use the correct account scope, detect only on demand, and noVNC handles fast sockets", { timeout: 60000 }, async () => {
  const root = mkdtempSync(join(verificationTemp(), "browser-ui-"));
  const workspace = resolve(import.meta.dirname, "../..").replaceAll("\\", "/");
  const appUi = `${workspace}/resources/apps/pinory-browser/ui`;
  const requests = [], errors = [], sockets = new Set();
  const accountSchema = JSON.parse(readFileSync(join(workspace, "resources/apps/pinory-browser/tools.json"), "utf8")).find(tool => tool.name === "account_save").inputSchema;
  const globalAccount = { id: "default", accountScope: "global", mode: "fingerprint", fingerprintSeed: 127041, profileName: "keep-profile", proxyRef: "KEEP_PROXY", timezone: "Asia/Shanghai", locale: "zh-CN" };
  let globalWritable = false, browser, chromiumReady = false, rejectOpen = false;
  const agent = { session: "agent-id", sessionName: "manual" }, manual = { session: "manual-id", sessionName: "manual" };
  let panelState = { runtimes: [], tabs: [], view: null };
  await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
    import Browser from '${workspace}/resources/apps/pinory-browser/ui/Browser.tsx';
    import {installBrowserClient} from '${workspace}/resources/apps/pinory-browser/ui/client.ts';
    import {BrowserDisplayConnection} from '${workspace}/resources/apps/pinory-browser/ui/display-connection.mjs';
    import RFB from '@novnc/novnc';
    installBrowserClient({httpUrl:()=>'/browser',withLoading:fn=>fn()});
    createRoot(document.getElementById('app')).render(React.createElement(Browser,{projectId:'fixture'}));
    window.socketProbe=async kind=>{const target=document.createElement('div');document.body.append(target);const states=[];
      const c=new BrowserDisplayConnection({target:()=>target,ticket:async()=>kind,url:()=>location.origin.replace('http','ws')+'/rfb/'+kind,
        load:async()=>RFB,ready:client=>{client.viewOnly=true;client.addEventListener('connect',()=>states.push('connected'));},error:e=>states.push(e)});
      await c.connect(kind); await new Promise(r=>setTimeout(r,500));c.dispose();target.remove();return states;};`,
    resolveDir: appUi, loader: "tsx" }, alias: Object.fromEntries(["react", "react-dom", "mobx", "mobx-react-lite"]
      .map(name => [name, `${appUi}/node_modules/${name}`])),
    outfile: join(root, "entry.js"), bundle: true, format: "esm", platform: "browser", jsx: "automatic", logLevel: "silent" });
  const wss = new WebSocketServer({ noServer: true });
  wss.on("connection", (ws, request) => {
    sockets.add(ws); ws.once("close", () => sockets.delete(ws));
    if (request.url.endsWith("reject")) { ws.close(1012, "display-closed"); return; }
    ws.send(Buffer.from("RFB 003.008\n"));
    let stage = 0, buffered = Buffer.alloc(0);
    ws.on("message", data => {
      buffered = Buffer.concat([buffered, Buffer.from(data)]);
      if (stage === 0 && buffered.length >= 12) { buffered = buffered.subarray(12); stage = 1; ws.send(Buffer.from([1, 1])); }
      if (stage === 1 && buffered.length >= 1) { buffered = buffered.subarray(1); stage = 2; ws.send(Buffer.alloc(4)); }
      if (stage === 2 && buffered.length >= 1) {
        buffered = Buffer.alloc(0); stage = 3;
        const init = Buffer.alloc(28); init.writeUInt16BE(64, 0); init.writeUInt16BE(48, 2);
        init.set([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0], 4);
        init.writeUInt32BE(4, 20); init.write("Test", 24); ws.send(init);
      }
    });
  });
  const server = createServer(async (request, response) => {
    if (request.url === "/browser") {
      let text = ""; for await (const data of request) text += data;
      const body = JSON.parse(text); requests.push(body);
      if (body.name === "account_save") {
        try { checkAppValue(body.arguments, accountSchema); }
        catch { response.writeHead(400, { "content-type": "application/json" }); response.end('{"error":"Invalid account settings"}'); return; }
      }
      if (body.action === "open_manual") {
        if (rejectOpen) { response.writeHead(400, { "content-type": "application/json" }); response.end('{"error":"fixture unavailable"}'); return; }
        panelState = { session: manual.session, runtimes: [agent, manual], tabs: [{ id: "A", title: "Current", active: true }, { id: "B", title: "Background" }], view: { url: body.payload.url }, lease: { heldByCurrentPanel: true, epoch: 1 } };
      }
      if (body.action === "close_tab") panelState.tabs = panelState.tabs.filter(tab => tab.id !== body.payload.targetId);
      if (body.action === "exit_manual") panelState = { session: agent.session, runtimes: [agent], tabs: [{ id: "C", title: "Agent", active: true }], view: { url: "https://agent.test/" }, lease: { heldByCurrentPanel: false } };
      const value = body.action === "tool" ? { isError: false, structuredContent: body.name === "account_list" ? { items: [globalAccount] }
        : body.name === "browser_environment" ? { platform: "linux", arch: "x64", accountCapabilities: { globalReadable: true, globalWritable }, runtimeCapabilities: { canInstall: globalWritable },
          managedChromium: { available: chromiumReady, supported: true, browserVersion: chromiumReady ? "157.0.8103.50" : undefined, installedVersions: chromiumReady ? ["157.0.8103.50"] : [] },
          fingerprintChromium: { available: true, version: "150.0.7871.186", availableVersion: "150.0.7871.186" } }
          : body.name === "account_save" ? body.arguments : {} }
        : { viewerId: "fixture-viewer", manualSession: manual.session, ...panelState };
      response.setHeader("content-type", "application/json"); response.end(JSON.stringify(value)); return;
    }
    if (request.url === "/entry.js" || request.url === "/entry.css") {
      response.setHeader("content-type", request.url.endsWith("js") ? "text/javascript" : "text/css"); response.end(readFileSync(join(root, request.url.slice(1)))); return;
    }
    response.setHeader("content-type", "text/html"); response.end('<style>html,body,#app{height:100%;margin:0}*{box-sizing:border-box}</style><link rel="stylesheet" href="/entry.css"><div id="app"></div><script type="module" src="/entry.js"></script>');
  });
  server.on("upgrade", (request, socket, head) => wss.handleUpgrade(request, socket, head, ws => wss.emit("connection", ws, request)));
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await chromium.launch({ executablePath: verificationBrowserExecutable(), headless: true });
    const page = await browser.newPage({ viewport: { width: 1024, height: 900 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const address = page.getByRole("textbox", { name: "网页地址" });
    await address.fill("example.test");
    assert.ok(!requests.some(r => r.action === "open_manual" || r.action === "tool"));
    rejectOpen = true;
    await address.press("Enter");
    await page.getByRole("alert").getByText("fixture unavailable").waitFor();
    assert.equal(await address.inputValue(), "example.test");
    rejectOpen = false;
    await address.press("Enter");
    const exit = page.getByRole("button", { name: "退出浏览器" });
    await exit.waitFor();
    assert.equal(await address.inputValue(), "https://example.test/");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "关闭标签页：Background" }).click();
    await page.getByRole("button", { name: "Background", exact: true }).waitFor({ state: "detached" });
    assert.deepEqual(requests.find(r => r.action === "close_tab").payload, { targetId: "B", expectedSession: manual.session });
    assert.equal(requests.filter(r => r.action === "switch_tab").length, 0);
    assert.equal(await page.getByRole("button", { name: "Current", exact: true }).getAttribute("aria-pressed"), "true");
    await page.getByRole("button", { name: "关闭标签页：Current" }).click();
    await page.getByRole("button", { name: "Agent", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: /^关闭标签页：/ }).count(), 0);
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.getByRole("button", { name: "手动浏览" }).click();
    assert.equal(await exit.count(), 0, "a same-name Agent session is never offered Quit");
    assert.equal(await address.inputValue(), "");
    assert.equal(requests.filter(r => r.action === "exit_manual").length, 1);
    panelState = { session: null, runtimes: [], tabs: [], view: null };
    await page.reload();
    await page.getByRole("button", { name: "选择浏览器", exact: true }).click();
    await page.getByText("此全局账号可正常使用。", { exact: false }).waitFor();
    assert.equal(await page.getByRole("button", { name: "保存", exact: true }).isDisabled(), true);
    assert.equal(await page.getByLabel("使用哪个浏览器").isDisabled(), true);
    assert.equal(requests.filter(r => r.name === "account_list").length, 1);
    const before = requests.length;
    await page.getByRole("button", { name: "探测当前浏览器环境", exact: true }).click();
    assert.equal(requests.length, before, "detection must not call a backend");
    assert.equal(await page.getByRole("button", { name: "应用到当前账号草稿" }).isDisabled(), true);
    await page.getByRole("button", { name: "新建", exact: true }).click();
    await page.getByLabel("使用哪个浏览器").selectOption("chrome");
    assert.equal(await page.getByRole("button", { name: "安装稳定版浏览器", exact: true }).isDisabled(), true);
    await page.getByLabel("使用哪个浏览器").selectOption("fingerprint");
    assert.equal(await page.getByLabel("保存位置").locator("option").count(), 1, "isolated UI cannot create global accounts");
    await page.getByLabel("账号名称").fill("project-test");
    await page.getByRole("button", { name: "探测当前浏览器环境", exact: true }).click();
    await page.getByRole("button", { name: "应用到当前账号草稿" }).click();
    assert.equal(await page.getByLabel("GPU / WebGL", { exact: true }).inputValue(), "seed");
    await page.getByLabel("GPU / WebGL", { exact: true }).selectOption("real");
    assert.equal(await page.getByLabel("Canvas", { exact: true }).isEnabled(), true);
    assert.equal(await page.getByLabel("Canvas", { exact: true }).inputValue(), "real");
    const canvas = page.getByLabel("Canvas", { exact: true });
    const normalCanvasStyle = await canvas.evaluate(element => ({ border: getComputedStyle(element).borderColor, background: getComputedStyle(element).backgroundColor }));
    await page.getByLabel("Canvas", { exact: true }).selectOption("seed");
    await page.getByText("Canvas 伪装存在页面崩溃风险。", { exact: false }).waitFor();
    assert.equal(await canvas.getAttribute("class"), "browser-screen-risk-input");
    assert.equal(await canvas.getAttribute("aria-describedby"), "browser-canvas-risk");
    const riskCanvasStyle = await canvas.evaluate(element => ({ border: getComputedStyle(element).borderColor, background: getComputedStyle(element).backgroundColor }));
    assert.notEqual(riskCanvasStyle.border, normalCanvasStyle.border);
    assert.notEqual(riskCanvasStyle.background, normalCanvasStyle.background);
    await page.getByLabel("Canvas", { exact: true }).selectOption("real");
    assert.equal(await canvas.getAttribute("aria-describedby"), null);
    assert.equal(await page.locator("#browser-canvas-risk").count(), 0);
    assert.deepEqual(await canvas.evaluate(element => ({ border: getComputedStyle(element).borderColor, background: getComputedStyle(element).backgroundColor })), normalCanvasStyle);
    assert.equal(requests.filter(r => r.name === "account_save").length, 0);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.browser-screen-settings'));
    const created = requests.find(r => r.name === "account_save").arguments;
    assert.equal(created.accountScope, "project"); assert.equal(created.fingerprintSeed, undefined);
    assert.equal(created.timezone, "Asia/Shanghai"); assert.equal(created.locale, "zh-CN");
    assert.equal(created.gpuMode, "real"); assert.deepEqual(created.disableSpoofing, ["canvas"]);
    assert.equal(created.fingerprintReference.canvas.probe, "pinory-canvas-v1");
    assert.equal(created.fingerprintReference.canvas.hash.length, 8);
    globalWritable = true;
    await page.reload(); await page.getByRole("button", { name: "选择浏览器", exact: true }).click();
    await page.getByRole("button", { name: "保存", exact: true }).waitFor();
    await page.waitForFunction(() => !document.querySelector('button:disabled')?.textContent?.includes('保存'));
    await page.getByLabel("使用哪个浏览器").selectOption("chrome");
    assert.equal(await page.getByRole("button", { name: "安装稳定版浏览器", exact: true }).isEnabled(), true);
    await page.getByLabel("使用哪个浏览器").selectOption("fingerprint");
    assert.equal(await page.getByRole("button", { name: "已是配套版本", exact: true }).isDisabled(), true);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.browser-screen-settings'));
    const saved = requests.filter(r => r.name === "account_save").at(-1).arguments;
    assert.equal(saved.accountScope, "global"); assert.equal(saved.fingerprintSeed, 127041);
    assert.equal(saved.profileName, "keep-profile"); assert.equal(saved.proxyRef, "KEEP_PROXY");
    const handshake = await page.evaluate(() => window.socketProbe("handshake"));
    assert.ok(handshake.includes("connected"), JSON.stringify(handshake));
    await page.evaluate(() => window.socketProbe("reject"));
    assert.deepEqual(errors, []);
    chromiumReady = true;
    await page.reload();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "选择浏览器", exact: true }).click();
    await page.getByRole("button", { name: "探测当前浏览器环境", exact: true }).waitFor();
    await page.getByLabel("使用哪个浏览器").selectOption("chrome");
    assert.equal(await page.getByRole("button", { name: "检查并更新", exact: true }).isEnabled(), true);
    assert.equal(requests.filter(r => /^(browser|fingerprint)_install$/.test(r.name)).length, 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.getByRole("button", { name: "新建", exact: true }).click();
    await page.getByLabel("账号名称").fill("obscura-trial");
    await page.getByLabel("使用哪个浏览器").selectOption("obscura");
    const seed = page.getByPlaceholder("留空自动生成；已有账号保持原值");
    await seed.fill("4294967296");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.locator(".browser-screen-settings").getByRole("alert").getByText("Invalid account settings").waitFor();
    assert.equal(await page.getByRole("button", { name: "重新连接" }).count(), 0);
    assert.equal(await seed.inputValue(), "4294967296");
    const settings = page.locator(".browser-screen-settings");
    const size = page.getByRole("heading", { name: "窗口尺寸" }).locator("..");
    const pairs = () => size.locator("input").evaluateAll(inputs => inputs.map(input => {
      const { x, y, width, height } = input.getBoundingClientRect(); return { x, y, width, height };
    }));
    await page.getByLabel("User-Agent", { exact: true }).fill("U".repeat(512));
    const path = page.getByLabel("浏览器路径", { exact: false });
    await path.fill("C:/" + "long-directory/".repeat(20) + "obscura.exe");
    for (const [viewport, panelWidth, columns] of [[1024, 720, 2], [1024, 320, 1], [390, 390, 1]]) {
      await page.setViewportSize({ width: viewport, height: 900 });
      await page.locator("#app").evaluate((el, width) => { el.style.width = `${width}px`; }, panelWidth);
      const [first, second] = await pairs();
      if (columns === 2) { assert.equal(first.y, second.y); assert.ok(first.x + first.width <= second.x); }
      else { assert.equal(first.x, second.x); assert.ok(first.y + first.height <= second.y); }
      assert.ok(await settings.evaluate(el => el.scrollWidth <= el.clientWidth));
      const output = process.env.PINORY_TEST_WORKSPACE_SCREENSHOTS;
      if (output) {
        mkdirSync(output, { recursive: true });
        await settings.evaluate(el => { el.scrollTop = 0; });
        await settings.screenshot({ path: join(output, `browser-settings-${panelWidth}.png`) });
      }
    }
    await path.fill("");
    await page.getByLabel("Obscura 浏览器配置").selectOption("0");
    await page.getByLabel("隐私模式的网络传输平台").selectOption("host");
    await page.getByLabel("User-Agent", { exact: true }).fill("PanelFixture/2");
    await page.getByLabel("纬度", { exact: true }).fill("-12.5");
    await page.getByLabel("经度", { exact: true }).fill("0");
    await page.getByLabel("启用 Obscura 原生隐私模式").uncheck();
    await page.getByPlaceholder("留空自动生成；已有账号保持原值").fill("123");
    await page.evaluate(() => {
      Object.defineProperty(navigator, "userAgentData", { configurable: true, value: { platform: "macOS" } });
      Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 Chrome/145.0.0.0 Safari/537.36" });
    });
    await page.getByRole("button", { name: "探测当前浏览器环境", exact: true }).click();
    const savesBeforeApply = requests.filter(r => r.name === "account_save").length;
    await page.getByRole("button", { name: "应用到当前账号草稿" }).click();
    await page.getByText("时区、窗口大小和 macOS · Chrome 145 已应用到草稿，尚未保存。").waitFor();
    assert.equal(await page.getByLabel("Obscura 浏览器配置").inputValue(), "6");
    assert.equal(requests.filter(r => r.name === "account_save").length, savesBeforeApply);
    assert.equal(await page.getByLabel("Canvas", { exact: true }).count(), 0);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector(".browser-screen-settings"));
    const obscura = requests.filter(r => r.name === "account_save").at(-1).arguments;
    assert.equal(obscura.mode, "obscura"); assert.equal(obscura.fingerprintSeed, 123); assert.equal(obscura.obscuraProfile, 6);
    assert.equal(obscura.obscuraPlatform, "host"); assert.equal(obscura.obscuraUserAgent, "PanelFixture/2");
    assert.equal(obscura.obscuraStealth, false); assert.deepEqual(obscura.obscuraGeolocation, { latitude: -12.5, longitude: 0 });
    await page.reload(); await address.fill("example.test"); await address.press("Enter"); await exit.waitFor();
    assert.deepEqual(requests.filter(r => r.action === "open_manual").at(-1).payload,
      { url: "https://example.test/", accountId: "obscura-trial", accountScope: "project" });
    panelState = { session: "disconnected", runtime: { pageStatus: "disconnected" }, runtimes: [], tabs: [], view: null,
      lease: { epoch: 9, active: false, heldByCurrentPanel: false },
      display: null, message: "浏览器连接已断开，当前画面不可用。不会自动重启浏览器或重放任务。" };
    await page.reload();
    await page.locator('.browser-screen-empty strong').getByText("浏览器连接已断开", { exact: true }).waitFor();
    assert.match(await page.locator('.browser-screen-empty').innerText(), /不会自动重启浏览器或重放任务/);
    panelState = { session: null, runtime: null, display: null, view: null, runtimes: [], tabs: [], starting: false,
      lease: { active: false, heldByCurrentPanel: false } };
    await page.locator('.browser-screen-empty strong').getByText("浏览器尚未启动", { exact: true }).waitFor();
  } finally {
    await browser?.close(); for (const socket of sockets) socket.terminate(); wss.close();
    await new Promise(resolve => server.close(resolve));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
