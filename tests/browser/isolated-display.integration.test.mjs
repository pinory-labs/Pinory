import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { build } from "esbuild";
import { chromium } from "playwright";
import { verificationBrowserExecutable, verificationTemp } from "../verification/context.mjs";

test("isolated Browser App paints real RFB frames through the production App HTTP/WebSocket runtime", {
  skip: process.env.PINORY_BROWSER_E2E !== "1" || !process.env.PINORY_TEST_SUPERVISOR_IMAGE,
  timeout: 120000
}, async () => {
  const root = mkdtempSync(join(verificationTemp(), "browser-real-display-"));
  const workspace = resolve(import.meta.dirname, "../..").replaceAll("\\", "/");
  const previousImage = process.env.PINORY_CONTAINER_IMAGE;
  process.env.PINORY_CONTAINER_IMAGE = process.env.PINORY_TEST_SUPERVISOR_IMAGE;
  const { browserCall, stopBrowserServices } = await import("../../app/builtin-apps/browser/service.ts");
  const { handleAppApi } = await import("../../app/server/app-api.ts");
  const { upgradeExtensionBusiness } = await import("../../app/server/extension-websocket-bridge.ts");
  const { upgradeAppEvents } = await import("../../app/server/app-event-bridge.ts");
  const { openAppConnection, closeAppConnection } = await import("../../app/core/apps/service.ts");
  const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
  const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
  const { disposeExtensionModules } = await import("../../app/core/extension-module-host.ts");
  await (await import("../../scripts/build-apps.mjs")).buildAppUis();
  const project = join(root, "project");
  const errors = [], panels = [], wire = [], consoleMessages = [], sockets = new Set();
  let browser, connection;
  const call = async (name, args = {}) => {
    const result = await browserCall(project, name, args);
    assert.equal(result.isError, false, JSON.stringify(result));
    return result.structuredContent;
  };
  await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
    import {ReactAppHost} from '${workspace}/app/ui/react/ReactAppHost.tsx';
    const connection=await (await fetch('/fixture')).json();
    createRoot(document.getElementById('app')).render(React.createElement(ReactAppHost,{connection,projectId:'fixture',projectPath:'.',active:true}));`,
    resolveDir: workspace, loader: "tsx" }, outfile: join(root, "entry.js"), bundle: true,
    format: "esm", platform: "browser", jsx: "automatic", logLevel: "silent" });
  const server = createServer(async (request, response) => {
    try {
      if (request.url === "/fixture") {
        response.setHeader("content-type", "application/json"); response.end(JSON.stringify(connection)); return;
      }
      if (request.url.startsWith("/api/apps/")) {
        await handleAppApi({ request, response, url: new URL(request.url, `http://${request.headers.host}`),
          findProject: id => id === "fixture" ? { id, path: project } : undefined,
          readBody: async request => { let text = ""; for await (const chunk of request) text += chunk; return JSON.parse(text); } });
        return;
      }
      if (request.url === "/entry.js" || request.url === "/entry.css") {
        response.setHeader("content-type", request.url.endsWith("js") ? "text/javascript" : "text/css");
        response.end(readFileSync(join(root, request.url.slice(1)))); return;
      }
      response.setHeader("content-type", "text/html");
      response.end('<style>html,body,#app{height:100%;margin:0}*{box-sizing:border-box}.app-host-frame{width:100%;height:100%;border:0}</style><link rel="stylesheet" href="/entry.css"><div id="app"></div><script type="module" src="/entry.js"></script>');
    } catch (error) { errors.push(String(error)); response.writeHead(500); response.end(JSON.stringify({ error: String(error) })); }
  });
  server.on("upgrade", (request, socket, head) => {
    socket.browserDisplay = request.url.includes("/_api/browser/display");
    sockets.add(socket); socket.once("close", () => sockets.delete(socket));
    if (!upgradeAppEvents(request, socket, head) && !upgradeExtensionBusiness(request, socket, head, {
      findProject: id => id === "fixture" ? { path: project } : undefined, authenticated: () => false
    })) socket.destroy();
  });
  try {
    writeProjectRuntimeSettings(project, { executionMode: "project-isolated", approvalMode: "trusted" });
    connection = openAppConnection(project, "fixture", "pinory-browser:browser");
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await chromium.launch({ executablePath: verificationBrowserExecutable(), headless: true });
    const page = await browser.newPage({ viewport: { width: 1000, height: 850 } });
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (["error", "warning"].includes(message.type())) consoleMessages.push(message.text()); });
    page.on("websocket", socket => {
      if (!socket.url().includes("/_api/browser/display")) return;
      const connection = { path: new URL(socket.url()).pathname, sent: [], received: [] }; wire.push(connection);
      socket.on("framesent", ({ payload }) => { if (connection.sent.length < 8) connection.sent.push(Buffer.from(payload).subarray(0, 32).toString("hex")); });
      socket.on("framereceived", ({ payload }) => { if (connection.received.length < 8) connection.received.push(Buffer.from(payload).subarray(0, 32).toString("hex")); });
      socket.on("socketerror", error => { connection.error = String(error); });
      socket.on("close", () => { connection.closed = true; });
    });
    page.on("response", response => {
      if (!response.url().includes("/_api/browser")) return;
      void response.json().then(panel => panels.push({ status: panel.runtime?.pageStatus, display: panel.display,
        starting: panel.starting, message: panel.message, error: panel.error })).catch(() => {});
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.frameLocator(".app-host-frame").getByText("浏览器尚未启动", { exact: true }).waitFor();
    let frame = await (await page.locator(".app-host-frame").elementHandle()).contentFrame();
    assert.ok(frame, "production AppHost must load the sandboxed Browser UI");
    const mode = process.env.PINORY_TEST_BROWSER_MODE ?? "fingerprint";
    await call("account_save", { accountId: "default", mode, fingerprintSeed: 4294967295,
      fingerprintPlatform: "windows", hardwareConcurrency: 4, locale: "zh-CN", timezone: "Asia/Shanghai",
      gpuMode: "real", disableSpoofing: ["canvas"], viewport: { width: 1368, height: 872 }, confirm: true });
    const launched = await call("browser_launch", { session: "paint", accountId: "default", headed: true,
      url: process.env.PINORY_TEST_PANEL_URL ?? "about:blank", confirm: true });
    // The real noVNC framebuffer must contain painted, nonblack pixels. A
    // successful CDP call, RFB handshake, or allocated canvas alone is insufficient.
    const isPainted = () => frame.evaluate(() => {
      const c = document.querySelector('.browser-screen-canvas canvas');
      if (!c || !c.width || !c.height || c.getBoundingClientRect().height < 100) return false;
      const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let bright = 0;
      for (let i = 0; i < data.length; i += 400) if (data[i] > 150 && data[i + 1] > 150 && data[i + 2] > 150) bright++;
      return bright > 100;
    });
    async function expectPainted(stage) {
      const deadline = Date.now() + 20000;
      while (!await isPainted()) {
        if (Date.now() >= deadline) {
          if (process.env.PINORY_TEST_DISPLAY_SCREENSHOT) await page.screenshot({ path: process.env.PINORY_TEST_DISPLAY_SCREENSHOT });
          const dom = await frame.evaluate(() => [...document.querySelectorAll('.browser-screen-canvas, .browser-screen-canvas div, canvas')].map(element => ({
            tag: element.tagName, width: element.width, height: element.height, style: element.getAttribute('style'), rect: element.getBoundingClientRect().toJSON() })));
          throw new Error(`Browser App did not paint (${stage}); panels=${JSON.stringify(panels)}; errors=${JSON.stringify(errors)}; wire=${JSON.stringify(wire)}; console=${JSON.stringify(consoleMessages)}; dom=${JSON.stringify(dom)}`);
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    await expectPainted("initial");
    if (process.env.PINORY_TEST_DISPLAY_SCREENSHOT) await page.screenshot({ path: process.env.PINORY_TEST_DISPLAY_SCREENSHOT });
    assert.equal(launched.pageStatus, "connected", JSON.stringify(launched));
    assert.equal(panels.some(panel => panel.status === "disconnected"), false, JSON.stringify(panels));
    assert.equal(panels.some(panel => panel.starting), true, "polling must report startup without probing a partial runtime");
    // Lose the real tunnel, then require a new connection and fresh pixels.
    const priorStreams = wire.length;
    for (const socket of sockets) if (socket.browserDisplay) socket.destroy();
    const reconnectDeadline = Date.now() + 10000;
    while (wire.length === priorStreams) {
      assert.ok(Date.now() < reconnectDeadline, "display must reconnect after a network interruption");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    await expectPainted("reconnected");
    // Reopen the real sandbox while the same browser is already running.
    closeAppConnection(connection.token);
    connection = openAppConnection(project, "fixture", "pinory-browser:browser");
    await page.reload();
    await page.frameLocator(".app-host-frame").getByText("实时画面", { exact: true }).waitFor();
    frame = await (await page.locator(".app-host-frame").elementHandle()).contentFrame();
    await expectPainted("reopened");
    await page.setViewportSize({ width: 430, height: 850 });
    await expectPainted("narrow");
    assert.equal(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (process.env.PINORY_TEST_DISPLAY_SCREENSHOT) await page.screenshot({ path: process.env.PINORY_TEST_DISPLAY_SCREENSHOT.replace(/\.png$/, "-narrow.png") });
    await page.waitForTimeout(3500);
    assert.deepEqual(errors, []);
    assert.deepEqual(consoleMessages.filter(message => /Content Security Policy|WebSocket .*failed|WebSocket on-error/.test(message)), []);
    assert.equal((await call("browser_environment")).activeSessions[0].pid, launched.pid);
  } finally {
    await browser?.close();
    for (const socket of sockets) socket.destroy();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    if (connection) closeAppConnection(connection.token);
    await disposeExtensionModules(resolve(workspace, "resources/apps/pinory-browser"), project);
    await stopBrowserServices(project); await projectContainers.removeProject(project);
    await (await import("../../app/core/security/audit.ts")).flushSecurityAuditLogs();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    if (previousImage === undefined) delete process.env.PINORY_CONTAINER_IMAGE; else process.env.PINORY_CONTAINER_IMAGE = previousImage;
  }
});
