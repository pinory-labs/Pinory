import { verificationReport } from "./context.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { verificationTemp as tmpdir } from "./context.mjs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hostUiPlugins } from "../../scripts/host-ui-plugins.mjs";
import { createServer } from "vite";
import { chromium } from "playwright";

// Exercise the real dialog with mocked HTTP responses, never an installed extension.
const repo = fileURLToPath(new URL("../../", import.meta.url));
const fixtureRoot = mkdtempSync(join(tmpdir(), "pinory-uninstall-ui-"));
const reportRoot = verificationReport();
mkdirSync(reportRoot, { recursive: true });
const sourceUrl = path => `/@fs/${join(repo, path).replaceAll("\\", "/")}`;
writeFileSync(join(fixtureRoot, "index.html"), '<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="app"></div><script type="module" src="/main.tsx"></script></body></html>');
writeFileSync(join(fixtureRoot, "main.tsx"), `
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ExtensionUninstallDialog as Dialog } from '${sourceUrl("app/ui/react/ExtensionUninstallDialog.tsx")}';
import '${sourceUrl("app/ui/styles.css")}';
function Fixture() {
  const [opened, setOpened] = useState(false), [result, setResult] = useState('');
  return <><button onClick={() => setOpened(true)}>开始卸载</button><output>{result}</output>{opened && <Dialog request={window.fixtureRequest}
    onClose={() => { setOpened(false); setResult('closed'); }}
    onCompleted={(request, warning) => { setOpened(false); setResult(JSON.stringify({ request, warning })); }} />}</>;
}
createRoot(document.querySelector('#app')).render(<StrictMode><Fixture /></StrictMode>);
`);
const report = { viewports: [], errors: [], passed: false };
let server, browser;
try {
  server = await createServer({ configFile: false, root: fixtureRoot, plugins: hostUiPlugins(),
    optimizeDeps: { noDiscovery: true, include: ["react", "react-dom/client"] },
    server: { host: "127.0.0.1", port: 0, fs: { allow: [repo, fixtureRoot] } }, logLevel: "error" });
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const executablePath = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  for (const [width, height, scope, theme] of [[1440, 1000, "project", "light"], [1440, 1000, "global", "dark"], [390, 844, "global", "light"], [320, 568, "global", "light"], [844, 390, "global", "light"]]) {
    const context = await browser.newContext({ viewport: { width, height } });
    const request = { projectId: "origin-project", kind: "plugin", name: "验证插件", targetPath: "F:/fixture/.pi/extensions/fixture" };
    const directories = Array.from({ length: scope === "project" ? 1 : 14 }, (_, index) => ({
      path: `F:/fixture/${index === 0 ? "userdata" : "项目名称" + index + "-" + "长目录".repeat(12)}/.pi/data/plugin.fixture`,
      scope: index === 0 && scope === "global" ? "global" : "project",
      label: index === 0 && scope === "global" ? "全局数据" : "项目：项目名称" + index,
      shared: scope === "global" && index === 1
    }));
    const plan = { ...request, resourceId: "fixture", scope, dataDirectories: directories };
    let failPlan = scope === "global", failRemove = scope === "global", planCount = 0, removeCount = 0, releaseRemoval;
    let acknowledgeRemoval;
    const removalStarted = new Promise(done => { acknowledgeRemoval = done; });
    const removals = [];
    await context.addInitScript(({ request, theme }) => { window.fixtureRequest = request; document.addEventListener("DOMContentLoaded", () => { document.documentElement.dataset.theme = theme; }); }, { request, theme });
    await context.route("**/api/resources/**", async route => {
      const path = new URL(route.request().url()).pathname;
      assert.equal(route.request().postDataJSON().projectId, request.projectId);
      if (path.endsWith("-plan")) {
        planCount++;
        return route.fulfill({ status: failPlan ? 400 : 200, contentType: "application/json", body: JSON.stringify(failPlan ? { error: "计划检查失败" } : { plan }) });
      }
      removeCount++;
      removals.push(route.request().postDataJSON());
      const pending = failRemove ? new Promise(done => { releaseRemoval = done; }) : undefined;
      acknowledgeRemoval();
      if (pending) await pending;
      return route.fulfill({ status: failRemove ? 500 : 200, contentType: "application/json", body: JSON.stringify(failRemove
        ? { error: "运行环境刷新失败，扩展与数据已恢复", transaction: { rolledBack: true } }
        : { success: true, transaction: { phases: scope === "global" ? [{ name: "cleanup", status: "failed" }] : [], retainedBackupPaths: ["F:/fixture/.pi/data/.plugin.fixture.backup-example"] } }) });
    });
    const page = await context.newPage();
    page.on("pageerror", error => report.errors.push(error.message));
    try {
      await page.goto(origin);
      await page.getByRole("button", { name: "开始卸载", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "卸载插件", exact: true });
      if (failPlan) {
        await dialog.getByRole("alert").filter({ hasText: "计划检查失败" }).waitFor();
        assert.equal(await dialog.getByRole("button", { name: "卸载并保留数据", exact: true }).isDisabled(), true);
        failPlan = false;
        await dialog.getByRole("button", { name: "重试", exact: true }).click();
      }
      await dialog.getByText(plan.targetPath, { exact: true }).waitFor();
      assert.equal(await dialog.locator('input[type="radio"][value="keep"]').isChecked(), true);
      assert.equal(await dialog.locator('input[type="checkbox"]:checked').count(), 0);
      assert.equal(await dialog.locator('input[type="checkbox"]:disabled').count(), directories.length);
      if (scope === "global") {
        await dialog.getByLabel("删除选中的数据目录", { exact: true }).check();
        assert.equal(await dialog.locator('input[type="checkbox"]:checked').count(), directories.length - 1);
        assert.equal(await dialog.locator('input[type="checkbox"]').nth(1).isChecked(), false);
        await dialog.getByText("同名扩展的其他安装也可能使用此目录，删除将同时清除它们的数据。", { exact: true }).waitFor();
        await dialog.locator('input[type="checkbox"]').last().uncheck();
      }
      const layout = await dialog.evaluate(element => {
        const box = element.getBoundingClientRect(), footer = element.querySelector("footer").getBoundingClientRect(), body = element.querySelector(".dialog-body");
        return { x: box.x, y: box.y, width: box.width, height: box.height, bottom: box.bottom, footerBottom: footer.bottom, footerTop: footer.top,
          clientWidth: element.clientWidth, scrollWidth: element.scrollWidth, bodyHeight: body.clientHeight, bodyScrollHeight: body.scrollHeight, overflowY: getComputedStyle(body).overflowY };
      });
      assert.ok(layout.x >= 0 && layout.y >= 0 && layout.x + layout.width <= width && layout.bottom <= height, JSON.stringify(layout));
      assert.ok(layout.footerTop >= layout.y && layout.footerBottom <= layout.bottom, "Confirmation footer must stay visible");
      assert.ok(layout.scrollWidth <= layout.clientWidth + 1, "Dialog must not overflow horizontally");
      if (scope === "global") assert.ok(layout.bodyScrollHeight > layout.bodyHeight && layout.overflowY === "auto", "Long directory lists must scroll inside the dialog");
      const screenshot = join(reportRoot, `extension-uninstall-${width}-${height}-${theme}.png`);
      await page.screenshot({ path: screenshot });
      await dialog.getByRole("button", { name: scope === "global" ? "卸载并删除数据" : "卸载并保留数据", exact: true }).click();
      await removalStarted;
      if (scope === "global") {
        // The mocked request is still pending: close and Escape must not cancel it or send a duplicate.
        assert.equal(removeCount, 1);
        assert.equal(await dialog.getByRole("button", { name: "正在卸载…", exact: true }).isDisabled(), true);
        assert.equal(await dialog.getByRole("button", { name: "取消", exact: true }).isDisabled(), true);
        await dialog.getByRole("button", { name: "关闭", exact: true }).click();
        await page.keyboard.press("Escape");
        assert.equal(await dialog.count(), 1);
        releaseRemoval(); releaseRemoval = undefined;
        await dialog.getByRole("alert").filter({ hasText: "运行环境刷新失败" }).waitFor();
        failRemove = false;
        await dialog.getByRole("button", { name: "卸载并删除数据", exact: true }).click();
      }
      await dialog.waitFor({ state: "hidden" });
      const result = JSON.parse(await page.locator("output").innerText());
      assert.deepEqual(result.request, request);
      const expectedPaths = scope === "project" ? [] : directories.filter((directory, index) => !directory.shared && index !== directories.length - 1).map(directory => directory.path);
      for (const removal of removals) assert.deepEqual(removal.deleteDataPaths, expectedPaths);
      if (scope === "global") assert.match(result.warning, /备份未完全删除.*backup-example/);
      assert.equal(planCount, scope === "global" ? 2 : 1);
      assert.equal(removeCount, scope === "global" ? 2 : 1);
      report.viewports.push({ width, height, scope, theme, layout, screenshot, planCount, removeCount });
    } finally { releaseRemoval?.(); await context.close(); }
  }
  assert.deepEqual(report.errors, []);
  report.passed = true;
} finally {
  await browser?.close();
  await server?.close();
  rmSync(fixtureRoot, { recursive: true, force: true });
  writeFileSync(join(reportRoot, "extension-uninstall-ui.json"), JSON.stringify(report, null, 2));
}
console.log(`Extension uninstall UI verified at ${report.viewports.length} viewports.`);
