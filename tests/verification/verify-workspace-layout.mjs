import { verificationReport } from "./context.mjs";
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

// UI fixtures and fresh browser storage protect real sessions and settings.
const origin = process.env.PINORY_VERIFY_ORIGIN ?? 'http://127.0.0.1:30142';
const report = { origin, mutatesRealSettings: false, errors: [], viewports: [], passed: false };
const executablePath = process.env.PINORY_CHROME_PATH ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
const reportDir = verificationReport('workspace-layout');
mkdirSync(reportDir, { recursive: true });
const box = locator => locator.evaluate(element => {
  const r = element.getBoundingClientRect(), css = getComputedStyle(element);
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, clientWidth: element.clientWidth, scrollWidth: element.scrollWidth, background: css.backgroundColor, radius: css.borderRadius };
});
const fits = (r, width, height) => {
  assert.ok(r.left >= -1 && r.right <= width + 1 && r.top >= -1 && r.bottom <= height + 1, 'Control must fit the viewport: ' + JSON.stringify(r));
  assert.ok(r.scrollWidth <= r.clientWidth + 1, 'No horizontal overflow: ' + JSON.stringify(r));
};
let failure;
try {
  for (const [width, height, theme] of [[1440, 1000, 'light'], [1440, 1000, 'dark'], [390, 844, 'light'], [390, 844, 'dark'], [320, 640, 'light']]) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, hasTouch: width < 600 });
    await context.addInitScript(theme => {
      if (window !== window.top) return;
      if (!localStorage.getItem('pinory.theme')) localStorage.setItem('pinory.theme', theme);
      // Agent activity comes from the fixture GET, without real event connections.
      window.EventSource = class { close() {} addEventListener() {} removeEventListener() {} };
    }, theme);
    const sessionId = 'workspace-layout-fixture';
    let projectId, apps, streaming = true, aborts = 0, opens = 0;
    const messages = { messages: [
      { id: 'layout-user', role: 'user', text: '检查应用、弹窗和停止按钮的布局。', seq: 1 },
      { id: 'layout-assistant', role: 'assistant', text: '正在验证布局。', seq: 2 }
    ], total: 2, limit: 50, hasMoreBefore: false };
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname;
      const json = (value, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
      if (path === '/api/bootstrap') {
        const upstream = await route.fetch(), data = await upstream.json();
        assert.ok(data.projects?.length, 'A local project is required');
        projectId = data.projects[0].id;
        return json({ ...data, sessions: [{ id: sessionId, projectId, title: '布局验证', branch: '主线', depth: 0, time: '现在' }], messages: messages.messages, messagePage: messages });
      }
      if (path === '/api/apps/catalog') {
        const upstream = await route.fetch(), data = await upstream.json();
        assert.ok(data.apps?.length, 'An App definition is required');
        apps = ['文件', '任务', '示例'].map((label, i) => ({ ...data.apps[0], key: 'layout:' + i, id: String(i), label, packageId: 'layout-' + i, packageName: 'layout-' + i, enabled: true, available: true }));
        return json({ apps });
      }
      if (path.startsWith('/api/sessions/' + sessionId)) return json({ leafId: 'layout-leaf', tree: [], context: {}, ...messages, messagePage: messages });
      if (path === '/api/agent/' + sessionId) {
        if (request.method() === 'POST') {
          const type = request.postDataJSON().type;
          if (type === 'get_tools') return json({ success: true, data: { tools: [] } });
          if (type === 'set_context_pruning') return json({ success: true, data: {} });
          assert.equal(type, 'abort'); aborts++; streaming = false;
          return json({ success: true, data: {} });
        }
        return json({ running: true, state: { isStreaming: streaming, isCompacting: false, thinkingLevel: 'off', steeringMode: 'one-at-a-time', followUpMode: 'one-at-a-time', sessionId, autoCompactionEnabled: true, messageCount: 2, pendingMessageCount: 0 } });
      }
      if (path === '/api/apps/open') {
        const key = request.postDataJSON().key, definition = apps.find(app => app.key === key);
        assert.ok(definition); opens++;
        return json({ token: 'layout-token', instanceId: 'layout-instance', definition, sourceUrl: '/layout-fixture/', assetUrl: '/layout-fixture/' });
      }
      if (path === '/api/apps/mcp') return json({ contents: [{ uri: 'ui://fixture', mimeType: 'text/html;profile=mcp-app', text: '<!doctype html><html lang="zh-CN"><body style="font-family:system-ui;padding:24px"><h2>应用布局验证</h2><p>此页面只用于验证宿主布局。</p></body></html>' }] });
      if (path === '/api/apps/close' || path === '/api/active-project') return json({ ok: true });
      if (path === '/api/security/approvals') return json({ approvals: [] });
      if (path === '/api/security/grants') return json({ grants: [] });
      if (path === '/api/security/runner-status') return json({ config: { runtime: 'auto', image: '' }, effective: { runtime: 'auto', image: '', overridden: {} }, runtimeAvailable: false, platform: 'win32', buildDirectory: 'F:/PiAgentUI' });
      if (!['GET', 'HEAD'].includes(request.method())) return route.abort();
      if (url.origin !== new URL(origin).origin) return route.abort();
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.locator('.workspace').waitFor();
    await page.getByText(messages.messages[0].text, { exact: true }).waitFor();
    const stop = page.getByRole('button', { name: '停止', exact: true });
    await stop.waitFor();
    assert.equal(await page.locator('.horizontal-tool-strip .stop-inline-button').count(), 0);
    const mainStop = await box(stop); fits(mainStop, width, height);
    await page.screenshot({ path: resolve(reportDir, `chat-${width}-${theme}.png`) });

    const showSidebar = async () => {
      if (!await page.locator('.apps-section').isVisible()) await page.getByRole('button', { name: '显示侧边栏', exact: true }).first().click();
    };
    await showSidebar();
    const launcher = page.locator('.apps-section');
    const toggle = launcher.locator('.apps-section-toggle');
    const verifyAppRowHitArea = async () => {
      const row = await box(launcher.locator('.app-list-row').first());
      const points = [
        [row.left + 1, (row.top + row.bottom) / 2],
        [row.right - 1, (row.top + row.bottom) / 2],
        [(row.left + row.right) / 2, row.top + 1],
        [(row.left + row.right) / 2, row.bottom - 1],
      ];
      for (const [x, y] of points) {
        assert.ok(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.app-list-item'), { x, y }), 'App row edges and decoration must open the App');
      }
    };
    const verifyToggleHitArea = async () => {
      for (const corner of ['start', 'middle', 'end']) {
        for (const expanded of ['false', 'true']) {
          // Collapsing the list moves the header within the sidebar.
          const header = await box(launcher.locator('.apps-section-head'));
          const actions = await box(launcher.locator('.apps-section-actions'));
          const [x, y] = corner === 'start' ? [header.left + 2, header.top + 2]
            : corner === 'end' ? [actions.left - 2, header.bottom - 2]
            : [(header.left + actions.left) / 2, (header.top + header.bottom) / 2];
          assert.ok(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.apps-section-toggle'), { x, y }), 'The entire launcher header must toggle, including empty space');
          await page.mouse.click(x, y);
          assert.equal(await toggle.getAttribute('aria-expanded'), expanded);
        }
      }
    };
    await verifyToggleHitArea();
    await launcher.getByRole('button', { name: '全部', exact: true }).click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true', 'Header actions must not collapse the launcher');
    const labels = () => launcher.locator('.app-list-label').allTextContents();
    assert.deepEqual(await labels(), ['文件', '任务', '示例']);
    await verifyAppRowHitArea();
    await launcher.getByRole('button', { name: '调整应用排序' }).click();
    await launcher.getByRole('button', { name: '上移 示例' }).click();
    assert.deepEqual(await labels(), ['文件', '示例', '任务']);
    if (width >= 600) {
      await launcher.locator('.app-list-row').filter({ hasText: '任务' }).dragTo(launcher.locator('.app-list-row').filter({ hasText: '文件' }));
      assert.deepEqual(await labels(), ['任务', '文件', '示例']);
    } else {
      await launcher.getByRole('button', { name: '上移 示例' }).click();
      assert.deepEqual(await labels(), ['示例', '文件', '任务']);
    }
    const expected = await labels();
    await launcher.getByRole('button', { name: '调整应用排序' }).click();
    for (const app of apps) await launcher.getByRole('button', { name: '固定 ' + app.label, exact: true }).click();
    await launcher.getByRole('button', { name: '常用', exact: true }).click();
    assert.deepEqual(await labels(), expected);
    assert.ok(await page.evaluate(id => localStorage.getItem(`pinory.apps.order.${id}`), projectId));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await stop.waitFor(); await showSidebar();
    assert.deepEqual(await labels(), expected, 'Pinned order must survive reload');
    await launcher.getByRole('button', { name: '切换为图标视图' }).click();
    await verifyToggleHitArea();
    assert.deepEqual(await labels(), expected);
    await verifyAppRowHitArea();
    if (width < 600) {
      assert.equal(await launcher.locator('.app-list-state:visible').count(), 0, 'Touch icon favorites must not retain pin overlays');
      await launcher.getByRole('button', { name: '打开 ' + expected[0], exact: true }).focus();
      assert.equal(await launcher.locator('.app-list-state:visible').count(), 0, 'Focusing a favorite must not restore its pin overlay');
      await launcher.getByRole('button', { name: '全部', exact: true }).click();
      assert.equal(await launcher.locator('.app-list-state:visible').count(), apps.length, 'All Apps must retain pin management on touch devices');
      await launcher.getByRole('button', { name: '常用', exact: true }).click();
    }
    await launcher.getByRole('button', { name: '调整应用排序' }).click();
    await launcher.getByRole('button', { name: '下移 ' + expected[0] }).click();
    assert.deepEqual(await labels(), [expected[1], expected[0], ...expected.slice(2)]);
    await launcher.getByRole('button', { name: '上移 ' + expected[0] }).click();
    assert.deepEqual(await labels(), expected);
    await page.screenshot({ path: resolve(reportDir, `launcher-icons-sorting-${width}-${theme}.png`) });
    await launcher.getByRole('button', { name: '调整应用排序' }).click();
    await launcher.getByRole('button', { name: '打开 ' + expected[0], exact: true }).focus();
    await page.keyboard.press('Alt+ArrowDown');
    assert.deepEqual(await labels(), [expected[1], expected[0], ...expected.slice(2)]);
    await page.keyboard.press('Alt+ArrowUp');
    assert.deepEqual(await labels(), expected);
    await launcher.getByRole('button', { name: '切换为列表视图' }).click();
    await verifyAppRowHitArea();
    await page.screenshot({ path: resolve(reportDir, `launcher-${width}-${theme}.png`) });

    const dialogs = [];
    for (const [name, selector] of [['权限', '.permission-settings-dialog'], ['模型', '.model-settings-dialog'], ['扩展', '.extension-settings-dialog']]) {
      await showSidebar();
      if (name === '权限') {
        await page.locator('.settings-nav summary').click();
        await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '权限', exact: true }).click();
      } else await page.locator('.sidebar-footer').getByRole('button', { name, exact: true }).click();
      const dialog = page.locator(selector);
      await dialog.waitFor();
      await page.screenshot({ path: resolve(reportDir, `dialog-${name}-${width}-${theme}.png`) });
      assert.ok(!await dialog.locator('.settings-page-header').innerText().then(text => text.includes('??')), 'Dialog titles must be readable');
      const layout = await box(dialog); fits(layout, width, height);
      const footer = await box(dialog.locator('.settings-page-footer')); fits(footer, width, height);
      if (name !== '权限') {
        const list = await box(dialog.locator('.manager-list')), detail = await box(dialog.locator('.manager-detail'));
        if (detail.scrollWidth > detail.clientWidth + 1) {
          report.overflow = { name, width, theme, elements: await dialog.locator('.manager-detail').evaluate(element => {
            const r = element.getBoundingClientRect();
            return [...element.querySelectorAll('*')].map(child => {
              const bounds = child.getBoundingClientRect();
              return { tag: child.tagName, class: child.className, left: bounds.left, right: bounds.right, width: bounds.width, clientWidth: child.clientWidth, scrollWidth: child.scrollWidth };
            }).filter(child => child.width && (child.right > r.right || child.scrollWidth > child.clientWidth + 1));
          }) };
        }
        fits(list, width, height); fits(detail, width, height);
        if (width < 600) assert.ok(list.bottom <= detail.top + 1, 'Mobile settings list and detail must stack');
        else assert.ok(list.right <= detail.left + 1, 'Desktop settings list and detail must be side by side');
      }
      if (name === '扩展') {
        for (const category of ['应用', '插件', 'Skill']) {
          await dialog.getByRole('navigation', { name: '扩展分类' }).getByRole('button', { name: category, exact: true }).click();
          fits(await box(dialog.locator('.manager-detail')), width, height);
          await page.screenshot({ path: resolve(reportDir, `dialog-扩展-${category}-${width}-${theme}.png`) });
        }
      }
      // The shared frame must keep keyboard focus inside and handle Escape.
      await dialog.locator('.dialog-close').focus();
      await page.keyboard.press('Shift+Tab');
      assert.ok(await dialog.evaluate(element => element.contains(document.activeElement)));
      await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
      dialogs.push({ name, layout, footer });
    }
    assert.equal(dialogs[0].layout.radius, dialogs[1].layout.radius);
    assert.equal(dialogs[1].layout.radius, dialogs[2].layout.radius);
    assert.equal(dialogs[0].layout.background, dialogs[1].layout.background);
    assert.equal(dialogs[1].layout.background, dialogs[2].layout.background);

    // Click the empty trailing part of the row, away from label/icon/pin.
    await showSidebar();
    const row = launcher.locator('.app-list-row').first();
    const hit = await row.boundingBox();
    await page.mouse.click(hit.x + hit.width - 42, hit.y + hit.height - 3);
    await page.locator('.workspace.app-open').waitFor();
    assert.equal(opens, 1, 'The entire row must open its App');
    await showSidebar();
    await verifyAppRowHitArea();
    const activeRow = await row.boundingBox();
    await page.mouse.click(activeRow.x + 1, activeRow.y + activeRow.height / 2);
    assert.equal(opens, 1, 'The active marker must not intercept row clicks or open a duplicate App');
    if (width > 980) {
      if (!await launcher.isVisible()) {
        await page.locator('.app-workspace-tabs').getByRole('button', { name: '鏄剧ず渚ц竟鏍?', exact: true }).click();
        await launcher.waitFor({ state: 'visible' });
      }
      const resizer = page.locator('.sidebar-resizer');
      const frame = page.locator('.app-host-frame');
      await frame.waitFor({ state: 'visible' });
      const handle = await resizer.boundingBox(), frameBounds = await frame.boundingBox();
      assert.ok(handle && frameBounds, 'The desktop sidebar divider and App frame must be visible');
      const previousWidth = Number(await page.evaluate(() => localStorage.getItem('pinory.sidebarWidth')));
      const startX = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
      const releaseX = frameBounds.x + frameBounds.width * .7;
      await page.mouse.move(startX, y);
      await page.mouse.down();
      assert.equal(await page.evaluate(() => document.body.classList.contains('is-resizing-columns')), true, 'Pressing the sidebar divider must start resizing');
      await page.mouse.move(releaseX, y, { steps: 8 });
      const movedWidth = Number(await page.evaluate(() => localStorage.getItem('pinory.sidebarWidth')));
      const resizingBeforeRelease = await page.evaluate(() => document.body.classList.contains('is-resizing-columns'));
      await page.mouse.up();
      const resizedWidth = Number(await page.evaluate(() => localStorage.getItem('pinory.sidebarWidth')));
      assert.notEqual(resizedWidth, previousWidth, 'Dragging across the App frame must resize the sidebar: ' + JSON.stringify({ previousWidth, movedWidth, resizedWidth, resizingBeforeRelease, startX, releaseX, handle, frameBounds }));
      assert.equal(await page.evaluate(() => document.body.classList.contains('is-resizing-columns')), false, 'Releasing over the App frame must end resizing');
      await page.mouse.move(releaseX + 30, y);
      assert.equal(Number(await page.evaluate(() => localStorage.getItem('pinory.sidebarWidth'))), resizedWidth, 'The sidebar width must stop changing after release');
    }
    if (width < 600) assert.equal(await launcher.isVisible(), false, 'Clicking an active row edge must activate its App and close the mobile sidebar');
    if (!await stop.isVisible()) await page.locator('.app-workspace-tabs .right-panel-toggle').click();
    await stop.waitFor();
    const drawerStop = await box(stop); fits(drawerStop, width, height);
    const chatTopbar = page.locator('.chat-panel .chat-topbar');
    for (const name of ['导出 HTML', '分支', '提示词']) {
      const action = chatTopbar.getByRole('button', { name, exact: true });
      assert.ok(await action.isVisible(), name + ' must be directly available');
      fits(await box(action), width, height);
    }
    assert.equal(await chatTopbar.getByText('会话操作', { exact: true }).count(), 0);
    const stats = chatTopbar.locator('.topbar-token-summary');
    const statsDetails = chatTopbar.locator('.topbar-token-details');
    const popup = chatTopbar.locator('.topbar-token-breakdown');
    await stats.click();
    await popup.waitFor();
    const statsBox = await box(stats), popupBox = await box(popup);
    fits(popupBox, width, height);
    assert.ok(popupBox.top >= statsBox.bottom, 'Statistics popup must open below its trigger');
    assert.ok(await stats.evaluate(element => {
      const r = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2));
    }), 'The open popup must leave its trigger clickable');
    assert.ok(await popup.evaluate(element => {
      const r = element.getBoundingClientRect();
      return [24, 60, 100].every(offset => element.contains(document.elementFromPoint(r.right - 24, r.top + offset)));
    }), 'Statistics popup must remain above sticky chat messages');
    await page.screenshot({ path: resolve(reportDir, `app-context-${width}-${theme}.png`) });
    await stats.click();
    assert.equal(await statsDetails.evaluate(element => element.open), false, 'A second trigger click must close statistics');
    await stats.click();
    await page.keyboard.press('Escape');
    assert.equal(await statsDetails.evaluate(element => element.open), false, 'Escape must close statistics');
    await stats.click();
    await chatTopbar.getByRole('button', { name: '分支', exact: true }).click();
    assert.equal(await statsDetails.evaluate(element => element.open), false, 'An outside click must close statistics');
    await page.locator('.topbar-popover').waitFor();
    await chatTopbar.getByRole('button', { name: '分支', exact: true }).click();
    await chatTopbar.getByRole('button', { name: '提示词', exact: true }).click();
    await page.locator('.topbar-popover').waitFor();
    await chatTopbar.getByRole('button', { name: '提示词', exact: true }).click();
    const composer = page.locator('.chat-panel .composer');
    const input = await box(composer.locator('textarea'));
    const composerBox = await box(composer);
    assert.ok(input.width >= 140 && input.width >= composerBox.width * .6, 'The input must retain most of the composer width: ' + JSON.stringify(input));
    assert.ok(await stop.evaluate(element => !element.closest('.horizontal-tool-strip')), 'Stop must not be inside the scrolling strip');
    const strip = page.locator('.chat-panel .tool-strip-viewport');
    if (await strip.count()) await strip.evaluate(element => { element.scrollLeft = element.scrollWidth; });
    fits(await box(stop), width, height);
    await page.screenshot({ path: resolve(reportDir, `app-chat-${width}-${theme}.png`) });
    await stop.click();
    await stop.waitFor({ state: 'hidden' });
    assert.equal(aborts, 1, 'Visible stop must abort the originating session once');
    fits(await box(composer), width, height);
    report.viewports.push({ width, height, theme, order: expected, mainStop, drawerStop, dialogs });
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await context.close();
  }
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  failure = error;
  report.failure = error.stack ?? String(error);
} finally {
  for (const context of browser.contexts()) await context.unrouteAll({ behavior: 'ignoreErrors' });
  await browser.close();
  writeFileSync(resolve(reportDir, 'verification.json'), JSON.stringify(report, null, 2) + '\n');
}
if (failure) throw failure;
console.log(JSON.stringify({ passed: report.passed, errors: report.errors, viewports: report.viewports.map(item => ({ width: item.width, theme: item.theme, order: item.order })) }, null, 2));
