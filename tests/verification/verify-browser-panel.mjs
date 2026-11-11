import { verificationBrowserLaunchOptions, verificationReport } from "./context.mjs";
import { build } from "esbuild";
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { createServer } from "node:http";
const root = resolve(import.meta.dirname, "../..");
const output = process.env.PINORY_BROWSER_QA_DIR ?? verificationReport('browser-panel-qa'); mkdirSync(output, { recursive: true });
const fixture = await build({
  stdin: { sourcefile: "browser-panel-qa.tsx", resolveDir: root, loader: "tsx", contents: `
    import { createRoot } from "react-dom/client";
    import Browser from "./resources/apps/pinory-browser/ui/Browser.tsx";
    import { installBrowserClient } from "./resources/apps/pinory-browser/ui/client.ts";
    import "./resources/apps/pinory-browser/ui/styles.css";
    installBrowserClient({ httpUrl: () => new URL("/api/apps/view/fixture/_api/browser", location.href).href } as any);
    createRoot(document.getElementById("app")!).render(<Browser projectId="fixture" />);
  ` },
  bundle: true, format: "esm", platform: "browser", target: "es2022", write: false,
  outfile: join(output, "browser-panel.js"), logLevel: "silent",
});
const javascript = fixture.outputFiles.find(file => file.path.endsWith(".js"))?.text;
const stylesheet = fixture.outputFiles.find(file => file.path.endsWith(".css"))?.text;
assert.ok(javascript && stylesheet, "React browser panel bundle must include JS and CSS");
const fixtureHtml = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/panel.css"></head><body style="margin:0"><div id="app"></div><script type="module" src="/panel.js"></script><style>html,body,#app{height:100%;--bg:#fff;--panel-bg:#fff;--text-primary:#172033;--border-color:#d1d5db;--input-bg:#f8fafc}</style></body></html>';
const server = createServer((request, response) => {
  const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  if (path === "/" || path === "/__browser-panel-qa.html") response.writeHead(200, { "content-type": "text/html" }).end(fixtureHtml);
  else if (path === "/panel.js") response.writeHead(200, { "content-type": "text/javascript" }).end(javascript);
  else if (path === "/panel.css") response.writeHead(200, { "content-type": "text/css" }).end(stylesheet);
  else response.writeHead(404).end();
});
await new Promise((resolveListen, rejectListen) => { server.once("error", rejectListen); server.listen(0, "127.0.0.1", resolveListen); });
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
let saves = 0, held = false, epoch = 0, screenshot = "", typed = [], selectedMode = "fingerprint";
try {
  browser = await chromium.launch(verificationBrowserLaunchOptions({ width: 430, height: 900 }));
  const page = await browser.newPage({ viewport: { width: 430, height: 900 } });
  await page.setContent('<body style="font:24px sans-serif;background:#eef2ff;padding:40px"><h1>本地验收网页</h1><input placeholder="接管后输入"><p>微店真实数据不会出现在这个测试中。</p>', { waitUntil: "domcontentloaded" });
  screenshot = `data:image/png;base64,${(await page.screenshot()).toString("base64")}`;
  const state = () => ({ session: "fixture-session", runtime: { accountId: "default" }, runtimes: [{ session: "fixture-session", accountId: "default" }], tabs: [], lease: { heldByCurrentPanel: held, active: held, epoch }, display: { backend: "cdp" }, view: { image: screenshot, url: "https://example.test/", epoch, targetId: "fixture-tab", metrics: { viewportWidth: 430, viewportHeight: 900 } } });
  await page.route("**/api/apps/view/fixture/_api/browser", async route => {
    const request = route.request().postDataJSON(); let result;
    if (request.action === "observe") result = { ...state(), viewerId: "fixture-viewer" };
    else if (request.action === "take_control") { held = true; epoch++; result = state(); }
    else if (request.action === "release_control") { held = false; epoch++; result = state(); }
    else if (request.action === "key") { typed.push(...request.payload.events); result = state(); }
    else if (request.action === "tool") {
      if (request.name === "account_list") result = { items: [{ id: "default", mode: "fingerprint", fingerprintSeed: 2048069166, timezone: "Asia/Shanghai", allowedDomains: ["weidian.com"], disableSpoofing: ["canvas"] }] };
      else if (request.name === "account_save") { saves++; selectedMode = request.arguments.mode; assert.equal(request.arguments.fingerprintSeed, undefined); assert.deepEqual(request.arguments.disableSpoofing, ["canvas"]); result = {}; }
      else result = { fingerprintChromium: { available: true, version: "150.0.7871.186" } };
      result = { structuredContent: result };
    } else result = state();
    await route.fulfill({ json: result });
  });
  await page.goto(origin);
  await page.getByText("正在观看 · Agent 可以继续").waitFor();
  await page.getByRole("button", { name: "接管", exact: true }).click();
  await page.getByText("你正在操作 · Agent 已暂停").waitFor();
  await page.locator(".browser-screen-canvas").focus(); await page.keyboard.type("hello", { delay: 2 });
  await page.waitForTimeout(200); assert.equal(typed.map(e => e.text).join(""), "hello");
  await page.getByRole("button", { name: "交还 Agent", exact: true }).click();
  await page.getByTitle("浏览器与账号设置").click();
  await page.getByLabel("使用哪个浏览器").selectOption("chrome");
  await page.screenshot({ path: join(output, "narrow-light.png") });
  await page.getByRole("button", { name: "保存", exact: true }).click(); assert.equal(saves, 1); assert.equal(selectedMode, "chrome");
  for (const [name, width, height, dark] of [["desktop-light", 650, 850, false], ["narrow-dark", 320, 720, true]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(dark => { document.documentElement.dataset.theme = dark ? "dark" : "light"; document.documentElement.style.setProperty("--bg", dark ? "#151a23" : "#fff"); document.documentElement.style.setProperty("--panel-bg", dark ? "#151a23" : "#fff"); document.documentElement.style.setProperty("--text-primary", dark ? "#dde4ef" : "#172033"); document.documentElement.style.setProperty("--input-bg", dark ? "#202937" : "#f8fafc"); }, dark);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (dark) assert.equal(await page.locator(".browser-screen-panel").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(23, 30, 41)");
    await page.screenshot({ path: join(output, `${name}.png`) });
  }
  console.log("PASS: real React panel, watch/takeover/handback, batched keyboard, Chrome choice preserving account fields, narrow/light/dark without horizontal overflow");
} finally {
  await browser?.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
