import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hostUiPlugins } from "../../scripts/host-ui-plugins.mjs";
import { createServer } from "vite";
import { chromium } from "playwright";
import { verificationBrowserExecutable, verificationReport, verificationTemp } from "./context.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const fixtureRoot = mkdtempSync(join(verificationTemp(), "pinory-react-controls-"));
const reportRoot = process.argv[2] ? resolve(process.argv[2]) : verificationReport();
mkdirSync(reportRoot, { recursive: true });
const sourceUrl = path => `/@fs/${join(repo, path).replaceAll("\\", "/")}`;
const reviewSummaryFixture = { repository: true, files: [
  { path: "src/a.ts", status: "modified", indexStatus: " ", worktreeStatus: "M", staged: false, unstaged: true, additions: 2, deletions: 1, binary: false },
  { path: "README.md", status: "added", indexStatus: "A", worktreeStatus: " ", staged: true, unstaged: false, additions: 1, deletions: 0, binary: false },
], additions: 3, deletions: 1, turn: { sessionId: "session-1", files: [
  { path: "src/a.ts", operation: "edited", additions: 2, deletions: 1, truncated: false },
], additions: 2, deletions: 1, truncated: false } };
writeFileSync(join(fixtureRoot, "index.html"), '<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/main.tsx"></script></body></html>');
writeFileSync(join(fixtureRoot, "main.tsx"), `
import React, { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppActionsMenu } from '${sourceUrl("app/ui/react/AppActionsMenu.tsx")}';
import { AppDetailsDialog } from '${sourceUrl("app/ui/react/AppDetailsDialog.tsx")}';
import { ExtensionSettingsSummary } from '${sourceUrl("app/ui/react/ExtensionSettingsSummary.tsx")}';
import { OwnerAccountSettings } from '${sourceUrl("app/ui/react/OwnerAccountSettings.tsx")}';
import { StandaloneBottomBar } from '${sourceUrl("app/ui/react/StandaloneBottomBar.tsx")}';
import { SecurityRunnerSettings } from '${sourceUrl("app/ui/react/SecurityRunnerSettings.tsx")}';
import { SecretApprovalDialog } from '${sourceUrl("app/ui/react/SecretApprovalDialog.tsx")}';
import { UserInputRequestDialog } from '${sourceUrl("app/ui/react/UserInputRequestDialog.tsx")}';
import { PlatformCenter } from '${sourceUrl("app/ui/react/PlatformCenter.tsx")}';
import { ReviewPanel } from '${sourceUrl("app/ui/react/ReviewPanel.tsx")}';
import '${sourceUrl("app/ui/styles.css")}';
const reviewSummaryFixture = ${JSON.stringify(reviewSummaryFixture)};
function App() {
  const [action, setAction] = useState(''), [details, setDetails] = useState(false), [dark, setDark] = useState(false), [pageAction, setPageAction] = useState(''), [secretOpen, setSecretOpen] = useState(false), [secretResult, setSecretResult] = useState(''), [platformOpen, setPlatformOpen] = useState(false), [userInputOpen, setUserInputOpen] = useState(false), [userInputResult, setUserInputResult] = useState(''), [reviewResult, setReviewResult] = useState(''), [reviewProject, setReviewProject] = useState('project');
  const apps = [{ key: 'files', label: '文件', icon: 'folder' }, { key: 'tasks', label: '任务', icon: 'chart' }];
  const userInputRequest = { id: 'request-1', projectId: 'project', extensionId: 'sample-app', extensionKind: 'app', title: '填写订单信息', message: '扩展正在等待必要信息。', fields: [{ id: 'account', label: '账号', required: true, maxLength: 80 }, { id: 'password', label: '密码', type: 'password' }] };
  const detailsData = { label: '验证应用', packageVersion: '2.4.1', status: '运行中', mcp: { runtime: { stage: 'ready', status: 'connected', elapsedMs: 230, backend: 'worker' } }, runtimes: [{ id: 'main', startup: { backend: 'container', totalMs: 510, dependencyPreparationMs: 110, processStartMs: 210, initializationMs: 190 } }] };
  const secretRequest = { kind: 'use', id: 'secret-test', projectId: 'project', pluginId: 'sample', secretRef: { source: 'provider', provider: '测试服务', id: 'credential' }, field: 'secret', action: 'browser_type', taskId: 'task-1', origin: 'example.test', approvalFields: ['username', 'secret'], expiresAt: null };
  const launchDialog = { action: 'install', launch: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', projectId: 'project', packageId: 'sample', viewId: 'view', name: '验证 App', url: '/apps/sample/', sessionId: 'session', sessionPending: false } };
  if (location.pathname === '/secret') return <main className="app-shell"><button type="button" onClick={() => setSecretOpen(true)}>打开凭据授权</button><output data-testid="secret-result">{secretResult}</output>{secretOpen && <SecretApprovalDialog request={secretRequest} status={{ requiresUnlock: true, label: '测试账号' }} pluginLabel="测试插件" busy={false} error="" dark={false} onApprove={(password, scope) => { setSecretResult(JSON.stringify({ passwordReceived: password === 'test-master-password', scope })); setSecretOpen(false); }} onDeny={() => { setSecretResult('denied'); setSecretOpen(false); }} />}</main>;
  if (location.pathname === '/user-input') return <main className="app-shell"><button type="button" onClick={() => setUserInputOpen(true)}>打开待输入请求</button><output data-testid="user-input-result">{userInputResult}</output>{userInputOpen && <UserInputRequestDialog request={userInputRequest} busy={false} error="" onSubmit={values => { setUserInputResult(JSON.stringify(values)); setUserInputOpen(false); }} onCancel={() => { setUserInputResult('cancelled'); setUserInputOpen(false); }} />}</main>;
  if (location.pathname === '/review') return <main className="app-shell"><button type="button" onClick={() => setReviewProject('other-project')}>切换项目</button><ReviewPanel projectId={reviewProject} turn={reviewSummaryFixture.turn} loading={false} error="" onRefresh={() => setReviewResult('refreshed')} onUpdated={() => setReviewResult('updated')} /><output data-testid="review-result">{reviewResult}</output></main>;
  if (location.pathname === '/platform') return <main className="app-shell"><button type="button" onClick={() => setPlatformOpen(true)}>打开入口设置</button><PlatformCenter dark={false} launchDialog={platformOpen ? launchDialog : undefined} onClose={() => setPlatformOpen(false)} /></main>;
  return <main className="app-shell" data-theme={dark ? 'dark' : 'light'}>
    {location.pathname === '/runner' ? <SecurityRunnerSettings executionMode="project-isolated" /> : <>
    <button type="button" data-testid="focus-origin">焦点起点</button>
    <AppActionsMenu busy={false} dark={dark} onAction={next => { setAction(next); if (next === 'details') setDetails(true); }} />
    <output data-testid="menu-action">{action}</output>
    {details && <AppDetailsDialog details={detailsData} onClose={() => setDetails(false)} />}
    <StandaloneBottomBar apps={apps} activeKey="files" sidebarOpen={false} dark={dark} showClose={true} showChat={true} chatOpen={false}
      onOpenSidebar={() => setPageAction('settings')} onOpenApp={app => setPageAction(app.key)} onCloseApp={() => setPageAction('close')}
      onToggleTheme={() => setDark(value => !value)} onOpenChat={() => setPageAction('chat')} />
    <output data-testid="navigation-action">{pageAction}</output>
    <OwnerAccountSettings user={{ userId:"owner", username:"owner", provider:"local-owner" }} />
    <ExtensionSettingsSummary kind="plugin" id="sample" displayPath="/project/.pi/plugins/sample" description="验证插件" skills={['inspect']} />
    </>}
  </main>;
}
createRoot(document.querySelector('#root')).render(<App />);
`);

