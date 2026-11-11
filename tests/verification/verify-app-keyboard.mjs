// Production sandbox, AppHost and SDK; deterministic iPhone viewport sequences.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import { build } from "vite";
import { build as buildClient } from "esbuild";
import { hostUiPlugins } from "../../scripts/host-ui-plugins.mjs";
import { chromium } from "playwright";
import { verificationTemp } from "./context.mjs";

const base = resolve(verificationTemp()), root = mkdtempSync(join(base, "pinory-app-keyboard-"));
const project = join(root, "project"), home = join(root, "home"); mkdirSync(home); mkdirSync(project);
process.env.PINORY_HOME = home; process.env.PINORY_CACHE_DIR = join(root, "cache");
const { handleAppApi } = await import("../../app/server/app-api.ts");
const { upgradeAppEvents } = await import("../../app/server/app-event-bridge.ts");
const { readJsonBody } = await import("../../app/server/http.ts");
const { invalidateAppConnections } = await import("../../app/core/apps/service.ts");
let browser, origin;
const sockets = new Set(), results = [], errors = [];
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, origin);
    if (await handleAppApi({ request, response, url, readBody: readJsonBody, findProject: id => id === "test" ? { id, path: project } : undefined })) return;
    if (url.pathname === "/") { response.setHeader("content-type", "text/html"); response.end('<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/host.css"><div id="root"></div><script type="module" src="/host.js"></script>'); return; }
    if (!["/host.js", "/host.css"].includes(url.pathname)) { response.writeHead(404).end(); return; }
    response.setHeader("content-type", url.pathname.endsWith(".js") ? "text/javascript" : "text/css");
    response.end(readFileSync(join(root, "host", url.pathname.slice(1))));
  } catch (error) { response.writeHead(500).end(String(error)); }
});
server.on("upgrade", (request, socket, head) => { if (!upgradeAppEvents(request, socket, head)) socket.destroy(); });
server.on("connection", socket => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
try {
  await build({ configFile: false, plugins: hostUiPlugins(), build: { outDir: join(root, "host"), emptyOutDir: true,
    rollupOptions: { input: resolve("tests/fixtures/app-host-react.tsx"), output: { entryFileNames: "host.js", assetFileNames: "host.[ext]" } } }, logLevel: "warn" });
  const script = await buildClient({ entryPoints: ["tests/fixtures/app-keyboard.ts"], bundle: true, format: "esm", platform: "browser", target: "es2022", write: false });
  const directory = join(project, ".pi/apps/keyboard"); mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "app.json"), JSON.stringify({ id: "keyboard", apps: [{ id: "main", label: "Keyboard fixture", connection: "page", entry: "index.html", instanceScope: "project" }] }));
  writeFileSync(join(directory, "index.html"), '<html><head><script type="module" src="client.js"></script></head><body></body></html>');
  writeFileSync(join(directory, "client.js"), script.outputFiles[0].contents);
  await new Promise(done => server.listen(0, "127.0.0.1", done)); origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true, executablePath: process.env.PINORY_BROWSER_QA_EXECUTABLE || "C:/Program Files/Google/Chrome/Application/chrome.exe" });
  const context = await browser.newContext({ viewport: { width: 430, height: 932 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1" });
  const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    // Chromium cannot open an iOS software keyboard. Supply top-window geometry,
    // while the production iframe actually resizes and runs in its real sandbox.
    if (window !== window.top) return;
    const values = { width: 430, height: 932, scale: 1, offsetTop: 0, offsetLeft: 0, angle: 0 };
    const viewport = new EventTarget();
    for (const name of ["width", "height", "scale", "offsetTop", "offsetLeft"]) Object.defineProperty(viewport, name, { get: () => values[name] });
    Object.defineProperty(window, "visualViewport", { get: () => viewport });
    Object.defineProperty(navigator, "virtualKeyboard", { get: () => undefined });
    Object.defineProperty(screen.orientation, "angle", { get: () => values.angle });
    window.setKeyboardViewport = (next, notify = true) => { Object.assign(values, next); if (notify) viewport.dispatchEvent(new Event("resize")); };
    window.focusReports = [];
    window.addEventListener("message", event => { if (event.data?.type === "pinory:input-focus") window.focusReports.push(event.data); });
  });
  await page.goto(origin); await page.waitForFunction(() => window.fixture);
  const view = await page.evaluate(project => window.fixture.open("test", "keyboard:main", project), project);
  const frame = page.frameLocator('iframe[title="Keyboard fixture"]');
  await frame.locator("#search").waitFor();
  const viewport = () => frame.locator("body").evaluate(() => window.keyboardFixture.context().viewport);
  const wait = async check => {
    const until = Date.now() + 8000;
    while (!await check()) {
      if (Date.now() >= until) {
        const layout = await page.locator("iframe").evaluate(element => {
          const result = [];
          for (let node = element; node; node = node.parentElement) {
            const rect = node.getBoundingClientRect(), style = getComputedStyle(node);
            result.push({ tag: node.tagName, class: node.className, height: rect.height,
              style: node.getAttribute("style"), minHeight: style.minHeight, display: style.display });
          }
          return result;
        });
        assert.fail("Keyboard layout did not settle: " + JSON.stringify({ viewport: await viewport(), layout, results }));
      }
      await new Promise(done => setTimeout(done, 25));
    }
  };
  const resizeFrame = height => page.evaluate(([id, height]) => window.fixture.setViewport(id, 430, height), [view.instanceId, height]);
  const visual = (height, notify = true) => page.evaluate(([height, notify]) => window.setKeyboardViewport({ height }, notify), [height, notify]);
  const record = async name => results.push({ name, viewport: await viewport() });
  await resizeFrame(932);
  await frame.locator("#search").focus();
  await page.waitForFunction(() => window.focusReports.some(report => report.focused));
  await visual(550);
  await wait(async () => (await viewport()).keyboard.visible);
  assert.deepEqual((await viewport()).keyboard, { visible: true, height: 382 });
  await record("1-keyboard-open-full-frame");

  await resizeFrame(550);
  await wait(async () => (await viewport()).height === 550);
  assert.deepEqual((await viewport()).keyboard, { visible: true, height: 0 });
  await record("2-keyboard-open-resized-frame");

  await visual(932); await resizeFrame(932);
  await wait(async () => !(await viewport()).keyboard.visible && (await viewport()).height === 932);
  await record("3-keyboard-dismissed-input-still-focused");

  await frame.locator("#plain").focus();
  await page.waitForFunction(() => window.focusReports.at(-1)?.focused === false);
  await visual(550); await page.setViewportSize({ width: 430, height: 550 }); await resizeFrame(550);
  await wait(async () => !(await viewport()).keyboard.visible && (await viewport()).height === 550);
  await record("4-small-window-no-keyboard");

  await page.setViewportSize({ width: 430, height: 932 }); await visual(932); await resizeFrame(932);
  await frame.locator("#search").focus(); await visual(550);
  for (const height of [506, 570, 520]) {
    await visual(height); await resizeFrame(height);
    await wait(async () => (await viewport()).height === height);
    assert.deepEqual((await viewport()).keyboard, { visible: true, height: 0 });
  }
  await record("5-candidate-bar-changes");

  await page.evaluate(() => window.setKeyboardViewport({ width: 932, height: 230, angle: 90 }));
  await page.setViewportSize({ width: 932, height: 430 });
  await page.evaluate(id => window.fixture.setViewport(id, 932, 230), view.instanceId);
  await wait(async () => (await viewport()).width === 932 && (await viewport()).height === 230);
  assert.deepEqual((await viewport()).keyboard, { visible: true, height: 0 });
  await record("6-landscape-with-keyboard");
  await page.evaluate(() => window.setKeyboardViewport({ width: 430, height: 932, angle: 0 }));
  await page.setViewportSize({ width: 430, height: 932 }); await resizeFrame(932);
  await wait(async () => !(await viewport()).keyboard.visible && (await viewport()).height === 932);
  await record("6-portrait-after-dismissal");

  // Read real current geometry even if its event has not yet been dispatched.
  await visual(550, false); await resizeFrame(550);
  await wait(async () => (await viewport()).height === 550);
  assert.deepEqual((await viewport()).keyboard, { visible: true, height: 0 });
  await record("7-frame-resized-before-keyboard-notification");
  await visual(550);
  await wait(async () => (await viewport()).keyboard.visible);
  assert.equal((await viewport()).usableRect.height, 550);
  assert.equal(await frame.locator("#content").evaluate(element => element.getBoundingClientRect().height), 550);
  await record("8-sdk-content-does-not-subtract-twice");
  assert.equal(await frame.locator("#search").evaluate(input => input.isConnected && document.activeElement === input), true);

  // Focus by itself is not enough, and forged top-window messages are ignored.
  await visual(932); await resizeFrame(932); await frame.locator("#plain").focus();
  await page.waitForFunction(() => window.focusReports.at(-1)?.focused === false);
  await page.evaluate(() => window.postMessage({ type: "pinory:input-focus", focused: true }, "*"));
  await visual(550); await page.setViewportSize({ width: 430, height: 550 }); await resizeFrame(550);
  await wait(async () => (await viewport()).height === 550 && !(await viewport()).keyboard.visible);
  assert.deepEqual(errors, []);
  const report = { productionHost: true, productionSandbox: true, productionSdk: true, simulatedIosGeometry: true, physicalIosDevice: false, paidRequests: 0, results };
  const target = process.argv.find(arg => arg.endsWith(".json")); if (target) writeFileSync(resolve(target), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close(); invalidateAppConnections(); for (const socket of sockets) socket.destroy();
  await new Promise(done => server.close(done));
  const { closeControlPlane } = await import("../../app/core/control-plane/index.ts");
  closeControlPlane();
  const target = relative(base, root); if (!target || target.startsWith("..") || isAbsolute(target) || !target.startsWith("pinory-app-keyboard-")) throw new Error("Unexpected cleanup path");
  try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  catch (error) { console.warn("Temporary keyboard verification directory could not be removed: " + root + ": " + String(error)); }
}
