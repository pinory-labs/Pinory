// Static React design preview only; production App/API behavior has separate checks.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { chromium } from "playwright";
import { verificationBrowserLaunchOptions, verificationReport } from "./context.mjs";

const argument = name => {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
};
assert.ok(argument("--build-dir"), "Build the preview and supply --build-dir");
const root = resolve(argument("--build-dir"));
const output = resolve(argument("--output-dir") ?? verificationReport("react-preview"));
mkdirSync(output, { recursive: true });
const report = { at: new Date().toISOString(), passed: false, results: [], screenshots: [], errors: [] };
const types = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css" };
const server = createServer((request, response) => {
  try {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const target = resolve(root, "." + (pathname === "/" ? "/preview.html" : decodeURIComponent(pathname)));
    const within = relative(root, target);
    if (within.startsWith("..") || isAbsolute(within)) { response.writeHead(403).end(); return; }
    response.writeHead(200, { "content-type": types[extname(target)] ?? "application/octet-stream" }).end(readFileSync(target));
  } catch { response.writeHead(404).end(); }
});
let browser, page;
try {
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch(verificationBrowserLaunchOptions({ width: 1440, height: 1000 }));
  report.browser = browser.version();
  page = await browser.newPage({ locale: "zh-CN" });
  page.setDefaultTimeout(15000);
  page.on("pageerror", error => report.errors.push(error.message));
  const sidebar = async () => {
    if (await page.getByRole("button", { name: "打开 文件", exact: true }).isVisible()) return;
    for (const name of ["打开导航", "显示侧边栏"]) {
      const button = page.getByRole("button", { name, exact: true }).first();
      if (await button.isVisible()) { await button.click(); return; }
    }
    assert.fail("Preview sidebar has no usable navigation control");
  };
  for (const width of [1440, 390]) for (const theme of ["light", "dark"]) for (const view of ["workspace", "app", "settings"]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.goto(origin);
    await page.locator(".pinory-design").waitFor();
    if (theme === "dark") await page.getByRole("button", { name: "切换主题", exact: true }).first().click();
    const sidebarBackground = await page.locator(".pinory-sidebar").evaluate(element => getComputedStyle(element).backgroundColor);
    assert.equal(sidebarBackground, theme === "dark" ? "rgb(27, 39, 51)" : "rgb(238, 243, 247)",
      `sidebar should use the ${theme} theme palette`);
    if (view === "app") {
      await sidebar();
      await page.getByRole("button", { name: "打开 文件", exact: true }).click();
      await page.getByRole("region", { name: "应用工作区", exact: true }).waitFor();
    } else if (view === "settings") {
      await sidebar();
      await page.locator("summary").filter({ hasText: "设置" }).click();
      await page.getByRole("button", { name: "主题", exact: true }).click();
      assert.equal(await page.locator(".pinory-settings-nav").evaluate(element => element.open), false,
        "navigating to settings closes the sidebar settings menu");
      const settingsNavBackground = await page.locator(".pinory-settings-nav").evaluate(element => getComputedStyle(element).backgroundColor);
      assert.equal(settingsNavBackground, "rgba(0, 0, 0, 0)", "the closed settings control blends into the sidebar");
      await page.getByText("切换日间或夜间模式。", { exact: true }).waitFor();
      assert.equal(await page.locator("[data-theme-catalog]").count(), 1, "theme choices use one merged list");
      await page.getByRole("button", { name: "全局", exact: true }).click();
      assert.equal(await page.getByRole("button", { name: "全局", exact: true }).getAttribute("aria-pressed"), "true");
      await page.getByRole("button", { name: "当前项目", exact: true }).click();
      assert.equal(await page.getByRole("button", { name: "跟随全局", exact: true }).count(), 1);
      await page.getByRole("button", { name: /余烬/ }).click();
      assert.equal(await page.getByRole("button", { name: /余烬/ }).getAttribute("aria-pressed"), "true");
      await page.getByRole("button", { name: theme === "light" ? "日间" : "夜间", exact: true }).click();
      assert.equal(await page.getByRole("button", { name: theme === "light" ? "日间" : "夜间", exact: true }).getAttribute("aria-pressed"), "true");
    } else {
      const input = page.locator("textarea").first();
      await input.fill("预览交互检查");
      await page.getByRole("button", { name: "发送", exact: true }).click();
      await page.getByText("预览交互检查", { exact: true }).waitFor();
      if (width === 390) {
        await page.getByRole("button", { name: "显示右侧栏", exact: true }).click();
        await page.locator(".pinory-inspector").waitFor();
        await page.locator(".pinory-inspector").getByRole("button", { name: "隐藏右侧栏", exact: true }).click();
        await input.click();
      }
    }
    assert.equal(await page.locator(".pinory-design").evaluate(element => element.closest(".dark") !== null), theme === "dark",
      `${view} preview should render the requested ${theme} mode`);
    const bounds = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
    assert.ok(bounds.scroll <= bounds.width, JSON.stringify(bounds));
    const screenshot = `${view}-${width}-${theme}.png`;
    await page.screenshot({ path: join(output, screenshot) });
    report.screenshots.push(screenshot);
    report.results.push(`${view} ${width} ${theme}`);
    if (view === "settings") {
      for (const [pageName, heading, key] of [
        ["账户", "账户信息", "account"], ["Agent", "Agent 规则", "agent"], ["打开方式", "默认打开方式", "file-open"],
      ]) {
        await page.getByRole("button", { name: pageName, exact: true }).click();
        await page.getByText(heading, { exact: true }).first().waitFor();
        const settingsScreenshot = `settings-${key}-${width}-${theme}.png`;
        await page.screenshot({ path: join(output, settingsScreenshot) });
        report.screenshots.push(settingsScreenshot);
        report.results.push(`settings ${key} ${width} ${theme}`);
      }
      assert.equal(await page.getByRole("button", { name: "打开方式", exact: true }).count(), 1,
        "the file-default setting has a distinct label from extension apps");
    }
  }
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.failure = String(error); process.exitCode = 1;
  await page?.screenshot({ path: join(output, "failure.png") }).catch(() => {});
} finally {
  await browser?.close();
  await new Promise(done => server.close(done));
  writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report, null, 2));