const report = { errors: [], passed: false, screenshot: "" };
let server, browser;
try {
  server = await createServer({ configFile: false, root: fixtureRoot, plugins: hostUiPlugins(),
    optimizeDeps: { noDiscovery: true, include: ["react", "react-dom/client"] },
    server: { host: "127.0.0.1", port: 0, fs: { allow: [repo, fixtureRoot] } }, logLevel: "error" });
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const executablePath = verificationBrowserExecutable();
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 } });
  await context.route("**/api/apps/activity", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) }));
  const reviewActions = [];
  await context.route(url => url.pathname === "/api/review" && url.searchParams.get("source") === "git", route =>
    route.fulfill({ json: { ...reviewSummaryFixture, turn: undefined } }));
  await context.route("**/api/review/turn-diff**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
    path: "src/a.ts", truncated: false, content: "@@ -1,1 +1,2 @@\n-old value\n+new value\n+second line"
  }) }));
  await context.route("**/api/review/diff**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
    path: "src/a.ts", truncated: true, content: "diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n-old value\n+new value"
  }) }));
  await context.route("**/api/review/action", async route => {
    const action = route.request().postDataJSON();
    reviewActions.push(action);
    const files = reviewSummaryFixture.files.flatMap(file => {
      if (action.action === "revert" && (!action.path || action.path === file.path)) return [];
      if (action.path !== file.path) return [file];
      if (action.action === "stage") return [{ ...file, staged: true, unstaged: false }];
      if (action.action === "unstage") return [{ ...file, staged: false, unstaged: true }];
      return [file];
    });
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      repository: true, files, additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0)
    }) });
  });
  let sessionReads = 0;
  const ownerSession = (index = 0) => {
    const createdAt = 1794100000000 - index * 60000;
    return { id: index === 0 ? "current" : `session-${index}`, createdAt,
      lastActiveAt: createdAt + 1000, expiresAt: createdAt + 86_400_000, ipAddress: "",
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0" };
  };
  let ownerSessions = [ownerSession()];
  let runnerStatusReads = 0, runnerConfigPosts = 0, runnerCheckPosts = 0, runnerConfig;
  await context.route("**/api/auth/sessions", route => {
    sessionReads++;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ currentSessionId: "current", sessions: ownerSessions }) });
  });
  await context.route("**/api/security/runner-status", route => {
    runnerStatusReads++;
    const config = { runtime: "auto", image: "", network: "bridge", dnsServers: [], probeTarget: "" };
    const state = runnerStatusReads === 1 ? undefined : runnerStatusReads === 2 ? "preparing" : "failed";
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ config,
      effective: { ...config, image: "pinory-security-runner:supervisor-v4", overridden: { runtime: false, image: false, network: false, dnsServers: false, probeTarget: false } },
      strictConfigured: false, platform: "win32", buildDirectory: "C:\\Pinory", wslDistributions: ["Ubuntu"],
      ...(state ? { preparation: { state, message: state === "preparing" ? "正在准备容器" : "WSL 环境尚未准备。启用 WSL 2 后重新准备并检测。" } } : {}) }) });
  });
  await context.route("**/api/security/runner-config", async route => {
    runnerConfigPosts++; runnerConfig = route.request().postDataJSON();
    await new Promise(resolve => setTimeout(resolve, 1200));
    const config = { runtime: "docker", image: runnerConfig.image, network: runnerConfig.network, dnsServers: runnerConfig.dnsServers, probeTarget: runnerConfig.probeTarget };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ config,
      effective: { ...config, overridden: { runtime: false, image: false, network: false, dnsServers: false, probeTarget: false } },
      strictConfigured: false, platform: "win32", buildDirectory: "C:\\Pinory", wslDistributions: ["Ubuntu"] }) });
  });
  await context.route("**/api/security/runner-check", route => {
    runnerCheckPosts++;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ready: false, stage: "runtime", message: "WSL 环境尚未准备。启用 WSL 2 后重新准备并检测。" }) });
  });
  await verifyReviewControls(context, origin, report, reviewActions);
  console.log("Review controls verified: view per-session changes, request Git on demand, and clear stale project state.");
  if (process.env.PINORY_VERIFY_REVIEW_ONLY !== "1") {
  const runnerPage = await context.newPage();
  runnerPage.on("pageerror", error => report.errors.push(error.message));
  await runnerPage.goto(origin + "/runner");
  const runner = runnerPage.locator(".runner-setup");
  await runner.waitFor();
  assert.equal(runnerStatusReads, 1, "Mount should fetch runner status once");
  await runner.locator(":scope > summary").click();
  await runner.getByText("Windows 首次准备可能需要 WSL 2", { exact: false }).waitFor();
  await runner.locator(".advanced-settings > summary").click();
  await runner.getByLabel("WSL 发行版").selectOption("Ubuntu");
  await runner.getByRole("button", { name: "自动准备并检查", exact: true }).click();
  await runner.getByText("WSL 环境尚未准备。启用 WSL 2 后重新准备并检测。", { exact: false }).waitFor();
  assert.equal(runnerConfigPosts, 1); assert.equal(runnerCheckPosts, 1);
  assert.deepEqual(runnerConfig, { backend: "container", runtime: "docker", image: "pinory-security-runner:supervisor-v4", network: "bridge", dnsServers: [], probeTarget: "", wslDistribution: "Ubuntu" });
  assert.ok(runnerStatusReads >= 3, "Long preparation must poll environment status");
  await runnerPage.close();

  const page = await context.newPage();
  page.on("pageerror", error => report.errors.push(error.message));
  await page.goto(origin);
  await page.getByRole("heading", { name: "账户", exact: true }).waitFor();
  await page.getByText("当前登录", { exact: true }).waitFor();
  assert.equal(sessionReads, 1, "Mount should fetch the session list once");
  const sessionList = page.locator(".account-session-list");
  assert.ok(await sessionList.evaluate(element => element.getBoundingClientRect().height <= 120), "Device list should stay compact");
  assert.equal(await sessionList.evaluate(element => element.scrollHeight === element.clientHeight), true, "A short session list should not reserve blank rows");
  assert.ok(await page.getByRole("heading", { name: "登录设备", exact: true }).isVisible());
  const refreshResponse = page.waitForResponse(response => response.url().includes("/api/auth/sessions") && response.request().method() === "GET");
  await page.getByRole("button", { name: "刷新登录记录" }).click();
  await refreshResponse;
  assert.equal(sessionReads, 2, "Refresh should make one new request");
  const refreshOwnerSessions = async () => {
    const response = page.waitForResponse(result => result.url().includes("/api/auth/sessions") && result.request().method() === "GET");
    await page.getByRole("button", { name: "刷新登录记录" }).click();
    await response;
  };
  ownerSessions = Array.from({ length: 5 }, (_, index) => ownerSession(index));
  await refreshOwnerSessions();
  assert.equal(await sessionList.evaluate(element => element.classList.contains("account-session-list-scrollable")), false, "Five sessions should not enable scrolling");
  assert.equal(await sessionList.evaluate(element => element.scrollHeight === element.clientHeight), true, "Five sessions should fit without an internal scrollbar");
  ownerSessions = [...ownerSessions, ownerSession(5)];
  await refreshOwnerSessions();
  assert.equal(await sessionList.evaluate(element => element.classList.contains("account-session-list-scrollable")), true, "More than five sessions should enable internal scrolling");
  assert.equal(await sessionList.evaluate(element => element.scrollHeight > element.clientHeight && element.clientHeight <= 300), true, "Long device lists should scroll within the bounded list");
  ownerSessions = [ownerSession()];
  await refreshOwnerSessions();

  const actionTrigger = page.getByRole("button", { name: "应用操作" });
  await actionTrigger.click();
  await page.getByRole("menuitem", { name: "刷新界面" }).waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "刷新界面");
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "重载应用");
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("menu").count(), 0);
  assert.equal(await actionTrigger.evaluate(element => element === document.activeElement), true);

  await actionTrigger.click();
  await page.getByRole("menuitem", { name: "应用信息" }).click();
  const dialog = page.getByRole("dialog", { name: "应用信息" });
  await dialog.getByText("MCP 阶段", { exact: true }).waitFor();
  await dialog.getByText("依赖准备 0.11 秒；进程启动 0.21 秒；模块初始化 0.19 秒").waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await actionTrigger.evaluate(element => element === document.activeElement), true);

  await page.getByRole("button", { name: "打开 任务" }).click();
  assert.equal(await page.getByTestId("navigation-action").innerText(), "tasks");
  await page.getByRole("button", { name: "切换夜间模式" }).click();
  assert.equal(await page.getByRole("button", { name: "切换日间模式" }).getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "打开应用会话" }).click();
  assert.equal(await page.getByTestId("navigation-action").innerText(), "chat");
  assert.equal(await page.getByText(".pi/settings.json · plugins.entries.sample.config").count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "Mobile viewport must not overflow horizontally");
  report.screenshot = join(reportRoot, "react-controls-mobile.png");
  await page.screenshot({ path: report.screenshot, fullPage: true });
  assert.deepEqual(report.errors, []);

  const secretPage = await context.newPage();
  secretPage.on("pageerror", error => report.errors.push(error.message));
  await secretPage.goto(origin + "/secret");
  const secretTrigger = secretPage.getByRole("button", { name: "打开凭据授权" });
  await secretTrigger.click();
  const secretDialog = secretPage.getByRole("dialog", { name: "使用凭据" });
  const secretPassword = secretDialog.getByLabel("保险库主密码");
  await secretPassword.waitFor();
  assert.equal(await secretPassword.evaluate(element => element === document.activeElement), true, "Unlock password should receive focus on open");
  await secretPassword.fill("test-master-password");
  await secretDialog.getByLabel("凭据授权范围").selectOption("task");
  await secretDialog.getByRole("button", { name: "解锁并允许" }).click();
  assert.equal(await secretPage.getByTestId("secret-result").innerText(), '{"passwordReceived":true,"scope":"task"}');
  assert.equal(await secretTrigger.evaluate(element => element === document.activeElement), true, "Focus should return to the trigger after approval");
  await secretTrigger.click();
  await secretPage.keyboard.press("Escape");
  assert.equal(await secretPage.getByTestId("secret-result").innerText(), "denied", "Escape should deny without submitting the password");
  assert.deepEqual(report.errors, []);
  await secretPage.close();

  const userInputPage = await context.newPage();
  userInputPage.on("pageerror", error => report.errors.push(error.message));
  await userInputPage.goto(origin + "/user-input");
  const userInputTrigger = userInputPage.getByRole("button", { name: "打开待输入请求" });
  await userInputTrigger.click();
  const userInputDialog = userInputPage.getByRole("dialog", { name: "填写订单信息" });
  const accountInput = userInputDialog.getByLabel("账号");
  await accountInput.waitFor();
  assert.equal(await accountInput.evaluate(element => element === document.activeElement), true, "The first extension input should receive focus");
  assert.equal(await accountInput.getAttribute("required"), "");
  assert.equal(await accountInput.getAttribute("maxlength"), "80");
  await accountInput.fill("order-account");
  await userInputDialog.getByLabel("密码").fill("private-value");
  await userInputDialog.getByRole("button", { name: "继续" }).click();
  assert.equal(await userInputPage.getByTestId("user-input-result").innerText(), '{"account":"order-account","password":"private-value"}');
  assert.equal(await userInputTrigger.evaluate(element => element === document.activeElement), true, "Focus should return after a submitted request closes");
  await userInputTrigger.click();
  await userInputPage.keyboard.press("Escape");
  assert.equal(await userInputPage.getByTestId("user-input-result").innerText(), "cancelled", "Escape should cancel without submitting input values");
  assert.equal(await userInputTrigger.evaluate(element => element === document.activeElement), true, "Focus should return after cancellation");
  assert.deepEqual(report.errors, []);
  await userInputPage.close();

  const platformPage = await context.newPage();
  platformPage.on("pageerror", error => report.errors.push(error.message));
  await platformPage.goto(origin + "/platform");
  await platformPage.getByRole("button", { name: "打开入口设置" }).click();
  const platformDialog = platformPage.getByRole("dialog", { name: "添加到主屏幕" });
  const address = platformDialog.getByLabel("应用地址");
  await address.waitFor();
  assert.match(await address.inputValue(), /exclusive=1/);
  await platformDialog.getByLabel("独占模式").uncheck();
  assert.doesNotMatch(await address.inputValue(), /exclusive=1/);
  assert.equal(await platformDialog.getByLabel("提供右栏 Agent 会话").count(), 0);
  await platformDialog.getByLabel("独占模式").check();
  await platformDialog.getByLabel("提供右栏 Agent 会话").check();
  assert.match(await address.inputValue(), /exclusive=1.*agent=1/);
  await platformPage.keyboard.press("Escape");
  assert.equal(await platformPage.getByRole("dialog", { name: "添加到主屏幕" }).count(), 0);
  assert.deepEqual(report.errors, []);
  await platformPage.close();
  // Delegation uses the actual Pi -> React flow in verify-process-presentation.mjs --cooperation.
  console.log("React controls verified: runner setup, menus, credential approval, PWA launch options, owner sessions and mobile layout.");
  }
  report.passed = true;
  await context.close();
} finally {
  await browser?.close();
  await server?.close();
  rmSync(fixtureRoot, { recursive: true, force: true });
  writeFileSync(join(reportRoot, "react-controls.json"), JSON.stringify(report, null, 2));
}
async function verifyReviewControls(context, origin, report, reviewActions) {
  const page = await context.newPage();
  page.on("pageerror", error => report.errors.push(error.message));
  let gitReads = 0;
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === "/api/review" && url.searchParams.get("source") === "git") gitReads++;
  });
  await page.goto(origin + "/review");
  const panel = page.getByRole("region", { name: "文件改动审核" });
  const openTurnDiff = async () => {
    await panel.getByRole("button", { name: /src\/a\.ts/ }).click();
    await panel.getByText("+new value", { exact: true }).waitFor();
  };
  await openTurnDiff();
  assert.equal(gitReads, 0, "Viewing a conversation's changes must not query Git");
  await panel.getByRole("tab", { name: /工作区/ }).click();
  const row = panel.locator(".review-file-row").filter({ hasText: "src/a.ts" });
  await row.getByRole("button", { name: /src\/a\.ts/ }).click();
  await panel.getByText("已截断", { exact: true }).waitFor();
  assert.equal(gitReads, 1);
  await row.hover();
  await row.locator('button[title="暂存文件"]').click();
  await page.getByTestId("review-result").getByText("updated").waitFor();
  assert.deepEqual(reviewActions[0], { projectId: "project", action: "stage", path: "src/a.ts" });
  await row.hover();
  await row.locator('button[title="取消暂存"]').click();
  await row.locator('button[title="暂存文件"]').waitFor({ state: "attached" });
  assert.deepEqual(reviewActions[1], { projectId: "project", action: "unstage", path: "src/a.ts" });
  page.once("dialog", dialog => { void dialog.accept(); });
  await row.hover();
  await row.locator('button[title="放弃文件改动"]').click();
  await row.waitFor({ state: "detached" });
  assert.deepEqual(reviewActions[2], { projectId: "project", action: "revert", path: "src/a.ts" });
  const gitRefresh = page.waitForResponse(response => new URL(response.url()).searchParams.get("source") === "git");
  await panel.getByRole("button", { name: "刷新改动" }).click();
  await gitRefresh;
  assert.equal(gitReads, 2);
  await panel.getByRole("tab", { name: /本轮/ }).click();
  await panel.getByRole("button", { name: "刷新改动" }).click();
  assert.equal(await page.getByTestId("review-result").innerText(), "refreshed");
  await openTurnDiff();
  await page.getByRole("button", { name: "切换项目" }).click();
  assert.equal(await panel.getByText("+new value", { exact: true }).count(), 0, "A project switch must synchronously clear the old project's diff");
  assert.deepEqual(report.errors, []);
  await page.close();
}
