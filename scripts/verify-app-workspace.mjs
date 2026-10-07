// Real packaged App UIs, AppHost, Bridge and business APIs. No model requests.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { spawn } from "node:child_process";
import { createServer as socketServer } from "node:net";
import { chromium } from "playwright";

const workspace = resolve(import.meta.dirname, "..");
const root = mkdtempSync(join(tmpdir(), "pinory-app-contract-"));
process.env.PINORY_HOME = join(root, "home"); mkdirSync(process.env.PINORY_HOME);
const project = { id: "fixture", path: join(root, "project") }; mkdirSync(join(project.path, ".pi"), { recursive: true });
writeFileSync(join(project.path, ".pi", "settings.json"), JSON.stringify({ pinory: { approvalMode: "off" } }));
writeFileSync(join(project.path, "fixture.txt"), "真实文件预览");
writeFileSync(join(project.path, "pixel.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"));
const { handleAppApi } = await import("../app/server/app-api.ts");
const { readJsonBody } = await import("../app/server/http.ts");
const { openAppConnection, invalidateAppConnections } = await import("../app/core/apps/service.ts");
const { installExtensionHostApi } = await import("../app/core/extension-host-api.ts");
installExtensionHostApi();
const { createServer } = await import("vite");
const { default: vue } = await import("@vitejs/plugin-vue");
const reportDir = join(workspace, "reports", "extension-contract-verification"); mkdirSync(reportDir, { recursive: true });
const report = { passed: false, checks: [], pageErrors: [], consoleErrors: [] };
let browser, server, child;
try {
  const middleware = async (req, res, next) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/api/apps/")) return handleAppApi({ request: req, response: res, url, readBody: readJsonBody, findProject: id => id === project.id ? project : undefined });
    if (url.pathname !== "/fixture") return next();
    try {
      const connection = openAppConnection(project.path, project.id, url.searchParams.get("key"));
      const html = `<!doctype html><meta charset="utf-8"><style>html,body,#app{height:100%;margin:0}.app-host,.app-host-frame{width:100%;height:100%;border:0}</style><div id="app"></div><script type="module">
        import {createApp,h,reactive} from 'vue';
        import AppHost from '/app/ui/components/AppHost.vue';
        const state=reactive({dark:false,active:true}); const events=[]; window.fixture={state,events};
        createApp({render:()=>h(AppHost,{connection:${JSON.stringify(connection).replaceAll("<", "\\u003c")},projectId:${JSON.stringify(project.id)},projectPath:${JSON.stringify(project.path)},...state,onCompose:text=>events.push(text)})}).mount('#app');
      </script>`;
      res.setHeader("content-type", "text/html; charset=utf-8"); res.end(await server.transformIndexHtml(req.url, html));
    } catch (error) { res.statusCode = 500; res.end(String(error)); }
  };
  server = await createServer({ root: workspace, configFile: false, cacheDir: join(root, "vite-cache"), plugins: [vue(), { name: "verification-host", configureServer(vite) { vite.middlewares.use(middleware); } }], server: { host: "127.0.0.1", port: 0, cors: false, watch: { ignored: ["**/userdata/**", "**/runtime/**"] } }, optimizeDeps: { entries: [], include: ["vue"] } });
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true }); const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  page.on("pageerror", error => report.pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") report.consoleErrors.push(message.text()); });
  await page.goto(origin + "/fixture?key=pinory-files:files");
  const files = page.frameLocator("iframe");
  // Rows expose a filename button independently of row actions.
  await files.getByText("fixture.txt", { exact: true }).first().dblclick();
  await files.getByText("真实文件预览", { exact: true }).waitFor();
  assert.equal(await page.frames()[1].evaluate(() => { try { return parent.document.body !== null; } catch { return false; } }), false);
  await files.getByRole("button", { name: "编辑文本", exact: true }).click();
  await files.locator("textarea").fill("App 自己保存的内容");
  await files.getByRole("button", { name: "保存", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.app-host-error'));
  await files.getByText("App 自己保存的内容", { exact: true }).waitFor();
  assert.equal(readFileSync(join(project.path, "fixture.txt"), "utf8"), "App 自己保存的内容");
  report.checks.push("Files App loads in opaque sandbox, previews and saves through its own HTTP API");
  await files.getByRole("button", { name: "关闭预览", exact: true }).click();
  await files.getByText("pixel.png", { exact: true }).first().dblclick();
  await files.locator(".preview-image-button img").waitFor();
  assert.equal(await files.locator(".preview-image-button img").evaluate(image => new Promise(done => {
    if (image.complete) done(image.naturalWidth > 0); else { image.onload = () => done(image.naturalWidth > 0); image.onerror = () => done(false); }
  })), true);
  await page.screenshot({ path: join(reportDir, "files-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: join(reportDir, "files-mobile.png") });
  report.checks.push("Image preview uses authenticated connection URL on desktop and mobile");
  await page.goto(origin + "/fixture?key=pinory-tasks:tasks");
  const tasks = page.frameLocator("iframe"); await tasks.getByText("暂无任务。", { exact: true }).waitFor();
  await tasks.getByRole("button", { name: "心跳", exact: false }).click(); await tasks.getByLabel("启用心跳巡检").waitFor();
  await tasks.getByRole("button", { name: "梦境", exact: false }).click(); await tasks.getByLabel("启用梦境任务").waitFor();
  await page.screenshot({ path: join(reportDir, "tasks-mobile.png") });
  report.checks.push("Tasks App loads its actual panel and switches heartbeat/dream through common RPC");
  assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.consoleErrors, []);

  // Start the compiled Core from a package that contains no apps directory.
  const packageRoot = join(root, "package"); mkdirSync(packageRoot);
  cpSync(join(workspace, "build"), join(packageRoot, "build"), { recursive: true });
  cpSync(join(workspace, "resources"), join(packageRoot, "resources"), { recursive: true, filter: path => { const rel = relative(join(workspace, "resources"), path).replaceAll("\\", "/"); return rel !== "apps" && !rel.startsWith("apps/"); } });
  symlinkSync(join(workspace, "node_modules"), join(packageRoot, "node_modules"), "junction");
  const socket = socketServer(); await new Promise(done => socket.listen(0, "127.0.0.1", done)); const port = socket.address().port; await new Promise(done => socket.close(done));
  const coreOrigin = `http://127.0.0.1:${port}`; let log = "";
  child = spawn(process.execPath, [join(packageRoot, "build/server/server.js")], { cwd: packageRoot, windowsHide: true, env: { ...process.env, PINORY_HOME: join(packageRoot, "userdata"), PINORY_PORT: String(port), PINORY_HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", data => { log += data; }); child.stderr.on("data", data => { log += data; });
  let healthy = false;
  for (let i = 0; i < 100; i++) { try { const response = await fetch(coreOrigin + "/api/health"); if (response.ok) { healthy = true; break; } } catch {} await new Promise(done => setTimeout(done, 200)); }
  assert.equal(healthy, true, log);
  const bootstrap = await (await fetch(coreOrigin + "/api/bootstrap")).json();
  const coreProject = bootstrap.projects[0];
  mkdirSync(join(coreProject.path, ".pi"), { recursive: true });
  writeFileSync(join(coreProject.path, ".pi", "settings.json"), JSON.stringify({ pinory: { approvalMode: "off" } }));
  assert.deepEqual((await (await fetch(coreOrigin + `/api/apps/catalog?projectId=${coreProject.id}`)).json()).apps, []);
  const uploaded = await (await fetch(coreOrigin + `/api/attachments?operation=upload&projectId=${coreProject.id}&name=sample.txt`, { method: "POST", headers: { "content-type": "text/plain" }, body: "Core independent attachment" })).json();
  assert.ok(uploaded.relativePath, JSON.stringify(uploaded));
  const download = await fetch(coreOrigin + `/api/attachments?operation=download&projectId=${coreProject.id}&path=${encodeURIComponent(uploaded.relativePath)}`);
  assert.equal(await download.text(), "Core independent attachment");
  report.checks.push("Compiled Core starts with all Apps removed and chat attachments still upload/download");
  report.passed = true;
} finally {
  child?.kill(); await browser?.close(); await server?.close(); invalidateAppConnections();
  writeFileSync(join(reportDir, "report.json"), JSON.stringify(report, null, 2));
  if (child && child.exitCode === null) await new Promise(done => { child.once("exit", done); setTimeout(done, 3000); });
  if (!relative(realpathSync(tmpdir()), realpathSync(root)).startsWith("..")) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(JSON.stringify(report));
