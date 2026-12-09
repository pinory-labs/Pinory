import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright";

// A real panel, HTTP request, isolated Chromium input, JPEG and repaint.
// Only the App gateway is replaced. No network sites or user profiles.
test("screenshot panel shows click, tab and complete burst-scroll feedback", {
  skip: !process.env.PINORY_TEST_BROWSER_PATH, timeout: 90000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), "pinory-panel-input-"));
  const projectDir = join(dir, "project");
  Object.assign(process.env, { PINORY_PROJECT_DIR: projectDir, PINORY_AGENT_DIR: join(dir, "agent"),
    PINORY_RUNTIME_DIR: join(dir, "runtime"), PINORY_BROWSER_CORE_SERVICE: "1" });
  const { BrowserManager } = await import("../../resources/apps/pinory-browser/lib/browser-manager.mjs");
  const { saveAccount } = await import("../../resources/apps/pinory-browser/lib/storage.mjs");
  const { handleBrowserPanelRequest, setBrowserPanelManager } = await import("../../resources/apps/pinory-browser/lib/browser-panel.mjs");
  const manager = new BrowserManager();
  setBrowserPanelManager(manager);
  const call = (action, payload) => handleBrowserPanelRequest({ projectDir, sessionId: "viewer", action, payload });
  const bundle = process.env.PINORY_TEST_UI_BUNDLE || join(dir, "ui.js");
  let viewer;
  const calls = [], metrics = {};
  const server = createServer(async (req, res) => {
    try {
      if (req.url === "/panel") {
        let s = ""; for await (const b of req) s += b;
        const { action, payload } = JSON.parse(s);
        const start = performance.now();
        const value = await call(action === "observe" ? "bootstrap" : action, payload);
        calls.push({ action, ms: performance.now() - start });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ...value, viewerId: "viewer" }));
      } else if (req.url === "/ui.js" || req.url === "/ui.css") {
        res.setHeader("content-type", req.url.endsWith("js") ? "text/javascript" : "text/css");
        res.end(await readFile(req.url.endsWith("js") ? bundle : bundle.replace(/\.js$/, ".css")));
      } else if (/^\/(one|two)$/.test(req.url)) {
        // Only an exact burst endpoint gets its expected green value.
        res.end(`<!doctype html><title>${req.url.slice(1)}</title><style>*{margin:0}body{height:30000px}</style>
          <script>let r=32;function paint(){document.documentElement.style.backgroundColor=
          'rgb('+r+','+(scrollY%768===0?20+scrollY/768*24:230)+',${req.url === "/one" ? 40 : 140})'}
          onclick=()=>{r=r===32?180:32;paint()};onscroll=paint;paint()</script>`);
      } else res.end('<style>html,body,#app{height:100%;margin:0}</style><link rel="stylesheet" href="/ui.css"><div id="app"></div><script src="/ui.js" type="module"></script>');
    } catch (e) { res.writeHead(500); res.end(JSON.stringify({ error: String(e) })); }
  });
  try {
    if (!process.env.PINORY_TEST_UI_BUNDLE) await build({ entryPoints: [join(import.meta.dirname, "fixtures/latency-ui.tsx")],
      outfile: bundle, bundle: true, format: "esm", jsx: "automatic", logLevel: "silent" });
    await new Promise(r => server.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const executablePath = process.env.PINORY_TEST_BROWSER_PATH;
    saveAccount({ accountId: "sample", mode: "chrome", browserPath: executablePath });
    await manager.launch({ session: "sample", accountId: "sample", headed: false, url: `${origin}/one` });
    const first = (await call("bootstrap")).view.targetId;
    await call("take_control", { waitForIdle: true });
    await call("new_tab", { url: `${origin}/two` });
    await call("switch_tab", { targetId: first });
    viewer = await chromium.launch({ executablePath, headless: true });
    const page = await viewer.newPage();
    await page.goto(origin);
    await page.locator(".browser-screen-canvas img").waitFor();
    for (const [kind, count] of [["click", 6], ["tab", 6], ["burst", 5]]) {
      metrics[kind] = [];
      for (let i = 0; i < count; i++) {
        const latency = await page.evaluate(async ({ kind, i }) => {
          const img = document.querySelector(".browser-screen-canvas img");
          const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
          const expected = kind === "click" ? [i % 2 ? 32 : 180, 20, 40] :
            kind === "tab" ? [32, 20, i % 2 ? 40 : 140] : [32, 20 + (i + 1) * 24, 40];
          const start = performance.now();
          if (kind === "click") {
            const b = img.getBoundingClientRect();
            img.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2 }));
          } else if (kind === "tab") {
            document.querySelector('.browser-screen-tab-label[aria-pressed="false"]').click();
          } else for (let n = 0; n < 12; n++) {
            const b = img.getBoundingClientRect();
            img.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 64, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2 }));
            await new Promise(r => setTimeout(r, 10));
          }
          let rgb;
          do {
            await new Promise(requestAnimationFrame);
            if (!img.complete || !img.naturalWidth) continue;
            ctx.drawImage(img, 10, 10, 1, 1, 0, 0, 1, 1);
            rgb = ctx.getImageData(0, 0, 1, 1).data;
            if (expected.every((v, k) => Math.abs(rgb[k] - v) <= 3)) return performance.now() - start;
          } while (performance.now() - start < 8000);
          throw Error(`Missing ${kind} frame ${i}: ${rgb} expected ${expected}; ${document.querySelector('[role=alert]')?.textContent}`);
        }, { kind, i });
        metrics[kind].push(Math.round(latency));
      }
    }
    const { connectPage } = await import("../../resources/apps/pinory-browser/lib/cdp.mjs");
    const inspector = await connectPage(manager.get("sample").cdpUrl, first);
    try {
      const result = await inspector.connection.send("Runtime.evaluate", { expression: "scrollY", returnByValue: true });
      assert.equal(result.result.value, 5 * 12 * 64);
    } finally { inspector.connection.close(); }
    t.diagnostic(JSON.stringify({ panelFrameMs: metrics, wheelRequests: calls.filter(c => c.action === "wheel").length }));
  } catch (error) {
    const remote = await manager.sessions.get("sample")?.connection?.send("Runtime.evaluate", { expression: "({scrollY,url:location.pathname})", returnByValue: true }).catch(() => {});
    t.diagnostic(JSON.stringify({ metrics, calls: calls.map(c => [c.action, Math.round(c.ms)]), remote: remote?.result?.value }));
    throw error;
  } finally {
    await viewer?.close();
    await manager.shutdown();
    setBrowserPanelManager(undefined);
    server.closeAllConnections(); await new Promise(r => server.close(r));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
