import { verificationReport } from "./context.mjs";
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

// Fixture responses and fresh browser storage keep real Apps and settings untouched.
const origin = process.env.PINORY_VERIFY_ORIGIN ?? 'http://127.0.0.1:30142';
const executablePath = process.env.PINORY_CHROME_PATH ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
const reportDir = process.env.PINORY_VERIFY_REPORT_DIR ?? verificationReport('standalone');
mkdirSync(reportDir, { recursive: true });
const report = { origin, mutatesRealSettings: false, cases: [], errors: [], passed: false };
const bounds = locator => locator.evaluate(element => {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
});
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= 1, `${label}: ${actual} vs ${expected}`);

try {
  const source = await browser.newContext();
  const bootstrap = await (await source.request.get(origin + '/api/bootstrap')).json();
  const projectId = bootstrap.projects[0].id;
  const catalog = await (await source.request.get(origin + '/api/apps/catalog?projectId=' + encodeURIComponent(projectId))).json();
  const configSummary = await (await source.request.get(origin + '/api/config-summary?projectId=' + encodeURIComponent(projectId))).json();
  assert.ok(catalog.apps?.length, 'A local App definition is required');
  await source.close();
  const apps = Array.from({ length: 24 }, (_, i) => ({ ...catalog.apps[0], key: 'standalone:' + i, id: String(i), label: i === 23 ? '最后应用' : '应用 ' + (i + 1), packageId: 'standalone-' + i, packageName: 'standalone-' + i, enabled: true, available: true, icon: ['folder', 'document', 'code', 'image', 'chart'][i % 5] }));
  const sessionId = 'standalone-navigation-fixture';
  const messages = { messages: [{ id: 'standalone-user', role: 'user', text: 'Web App 导航检查', seq: 1 }], total: 1, limit: 50, hasMoreBefore: false };
  for (const [name, width, height, theme, mode, safe, loggedOut = false, empty = false] of [
    ['navigation-portrait', 390, 844, 'light', 'ios', [47, 0, 34, 0]],
    ['navigation-dark', 390, 844, 'dark', 'display', [47, 0, 34, 0]],
    ['navigation-android', 412, 915, 'light', 'display', [0, 0, 0, 0]],
    ['navigation-landscape', 844, 390, 'light', 'ios', [0, 47, 21, 47]],
    ['navigation-small', 320, 640, 'light', 'ios', [20, 0, 0, 0]],
    ['navigation-ipad', 1024, 1366, 'light', 'ios', [24, 0, 20, 0]],
    ['navigation-desktop', 1440, 1000, 'light', 'display', [0, 0, 0, 0]],
    ['navigation-browser', 390, 844, 'light', 'browser', [47, 0, 34, 0]],
    ['navigation-login', 390, 844, 'light', 'ios', [47, 0, 34, 0], true],
    ['navigation-empty', 390, 844, 'light', 'ios', [47, 0, 34, 0], false, true],
  ]) {
    console.log('Checking', name);
    const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, colorScheme: theme });
    await context.addInitScript(({ mode, theme, projectId, keys }) => {
      if (window !== window.top) return;
      Object.defineProperty(navigator, 'standalone', { value: mode === 'ios' });
      const matchMedia = window.matchMedia.bind(window);
      if (mode === 'display') window.matchMedia = query => query === '(display-mode: standalone)' ? { matches: true, addEventListener() {}, removeEventListener() {} } : matchMedia(query);
      localStorage.setItem('pinory.theme', theme);
      localStorage.setItem('pinory.pinnedApps.' + projectId, JSON.stringify(keys));
      window.EventSource = class { close() {} addEventListener() {} removeEventListener() {} };
    }, { mode, theme, projectId, keys: empty ? [] : apps.map(app => app.key) });
    let openedKey, appOpenCount = 0, appCloseCount = 0;
    const associations = { 'text/plain': apps[0].key };
    let associationSaves = 0, permissionSaves = 0;
    let savedPolicy;
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname;
      const json = data => route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) });
      if (path === '/api/auth/status') return json({ required: loggedOut, authenticated: !loggedOut, mode: 'token' });
      if (path === '/api/bootstrap') return json({ ...bootstrap, sessions: [{ id: sessionId, projectId, title: '导航检查', branch: '主线', depth: 0, time: '现在' }], messages: messages.messages, messagePage: messages });
      if (path === '/api/apps/catalog') return json({ apps, launcher: { pinnedKeys: empty ? [] : apps.map(app => app.key), orderKeys: apps.map(app => app.key), view: 'list' } });
      if (path.startsWith('/api/sessions/' + sessionId)) return json({ leafId: 'fixture-leaf', tree: [], context: {}, ...messages, messagePage: messages });
      if (path === '/api/agent/' + sessionId) return json({ running: false, state: { isStreaming: false, isCompacting: false, thinkingLevel: 'off', steeringMode: 'one-at-a-time', followUpMode: 'one-at-a-time', sessionId, messageCount: 1, pendingMessageCount: 0 } });
      if (path === '/api/apps/open') {
        openedKey = request.postDataJSON().key; appOpenCount++;
        return json({ token: 'standalone-token', instanceId: 'standalone-instance', definition: apps.find(app => app.key === openedKey), sourceUrl: '/standalone-fixture/', assetUrl: '/standalone-fixture/' });
      }
      if (path === '/api/apps/mcp') return json({ contents: [{ uri: 'ui://fixture', mimeType: 'text/html;profile=mcp-app', text: '<!doctype html><html lang="zh-CN"><body style="font-family:system-ui;padding:24px"><h2>应用导航检查</h2></body></html>' }] });
      if (path === '/api/apps/close') { appCloseCount++; return json({ ok: true }); }
      if (path === '/api/active-project') return json({ ok: true });
      if (path === '/api/security/approvals') return json({ approvals: [] });
      if (path === '/api/security/grants') return json({ grants: [] });
      if (path === '/api/config-summary') {
        return json({ ...configSummary, ...savedPolicy });
      }
      if (path === '/api/project-runtime-settings' && request.method() === 'PATCH') {
        savedPolicy = request.postDataJSON(); permissionSaves++;
        return json(savedPolicy);
      }
      if (path === '/api/file-associations') {
        if (request.method() === 'PATCH') {
          for (const [type, key] of Object.entries(request.postDataJSON().patch)) {
            if (key === null) delete associations[type]; else associations[type] = key;
          }
          associationSaves++;
        }
        return json({ associations, candidates: { 'text/plain': [apps[0].key] } });
      }
      if (!['GET', 'HEAD'].includes(request.method()) || url.origin !== new URL(origin).origin) return route.abort();
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.locator(loggedOut ? '.auth-screen form' : '.workspace').waitFor();
    const [top, right, bottom, left] = safe;
    await page.addStyleTag({ content: `:root{--ui-safe-top:${top}px;--ui-safe-right:${right}px;--ui-safe-bottom:${bottom}px;--ui-safe-left:${left}px}` });
    const bar = page.getByRole('navigation', { name: 'Web App 导航' });
    if (mode === 'browser' || loggedOut) {
      assert.equal(await bar.count(), 0, 'Browser/login screens must not show standalone navigation');
      if (!loggedOut) {
        near((await bounds(page.locator('.workspace'))).bottom, height, 'Browser workspace bottom');
        await page.getByRole('button', { name: '显示侧边栏', exact: true }).first().click();
        await page.locator('.sidebar .settings-nav summary').click();
        const menu = page.getByRole('navigation', { name: '设置分类' });
        assert.equal(await menu.getByRole('button', { name: '通用', exact: true }).count(), 1);
        await menu.getByRole('button', { name: '权限', exact: true }).click();
        const panel = page.getByRole('region', { name: '权限', exact: true });
        await panel.waitFor();
        near((await bounds(panel)).bottom, height, 'Browser settings fill the workspace');
        assert.equal(await page.getByRole('dialog').count(), 0);
        await panel.getByRole('button', { name: '关闭设置', exact: true }).click();
        await panel.waitFor({ state: 'hidden' });
        assert.equal(await page.locator('.chat-panel').isVisible(), true);
      }
    } else {
      await bar.waitFor();
      const barBox = await bounds(bar);
      near(barBox.left, 0, 'Navigation left edge');
      near(barBox.right, width, 'Navigation right edge');
      near(barBox.bottom, height, 'Navigation bottom edge');
      near(barBox.height, 64 + bottom, 'Navigation and home-indicator inset');
      near((await bounds(page.locator('.workspace'))).bottom, barBox.top, 'Workspace ends above navigation');
      assert.ok((await bounds(page.locator('.composer'))).bottom <= barBox.top, 'Composer must remain above navigation');
      assert.equal(await bar.getByRole('button', { name: '打开应用对话' }).count(), 0);
      const scroll = bar.locator('.standalone-bottom-apps');
      const settings = bar.getByRole('button', { name: '打开设置导航' });
      const sidebar = page.locator('.sidebar');
      const initiallySidebarVisible = await sidebar.isVisible();
      await settings.click();
      await sidebar.waitFor({ state: initiallySidebarVisible ? 'hidden' : 'visible' });
      if (!initiallySidebarVisible) near((await bounds(sidebar)).bottom, barBox.top, 'Sidebar ends above navigation');
      await settings.click();
      await sidebar.waitFor({ state: initiallySidebarVisible ? 'visible' : 'hidden' });
      if (initiallySidebarVisible) {
        await settings.click();
        await sidebar.waitFor({ state: 'hidden' });
      }
      const openSettings = async (label = '通用') => {
        if (!await sidebar.isVisible()) await settings.click();
        await sidebar.locator('.settings-nav summary').click();
        const menu = sidebar.getByRole('navigation', { name: '设置分类' });
        for (const entry of ['通用', '权限']) assert.equal(await menu.getByRole('button', { name: entry, exact: true }).count(), 1);
        await menu.getByRole('button', { name: label, exact: true }).click();
        await page.getByRole('region', { name: label, exact: true }).waitFor();
      };
      const checkSettingsLayout = async () => {
        const panel = page.locator('.settings-page');
        assert.equal(await page.getByRole('dialog').count(), 0, 'Settings must be a workspace page');
        assert.equal(await panel.getByRole('navigation', { name: '设置页面导航', exact: true }).getByRole('button').count(), 4);
        if (await panel.locator('.general-settings-panel, .permission-settings-panel').count()) {
          assert.equal(await panel.getByRole('tablist').count(), 0, 'General and permissions have only one navigation row');
        }
        const box = await bounds(panel), footer = await bounds(panel.locator('.settings-page-footer'));
        near(box.bottom, barBox.top, 'Settings end above standalone navigation');
        assert.ok(box.left >= 0 && box.right <= width + 1 && box.top >= 0, JSON.stringify(box));
        assert.ok(footer.top >= box.top && footer.bottom <= box.bottom && footer.height >= 32, JSON.stringify(footer));
        assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'Settings must not overflow horizontally');
        assert.equal(await bar.getByRole('button', { name: '打开应用对话' }).count(), 0);
        await panel.getByRole('button', { name: '关闭设置', exact: true }).waitFor();
      };
      await openSettings('权限');
      await checkSettingsLayout();
      await page.screenshot({ path: resolve(reportDir, name + '-settings.png') });
      const settingsPanel = page.locator('.settings-page');
      for (const label of ['模型', '扩展', '通用', '权限']) {
        await settingsPanel.getByRole('navigation', { name: '设置页面导航', exact: true }).getByRole('button', { name: label, exact: true }).click();
        await checkSettingsLayout();
      }
      const navigation = settingsPanel.getByRole('navigation', { name: '设置页面导航', exact: true });
      await navigation.getByRole('button', { name: '通用', exact: true }).click();
      await settingsPanel.getByRole('button', { name: '取消关联', exact: true }).click();
      await navigation.getByRole('button', { name: '权限', exact: true }).click();
      assert.equal(await navigation.getByRole('button', { name: '通用', exact: true }).locator('.settings-page-draft').count(), 1);
      const range = settingsPanel.getByLabel('执行模式');
      const savedRange = await range.inputValue();
      await range.selectOption(await range.locator('option').evaluateAll((options, initial) => options.find(option => option.value !== initial).value, savedRange));
      await settingsPanel.getByRole('button', { name: '保存设置', exact: true }).click();
      await settingsPanel.locator('.permission-save-state').getByText('已保存', { exact: true }).waitFor();
      assert.equal(permissionSaves, 1);
      assert.equal(associationSaves, 0, 'Saving permissions must preserve general drafts');
      await navigation.getByRole('button', { name: '通用', exact: true }).click();
      assert.equal(await settingsPanel.locator('.file-association-row').count(), 0, 'General draft survives page changes');
      await settingsPanel.getByRole('button', { name: '保存设置', exact: true }).click();
      await navigation.getByRole('button', { name: '通用', exact: true }).locator('.settings-page-draft').waitFor({ state: 'detached' });
      assert.equal(associationSaves, 1);
      assert.equal(permissionSaves, 1, 'Saving general must not save permissions');
      await navigation.getByRole('button', { name: '权限', exact: true }).click();
      const initialRange = await range.inputValue();
      await range.selectOption(await range.locator('option').evaluateAll((options, initial) => options.find(option => option.value !== initial).value, initialRange));
      await bar.getByRole('button', { name: '关闭设置', exact: true }).click();
      const unsaved = page.getByRole('dialog', { name: '有未保存的设置', exact: true });
      await unsaved.waitFor();
      await unsaved.getByRole('button', { name: '继续编辑', exact: true }).click();
      assert.notEqual(await range.inputValue(), initialRange, 'Cancelled close preserves the draft');
      await page.evaluate(() => history.back());
      await unsaved.waitFor();
      await unsaved.getByRole('button', { name: '继续编辑', exact: true }).click();
      await page.evaluate(() => history.back());
      await unsaved.waitFor();
      await unsaved.getByRole('button', { name: '放弃并离开', exact: true }).click();
      await settingsPanel.waitFor({ state: 'hidden' });
      assert.equal(await page.locator('.chat-panel').isVisible(), true, 'Closing settings restores chat');
      await openSettings();
      await settingsPanel.getByRole('button', { name: '返回聊天', exact: true }).click();
      await settingsPanel.waitFor({ state: 'hidden' });
      if (await sidebar.isVisible()) await settings.click();
      if (empty) {
        await bar.getByText('在左栏添加常用 App', { exact: true }).waitFor();
        assert.equal(await scroll.locator('button').count(), 0);
      } else {
        assert.equal(await scroll.locator('button').count(), apps.length);
        const dimensions = await scroll.evaluate(element => ({ client: element.clientWidth, content: element.scrollWidth, touchAction: getComputedStyle(element).touchAction }));
        assert.ok(dimensions.content > dimensions.client, 'Many favorites must overflow inside the scroll area');
        assert.equal(dimensions.touchAction, 'pan-x');
        if (width <= 980) {
          const cdp = await context.newCDPSession(page);
          const area = await bounds(scroll), x = area.right - 16, y = area.top + area.height / 2;
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
          for (let step = 1; step <= 8; step++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - step * 20, y }] });
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await page.waitForFunction(() => document.querySelector('.standalone-bottom-apps').scrollLeft > 20);
          await cdp.detach();
          assert.equal(openedKey, undefined, 'A swipe must not accidentally open an App');
        }
        const settingsBefore = await bounds(settings);
        await scroll.evaluate(element => { element.scrollLeft = element.scrollWidth; });
        await scroll.getByRole('button', { name: '打开 最后应用', exact: true }).click();
        await page.locator('.workspace.app-open').waitFor();
        assert.equal(openedKey, apps.at(-1).key, 'The final scrolled App must be selectable');
        near((await bounds(page.locator('.app-workspace-panel'))).bottom, barBox.top, 'App workspace ends above navigation');
        near((await bounds(settings)).left, settingsBefore.left, 'Settings button remains fixed during scrolling');
        const chat = bar.getByRole('button', { name: '打开应用对话' });
        await chat.click();
        const drawer = page.locator('.chat-panel');
        if (await chat.getAttribute('aria-expanded') !== 'true') await chat.click();
        await drawer.waitFor();
        near((await bounds(drawer)).bottom, barBox.top, 'App chat ends above navigation');
        assert.ok((await bounds(drawer.locator('.composer'))).bottom <= barBox.top, 'App chat composer must remain above navigation');
        assert.equal(await chat.getAttribute('aria-expanded'), 'true');
        const chatBefore = await bounds(chat);
        await scroll.evaluate(element => { element.scrollLeft = 0; });
        near((await bounds(chat)).left, chatBefore.left, 'Chat button remains fixed during scrolling');
        await chat.click();
        await drawer.waitFor({ state: 'hidden' });
        assert.equal(await chat.getAttribute('aria-expanded'), 'false');
        await chat.click();
        await drawer.waitFor();
        assert.equal(await chat.getAttribute('aria-expanded'), 'true');
        await page.screenshot({ path: resolve(reportDir, name + '-chat.png') });
        await settings.click();
        await page.locator('.sidebar').waitFor();
        if (width <= 980) {
          assert.equal(await drawer.isVisible(), false, 'Opening settings closes the mobile chat drawer');
        }
        await settings.click();
        await page.locator('.sidebar').waitFor({ state: 'hidden' });
        assert.equal(await bar.locator('.standalone-bottom-close').count(), 1, 'Standalone mode exposes a close-current-App action');
        const frame = page.locator('.app-workspace-panel iframe').first();
        await frame.waitFor();
        await frame.evaluate(node => { node.dataset.settingsNavigationFixture = 'retained'; });
        const opensBefore = appOpenCount, closesBefore = appCloseCount;
        for (const exit of ['header', 'bottom', 'system']) {
          await openSettings();
          await checkSettingsLayout();
          assert.equal(await page.locator('.app-workspace-panel').isVisible(), false);
          if (exit === 'header') await settingsPanel.getByRole('button', { name: '返回最后应用', exact: true }).click();
          else if (exit === 'bottom') await bar.getByRole('button', { name: '关闭设置', exact: true }).click();
          else await page.evaluate(() => history.back());
          await settingsPanel.waitFor({ state: 'hidden' });
          await page.locator('.app-workspace-panel').waitFor();
          assert.equal(await frame.getAttribute('data-settings-navigation-fixture'), 'retained', 'Closing settings preserves the same App iframe');
          assert.equal(appOpenCount, opensBefore, 'Returning must not reopen the App');
          assert.equal(appCloseCount, closesBefore, 'Closing settings must not close the App connection');
        }
        await bar.getByRole('button', { name: '关闭当前应用', exact: true }).click();
        await page.locator('.workspace.app-open').waitFor({ state: 'hidden' });
        assert.equal(await chat.count(), 0, 'Closing the final App hides the chat shortcut');
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'The page must not acquire horizontal overflow');
    }
    await page.screenshot({ path: resolve(reportDir, name + '.png') });
    report.cases.push({ name, width, height, theme, mode, safe, loggedOut, empty, passed: true });
    await context.close();
  }
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  const page = browser.contexts().at(-1)?.pages().at(-1);
  if (page) {
    await page.screenshot({ path: resolve(reportDir, 'failure.png') }).catch(() => {});
    writeFileSync(resolve(reportDir, 'failure.txt'), await page.locator('body').innerText());
  }
  throw error;
} finally {
  await browser.close();
  writeFileSync(resolve(reportDir, 'standalone-navigation.json'), JSON.stringify(report, null, 2) + '\n');
}
console.log(JSON.stringify(report, null, 2));
