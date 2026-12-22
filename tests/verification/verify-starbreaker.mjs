import { provisionProjects, ownerClient, saveVerificationLanguage } from "./control-plane.mjs";
let fetch = globalThis.fetch;
// Exercise the shipped game through the complete production shell and sandbox.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { chromium, devices, webkit } from "playwright";
import { isolatedEnvironment, verificationBrowserLaunchOptions, verificationTemp, verificationReport } from "./context.mjs";

const workspace = resolve(import.meta.dirname, "../..");
const root = mkdtempSync(join(verificationTemp(), "pinory-starbreaker-"));
const env = isolatedEnvironment(root), home = env.PINORY_HOME, project = join(root, "project");
const reportDir = resolve(process.env.PINORY_VERIFY_REPORT_DIR ?? verificationReport("starbreaker"));
mkdirSync(project); mkdirSync(join(home, ".pi"), { recursive: true }); mkdirSync(reportDir, { recursive: true });
const plugins = Object.fromEntries(readdirSync(join(workspace, "resources/extensions"), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => [e.name, { enabled: false }]));
writeFileSync(join(home, ".pi/settings.json"), JSON.stringify({ plugins: { entries: plugins }, apps: { entries: { "pinory-starbreaker": { enabled: true } } } }));
await provisionProjects(home, [{ id: "game-test", name: "Game verification", path: project, summary: "", executionMode: "host-unrestricted" }]);
const socket = createServer(); await new Promise(done => socket.listen(0, "127.0.0.1", done));
const port = socket.address().port; await new Promise(done => socket.close(done));
const origin = `http://127.0.0.1:${port}`, checks = [], errors = [], failedResponses = [], external = [];
let expectedEventStreamClosure = false;
let output = "", browser, safariBrowser, page, child;
const frameEvents = [];
const frameIds = new WeakMap();
let nextFrameId = 1;
const wait = async (predicate, detail) => {
  const until = Date.now() + 25000;
  while (!await predicate()) { assert.ok(Date.now() < until, `Timeout: ${detail}\n${output.slice(-2000)}`); await new Promise(done => setTimeout(done, 60)); }
};
const check = name => { checks.push(name); console.log("PASS", name); };
const game = () => page.frameLocator('iframe[title="星环弹球"]');
const theme = () => page.frameLocator("iframe.workspace-frontend").frameLocator("iframe");
const toolbar = () => theme().locator(".workbench-toolbar");
const chatDrawer = () => page.locator('[data-surface="conversation"][data-placed]');
const shell = () => game().locator(".game-shell");
const frozenCanvas = () => game().locator("canvas").evaluate(canvas => canvas.toDataURL());
const canvasPixels = async () => {
  const frame = await (await page.locator('iframe[title="星环弹球"]').elementHandle()).contentFrame();
  const parentState = await page.evaluate(() => {
    const host = document.querySelector(".app-host");
    const iframe = host?.querySelector("iframe");
    return { hostCount: document.querySelectorAll(".app-host").length, iframeCount: document.querySelectorAll(".app-host iframe").length,
      src: iframe?.getAttribute("src"), srcdocLength: iframe?.getAttribute("srcdoc")?.length ?? 0,
      title: iframe?.title, hostClass: host?.className, error: host?.querySelector(".app-host-error, .app-host-status")?.textContent?.trim(),
      domEvents: window.__pinoryDomEvents?.slice(-40) };
  }).catch(error => ({ error: String(error) }));
  if (!frame || frame.isDetached()) return { readyState: "frame-missing", width: 0, height: 0, paintedSamples: 0, parentState, frameEvents: [...frameEvents] };
  const state = await frame.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const rect = canvas?.getBoundingClientRect();
    const context = canvas?.getContext("2d");
    let paintedSamples = 0, colorSamples = 0;
    if (canvas && context && canvas.width && canvas.height) {
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let index = 0; index < pixels.length; index += 32) {
        if (pixels[index + 3] > 0) paintedSamples++;
        const maximum = Math.max(pixels[index], pixels[index + 1], pixels[index + 2]);
        const minimum = Math.min(pixels[index], pixels[index + 1], pixels[index + 2]);
        if (pixels[index + 3] > 0 && maximum - minimum > 24) colorSamples++;
      }
    }
    return {
      url: location.href,
      readyState: document.readyState,
      title: document.title,
      bodyText: document.body?.innerText.slice(0, 300),
      canvasCount: document.querySelectorAll("canvas").length,
      width: canvas?.width ?? 0,
      height: canvas?.height ?? 0,
      cssWidth: rect?.width ?? 0,
      cssHeight: rect?.height ?? 0,
      paintedSamples,
      colorSamples,
    };
  }).catch(error => ({ error: String(error), url: frame.url(), detached: frame.isDetached() }));
  return { ...state, parentState, frameEvents: [...frameEvents], frames: page.frames().map(item => ({ id: frameIds.get(item), main: item === page.mainFrame(), url: item.url(), detached: item.isDetached() })) };
};
const textScore = () => game().getByTestId("score").innerText();
const progress = () => shell().evaluate(e => ({ phase: e.dataset.phase, paused: e.dataset.paused, score: e.querySelector('[data-testid="score"]').textContent, lives: e.querySelector(".game-lives").getAttribute("aria-label") }));
const paddlePosition = () => game().locator("canvas").evaluate(canvas => {
  // Observe the rendered paddle rather than exposing the game's private state.
  const { width, height } = canvas, pixels = canvas.getContext("2d").getImageData(0, 0, width, height).data;
  let sum = 0, count = 0;
  for (let y = Math.floor(height * 0.75); y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    if (Math.abs(pixels[i] - 140) < 3 && Math.abs(pixels[i + 1] - 232) < 3 && Math.abs(pixels[i + 2] - 208) < 3) { sum += x; count++; }
  }
  return count ? sum / count / width : null;
});
async function menu(action) {
  await page.getByRole("button", { name: "更多选项", exact: true }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}
async function closeFromCapsule() {
  await page.getByRole("button", { name: "关闭应用", exact: true }).click();
}
async function assertLayout(label) {
  await shell().locator("canvas").waitFor();
  const safeTop = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-safe-top")));
  await wait(async () => await shell().evaluate((e, top) => e.classList.contains("immersive") &&
    parseFloat(getComputedStyle(e).getPropertyValue("--game-safe-top")) === top, safeTop), `${label}: immersive layout`);
  const capsule = await page.locator(".mobile-app-host-capsule").boundingBox();
  const frame = await page.locator('iframe[title="星环弹球"]').boundingBox();
  const bounds = await game().locator("canvas").boundingBox();
  const viewport = page.viewportSize();
  assert.ok(Math.abs(frame.x) < 1 && Math.abs(frame.y) < 1 && Math.abs(frame.width - viewport.width) < 1 && Math.abs(frame.height - viewport.height) < 1, `${label}: immersive iframe must cover the viewport ${JSON.stringify(frame)}`);
  assert.ok(await page.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight - 1)?.matches(".app-host-frame")),
    `${label}: the game must own the last row of the viewport`);
  assert.ok(await shell().evaluate(node => node.contains(document.elementFromPoint(innerWidth / 2, innerHeight - 1))),
    `${label}: the game shell must fill its frame`);
  const sizes = await shell().evaluate(root => ({ width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight, rootWidth: root.getBoundingClientRect().width }));
  assert.ok(sizes.scrollWidth <= sizes.width + 1 && sizes.scrollHeight <= sizes.height + 1, JSON.stringify(sizes));
  assert.ok(bounds.width >= 150 && bounds.height >= 150, `${label}: arena too small`);
  assert.ok(bounds.y >= safeTop && bounds.y + bounds.height <= viewport.height - 34 + 1, `${label}: canvas violates safe areas ${JSON.stringify(bounds)}`);
  assert.ok(capsule.y >= safeTop && capsule.x >= 0 && capsule.x + capsule.width <= viewport.width, `${label}: capsule violates safe areas`);
  const controls = await game().locator(".game-heading, .game-stats, .game-actions").all();
  for (const locator of controls) {
    const rect = await locator.boundingBox();
    assert.ok(rect.x >= 0 && rect.x + rect.width <= viewport.width + 1 && rect.y + rect.height <= viewport.height - 34 + 1, `${label}: control overflow ${JSON.stringify(rect)}`);
    const overlaps = rect.x < capsule.x + capsule.width && rect.x + rect.width > capsule.x && rect.y < capsule.y + capsule.height && rect.y + rect.height > capsule.y;
    // The portrait heading reserves the capsule's area inside its padded box.
    if (overlaps && await locator.evaluate(e => e.classList.contains("game-heading"))) {
      const title = await game().getByRole("heading", { name: "星环弹球", exact: true }).boundingBox();
      assert.ok(title.x + title.width < capsule.x, `${label}: title overlaps capsule`);
    } else assert.ok(!overlaps, `${label}: controls overlap capsule`);
  }
  if (viewport.width <= 620 && viewport.height >= 480) {
    const heading = await game().locator(".game-heading").boundingBox();
    assert.ok(heading.y < capsule.y + capsule.height && heading.y + heading.height > capsule.y, `${label}: title and capsule share a row`);
  }
  await page.screenshot({ path: join(reportDir, `${label}.png`), scale: "css" });
}
async function assertToolbarAtEdge(bottom = page.viewportSize().height) {
  await toolbar().waitFor();
  for (const element of [page.locator("#app"), page.locator(".app-shell"), page.locator("iframe.workspace-frontend"), toolbar()]) {
    const box = await element.boundingBox();
    assert.ok(Math.abs(box.y + box.height - bottom) < 1,
      `Unexpected gap below ${element}: ${JSON.stringify(box)}, expected bottom ${bottom}`);
  }
  const bar = await toolbar().boundingBox();
  const menu = await theme().locator("#directory").boundingBox();
  const menuIcon = await theme().locator("#directory svg").boundingBox();
  assert.equal(bar.height, 75);
  assert.equal(menu.y + menu.height, bottom - 15);
  assert.equal(menuIcon.width, 24);
}
async function checkStandaloneHeight() {
  // A desktop WebKit context normally gives dvh and lvh the same value.
  // Model the iPhone's shorter dynamic viewport independently of the pinned document.
  await page.setViewportSize({ width: 430, height: 873 });
  await page.addStyleTag({ content: ":root { --ui-app-height:932px; --ui-safe-top:59px !important; }" });
  await page.waitForFunction(() => document.querySelector(".chat-topbar")?.getBoundingClientRect().top === 59);
  await assertToolbarAtEdge(932);
  const composer = await page.locator(".composer-shell .composer").boundingBox();
  const bar = await toolbar().boundingBox();
  assert.equal(bar.y - composer.y - composer.height, 1);
  await page.setViewportSize({ width: 430, height: 932 });
}
async function launchFromWorkspace() {
  await page.locator(".workspace").waitFor();
  const directory = page.locator('[data-surface="directory"][data-placed]');
  if (page.viewportSize().width < 980) {
    await assertToolbarAtEdge();
    if (page.context().browser() === safariBrowser) {
      await checkStandaloneHeight();
      await page.screenshot({path:join(reportDir,"webkit-toolbar.png"),scale:"css"});
    }
    await theme().locator("#directory").click();
  }
  const launcher = directory.getByRole("region", { name: "常用应用" });
  await launcher.waitFor();
  const open = launcher.getByRole("button", { name: "打开 星环弹球", exact: true });
  if (!await open.isVisible()) await launcher.getByRole("button", { name: "全部", exact: true }).click();
  await open.click();
  await wait(async () => await shell().getAttribute("data-connected") === "true", "game SDK connection");
}
async function openGame(context, { standalone = false } = {}) {
  page = await context.newPage(); page.setDefaultTimeout(20000);
  frameEvents.length = 0;
  const trackFrame = (type, frame) => {
    if (!frameIds.has(frame)) frameIds.set(frame, nextFrameId++);
    frameEvents.push({ at: Date.now(), id: frameIds.get(frame), type, main: frame === page.mainFrame(), url: frame.url(), parentUrl: frame.parentFrame()?.url() });
  };
  page.on("frameattached", frame => trackFrame("attached", frame));
  page.on("framenavigated", frame => trackFrame("navigated", frame));
  page.on("framedetached", frame => trackFrame("detached", frame));
  await page.addInitScript(isStandalone => {
    if (window !== window.top) return;
    localStorage.setItem("pinory.activeProjectId", "game-test");
    if (isStandalone) {
      Object.defineProperty(navigator, "standalone", { configurable: true, get: () => true });
      document.addEventListener("DOMContentLoaded", () => {
        document.documentElement.style.setProperty("--ui-safe-top", "47px");
        document.documentElement.style.setProperty("--ui-safe-bottom", "34px");
      }, { once: true });
    }
    const events = [];
    Object.defineProperty(window, "__pinoryDomEvents", { value: events });
    const record = (type, target) => {
      if (!(target instanceof HTMLIFrameElement) && !target.matches(".app-host, .workspace")) return;
      const iframe = target instanceof HTMLIFrameElement ? target : target.querySelector("iframe");
      events.push({ at: performance.now(), type, target: target.tagName, className: target.className,
        src: iframe?.getAttribute("src"), srcdocLength: iframe?.getAttribute("srcdoc")?.length ?? 0 });
    };
    const watchFrame = iframe => {
      iframe.addEventListener("load", () => record("frame-load", iframe));
      iframe.addEventListener("error", () => record("frame-error", iframe));
    };
    const observe = () => {
      if (!document.documentElement) return;
      for (const iframe of document.querySelectorAll("iframe")) watchFrame(iframe);
      new MutationObserver(mutations => {
        for (const mutation of mutations) {
          if (mutation.type === "attributes") record(`attribute:${mutation.attributeName}`, mutation.target);
          else for (const node of [...mutation.addedNodes, ...mutation.removedNodes]) {
            if (node instanceof Element) {
              if (node.matches("iframe, .app-host, .workspace")) {
                if (node instanceof HTMLIFrameElement && node.isConnected) watchFrame(node);
                record(node.isConnected ? "added" : "removed", node);
              }
              for (const child of node.querySelectorAll("iframe, .app-host, .workspace")) record(child.isConnected ? "added" : "removed", child);
            }
          }
        }
      }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "src", "srcdoc", "sandbox"] });
    };
    if (document.documentElement) observe(); else document.addEventListener("DOMContentLoaded", observe, { once: true });
    window.addEventListener("load", event => {
      if (event.target instanceof HTMLIFrameElement) record("load", event.target);
    }, true);
  }, standalone);
  page.on("pageerror", error => errors.push(error.message));
  page.on("response", response => {
    if (response.status() >= 400) {
      const path = new URL(response.url()).pathname;
      failedResponses.push({ path, status: response.status(), expected: path === "/api/apps/events" && response.status() === 410 && expectedEventStreamClosure });
    }
  });
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.origin !== origin && url.protocol !== "data:" && url.protocol !== "blob:") external.push(url.href);
  });
  await page.goto(origin);
  await launchFromWorkspace();
}
try {
  child = spawn(process.execPath, ["build/server/server.js"], { cwd: workspace, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: {
    ...env, NODE_ENV: "production", PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1"
  } });
  child.stdout.on("data", chunk => { output += chunk; }); child.stderr.on("data", chunk => { output += chunk; });
  await wait(async () => { try { return (await fetch(origin + "/api/auth/status")).ok; } catch { return false; } }, "server health");
  fetch = await ownerClient(origin);
  await saveVerificationLanguage(origin, fetch, "zh-CN");
  browser = await chromium.launch(verificationBrowserLaunchOptions({width:1440, height:1000}));
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await fetch.addBrowserSession(desktop);
  await openGame(desktop);
  assert.equal(await page.locator(".mobile-app-host-controls").count(), 0);
  assert.equal(await shell().evaluate(e => e.classList.contains("immersive")), false);
  await page.screenshot({ path: join(reportDir, "desktop.png") });
  await game().getByRole("button", { name: "开始游戏", exact: true }).click();
  await wait(async () => Number(await textScore()) >= 10, "real ball hits a brick and scores");
  await game().getByRole("button", { name: "暂停", exact: true }).click();
  const still = await frozenCanvas(), scoreBefore = await textScore();
  await page.waitForTimeout(350); assert.equal(await frozenCanvas(), still); assert.equal(await textScore(), scoreBefore);
  await game().getByRole("button", { name: "继续游戏", exact: true }).click();
  await game().locator("canvas").press("ArrowRight", { delay: 100 });
  await game().locator("canvas").press("p");
  await wait(async () => await shell().getAttribute("data-paused") === "true", "keyboard pause");
  await game().getByRole("button", { name: "重开", exact: true }).click();
  await game().getByRole("button", { name: "继续这一局", exact: true }).click();
  await game().getByRole("button", { name: "继续游戏", exact: true }).click();
  const afterCancel = await frozenCanvas(); await page.waitForTimeout(80); assert.notEqual(await frozenCanvas(), afterCancel, "cancel restart does not strand the animation");
  check("Desktop opens in the workspace; real collisions score; pause, keyboard and cancelled restart work");
  await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/api/apps/close"),
    page.getByRole("button", { name: "关闭 星环弹球", exact: true }).click()
  ]);
  await wait(() => page.locator('iframe[title="星环弹球"]').count().then(n => n === 0), "desktop game closes directly");
  assert.equal(await page.getByRole("dialog", { name: "应用有未保存的修改", exact: true }).count(), 0);
  await desktop.close();
  await browser.close();
  browser = await chromium.launch(verificationBrowserLaunchOptions({width:390, height:844}));

  const mobile = await browser.newContext({ ...devices["Pixel 7"], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await fetch.addBrowserSession(mobile);
  await openGame(mobile, { standalone: true });
  await page.locator(".mobile-app-host-controls").waitFor();
  await assertLayout("mobile-first-open");
  assert.equal(await page.locator(".mobile-app-host-capsule button").count(), 2);
  const capsuleStyle = await page.locator(".mobile-app-host-capsule").evaluate(e => ({ border: getComputedStyle(e).borderWidth, blur: getComputedStyle(e).backdropFilter, background: getComputedStyle(e).backgroundColor }));
  assert.equal(capsuleStyle.border, "0px"); assert.match(capsuleStyle.blur, /blur/); assert.match(capsuleStyle.background, /0\.68\)/);
  const capsuleButton = await page.getByRole("button", { name: "关闭应用", exact: true }).boundingBox();
  await menu("返回工作区");
  await page.getByRole("button", { name: "进入全屏", exact: true }).waitFor();
  const immersiveEntry = await page.getByRole("button", { name: "进入全屏", exact: true }).boundingBox();
  assert.deepEqual({ x: immersiveEntry.x, y: immersiveEntry.y, width: immersiveEntry.width, height: immersiveEntry.height }, { x: capsuleButton.x, y: capsuleButton.y, width: capsuleButton.width, height: capsuleButton.height });
  await page.getByRole("button", { name: "进入全屏", exact: true }).click();
  await assertLayout("mobile-portrait");
  await game().getByRole("button", { name: "开始游戏", exact: true }).click();
  await wait(async () => Number(await textScore()) >= 10, "mobile real gameplay");
  const originalFrame = await (await page.locator('iframe[title="星环弹球"]').elementHandle()).contentFrame();
  await page.getByRole("button", { name: "更多选项", exact: true }).click();
  const frameBounds = await page.locator('iframe[title="星环弹球"]').boundingBox();
  const outsidePoint = { x: frameBounds.x + frameBounds.width / 2, y: frameBounds.y + frameBounds.height / 2 };
  const outsideHitsDismissLayer = await page.evaluate(point => document.elementFromPoint(point.x, point.y)?.classList.contains("mobile-app-host-dismiss"), outsidePoint);
  assert.equal(outsideHitsDismissLayer, true, "the dismiss layer must cover the embedded app");
  await page.mouse.click(outsidePoint.x, outsidePoint.y);
  await wait(async () => await page.getByRole("menu").count() === 0, "menu closes when tapping outside controls");
  await page.getByRole("button", { name: "更多选项", exact: true }).click();
  await page.locator('iframe[title="星环弹球"]').evaluate(frame => frame.focus());
  await wait(async () => await page.getByRole("menu").count() === 0, "menu closes when focus leaves controls");
  await page.getByRole("button", { name: "更多选项", exact: true }).click();
  await wait(async () => await shell().getAttribute("data-paused") === "true", "host menu pauses game");
  const menuFrozen = await frozenCanvas(); await page.waitForTimeout(200); assert.equal(await frozenCanvas(), menuFrozen);
  await page.getByRole("menuitem", { name: "返回工作区", exact: true }).click();
  await wait(async () => await page.locator(".mobile-app-host-controls").count() === 0, "return to workspace");
  assert.equal(await (await page.locator('iframe[title="星环弹球"]').elementHandle()).contentFrame(), originalFrame);
  assert.ok(Number(await textScore()) >= 10);
  await page.getByRole("button", { name: "进入全屏", exact: true }).click();
  await page.locator(".mobile-app-host-controls").waitFor();
  assert.equal(await (await page.locator('iframe[title="星环弹球"]').elementHandle()).contentFrame(), originalFrame);
  await menu("浏览器全屏");
  await wait(() => page.evaluate(() => Boolean(document.fullscreenElement)), "browser fullscreen");
  assert.ok(await page.evaluate(() => document.fullscreenElement.classList.contains("mobile-app-immersive")));
  await menu("返回工作区");
  await wait(() => page.evaluate(() => !document.fullscreenElement), "fullscreen exit to workspace");
  await page.getByRole("button", { name: "进入全屏", exact: true }).click();
  await menu("应用信息");
  await page.getByRole("dialog", { name: "应用信息" }).waitFor();
  await wait(async () => await shell().getAttribute("data-paused") === "true", "details pause game");
  await page.getByRole("dialog", { name: "应用信息" }).getByRole("button", { name: "关闭", exact: true }).first().click();
  await menu("打开聊天 / Agent");
  await chatDrawer().waitFor();
  assert.equal(await shell().getAttribute("data-paused"), "true");
  await chatDrawer().getByRole("button", { name: "关闭会话", exact: true }).click();
  await chatDrawer().waitFor({ state: "hidden" });
  check("Mobile immersion, safe-area capsule, menu pause, details/chat, fullscreen exit and retained iframe work");

  await page.setViewportSize({ width: 844, height: 390 });
  await assertLayout("mobile-landscape");
  const rotationScore = await textScore();
  await page.setViewportSize({ width: 320, height: 740 });
  await assertLayout("mobile-small"); assert.equal(await textScore(), rotationScore);
  await page.setViewportSize({ width: 390, height: 844 });
  await game().getByRole("button", { name: "继续游戏", exact: true }).click();
  const cdp = await mobile.newCDPSession(page), bounds = await game().locator("canvas").boundingBox();
  const touch = (type, x) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: bounds.y + bounds.height - 50, id: 1 }] });
  await touch("touchStart", bounds.x + bounds.width * 0.25);
  await page.waitForTimeout(150); const leftPaddle = await paddlePosition();
  await touch("touchMove", bounds.x + bounds.width * 0.75);
  await page.waitForTimeout(200); const rightPaddle = await paddlePosition(); await touch("touchEnd");
  assert.ok(leftPaddle !== null && rightPaddle !== null && rightPaddle - leftPaddle > 0.1, `Touch did not move the rendered paddle: ${leftPaddle} -> ${rightPaddle}`);
  await page.waitForTimeout(120); assert.equal(await shell().getAttribute("data-phase"), "playing");
  await game().getByRole("button", { name: "暂停", exact: true }).click();
  const touchPixels = await frozenCanvas();
  await page.waitForTimeout(200); assert.equal(await frozenCanvas(), touchPixels);
  check("Landscape and 320 px phone fit safe areas without resetting score; real touch drag and pause work");

  const currentProgress = await progress();
  if (currentProgress.phase === "playing" && currentProgress.paused !== "true") {
    await game().getByRole("button", { name: "暂停", exact: true }).click();
    await wait(async () => await shell().getAttribute("data-paused") === "true", "pause before close check");
  }
  await closeFromCapsule();
  await wait(() => page.locator('iframe[title="星环弹球"]').count().then(n => n === 0), "capsule closes the game directly");
  assert.equal(await page.getByRole("dialog", { name: "应用有未保存的修改", exact: true }).count(), 0);
  check("Closing a game with progress never asks to save unsaved changes");
  await mobile.close();

  safariBrowser = await webkit.launch({ headless: true });
  const safari = await safariBrowser.newContext({ ...devices["iPhone 13"], viewport: { width: 390, height: 844 } });
  await fetch.addBrowserSession(safari);
  await openGame(safari, { standalone: true });
  await assertLayout("webkit-first-open");
  assert.equal(await page.locator(".mobile-app-host-controls").count(), 1, "the mobile game starts immersive");
  let pixels = await canvasPixels();
  assert.ok(pixels.width > 0 && pixels.height > 0 && pixels.colorSamples > 100, `WebKit initial canvas is blank: ${JSON.stringify(pixels)}`);
  expectedEventStreamClosure = true;
  await page.reload();
  await launchFromWorkspace();
  expectedEventStreamClosure = false;
  await page.locator(".mobile-app-host-controls").waitFor();
  await assertLayout("webkit-refreshed-fullscreen");
  pixels = await canvasPixels();
  assert.ok(pixels.width > 0 && pixels.height > 0 && pixels.colorSamples > 100, `WebKit refreshed fullscreen canvas is blank: ${JSON.stringify(pixels)}`);
  await menu("返回工作区");
  await wait(async () => await page.locator(".mobile-app-host-controls").count() === 0, "WebKit refreshed return to workspace");
  await assertToolbarAtEdge();
  const activePin = theme().locator('#pins button[aria-pressed="true"]');
  await activePin.locator("img").waitFor();
  assert.equal((await activePin.locator("img").boundingBox()).width, 32);
  const pinBounds = await activePin.boundingBox();
  assert.equal(pinBounds.y + pinBounds.height, page.viewportSize().height - 15);
  pixels = await canvasPixels();
  await page.screenshot({ path: join(reportDir, "webkit-refreshed-workspace.png"), scale: "css" });
  const hostAfterReturn = await page.evaluate(() => {
    const frame = document.querySelector(".app-host-frame");
    const enter = document.querySelector(".mobile-app-enter-immersive");
    return { frame: frame && { width: frame.getBoundingClientRect().width, height: frame.getBoundingClientRect().height, display: getComputedStyle(frame).display, transform: getComputedStyle(frame).transform }, enterButton: Boolean(enter) };
  });
  assert.equal(hostAfterReturn.enterButton, true, `WebKit fullscreen entry button missing after return: ${JSON.stringify(hostAfterReturn)}`);
  assert.equal(pixels.url, "about:srcdoc", `WebKit App document was reset after workspace return: ${JSON.stringify(pixels)}`);
  assert.ok(pixels.canvasCount > 0 && pixels.colorSamples > 100, `WebKit refreshed workspace canvas is blank: ${JSON.stringify(pixels)}`);
  await page.locator(".mobile-app-enter-immersive").tap();
  await page.waitForFunction(() => Boolean(document.querySelector(".mobile-app-host-controls")));
  await page.waitForTimeout(100);
  pixels = await canvasPixels();
  assert.ok(pixels.url === "about:srcdoc" && pixels.canvasCount > 0 && pixels.colorSamples > 100, `WebKit canvas was not retained after re-entering fullscreen: ${JSON.stringify(pixels)}`);
  await assertLayout("webkit-refreshed-fullscreen-again");
  check("WebKit page refresh followed by the first workspace/fullscreen round trip retains painted game pixels");
  await safari.close();
  await safariBrowser.close();
  safariBrowser = undefined;

  const installed = await browser.newContext({ ...devices["iPhone 13"], viewport: { width: 390, height: 844 } });
  await fetch.addBrowserSession(installed);
  await openGame(installed, { standalone: true });
  await page.locator(".mobile-app-host-controls").waitFor();
  assert.equal(await toolbar().isVisible(), false, "immersive game hides standalone navigation");
  await menu("打开聊天 / Agent");
  await page.locator('[data-placed-view="inspector-backdrop"]').waitFor();
  const chat = await chatDrawer().boundingBox();
  assert.equal(chat.x + chat.width, 390); assert.equal(chat.height, 844);
  await page.locator('[data-placed-view="inspector-backdrop"]').click({position:{x:10,y:120}});
  await chatDrawer().waitFor({state:"hidden"});
  await menu("返回工作区");
  await assertToolbarAtEdge();
  await page.getByRole("button", { name: "进入全屏", exact: true }).click();
  await game().getByRole("button", { name: "开始游戏", exact: true }).click();
  await wait(async () => Number(await textScore()) >= 10, "installed game scores");
  const reloadFrame = await (await page.locator('iframe[title="星环弹球"]').elementHandle()).contentFrame();
  expectedEventStreamClosure = true;
  const [reloadResponse] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/api/apps/reload"),
    menu("重新载入")
  ]);
  assert.equal(reloadResponse.status(), 200, await reloadResponse.text());
  await wait(async () => await shell().getAttribute("data-connected") === "true" && await textScore() === "0000", "reload resets game directly");
  assert.equal(await page.getByRole("dialog", { name: "应用有未保存的修改", exact: true }).count(), 0);
  expectedEventStreamClosure = false;
  assert.notEqual(await (await page.locator('iframe[title="星环弹球"]').elementHandle()).contentFrame(), reloadFrame);
  await game().getByRole("button", { name: "开始游戏", exact: true }).click();
  await wait(async () => Number(await textScore()) >= 10, "reloaded game is playable");
  check("Installed mobile layout keeps host overlays above the game; reload starts a playable new game without an unsaved-changes prompt");
  assert.deepEqual(errors, []);
  assert.deepEqual(failedResponses.filter(response => !response.expected), []);
  assert.deepEqual(external, []);
  writeFileSync(join(reportDir, "result.json"), JSON.stringify({ passed: true, checks, errors, failedResponses, external }, null, 2));
} catch (error) {
  await page?.screenshot({ path: join(reportDir, "failure.png") }).catch(() => {});
  writeFileSync(join(reportDir, "result.json"), JSON.stringify({ passed: false, checks, error: String(error), errors, failedResponses, output: output.slice(-4000) }, null, 2));
  throw error;
} finally {
  await browser?.close();
  await safariBrowser?.close();
  if (child && child.exitCode === null) { const exit = once(child, "exit"); child.kill(); await exit; }
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
