import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { verificationBrowserLaunchOptions } from './context.mjs';

/** Real production AppHost + ordinary bundled marketplace; no route mocks. */
export async function verifyPlatformUi({ home, projectId, packageId, extensionId, report, browseOnly = false, community }) {
  const root = process.env.PINORY_ACCEPTANCE_HOST_ROOT??resolve(import.meta.dirname, '../..'), origin = 'http://127.0.0.1:4894';
  await mkdir(report, { recursive: true });
  const child = spawn(process.execPath, ['build/server/server.js'], { cwd: root, windowsHide: true,
    env: { ...process.env, PINORY_HOME: home, PINORY_HOST: '127.0.0.1', PINORY_PORT: '4894', NODE_ENV: 'production', PI_OFFLINE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '', browser, page;
  const append = chunk => { logs = (logs + chunk).slice(-16000); };
  child.stdout.on('data', append); child.stderr.on('data', append);
  try {
    let ready = false;
    for (let i = 0; i < 120; i++) {
      assert.equal(child.exitCode, null, logs);
      try { ready = (await fetch(origin + '/api/auth/status')).ok; } catch { /* Wait for this isolated host. */ }
      if (ready) break; await delay(250);
    }
    assert.ok(ready, logs);
    browser = await chromium.launch(verificationBrowserLaunchOptions({ width: 1440, height: 960 }));
    page = await browser.newPage({ viewport: { width: 1440, height: 960 } }); const errors = [];
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => { errors.push(String(error)); console.error('UI script error:', String(error)); });
    page.on('console', message => { if (message.type() === 'error') console.error('UI console:', message.text()); });
    page.on('requestfailed', request => console.error('UI request failed:', request.url(), request.failure()));
    const httpErrors = [];
    page.on('response', response=>{if(response.status()>=400){const entry={status:response.status(),url:response.url(),request:response.request().postData()};httpErrors.push(entry);void response.text().then(body=>console.error('UI HTTP:',entry,body.slice(0,700))).catch(()=>console.error('UI HTTP:',entry));}});
    const login = await page.request.post(origin + '/api/auth/login', { headers: { origin }, data: { username: 'owner', password: 'test-owner-password' } });
    assert.equal(login.status(), 200, await login.text());
    await page.goto(origin + '/?projectId=' + projectId);
    if(community){
      const web=await browser.newPage({locale:'en-US'});
      try{
        await web.context().addCookies([{name:'pns_session',value:community.cookie,url:community.market,httpOnly:true}]);
        await web.goto(community.market+'/?package='+community.id);
        await web.getByRole('button',{name:'Save',exact:true}).click();
        await web.getByRole('button',{name:'Saved',exact:true}).waitFor();
        await web.locator('button.back').click();
        await web.getByLabel('Tag',{exact:false}).selectOption('discovery-test');
        await web.getByLabel('Runs on',{exact:false}).selectOption('isolated');
        await web.getByLabel('Sort',{exact:false}).selectOption('rated');
        await web.getByRole('checkbox',{name:'Saved'}).check();
        await web.locator('.package-card').filter({hasText:'chain-skill'}).click();
        await web.locator('button.back').click();
        await web.locator('.package-card').filter({hasText:'chain-skill'}).waitFor();
        assert.equal(await web.locator('.package-card').count(),1);
        assert.equal(await web.getByLabel('Tag',{exact:false}).inputValue(),'discovery-test');
        assert.equal(await web.getByRole('checkbox',{name:'Saved'}).isChecked(),true);
        await web.screenshot({path:join(report,'web-saved.png')});
        await page.getByRole('button',{name:/^(全部|All)$/i}).first().click();
        await page.getByRole('button',{name:/打开 扩展商城|Open (?:Extension (?:Store|marketplace))/i}).first().click();
        const shop=page.frameLocator('iframe').last();
        await shop.getByRole('button',{name:/^Skills?$/i}).click();
        await shop.getByLabel(/标签|Tag/).selectOption('discovery-test');
        await shop.getByLabel(/运行环境|Runs on/).selectOption('isolated');
        await shop.getByLabel(/排序|Sort/).selectOption('rated');
        await shop.getByRole('checkbox',{name:/我的收藏|Saved/}).check();
        const card=shop.locator('.item').filter({hasText:'chain-skill'});
        await card.click();
        const saved=shop.getByRole('button',{name:/^(已收藏|Saved)$/});
        await saved.waitFor();
        await shop.getByRole('button',{name:/‹ (返回|Back)/}).click();
        await card.waitFor();
        assert.equal(await shop.getByLabel(/排序|Sort/).inputValue(),'rated');
        assert.equal(await shop.getByRole('checkbox',{name:/我的收藏|Saved/}).isChecked(),true);
        await page.screenshot({path:join(report,'embedded-saved.png')});
        await card.click();await saved.click();
        for (const permission of [/Use protected credentials|使用受保护的凭据/, /Call online services|调用在线服务/]) {
          const prompt=page.locator('.security-approval-card').filter({has:page.locator('.security-approval-title').filter({hasText:permission})});
          await prompt.filter({hasText:/Extension Store|扩展商城/}).getByRole('button',{name:/^(Allow|允许)$/}).click();
        }
        await shop.getByRole('button',{name:/^(收藏|Save)$/}).waitFor();
        await shop.getByRole('button',{name:/‹ (返回|Back)/}).click();
        await shop.getByRole('checkbox',{name:/我的收藏|Saved/}).waitFor();
        await card.waitFor({state:'hidden'});
        const refreshed=web.waitForResponse(r=>new URL(r.url()).pathname==='/api/catalog' && r.request().method()==='GET');
        await web.reload();
        assert.deepEqual((await (await refreshed).json()).items,[]);
        await web.locator('.package-card').filter({hasText:'chain-skill'}).waitFor({state:'hidden'});
        assert.deepEqual(errors,[]);
      }finally{await web.close();}
      return;
    }
    if (browseOnly) {
      const catalog = page.waitForResponse(response => {
        const request = response.request();
        return new URL(response.url()).pathname.endsWith('/_api/market') && request.method() === 'POST'
          && request.postDataJSON()?.action === 'catalog';
      }, { timeout: 90000 });
      await Promise.all([catalog.then(async response => {
        assert.equal(response.status(), 200);
        assert.ok(Array.isArray((await response.json()).result?.items));
      }), (async () => {
        await page.getByRole('button', { name: '全部', exact: true }).click();
        await page.getByRole('button', { name: '打开 扩展商城', exact: true }).click();
      })()]);
      const shop = page.frameLocator('iframe[title="扩展商城"]');
      const empty = shop.getByText('没有找到扩展。', { exact: true });
      await empty.waitFor();
      let offline = true;
      await page.route('**/_api/market', route => {
        if (offline && route.request().method() === 'POST' && route.request().postDataJSON()?.action === 'catalog')
          return route.fulfill({ status: 400, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
            body: JSON.stringify({ error: 'fetch failed' }) });
        return route.continue();
      });
      await shop.getByRole('button', { name: '插件', exact: true }).click();
      await shop.getByText('暂时连不上商城。', { exact: false }).waitFor();
      assert.equal(await empty.count(), 0);
      offline = false;
      await shop.getByRole('button', { name: '重试', exact: true }).click();
      await empty.waitFor();
      assert.deepEqual(errors, []);
      console.log('[platform] bundled marketplace read the real catalog, distinguished an outage and recovered on retry');
      return;
    }
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '账户', exact: true }).click();
    await page.getByRole('heading', { name: '账号系统', exact: true }).waitFor();
    const accountSystem = page.getByRole('region', { name: '账号系统' });
    const address = accountSystem.getByLabel('账号系统网址', { exact: true });
    await address.waitFor();
    assert.equal(await accountSystem.getByLabel('此 Pinory 的访问网址', { exact: true }).count(), 0);
    await accountSystem.getByRole('button', { name: '改为多人使用' }).click();
    await address.waitFor();
    assert.equal(await page.getByLabel('账号系统网址',{exact:true}).count(),1,'single account-system configuration');
    await page.getByLabel('此 Pinory 的访问网址',{exact:true}).waitFor();
    await accountSystem.getByRole('button', { name: '返回个人使用' }).click();
    await address.waitFor();await accountSystem.getByRole('button',{name:'绑定账号',exact:true}).waitFor();
    assert.equal(await page.getByLabel('此 Pinory 的访问网址',{exact:true}).count(), 0);
    const devices = page.locator('.account-session-list');
    await devices.locator('li').first().waitFor();
    assert.equal(await devices.evaluate(el => el.classList.contains('account-session-list-scrollable')), false);
    await devices.locator('summary').first().click();
    await devices.getByText('浏览器标识', { exact: true }).first().waitFor();
    assert.match(await devices.innerText(), /(?:Chrome|Edge) [\d.]+/);
    await page.screenshot({ path: join(report, 'account-desktop.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await delay(200);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'mobile account overflow');
    await page.screenshot({ path: join(report, 'account-mobile.png') });
    for (let i = 0; i < 5; i++) assert.equal((await page.request.post(origin + '/api/auth/login', { headers: { origin }, data: { username: 'owner', password: 'test-owner-password' } })).status(), 200);
    await page.getByRole('button', { name: '刷新登录记录', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.account-session-list-scrollable li:nth-child(6)'));
    assert.ok(await devices.evaluate(el => el.scrollHeight > el.clientHeight), 'more than five device records scroll');
    await page.setViewportSize({ width: 1440, height: 960 });
    const settingsClose = page.getByRole('button', { name: '关闭设置', exact: true });
    if (await settingsClose.count()) await settingsClose.click();
    else await page.goto(origin + '/?projectId=' + projectId);
    await page.getByRole('button', { name: '全部', exact: true }).click();
    await page.getByRole('button', { name: '打开 扩展商城', exact: true }).click();
    const app = page.frameLocator('iframe[title="扩展商城"]');
    const completeUserOperation = async result => {
      const notice = page.locator('.chat-approvals .approval-notice');
      await Promise.race([result.waitFor(), notice.waitFor()]);
      if (!await result.isVisible()) {
        if (await notice.getAttribute('aria-expanded') !== 'true') await notice.click();
        await page.getByRole('button', { name: '允许', exact: true }).click();
        await result.waitFor();
      }
    };
    await app.getByRole('button', { name: '我的发布', exact: true }).waitFor({ timeout: 30000 });
    await app.getByText('chain-app', { exact: true }).waitFor();
    await app.locator('.item').filter({ hasText: 'chain-app' }).locator('.icon img').waitFor();
    await app.getByRole('button', { name: '主题', exact: true }).click();
    await app.getByText('工作区商城主题', { exact: true }).waitFor();
    await app.getByText('工作区商城主题', { exact: true }).click();
    await app.getByRole('button', { name: '安装到主题库', exact: true }).first().click();
    await completeUserOperation(app.getByText('已加入主题库。可在「设置 → 主题」选择使用。', { exact: true }));
    await page.goto(origin + '/?projectId=' + projectId);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '主题', exact: true }).click();
    const useTheme = page.getByRole('button', { name: '使用工作区商城主题', exact: true });
    await useTheme.waitFor();
    const preview = await useTheme.innerText() === '本项目独立';
    await useTheme.click();
    if (preview) await page.locator('.workspace-theme-scope').getByRole('button', { name: '保存', exact: true }).click();
    await page.locator('main[data-workspace-layout="desktop"]').waitFor();
    await page.screenshot({ path: join(report, 'theme-desktop.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'mobile theme settings overflow');
    await page.screenshot({ path: join(report, 'theme-mobile.png') });
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto(origin + '/safe-mode?projectId=' + projectId);
    await page.locator('main[data-workspace-preset="standard"]').waitFor();
    await page.getByRole('button', { name: '全部', exact: true }).click();
    await page.getByRole('button', { name: '打开 扩展商城', exact: true }).click();
    await app.getByRole('button', { name: '我的发布', exact: true }).waitFor({ timeout: 30000 });
    await app.getByRole('button', { name: '应用', exact: true }).click();
    await app.getByText('chain-app', { exact: true }).waitFor();
    await page.screenshot({ path: join(report, 'market-desktop.png') });
    await app.getByRole('button', { name: '我的发布', exact: true }).click();
    await app.getByLabel('已安装的扩展', { exact: true }).selectOption('project:app:ui-native-publication');
    await app.locator('.listing-heading .icon img').waitFor();
    await app.locator('.listing-heading').getByText('Publisher Example', { exact: true }).waitFor();
    assert.equal(await app.getByLabel('简介', { exact: true }).inputValue(), 'Publisher summary');
    assert.equal(await app.getByLabel('名称', { exact: true }).count(), 0, 'title comes from the extension, not a form field');
    assert.equal(await app.getByText('创建发布者资料', { exact: true }).count(), 0);
    await app.locator('summary').filter({ hasText: '更多选项' }).press('Enter');
    await app.locator('details[open] > summary').filter({ hasText: '更多选项' }).waitFor();
    await app.locator('summary').filter({ hasText: /^适用环境/ }).press('Enter');
    await app.locator('details[open] > summary').filter({ hasText: /^适用环境/ }).waitFor();
    assert.equal(await app.getByText('本机文件访问', { exact: true }).count(), 0);
    await app.getByLabel('我拥有此扩展的发布与分发权。', { exact: true }).check();
    await app.getByRole('button', { name: '提交审核', exact: true }).press('Enter');
    await completeUserOperation(app.getByText('版本已提交审核。', { exact: true }));
    await app.getByLabel('我的扩展', { exact: true }).selectOption(packageId);
    await app.getByLabel('已安装的扩展', { exact: true }).selectOption('project:plugin:' + extensionId);
    await app.getByText('我拥有此扩展的发布与分发权。', { exact: true }).waitFor();
    const managementUrl = await app.getByRole('link', { name: '在账号系统管理发布', exact: true }).getAttribute('href');
    assert.equal(new URL(managementUrl).searchParams.get('page'), 'market-publications');
    assert.ok(new URL(managementUrl).searchParams.get('productId'));
    await page.screenshot({ path: join(report, 'publisher-desktop.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await delay(300);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'mobile host overflow');
    assert.ok(await app.locator('body').evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'mobile marketplace overflow');
    await page.screenshot({ path: join(report, 'publisher-mobile.png') });
    await app.getByRole('button', { name: '浏览商城', exact: true }).click();
    await app.locator('.item').filter({ hasText: 'chain-app' }).locator('.icon img').waitFor();
    await page.screenshot({ path: join(report, 'market-mobile.png') });
    const projectQuery = '?projectId=' + encodeURIComponent(projectId);
    const accounts = (await (await page.request.get(origin + '/api/platform/accounts' + projectQuery)).json()).items;
    for (const account of accounts) assert.equal((await page.request.delete(origin + '/api/platform/accounts/' + account.id + projectQuery, { headers: { origin } })).status(), 200);
    await app.getByRole('button', { name: '刷新商城来源', exact: true }).click();
    await app.getByRole('heading', { name: '暂无可用商城', exact: true }).waitFor();
    const catalog = await (await page.request.get(origin + '/api/apps/catalog?projectId=' + projectId)).json();
    assert.ok(JSON.stringify(catalog).includes('pinory-store'), 'unlinked store stays installed and visible');
    await page.screenshot({ path: join(report, 'market-unlinked-mobile.png') });
    const accountPage = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    try {
      accountPage.on('pageerror', e => errors.push(String(e)));
      const signIn = await accountPage.request.post('http://127.0.0.1:4892/api/auth/sign-in/email', {
        headers: { origin: 'http://127.0.0.1:4892', 'user-agent': await accountPage.evaluate(() => navigator.userAgent) }, data: { email: 'author@acceptance.test', password: 'Strong-Test-Password-121!' } });
      assert.equal(signIn.status(), 200, await signIn.text());
      await accountPage.goto(managementUrl);
      const listing = accountPage.locator('details').filter({ has: accountPage.locator('summary', { hasText: '发布资料与上架设置' }) });
      await listing.locator('summary').click();
      await listing.getByLabel('简介', { exact: true }).fill('通过账号系统保存的商品资料');
      await listing.getByRole('button', { name: '保存', exact: true }).click();
      await listing.getByRole('status').or(listing.getByText('已完成', { exact: true })).waitFor();
      const media = accountPage.locator('details').filter({ has: accountPage.locator('summary', { hasText: '图标与截图' }) });
      await media.locator('summary').click();
      await media.getByLabel('图片用途').selectOption('screenshot');
      await media.getByLabel('图片', { exact: true }).setInputFiles({ name: 'fixture.png', mimeType: 'image/png',
        buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6nDIAAAAASUVORK5CYII=', 'base64') });
      await media.getByRole('button', { name: '上传图片' }).click();
      await media.getByAltText('商品截图', { exact: true }).waitFor();
      assert.ok((await accountPage.getByRole('link', { name: '管理扩展套餐' }).getAttribute('href')).includes('page=app-plans'));
      await accountPage.goto('http://127.0.0.1:4892/?page=security');
      const list = accountPage.locator('.device-list');
      const browserDevice = list.locator('.list-row').filter({ hasText: /(?:Chrome|Edge) [\d.]+/ }).first();
      await browserDevice.locator('summary').waitFor();
      await browserDevice.locator('summary').click();
      await browserDevice.getByText('浏览器标识', { exact: true }).waitFor();
      assert.ok(await browserDevice.evaluate(el => el.scrollHeight <= el.clientHeight + 1), 'expanded user-device details fit the row');
      await accountPage.screenshot({ path: join(report, 'user-devices-desktop.png') });
      await accountPage.setViewportSize({ width: 390, height: 844 });
      await delay(200);
      assert.ok(await accountPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'user-device mobile overflow');
      await browserDevice.scrollIntoViewIfNeeded();
      await accountPage.screenshot({ path: join(report, 'user-devices-mobile.png') });
    } catch (error) {
      console.error('Account security diagnostic:', accountPage.url(), await accountPage.locator('body').innerText().catch(() => 'unavailable'));
      console.error('Account sessions diagnostic:', await (await accountPage.request.get('http://127.0.0.1:4892/api/auth/list-sessions')).text());
      await accountPage.screenshot({ path: join(report, 'user-devices-failure.png') }).catch(() => {});
      throw error;
    } finally { await accountPage.close(); }
    assert.deepEqual(errors, []);
    assert.deepEqual(httpErrors, [], 'ordinary account and marketplace operations have no HTTP failures');
  } catch (error) {
    await page?.screenshot({ path: join(report, 'failure.png') }).catch(() => {});
    console.error('Isolated host diagnostic:', logs);
    if (page) for (const frame of page.frames()) console.error('UI frame:', frame.url(), await frame.locator('body').innerText({ timeout: 2000 }).catch(() => 'unavailable'), frame.parentFrame() ? (await frame.content()).slice(0, 3000) : '');
    throw error;
  }
  finally {
    await browser?.close();
    if (child.exitCode === null) { child.kill(); await Promise.race([once(child, 'exit'), delay(5000)]); }
  }
}
