import { verificationReport } from "./context.mjs";
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

// Fixture responses and fresh browser storage keep real Apps and settings untouched.
const origin = process.env.PINORY_VERIFY_ORIGIN ?? 'http://127.0.0.1:30142';
const executablePath = process.env.PINORY_CHROME_PATH ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
const reportDir = verificationReport('standalone');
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
    ['navigation-browser', 390, 844, 'light', 'browser', [47, 0, 34, 0]],
    ['navigation-login', 390, 844, 'light', 'ios', [47, 0, 34, 0], true],
    ['navigation-empty', 390, 844, 'light', 'ios', [47, 0, 34, 0], false, true],
  ]) {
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
    let openedKey;
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname;
      const json = data => route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) });
      if (path === '/api/auth/status') return json({ required: loggedOut, authenticated: !loggedOut, mode: 'token' });
      if (path === '/api/bootstrap') return json({ ...bootstrap, sessions: [{ id: sessionId, projectId, title: '导航检查', branch: '主线', depth: 0, time: '现在' }], messages: messages.messages, messagePage: messages });
      if (path === '/api/apps/catalog') return json({ apps });
      if (path.startsWith('/api/sessions/' + sessionId)) return json({ leafId: 'fixture-leaf', tree: [], context: {}, ...messages, messagePage: messages });
      if (path === '/api/agent/' + sessionId) return json({ running: false, state: { isStreaming: false, isCompacting: false, thinkingLevel: 'off', steeringMode: 'one-at-a-time', followUpMode: 'one-at-a-time', sessionId, messageCount: 1, pendingMessageCount: 0 } });
      if (path === '/api/apps/open') {
        openedKey = request.postDataJSON().key;
        return json({ token: 'standalone-token', instanceId: 'standalone-instance', definition: apps.find(app => app.key === openedKey), sourceUrl: '/standalone-fixture/', assetUrl: '/standalone-fixture/' });
      }
      if (path === '/api/apps/mcp') return json({ contents: [{ uri: 'ui://fixture', mimeType: 'text/html;profile=mcp-app', text: '<!doctype html><html lang="zh-CN"><body style="font-family:system-ui;padding:24px"><h2>应用导航检查</h2></body></html>' }] });
      if (path === '/api/apps/close' || path === '/api/active-project') return json({ ok: true });
      if (path === '/api/security/approvals') return json({ approvals: [] });
      if (path === '/api/security/grants') return json({ grants: [] });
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
      if (!loggedOut) near((await bounds(page.locator('.workspace'))).bottom, height, 'Browser workspace bottom');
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
        await bar.locator('.standalone-bottom-close').click();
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
} finally {
  await browser.close();
  writeFileSync(resolve(reportDir, 'standalone-navigation.json'), JSON.stringify(report, null, 2) + '\n');
}
console.log(JSON.stringify(report, null, 2));
