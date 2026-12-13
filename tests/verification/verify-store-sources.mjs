import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { verificationBrowserLaunchOptions } from './context.mjs';

// Exercise the actual compiled App in its opaque iframe. Only the host and
// market transport are fixtures, so a render failure cannot pass as an empty catalog.
const viewport = { width: 1200, height: 800 };
const browser = await chromium.launch(verificationBrowserLaunchOptions(viewport));
const items = [{ id: 'account:market', kind: 'market', name: 'Test Market', issuer: 'https://account.test',
  accountName: 'Test', url: 'https://store.test', botCatalog: false }];
const origin = 'https://workspace.test';
const root = resolve(process.env.PINORY_ACCEPTANCE_HOST_ROOT ?? resolve(import.meta.dirname, '../..'),
  'resources/apps/pinory-store/ui/dist');
const host = `<script>
  window.addEventListener('message', event => {
    const data = event.data;
    if (data?.method !== 'ui/initialize') return;
    event.source.postMessage({ jsonrpc: '2.0', id: data.id, result: {
      protocolVersion: data.params.protocolVersion, hostInfo: {name:'Pinory',version:'1.0'}, hostCapabilities: {},
      hostContext: { theme: 'light', locale: 'zh-CN', pinory: { project: { id: 'test', path: '.' },
        config: {}, packageId: 'pinory-store', instanceId: '1', active: true, httpBaseUrl: '${origin}/api/' } }
    }}, '*');
  });
</script><iframe sandbox="allow-scripts" src="/index.html" width="1000" height="700"></iframe>`;
try {
  for (const [name, sources, calls] of [
    ['legacy Core', () => items, 2],
    ['legacy App', body => ({ items: body.awaitDelegations ? items : [] }), 2],
    ['connected', () => ({ items, connected: true }), 2],
    ['unbound', () => ({ items: [], connected: false }), 1],
    ['no markets', () => ({ items: [], connected: true }), 2],
    ['retry', body => body.refresh || body.awaitDelegations ? { items, connected: true } : { items: null }, 3],
  ]) {
    const page = await browser.newPage({ viewport, locale: 'zh-CN' });
    const errors = [], reads = [];
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type' };
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: host });
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (url.pathname === '/api/market') {
        const body = request.postDataJSON();
        if (body.action === 'sources') reads.push(body);
        return route.fulfill({ headers, json: { result: body.action === 'sources' ? sources(body) : { items: [] } } });
      }
      if (!/^\/(index\.html|assets\/[\w.-]+)$/.test(url.pathname)) return route.abort();
      return route.fulfill({ headers, path: resolve(root, url.pathname.slice(1)) });
    });
    await page.goto(origin);
    const frame = page.frameLocator('iframe');
    if (name === 'retry') await frame.getByRole('alert').getByRole('button').click();
    if (name === 'unbound' || name === 'no markets') {
      await frame.getByText('暂无可用商城').waitFor();
      assert.equal(await frame.getByText(/账号已连接/).count(), Number(name === 'no markets'));
    } else {
      await frame.getByText('没有找到扩展。').waitFor();
      await frame.getByText('Test Market').waitFor();
    }
    await frame.locator('header input').waitFor();
    assert.equal(reads.length, calls, name);
    assert.deepEqual(errors, [], name);
    console.log('PASS', name);
    await page.close();
  }
} finally {
  await browser.close();
}
