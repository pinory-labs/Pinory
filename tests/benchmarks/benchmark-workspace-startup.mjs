import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { build, preview } from "vite";
import { hostUiBuildOptions, hostUiPlugins } from "../../scripts/host-ui-plugins.mjs";
import { openControlPlane } from "../../app/core/control-plane/index.ts";
import { projectSessionDir } from "../../app/core/paths.ts";
import { provisionProjects } from "../fixtures/control-plane.ts";
import { isolatedEnvironment, verificationBrowserLaunchOptions } from "../verification/context.mjs";
import { ownerClient } from "../verification/control-plane.mjs";
import { stopVerificationServer } from "../verification/local-server.mjs";

const root = await mkdtemp(join(tmpdir(), "pinory-startup-"));
const env = isolatedEnvironment(root);
const projects = ["empty", "many"].map(id => ({ id, name: id, path: join(root, id),
  summary: "", executionMode: "host-unrestricted" }));
const sessionCount = Number(process.env.PINORY_STARTUP_SESSIONS ?? 300);
const latency = Number(process.env.PINORY_STARTUP_LATENCY ?? 0);
let child, web, browser;
try {
  for (const project of projects) await mkdir(project.path);
  provisionProjects(env.PINORY_HOME, projects);
  const plane = openControlPlane(join(env.PINORY_HOME, ".pi", "pinory", "control.sqlite"));
  let agentId;
  try { agentId = plane.projects.find(projects[1].id).assistantId; }
  finally { plane.database.close(); }
  const sessions = projectSessionDir(projects[1].path, agentId);
  await mkdir(sessions, { recursive: true });
  const timestamp = new Date().toISOString();
  const message = JSON.stringify({ type: "message", id: "message1", parentId: null, timestamp,
    message: { role: "user", content: "Verification conversation " + "x".repeat(24_000), timestamp: Date.now() } });
  for (let i = 0; i < sessionCount; i++) {
    const id = `session-${i}`;
    await writeFile(join(sessions, `${id}.jsonl`), JSON.stringify({ type: "session", version: 3, id,
      timestamp, cwd: projects[1].path }) + `\n${message}\n`);
  }
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise(done => socket.close(done));
  const backend = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [resolve("app/server/server.ts")], { windowsHide: true, stdio: ["ignore", "ignore", "inherit"],
    env: { ...env, PINORY_PORT: String(port), PINORY_HOST: "127.0.0.1", PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" } });
  const config = { configFile: false, plugins: [...hostUiPlugins(), {
    name: "verification-production-asset-cache",
    configurePreviewServer(server) {
      server.middlewares.use((request, response, next) => {
        if (/^\/assets\/.+-[\w-]{6,}\.[^/]+$/.test(request.url ?? ""))
          response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        next();
      });
    },
  }], logLevel: "error", build: { ...hostUiBuildOptions(process.cwd()), outDir: join(root, "dist") } };
  await build(config);
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${backend}/api/auth/status`).then(r => r.ok, () => false)) break;
    if (i === 99 || child.exitCode !== null) throw new Error("Verification server did not start");
    await delay(200);
  }
  const api = await ownerClient(backend);
  web = await preview({ ...config, preview: { host: "127.0.0.1", port: 0,
    proxy: { "/api": { target: backend, ws: true, xfwd: true } } } });
  const origin = `http://127.0.0.1:${web.httpServer.address().port}`;
  const viewport = { width: 1366, height: 880 };
  browser = await chromium.launch(verificationBrowserLaunchOptions(viewport));
  for (const project of projects) {
    const context = await browser.newContext({ viewport, locale: "zh-CN" });
    const cookie = api.cookie;
    const split = cookie.indexOf("=");
    await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: origin, httpOnly: true }]);
    await context.addInitScript(() => {
      if (window !== window.top) return;
      const times = window.pinoryTimings = {};
      new MutationObserver(() => {
        if (document.querySelector("iframe.workspace-frontend")) times.frame ??= performance.now();
        if (document.querySelector("iframe.workspace-frontend[srcdoc]")) times.sandbox ??= performance.now();
        if (document.querySelector('[data-surface="conversation"][data-placed]')) times.placed ??= performance.now();
        if (times.placed && !document.querySelector(".workspace-startup-cover")) times.visible ??= performance.now();
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["srcdoc", "data-placed"] });
    });
    const page = await context.newPage();
    if (latency) {
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", { offline: false, latency,
        downloadThroughput: 10 * 1024 * 1024, uploadThroughput: 5 * 1024 * 1024 });
    }
    for (let run = 0; run < 4; run++) {
      const bootResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/bootstrap");
      const sessionsResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/sessions");
      if (!run) await page.goto(`${origin}/?projectId=${project.id}`, { waitUntil: "commit" });
      else await page.reload({ waitUntil: "commit" });
      await page.waitForFunction(() => window.pinoryTimings?.visible);
      assert.equal((await (await bootResponse).json()).sessions.length, 0,
        "ordinary startup keeps session enumeration out of bootstrap");
      assert.equal((await (await sessionsResponse).json()).sessions.length, project.id === "many" ? sessionCount : 0);
      const result = await page.evaluate(() => {
        const resource = (r) => ({ name: new URL(r.name).pathname, start: Math.round(r.startTime),
          send: Math.round(r.requestStart), headers: Math.round(r.responseStart), end: Math.round(r.responseEnd), wireBytes: r.transferSize });
        const resources = performance.getEntriesByType("resource").map(resource);
        return { document: resource(performance.getEntriesByType("navigation")[0]),
          times: Object.fromEntries(Object.entries(window.pinoryTimings).map(([key, value]) => [key, Math.round(value)])),
          resources: resources.filter(r => /^\/assets\/|^\/api\//.test(r.name)) };
      });
      console.log(JSON.stringify({ project: project.id, sessionCount, latency, run, ...result }));
      await delay(300);
    }
    await context.close();
  }
} finally {
  try { await browser?.close(); }
  finally {
    try { await web?.close(); }
    finally {
      await stopVerificationServer(child);
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
    }
  }
}
