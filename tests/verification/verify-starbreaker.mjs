// Exercise the shipped game through the complete production shell and sandbox.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { chromium, devices } from "playwright";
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
let output = "", browser, page, child;
const wait = async (predicate, detail) => {
  const until = Date.now() + 25000;
  while (!await predicate()) { assert.ok(Date.now() < until, `Timeout: ${detail}\n${output.slice(-2000)}`); await new Promise(done => setTimeout(done, 60)); }
};
const check = name => { checks.push(name); console.log("PASS", name); };
const game = () => page.frameLocator('iframe[title="星环弹球"]');
const shell = () => game().locator(".game-shell");
const frozenCanvas = () => game().locator("canvas").evaluate(canvas => canvas.toDataURL());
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
async function assertLayout(label) {
  const capsule = await page.locator(".mobile-app-host-capsule").boundingBox();
  const bounds = await game().locator("canvas").boundingBox();
  const viewport = page.viewportSize();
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
  await page.screenshot({ path: join(reportDir, `${label}.png`) });
}
async function openGame(context) {
  page = await context.newPage(); page.setDefaultTimeout(20000);
  await page.addInitScript(() => { if (window === window.top) localStorage.setItem("pinory.activeProjectId", "game-test"); });
  page.on("pageerror", error => errors.push(error.message));
  page.on("response", response => {
    if (response.status() >= 400) {
      const path = new URL(response.url()).pathname;
      failedResponses.push({ path, status: response.status(), expected: path === "/api/apps/events" && response.status() === 410 && expectedEventStreamClosure });
    }
  });
  page.on("request", request => { if (!request.url().startsWith(origin) && !request.url().startsWith("data:")) external.push(request.url()); });
  await page.goto(origin); await page.locator(".workspace").waitFor();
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
  browser = await chromium.launch({ headless: true });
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
  await openGame(mobile);
  await page.locator(".mobile-app-host-controls").waitFor();
  await page.evaluate(() => {
    for (const [side, value] of Object.entries({ top: 47, bottom: 34, left: 0, right: 0 })) document.documentElement.style.setProperty(`--ui-safe-${side}`, `${value}px`);
    window.dispatchEvent(new Event("resize"));
  });
  await wait(async () => await shell().evaluate(e => getComputedStyle(e).getPropertyValue("--game-safe-top").trim()) === "47px", "safe area propagation");
  assert.equal(await page.locator(".mobile-app-host-capsule button").count(), 2);
  await assertLayout("mobile-portrait");
  await game().getByRole("button", { name: "开始游戏", exact: true }).click();
  await wait(async () => Number(await textScore()) >= 10, "mobile real gameplay");
  const originalFrame = await (await page.locator('iframe[title="星环弹球"]').elementHandle()).contentFrame();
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

  const beforeClose = await progress(); assert.equal(beforeClose.paused, "true");
  await page.getByRole("button", { name: "关闭应用", exact: true }).click();
  await page.getByRole("dialog", { name: "应用有未保存的修改", exact: true }).getByRole("button", { name: "返回应用", exact: true }).click();
  await page.waitForTimeout(200); assert.deepEqual(await progress(), beforeClose, "cancelling close keeps the paused game and remaining lives");
  assert.equal(await page.locator('iframe[title="星环弹球"]').count(), 1);
  assert.equal(await (await page.locator('iframe[title="星环弹球"]').elementHandle()).contentFrame(), originalFrame);
  await game().getByRole("button", { name: "继续游戏", exact: true }).click();
  await game().getByRole("button", { name: "暂停", exact: true }).click();
  await page.getByRole("button", { name: "关闭应用", exact: true }).click();
  await page.getByRole("dialog", { name: "应用有未保存的修改", exact: true }).getByRole("button", { name: "放弃并关闭", exact: true }).click();
  await wait(() => page.locator('iframe[title="星环弹球"]').count().then(n => n === 0), "confirmed close");
  check("Closing an active game asks for confirmation; cancel preserves playability; confirm closes");
  await mobile.close();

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
  if (child && child.exitCode === null) { const exit = once(child, "exit"); child.kill(); await exit; }
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
