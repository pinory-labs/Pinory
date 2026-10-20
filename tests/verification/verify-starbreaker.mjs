// Exercise the shipped game through the complete production shell and sandbox.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { chromium, devices, webkit } from "playwright";
import { isolatedEnvironment, verificationTemp, verificationReport } from "./context.mjs";

const workspace = resolve(import.meta.dirname, "../..");
const root = mkdtempSync(join(verificationTemp(), "pinory-starbreaker-"));
const env = isolatedEnvironment(root), home = env.PINORY_HOME, project = join(root, "project");
const reportDir = resolve(process.env.PINORY_VERIFY_REPORT_DIR ?? verificationReport("starbreaker"));
mkdirSync(project); mkdirSync(join(home, ".pi"), { recursive: true }); mkdirSync(reportDir, { recursive: true });
const plugins = Object.fromEntries(readdirSync(join(workspace, "resources/extensions"), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => [e.name, { enabled: false }]));
writeFileSync(join(home, ".pi/settings.json"), JSON.stringify({ plugins: { entries: plugins } }));
writeFileSync(join(home, ".pi/web-auth.json"), JSON.stringify({ mode: "none" }));
writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: [{ id: "game-test", name: "Game verification", path: project, summary: "" }] }));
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
const shell = () => game().locator(".game-shell");
const frozenCanvas = () => game().locator("canvas").evaluate(canvas => canvas.toDataURL());
const canvasPixels = async () => {
  const frame = page.frames().find(item => item.parentFrame() === page.mainFrame());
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
  const capsule = await page.locator(".mobile-app-host-capsule").boundingBox();
  const frame = await page.locator('iframe[title="星环弹球"]').boundingBox();
  const bounds = await game().locator("canvas").boundingBox();
  const viewport = page.viewportSize();
  assert.ok(Math.abs(frame.x) < 1 && Math.abs(frame.y) < 1 && Math.abs(frame.width - viewport.width) < 1 && Math.abs(frame.height - viewport.height) < 1, `${label}: immersive iframe must cover the viewport ${JSON.stringify(frame)}`);
  const sizes = await shell().evaluate(root => ({ width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight, rootWidth: root.getBoundingClientRect().width }));
  assert.ok(sizes.scrollWidth <= sizes.width + 1 && sizes.scrollHeight <= sizes.height + 1, JSON.stringify(sizes));
  assert.ok(bounds.width >= 150 && bounds.height >= 150, `${label}: arena too small`);
  assert.ok(bounds.y >= 47 && bounds.y + bounds.height <= viewport.height - 34 + 1, `${label}: canvas violates safe areas ${JSON.stringify(bounds)}`);
  assert.ok(capsule.y >= 47 && capsule.x >= 0 && capsule.x + capsule.width <= viewport.width, `${label}: capsule violates safe areas`);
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
  await page.screenshot({ path: join(reportDir, `${label}.png`) });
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
    if (isStandalone) Object.defineProperty(navigator, "standalone", { configurable: true, get: () => true });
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
  page.on("request", request => { if (!request.url().startsWith(origin) && !request.url().startsWith("data:")) external.push(request.url()); });
  await page.goto(origin);
  await page.locator(".workspace").waitFor();
  if (!await page.getByRole("button", { name: "全部", exact: true }).isVisible()) await page.getByRole("button", { name: "显示侧边栏", exact: true }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await page.getByRole("button", { name: "打开 星环弹球", exact: true }).click();
  await wait(async () => await shell().getAttribute("data-connected") === "true", "game SDK connection");
}
try {
  child = spawn(process.execPath, ["build/server/server.js"], { cwd: workspace, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: {
    ...env, NODE_ENV: "production", PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1"
  } });
  child.stdout.on("data", chunk => { output += chunk; }); child.stderr.on("data", chunk => { output += chunk; });
  await wait(async () => { try { return (await fetch(origin + "/api/health")).ok; } catch { return false; } }, "server health");
  browser = await chromium.launch({ headless: true, ...(process.env.PINORY_BROWSER_QA_EXECUTABLE ? { executablePath: process.env.PINORY_BROWSER_QA_EXECUTABLE } : {}) });
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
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
  await page.getByRole("button", { name: "关闭 星环弹球", exact: true }).click();
  await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/api/apps/close"),
    page.getByRole("dialog", { name: "应用有未保存的修改", exact: true }).getByRole("button", { name: "放弃并关闭", exact: true }).click()
  ]);
  await desktop.close();

  const mobile = await browser.newContext({ ...devices["Pixel 7"], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await openGame(mobile, { standalone: true });
  await page.locator(".standalone-bottom-bar").waitFor({ state: "attached" });
  assert.equal(await page.locator(".app-shell").evaluate(element => element.classList.contains("web-app-mode")), true);
  await page.locator(".mobile-app-host-controls").waitFor();
  await page.evaluate(() => {
    for (const [side, value] of Object.entries({ top: 47, bottom: 34, left: 0, right: 0 })) document.documentElement.style.setProperty(`--ui-safe-${side}`, `${value}px`);
    window.dispatchEvent(new Event("resize"));
  });
  await wait(async () => await shell().evaluate(e => getComputedStyle(e).getPropertyValue("--game-safe-top").trim()) === "47px", "safe area propagation");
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
  await page.locator(".app-chat-drawer").waitFor();
  assert.equal(await shell().getAttribute("data-paused"), "true");
  await page.locator(".app-chat-drawer").getByRole("button", { name: "隐藏右侧栏", exact: true }).click();
  await wait(async () => !await page.locator(".app-chat-drawer").isVisible(), "chat closes");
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
  const beforeClose = await progress();
  await closeFromCapsule();
  await page.getByRole("dialog", { name: "应用有未保存的修改", exact: true }).getByRole("button", { name: "返回应用", exact: true }).click();
  await page.waitForTimeout(200); assert.deepEqual(await progress(), beforeClose, "cancelling close keeps the paused game and remaining lives");
  assert.equal(await page.locator('iframe[title="星环弹球"]').count(), 1);
  assert.equal(await (await page.locator('iframe[title="星环弹球"]').elementHandle()).contentFrame(), originalFrame);
  await closeFromCapsule();
  await page.getByRole("dialog", { name: "应用有未保存的修改", exact: true }).getByRole("button", { name: "放弃并关闭", exact: true }).click();
  await wait(() => page.locator('iframe[title="星环弹球"]').count().then(n => n === 0), "confirmed close");
  check("Closing an active game asks for confirmation; cancel preserves playability; confirm closes");
  await mobile.close();

  safariBrowser = await webkit.launch({ headless: true });
  const safari = await safariBrowser.newContext({ ...devices["iPhone 13"], viewport: { width: 390, height: 844 } });
  await openGame(safari, { standalone: true });
  assert.equal(await page.locator(".mobile-app-host-controls").count(), 1, "the mobile game starts immersive");
  let pixels = await canvasPixels();
  assert.ok(pixels.width > 0 && pixels.height > 0 && pixels.colorSamples > 100, `WebKit initial canvas is blank: ${JSON.stringify(pixels)}`);
  expectedEventStreamClosure = true;
  await page.reload();
  await page.locator(".workspace").waitFor();
  if (!await page.getByRole("button", { name: "全部", exact: true }).isVisible()) await page.getByRole("button", { name: "显示侧边栏", exact: true }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await page.getByRole("button", { name: "打开 星环弹球", exact: true }).click();
  await wait(async () => await shell().getAttribute("data-connected") === "true", "WebKit app after page refresh");
  expectedEventStreamClosure = false;
  await page.locator(".mobile-app-host-controls").waitFor();
  await page.screenshot({ path: join(reportDir, "webkit-refreshed-fullscreen.png") });
  pixels = await canvasPixels();
  assert.ok(pixels.width > 0 && pixels.height > 0 && pixels.colorSamples > 100, `WebKit refreshed fullscreen canvas is blank: ${JSON.stringify(pixels)}`);
  await menu("返回工作区");
  await wait(async () => await page.locator(".mobile-app-host-controls").count() === 0, "WebKit refreshed return to workspace");
  await page.waitForTimeout(100);
  pixels = await canvasPixels();
  await page.screenshot({ path: join(reportDir, "webkit-refreshed-workspace.png") });
  const hostAfterReturn = await page.evaluate(() => {
    const frame = document.querySelector(".app-host-frame");
    const enter = document.querySelector(".mobile-app-enter-immersive");
    return { frame: frame && { width: frame.getBoundingClientRect().width, height: frame.getBoundingClientRect().height, display: getComputedStyle(frame).display, transform: getComputedStyle(frame).transform }, enterButton: Boolean(enter) };
  });
  assert.equal(hostAfterReturn.enterButton, true, `WebKit fullscreen entry button missing after return: ${JSON.stringify(hostAfterReturn)}`);
  assert.equal(pixels.url, "about:srcdoc", `WebKit App document was reset after workspace return: ${JSON.stringify(pixels)}`);
  assert.ok(pixels.canvasCount > 0 && pixels.colorSamples > 100, `WebKit refreshed workspace canvas is blank: ${JSON.stringify(pixels)}`);
  await page.evaluate(() => document.querySelector(".mobile-app-enter-immersive")?.click());
  await page.waitForFunction(() => Boolean(document.querySelector(".mobile-app-host-controls")));
  await page.waitForTimeout(100);
  pixels = await canvasPixels();
  assert.ok(pixels.url === "about:srcdoc" && pixels.canvasCount > 0 && pixels.colorSamples > 100, `WebKit canvas was not retained after re-entering fullscreen: ${JSON.stringify(pixels)}`);
  await page.screenshot({ path: join(reportDir, "webkit-refreshed-fullscreen-again.png") });
  check("WebKit page refresh followed by the first workspace/fullscreen round trip retains painted game pixels");
  await safari.close();
  await safariBrowser.close();
  safariBrowser = undefined;

  const installed = await browser.newContext({ ...devices["iPhone 13"], viewport: { width: 390, height: 844 } });
  await installed.addInitScript(() => { Object.defineProperty(navigator, "standalone", { get: () => true }); });
  await openGame(installed);
  await page.locator(".mobile-app-host-controls").waitFor();
  assert.equal(await page.locator(".standalone-bottom-bar").isVisible(), false, "immersive game hides standalone navigation");
  await menu("打开聊天 / Agent");
  const chat = await page.locator(".app-chat-drawer").boundingBox();
  assert.equal(chat.width, 390); assert.equal(chat.height, 844);
  await page.locator(".app-chat-drawer").getByRole("button", { name: "审核", exact: true }).click();
  await page.locator(".app-aux-drawer").getByRole("button", { name: "隐藏右侧栏", exact: true }).click();
  await menu("返回工作区");
  assert.equal(await page.locator(".standalone-bottom-bar").isVisible(), true);
  await page.getByRole("button", { name: "进入全屏", exact: true }).click();
  await game().getByRole("button", { name: "开始游戏", exact: true }).click();
  await wait(async () => Number(await textScore()) >= 10, "installed game scores");
  const reloadFrame = await (await page.locator('iframe[title="星环弹球"]').elementHandle()).contentFrame();
  await menu("重新载入");
  await page.getByRole("dialog", { name: "应用有未保存的修改", exact: true }).getByRole("button", { name: "返回应用", exact: true }).click();
  assert.equal(await (await page.locator('iframe[title="星环弹球"]').elementHandle()).contentFrame(), reloadFrame);
  assert.ok(Number(await textScore()) >= 10);
  await menu("重新载入");
  expectedEventStreamClosure = true;
  const [reloadResponse] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/api/apps/reload"),
    page.getByRole("dialog", { name: "应用有未保存的修改", exact: true }).getByRole("button", { name: "放弃并重载", exact: true }).click()
  ]);
  assert.equal(reloadResponse.status(), 200, await reloadResponse.text());
  await wait(async () => await shell().getAttribute("data-connected") === "true" && await textScore() === "0000", "confirmed reload resets game");
  expectedEventStreamClosure = false;
  assert.notEqual(await (await page.locator('iframe[title="星环弹球"]').elementHandle()).contentFrame(), reloadFrame);
  await game().getByRole("button", { name: "开始游戏", exact: true }).click();
  await wait(async () => Number(await textScore()) >= 10, "reloaded game is playable");
  check("Installed mobile layout keeps host overlays above the game; reload cancellation preserves progress; confirmed reload starts a playable new game");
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
