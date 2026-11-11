import { verificationReport } from "./context.mjs";
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const origin = process.env.PINORY_VERIFY_ORIGIN ?? 'http://127.0.0.1:30142';
const bootstrap = await (await fetch(origin + '/api/bootstrap')).json();
const projectId = bootstrap.projects[0].id;
const sessions = [{ id: 'security-qa-session', projectId, title: '权限验收', time: '刚刚', branch: 'main', depth: 0 }];
const report = { verifiedAt: new Date().toISOString(), origin, usesMockSecurityResponses: true, mutatesRealSettings: false, viewports: [], errors: [], passed: false };
const executablePath = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
const bounds = locator => locator.evaluate(element => {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height, clientWidth: element.clientWidth, scrollWidth: element.scrollWidth };
});
try {
  for (const [width, height, theme] of [[1440, 1000, 'light'], [390, 844, 'light'], [1440, 1000, 'dark']]) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
    await context.addInitScript(({ theme, projectId }) => { localStorage.setItem('pinory.theme', theme); localStorage.setItem('pinory.activeProjectId', projectId); }, { theme, projectId });
    const counts = { approvals: 0, grants: 0, runner: 0, approved: 0, denied: 0, config: 0, check: 0, revoked: 0 };
    let pendingIds = ['service', 'command', 'unlabelled'];
    let taskPending = false, grantVisible = true;
    let exampleSessionId = '示例对话';
    const messagePage = { messages: [
      { id: 'qa-user', role: 'user', text: '帮我整理项目说明，并检查 Node 的版本。', seq: 1 },
      { id: 'qa-assistant', role: 'assistant', text: '项目说明已经读完。我会补齐启动步骤，然后检查运行环境。需要单独授权的操作会显示在输入框上方，你可以继续查看这段对话。', seq: 2 }
    ], total: 2, limit: 50, hasMoreBefore: false };
    let config = { runtime: 'auto', image: '', network: 'bridge', dnsServers: [], probeTarget: '', idleMinutes: 15 };
    const runner = () => ({ config, effective: { ...config, overridden: { runtime: false, image: false, network: false, dnsServers: false, probeTarget: false } },
      backends: [{ backend: 'container', label: 'WSL / Docker Engine', selectable: true, platforms: ['win32', 'linux', 'darwin'], available: false, setup: '启用 WSL 2 后准备环境。' }],
      runtimeAvailable: false, strictConfigured: false, platform: 'win32', buildDirectory: 'F:\\Pinory', wslDistributions: ['Ubuntu'], environments: [] });
    const fixture = (id, projectId) => ({
      id, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
      decisionReason: taskPending ? '后台任务不能自动获得写入或执行权限' : '手动审批模式要求用户确认此操作',
      request: {
        capability: id === 'service' ? 'plugin.load' : id === 'unlabelled' ? 'fs.write' : 'process.exec',
        operation: id === 'service' ? 'service.start' : id === 'unlabelled' ? 'write' : 'bash',
        resource: id === 'service' ? { kind: 'plugin', plugin: 'fixture-a:worker' } : id === 'unlabelled' ? { kind: 'path', path: 'F:/example/' + 'long-project-name/'.repeat(12) + 'notes.txt' } : { kind: 'command', executable: 'node --version' },
        principal: { projectId, sessionId: id === 'service' ? undefined : exampleSessionId, taskId: taskPending ? '示例任务' : undefined,
          chain: [{ kind: 'project', id: projectId }, { kind: 'plugin', id: id === 'unlabelled' ? 'unknown-plugin-id' : id === 'service' ? 'fixture-a' : 'fixture-b', label: id === 'unlabelled' ? undefined : id === 'service' ? '示例任务插件' : '示例工具插件' }] },
        source: 'plugin'
      }
    });
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname;
      if (url.origin !== new URL(origin).origin) return route.abort();
      const json = value => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(value) });
      if (path === '/api/bootstrap') return json({ ...bootstrap, sessions, messages: messagePage.messages, messagePage });
      if (path === '/api/sessions' && request.method() === 'GET') return json({ sessions });
      if (/^\/api\/sessions\/[^/]+(?:\/context)?$/.test(path) && request.method() === 'GET') {
        exampleSessionId = decodeURIComponent(path.split('/')[3]);
        return json({ leafId: 'qa-leaf', tree: [], context: {}, messagePage });
      }
      if (path === '/api/security/runner-status') { counts.runner++; return json(runner()); }
      if (path === '/api/security/runner-config' && request.method() === 'POST') { counts.config++; config = request.postDataJSON(); return json(runner()); }
      if (path === '/api/security/runner-check' && request.method() === 'POST') { counts.check++; return json({ ready: false, stage: 'runtime', message: 'WSL 环境尚未准备。启用 WSL 2 后重新准备并检测。' }); }
      if (path === '/api/security/approvals' && request.method() === 'GET') {
        counts.approvals++; return json({ approvals: pendingIds.map(id => fixture(id, url.searchParams.get('projectId'))) });
      }
      if (path === '/api/security/grants') {
        counts.grants++; return json({ grants: grantVisible ? [{ id: 'saved-grant', capability: 'process.exec', scope: 'project', resourcePattern: 'node --version', createdAt: new Date().toISOString() }] : [] });
      }
      if (path === '/api/security/grants/revoke' && request.method() === 'POST') { counts.revoked++; grantVisible = false; return json({ ok: true }); }
      if (path.startsWith('/api/security/approvals/') && request.method() === 'POST') {
        const data = request.postDataJSON(), id = decodeURIComponent(path.split('/').at(-1));
        assert.ok(pendingIds.includes(id));
        if (data.action === 'approve') { assert.equal(data.scope, 'once'); counts.approved++; }
        else { assert.equal(data.action, 'deny'); counts.denied++; }
        pendingIds = pendingIds.filter(item => item !== id);
        return json({ result: { effect: data.action === 'approve' ? 'allow' : 'deny' } });
      }
      if (!['GET', 'HEAD'].includes(request.method())) return route.abort();
      return route.continue();
    });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.locator('.workspace').waitFor({ timeout: 30_000 });
    await page.getByText(messagePage.messages[0].text, { exact: true }).waitFor();
    const chat = page.locator('.chat-approvals');
    await chat.waitFor({ timeout: 15_000 });
    assert.equal(await chat.locator('.security-count').innerText(), '3');
    assert.equal(await chat.locator('.security-approval-card').count(), 0, 'Requests must start collapsed');
    assert.match(await chat.innerText(), /示例任务插件/);
    const notice = await bounds(chat);
    assert.ok(notice.height <= 70, 'Multiple requests must occupy only a compact notice');
    assert.ok(notice.width <= 560, 'Desktop approval prompts should be narrow');
    assert.ok(notice.left >= -1 && notice.right <= width + 1);
    await chat.getByRole('button', { name: '查看', exact: true }).click();
    assert.equal(await chat.locator('.security-approval-card').count(), 1, 'Only one request may expand');
    await chat.getByText('示例任务插件 / worker', { exact: true }).waitFor();
    assert.equal(await chat.getByLabel('允许范围').locator('option[value=task]').count(), 0);
    await chat.getByLabel('选择待确认操作').selectOption('unlabelled');
    await chat.getByText('插件 · unknown-plugin-id', { exact: true }).last().waitFor();
    const expandedLayout = await bounds(chat);
    assert.ok(expandedLayout.height <= height * .4, 'Expanded requests must leave the chat readable');
    assert.ok(expandedLayout.scrollWidth <= expandedLayout.clientWidth + 1);
    await chat.getByLabel('选择待确认操作').selectOption('command');
    await chat.getByText('node --version', { exact: true }).waitFor();
    const suffix = width + '-' + theme;
    const expandedShot = verificationReport('security-chat-expanded-' + suffix + '.png');
    await page.screenshot({ path: expandedShot, fullPage: true });
    await chat.getByRole('button', { name: '允许', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.chat-approvals .security-count')?.textContent?.trim() === '2');
    assert.equal(await chat.getByLabel('允许范围').inputValue(), 'once');
    assert.equal(await chat.locator('.security-approval-card').count(), 1);
    assert.equal(counts.grants, 0, 'Chat must not fetch hidden grants');
    await chat.getByRole('button', { name: '收起', exact: true }).click();
    const chatShot = verificationReport('security-chat-' + suffix + '.png');
    await page.screenshot({ path: chatShot, fullPage: true });
    await chat.getByRole('button', { name: '查看', exact: true }).click();
    await chat.getByRole('button', { name: '允许', exact: true }).click();
    await chat.locator('button.approval-deny').click();
    await chat.waitFor({ state: 'hidden' });
    assert.equal(counts.approved, 2); assert.equal(counts.denied, 1);

    if (!await page.locator('.settings-nav').isVisible()) await page.getByRole('button', { name: '显示侧边栏', exact: true }).click();
    assert.equal(await page.locator('.sidebar-footer > :first-child').getAttribute('class'), 'settings-nav');
    await page.locator('.settings-nav summary').click();
    await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '权限', exact: true }).click();
    await page.getByRole('button', { name: '保存设置', exact: true }).waitFor();
    const settings = page.locator('.settings-detail');
    for (const label of ['执行模式', '哪些操作先问你']) {
      await settings.getByLabel(label).waitFor({ state: 'visible' });
    }
    assert.equal(await page.locator('.task-manager-list').count(), 0);
    const mode = settings.getByLabel('哪些操作先问你'), location = settings.getByLabel('执行模式');
    await mode.selectOption('smart');
    assert.match(await settings.locator('.approval-mode-description').innerText(), /已启用扩展直接通过/);
    const layout = await bounds(page.locator('.permission-settings-dialog'));
    const settingsShot = verificationReport('security-settings-' + suffix + '.png');
    await page.screenshot({ path: settingsShot, fullPage: true });
    assert.ok(layout.left >= -1 && layout.right <= width + 1);
    const maxDialogHeight = height;
    assert.ok(layout.height <= maxDialogHeight && layout.top >= 0 && layout.bottom <= height, 'Permissions must fit the center workspace layout and viewport: ' + JSON.stringify(layout));
    const footerLayout = await bounds(page.locator('.permission-settings-dialog .settings-page-footer'));
    assert.ok(footerLayout.top >= layout.top && footerLayout.bottom <= layout.bottom, 'Save and close must remain visible outside the scrolling body');
    assert.ok(layout.scrollWidth <= layout.clientWidth + 1);
    assert.equal(await settings.locator('.security-grant-row:visible').count(), 0);
    await settings.locator('.security-grants > summary').click();
    await settings.getByRole('button', { name: '撤销', exact: true }).click();
    assert.equal(counts.revoked, 1);
    await settings.locator('.security-grants > summary').click();
    await location.selectOption('project-isolated');
    assert.equal(await settings.locator('.runner-setup').getAttribute('open'), null, 'Isolation setup is opened intentionally');
    await settings.locator('.runner-setup > summary').click();
    await settings.getByText('Windows 首次准备可能需要 WSL 2', { exact: false }).waitFor();
    await settings.getByRole('button', { name: '自动准备并检查', exact: true }).click();
    await settings.getByText('WSL 环境尚未准备。', { exact: false }).waitFor();
    assert.equal(counts.config, 1); assert.equal(counts.check, 1); assert.equal(config.image, 'pinory-security-runner:supervisor-v4');
    const setupLayout = await bounds(settings);
    assert.ok(setupLayout.scrollWidth <= setupLayout.clientWidth + 1, 'Setup must fit narrow screens');
    await settings.locator('.runner-setup > summary').click();
    await location.selectOption('host-unrestricted'); await mode.selectOption('manual');
    assert.match(await settings.locator('.approval-mode-description').innerText(), /读取文件无需确认/);
    pendingIds = ['command']; taskPending = true;
    await settings.getByRole('button', { name: '刷新', exact: true }).click();
    await settings.getByRole('button', { name: '查看', exact: true }).click();
    await settings.getByText('后台任务 示例任务', { exact: true }).waitFor();
    const initial = { ...counts }; await page.waitForTimeout(2800);
    const polls = counts.approvals - initial.approvals;
    assert.ok(polls >= 1 && polls <= 3, 'Settings and chat must share one polling owner');
    assert.equal(counts.grants, initial.grants); assert.equal(counts.runner, initial.runner);
    assert.equal(await mode.inputValue(), 'manual', 'Background config refresh must preserve drafts');
    await mode.selectOption('off'); assert.match(await settings.locator('.approval-mode-description').innerText(), /不弹出审批/);
    await page.locator('.permission-settings-dialog .settings-page-footer').getByRole('button', { name: '关闭', exact: true }).click();
    await page.getByRole('button', { name: '放弃并离开', exact: true }).click();
    await settings.waitFor({ state: 'hidden' });
    await chat.waitFor();
    const beforeClose = counts.approvals; await page.waitForTimeout(1600);
    assert.ok(counts.approvals > beforeClose, 'Chat must keep approvals after settings closes');
    await chat.getByRole('button', { name: '查看', exact: true }).click();
    await chat.getByText('后台任务 示例任务', { exact: true }).waitFor();
    await chat.locator('button.approval-deny').click();
    await chat.waitFor({ state: 'hidden' });
    if (!await page.locator('.settings-nav').isVisible()) await page.getByRole('button', { name: '显示侧边栏', exact: true }).click();
    assert.equal(await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '任务', exact: true }).count(), 0,
      'Task management is opened from the Tasks App, not a second settings menu');
    assert.equal(await page.locator('.task-manager-list').count(), 0, 'Settings must not contain a duplicate task board');
    report.viewports.push({ width, height, theme, notice, expandedLayout, layout, chatShot, expandedShot, settingsShot, counts, sharedPollsDuring2800ms: polls });
    await context.close();
  }
  assert.deepEqual(report.errors, []); report.passed = true;
} finally {
  await browser.close();
  writeFileSync(verificationReport('security-settings-verification.json'), JSON.stringify(report, null, 2) + '\n');
}
console.log(JSON.stringify(report, null, 2));
