// Deterministic startup races using the real workspace, host, SDK and backend.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build as buildUi } from 'esbuild';
import { build as buildHost } from 'vite';
import vue from '@vitejs/plugin-vue';
import { chromium } from 'playwright';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { verificationTemp } from './context.mjs';

const workspace = resolve(import.meta.dirname, '../..');
const root = mkdtempSync(join(verificationTemp(), 'pinory-app-startup-races-'));
const project = join(root, 'project'), packageDir = join(project, '.pi/apps/startup');
const httpGate = join(root, 'http-gate'), httpEntered = join(root, 'http-entered');
process.env.PINORY_HOME = join(root, 'home'); process.env.PINORY_CACHE_DIR = join(root, 'cache');
mkdirSync(packageDir, { recursive: true }); mkdirSync(process.env.PINORY_HOME);
const { handleAppApi } = await import('../../app/server/app-api.ts');
const { upgradeAppEvents } = await import('../../app/server/app-event-bridge.ts');
const { readJsonBody } = await import('../../app/server/http.ts');
const { getAppConnection, listAppViews, invalidateAppConnections } = await import('../../app/core/apps/service.ts');
const { writeProjectRuntimeSettings } = await import('../../app/core/project-settings.ts');
const { platformCapabilities } = await import('../../app/core/platform-capabilities.ts');
writeProjectRuntimeSettings(project, { approvalMode: 'trusted' });
let origin, browser, page, gate, capabilityGate, denyCapabilities = false, capabilityRequests = 0, pageRequests = 0, failures = 0, discoveries = 0, resourceReads = 0;
let legacyStartup = false;
const checks = [], errors = [];
const html = source => `<html><head><script type="module" src="./client.js"></script></head><body data-source="${source}"></body></html>`;
const handler = createMcpHandler(() => {
  const server = new McpServer({ name: 'startup', version: '1' }, { supportedProtocolVersions: ['2026-07-28'] });
  server.registerResource('view', 'ui://startup/main.html', { mimeType: 'text/html;profile=mcp-app' }, uri => {
    resourceReads++;
    return { contents: [{ uri: uri.href, mimeType: 'text/html;profile=mcp-app', text: html('resource'), _meta: { ui: { csp: { connectDomains: ['https://example.invalid'] } } } }] };
  });
  server.registerResource('state', 'state://startup/data', { mimeType: 'application/json' }, uri => ({ contents: [{ uri: uri.href, text: '{}' }] }));
  server.registerTool('read', { inputSchema: {} }, () => ({ content: [], structuredContent: { ok: true } }));
  return server;
}, { legacy: 'reject', keepAliveMs: 0 });
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, origin);
    if (url.pathname === '/mcp') {
      const chunks = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks), message = body.length ? JSON.parse(body) : {};
      if (message.method === 'server/discover') {
        discoveries++;
        if (failures) { failures--; response.writeHead(503).end('temporary startup failure'); return; }
        if (gate) await gate;
      }
      if (response.destroyed) return;
      const result = await handler.fetch(new Request(origin + '/mcp', { method: request.method, headers: new Headers(request.headers), ...(body.length ? { body } : {}) }));
      response.writeHead(result.status, Object.fromEntries(result.headers)); response.flushHeaders();
      if (result.body) { const stream = Readable.fromWeb(result.body); response.on('close', () => stream.destroy()); stream.pipe(response); } else response.end();
      return;
    }
    if (url.pathname === '/api/apps/platform') {
      const body = await readJsonBody(request);
      if (body.action === 'page') pageRequests++;
      if (body.action === 'capabilities') {
        capabilityRequests++; if (capabilityGate) await capabilityGate;
        if (denyCapabilities && !response.destroyed) {
          const value = platformCapabilities(true); value.capabilities.files.available = false;
          response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value)); return;
        }
      }
      if (response.destroyed) return;
      await handleAppApi({ request, response, url, findProject: id => id === 'test' ? { id, path: project } : undefined, readBody: async () => body });
      return;
    }
    if (await handleAppApi({ request, response, url, findProject: id => id === 'test' ? { id, path: project } : undefined, readBody: async req => {
      const body = await readJsonBody(req);
      if (legacyStartup && url.pathname === '/api/apps/open') delete body.includeStartup;
      return body;
    } })) return;
    if (url.pathname === '/') { response.writeHead(200, { 'content-type': 'text/html' }).end('<div id="root"></div><script type="module" src="/host.js"></script>'); return; }
    if (url.pathname !== '/host.js') { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': 'text/javascript' }).end(readFileSync(join(root, 'host/host.js')));
  } catch (error) { if (!response.headersSent) response.writeHead(500); response.end(String(error)); }
});
server.on('upgrade', (request, socket, head) => { if (!upgradeAppEvents(request, socket, head)) socket.destroy(); });
const wait = async (fn, description) => { const end = Date.now() + 20000; while (!await fn()) { assert.ok(Date.now() < end, description); await new Promise(done => setTimeout(done, 30)); } };
const check = name => { checks.push(name); console.log('PASS', name); };
try {
  await buildHost({ configFile: false, plugins: [vue()], build: { outDir: join(root, 'host'), rollupOptions: { input: join(workspace, 'tests/fixtures/app-recovery-host.ts'), output: { entryFileNames: 'host.js' } } }, logLevel: 'warn' });
  await buildUi({ entryPoints: [join(workspace, 'tests/fixtures/app-startup-client.ts')], outfile: join(packageDir, 'client.js'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022', logLevel: 'silent' });
  writeFileSync(join(packageDir, 'index.html'), html('entry'));
  writeFileSync(join(packageDir, 'no-data.html'), html('no-data'));
  writeFileSync(join(packageDir, 'http.mjs'), `import {existsSync,writeFileSync} from 'node:fs';
    export async function handle({context,signal}) {
    if(existsSync(${JSON.stringify(httpGate)})) {
      writeFileSync(${JSON.stringify(httpEntered)},'ready');
      while(existsSync(${JSON.stringify(httpGate)})) { signal.throwIfAborted();await new Promise(resolve=>setTimeout(resolve,10)); }
    }
    context.response.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify({result:{ok:true}}));
  }`);
  await new Promise(done => server.listen(0, '127.0.0.1', done)); origin = `http://127.0.0.1:${server.address().port}`;
  writeFileSync(join(packageDir, 'app.json'), JSON.stringify({ id: 'startup', serverApis: { state: { entry: './http.mjs', handler: 'handle', transport: 'http' } }, mcp: { servers: { main: { transport: 'streamable-http', protocolVersion: '2026-07-28', url: origin + '/mcp' } } },
    apps: ['first', 'second', 'dynamic', 'blocked', 'no-data'].map(id => ({ id, label: id, entry: id === 'no-data' ? 'no-data.html' : 'index.html', ...(id !== 'dynamic' ? { uiSource: 'entry' } : {}), ...(id === 'blocked' ? { hostCapabilities: { required: ['files'] } } : {}), instanceScope: 'project', server: 'main', resourceUri: 'ui://startup/main.html' })) }));
  browser = await chromium.launch({ headless: true, ...(process.env.PINORY_BROWSER_QA_EXECUTABLE ? { executablePath: process.env.PINORY_BROWSER_QA_EXECUTABLE } : {}) });
  page = await browser.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin); await page.waitForFunction(() => window.recoveryHost);
  const open = id => page.evaluate(id => window.recoveryHost.open('startup:' + id), id);
  const close = id => page.evaluate(id => window.recoveryHost.close('startup:' + id), id);
  async function findFrame(id) {
    const element = await page.locator(`iframe[title="${id}"]`).elementHandle();
    return element.contentFrame();
  }
  async function initialized(id) {
    const view = await findFrame(id);
    await wait(() => view.evaluate(() => Boolean(window.startupClient)).catch(() => false), id + ' UI initialized');
    return view;
  }
  let release; gate = new Promise(done => { release = done; });
  await open('first'); const a = await initialized('first');
  await a.evaluate(() => window.startupClient.draft('draft before backend ready'));
  await open('second'); const b = await initialized('second');
  await wait(() => discoveries === 1, 'one shared pending handshake');
  await a.getByText('data-ready', { exact: true }).waitFor();
  await b.getByText('data-ready', { exact: true }).waitFor();
  assert.equal(await page.locator('.app-host-error').count(), 0);
  assert.equal(discoveries, 1, 'App data loads while its only shared MCP handshake is still blocked');
  assert.equal(resourceReads, 0);
  await close('first');
  assert.equal(listAppViews(project).length, 1);
  release(); gate = undefined;
  await b.getByText('data-ready', { exact: true }).waitFor();
  assert.equal(capabilityRequests, 0);
  assert.equal(pageRequests, 0);
  assert.equal(discoveries, 1);
  assert.deepEqual(await b.evaluate(() => window.startupClient.agentRead()), { ok: true });
  assert.deepEqual(await b.evaluate(() => window.startupClient.agentRead()), { ok: true });
  assert.equal(discoveries, 1, 'Agent tool calls reuse the connected MCP runtime');
  assert.equal(await page.locator('.app-host-error').count(), 0);
  check('App business data loads during a blocked MCP handshake; owners and later Agent calls share one connection');
  await close('second');

  const beforeBusiness = discoveries;
  writeFileSync(httpGate, 'wait');
  await open('first'); const busy = await initialized('first');
  await wait(() => existsSync(httpEntered), 'initial HTTP is running');
  await page.waitForTimeout(300);
  assert.equal(discoveries, beforeBusiness, 'background MCP yields to initial HTTP');
  assert.deepEqual(await busy.evaluate(() => window.startupClient.agentRead()), { ok: true });
  assert.equal(discoveries, beforeBusiness + 1, 'explicit MCP does not wait for background preconnection or HTTP');
  rmSync(httpGate); await busy.getByText('data-ready', { exact: true }).waitFor();
  await close('first');
  check('Initial HTTP has priority over warmup while explicit MCP bypasses the startup queue');

  const beforeNoData = discoveries;
  await open('no-data'); const noData = await initialized('no-data');
  await wait(() => discoveries === beforeNoData + 1, 'no-HTTP App preconnects after UI readiness');
  assert.equal(await noData.locator('output').textContent(), 'ui-ready');
  await close('no-data');
  check('An App with no HTTP data still receives one best-effort preconnection');

  const beforeCancel = discoveries;
  gate = new Promise(done => { release = done; });
  const abandoned = await open('first');
  await initialized('first');
  await wait(() => discoveries > beforeCancel, 'pending last-owner startup');
  await close('first');
  assert.throws(() => getAppConnection(abandoned.token), /失效/);
  release(); gate = undefined;
  await page.waitForTimeout(250);
  assert.equal(listAppViews(project).length, 0);
  assert.equal(await page.locator('iframe').count(), 0);
  check('Closing the final owner during MCP startup releases the view and cannot resurrect its UI');

  legacyStartup = true;
  let releaseCaps; capabilityGate = new Promise(done => { releaseCaps = done; });
  const beforeCaps = capabilityRequests, beforePage = pageRequests;
  await open('first');
  await wait(() => capabilityRequests > beforeCaps, 'pending capability check');
  await wait(() => pageRequests > beforePage, 'page fetch runs independently of the capability check');
  const pending = await findFrame('first');
  assert.equal(await pending.evaluate(() => Boolean(window.startupClient)), false);
  await close('first'); releaseCaps(); capabilityGate = undefined;
  await page.waitForTimeout(200);
  assert.equal(listAppViews(project).length, 0);
  assert.equal(await page.locator('iframe').count(), 0);
  check('Closing during capability loading cancels startup and does not execute the App');

  denyCapabilities = true;
  const beforeDenied = discoveries;
  await open('blocked');
  await page.locator('.app-host-error').waitFor();
  assert.equal(await (await findFrame('blocked')).evaluate(() => Boolean(window.startupClient)), false);
  assert.equal(discoveries, beforeDenied);
  await close('blocked'); denyCapabilities = false; legacyStartup = false;
  check('Parallel page fetching does not execute UI or start its backend when a required capability is unavailable');

  const denyBundled = async route => {
    const response = await route.fetch(), data = await response.json();
    data.startup.capabilities.capabilities.files.available = false;
    await route.fulfill({ response, json: data });
  };
  await page.route('**/api/apps/open', denyBundled);
  const beforeBundledDenied = discoveries;
  await open('blocked');
  await page.locator('.app-host-error').waitFor();
  assert.equal(await (await findFrame('blocked')).evaluate(() => Boolean(window.startupClient)), false);
  assert.equal(discoveries, beforeBundledDenied);
  await close('blocked'); await page.unroute('**/api/apps/open', denyBundled);
  check('Bundled startup enforces required capabilities before executing UI or starting MCP');

  failures = 1;
  const beforeFailure = discoveries;
  await open('first'); const recovered = await initialized('first');
  const marker = await recovered.evaluate(() => window.startupClient.marker);
  await recovered.evaluate(() => window.startupClient.draft('preserve draft on backend failure'));
  await wait(() => recovered.getByText('data-ready', { exact: true }).isVisible(), 'automatic backend recovery');
  assert.equal(await page.locator('.app-host-error').count(), 0, 'MCP failures never mark the ordinary App disconnected');
  await wait(() => discoveries === beforeFailure + 1, 'one best-effort background connection');
  await page.waitForTimeout(1200);
  assert.equal(discoveries, beforeFailure + 1, 'a failed preconnection is not kept alive or retried in the background');
  assert.deepEqual(await recovered.evaluate(() => window.startupClient.agentRead()), { ok: true });
  assert.equal(discoveries, beforeFailure + 2, 'Agent collaboration reconnects when needed');
  await wait(async () => await page.locator('.app-host-error').count() === 0, 'connection warning clears');
  assert.equal(await recovered.evaluate(() => window.startupClient.marker), marker);
  assert.equal(await recovered.locator('input').inputValue(), 'preserve draft on backend failure');
  check('A failed preconnection leaves the UI usable and reconnects on demand without losing its draft');

  await open('dynamic'); const dynamic = await initialized('dynamic');
  await dynamic.getByText('data-ready', { exact: true }).waitFor();
  assert.equal(await dynamic.locator('body').getAttribute('data-source'), 'resource');
  assert.match(await dynamic.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'), /https:\/\/example\.invalid/);
  assert.ok(resourceReads > 0);
  check('Dynamic UI still uses resource HTML and its CSP metadata');
  await close('dynamic');

  writeFileSync(join(packageDir, 'index.html'), html('updated'));
  invalidateAppConnections('startup', project);
  await page.getByText('应用需要重载，页面内容已保留', { exact: false }).waitFor();
  assert.equal(await recovered.evaluate(() => window.startupClient.marker), marker);
  assert.equal(await recovered.locator('input').inputValue(), 'preserve draft on backend failure');
  await close('first');
  await open('first'); const updated = await initialized('first');
  assert.equal(await updated.locator('body').getAttribute('data-source'), 'updated');
  await updated.getByText('data-ready', { exact: true }).waitFor();
  await close('first');
  assert.equal(listAppViews(project).length, 0);
  check('Package changes preserve the old draft and a fresh open loads the updated UI');
  assert.deepEqual(errors, []);
  writeFileSync(join(workspace, 'reports/app-startup-stability-2026-10-23.json'), JSON.stringify({ passed: true, checks, errors, discoveries, resourceReads, root }, null, 2));
} catch (error) {
  const frames = page ? await Promise.all(page.frames().map(frame => frame.locator('body').innerText().catch(() => 'detached'))) : [];
  writeFileSync(join(workspace, 'reports/app-startup-stability-failure-2026-10-23.json'), JSON.stringify({ checks, errors, discoveries, failures, resourceReads, frames, error: error.stack }, null, 2));
  throw error;
} finally {
  invalidateAppConnections(); await browser?.close();
  server.closeAllConnections(); await new Promise(done => server.close(done));
}
