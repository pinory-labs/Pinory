// Deterministic startup races using the real workspace, host, SDK and backend.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build as buildUi } from 'esbuild';
import { build as buildHost } from 'vite';
import { hostUiPlugins } from '../../scripts/host-ui-plugins.mjs';
import { chromium } from 'playwright';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { verificationTemp, verificationReport, verificationBrowserExecutable } from './context.mjs';
import { serveAppHostAsset } from './app-host-assets.mjs';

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
// This race fixture hosts its mock MCP server and file gates in this process.
// Its loopback address is a host endpoint, not a service inside a project container.
// Supervisor/MCP execution is covered by runtime-sdk.integration and runtime examples.
writeProjectRuntimeSettings(project, { approvalMode: 'trusted', executionMode: 'host-unrestricted' });
let origin, browser, page, gate, capabilityGate, denyCapabilities = false, capabilityRequests = 0, pageRequests = 0, mcpRequests = 0, failures = 0, discoveries = 0, resourceReads = 0;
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
    if (url.pathname === '/api/apps/mcp') mcpRequests++;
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
      // Each scenario deliberately starts cold. Ordinary warm UI close is
      // covered by workspace/recovery; this fixture exercises fresh handshakes.
      if (url.pathname === '/api/apps/close') body.keepWarm = false;
      return body;
    } })) return;
    if (url.pathname === '/') { response.writeHead(200, { 'content-type': 'text/html' }).end('<link rel="stylesheet" href="/host.css"><div id="root"></div><script type="module" src="/host.js"></script>'); return; }
    serveAppHostAsset(response, join(root, 'host'), url.pathname);
  } catch (error) { if (!response.headersSent) response.writeHead(500); response.end(String(error)); }
});
server.on('upgrade', (request, socket, head) => { if (!upgradeAppEvents(request, socket, head)) socket.destroy(); });
const wait = async (fn, description) => { const end = Date.now() + 20000; while (!await fn()) { assert.ok(Date.now() < end, description); await new Promise(done => setTimeout(done, 30)); } };
const check = name => { checks.push(name); console.log('PASS', name); };
try {
  await buildHost({ configFile: false, plugins: hostUiPlugins(), build: { outDir: join(root, 'host'), rollupOptions: { input: join(workspace, 'tests/fixtures/app-recovery-host.ts'), output: { entryFileNames: 'host.js', assetFileNames: 'host.[ext]' } } }, logLevel: 'warn' });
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
  const executablePath = verificationBrowserExecutable();
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  page = await browser.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const bridgeRequests = [];
  page.on('request', request => {
    if (/^\/assets\/app-bridge-[\w-]+\.js$/.test(new URL(request.url()).pathname)) bridgeRequests.push(request.url());
  });
  await page.goto(origin); await page.waitForFunction(() => window.recoveryHost);
  assert.deepEqual(bridgeRequests, [], 'the host does not fetch the bridge before opening an App');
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
  assert.equal(bridgeRequests.length, 1, 'the first App fetches the bridge');
  await a.evaluate(() => window.startupClient.draft('draft before backend ready'));
  await open('second'); const b = await initialized('second');
  assert.equal(bridgeRequests.length, 1, 'other App views reuse the loaded bridge');
  await a.getByText('data-ready', { exact: true }).waitFor();
  await b.getByText('data-ready', { exact: true }).waitFor();
  await page.waitForTimeout(1200);
  assert.equal(await page.locator('.app-host-error').count(), 0);
  // A blocked browser dialog must explain the cancellation in its own view only.
  const notices = page.locator('.app-dialog-notice');
  assert.equal(await notices.count(), 0);
  await page.evaluate(() => {
    window.dialogReports = [];
    window.addEventListener('message', ({ data }) => {
      if (data?.type === 'pinory:blocked-dialog') window.dialogReports.push(data);
    });
  });
  assert.equal(await b.evaluate(() => {
    const dialog = document.body.appendChild(document.createElement('dialog'));
    dialog.showModal();
    const opened = dialog.open;
    dialog.close(); dialog.remove();
    const file = document.body.appendChild(document.createElement('input'));
    file.type = 'file'; file.id = 'pick-test-file';
    return opened;
  }), true);
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), b.locator('#pick-test-file').click()]);
  await picker.setFiles({ name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.from('sample') });
  await b.locator('#pick-test-file').evaluate(node => node.remove());
  assert.equal(await notices.count(), 0);
  const host = page.locator('.app-host').filter({ has: page.locator('iframe[title="second"]') });
  const notice = host.locator('.app-dialog-notice');
  assert.deepEqual(await b.evaluate(() => [prompt('private', 'secret'), prompt('private')]), [null, null]);
  await notice.waitFor({ timeout: 4000 });
  assert.equal(await notices.count(), 1);
  assert.match(await notice.textContent(), /input prompt|输入框/);
  assert.deepEqual(await page.evaluate(() => window.dialogReports), [{ type: 'pinory:blocked-dialog', method: 'prompt' }]);
  await notice.getByRole('button').click();
  await notice.waitFor({ state: 'hidden' });
  assert.equal(await b.evaluate(() => confirm('private')), false);
  await notice.filter({ hasText: /confirmation|确认框/ }).waitFor({ timeout: 4000 });
  assert.equal(await b.evaluate(() => alert('private')), undefined);
  await notice.filter({ hasText: /alert|提示框/ }).waitFor({ timeout: 4000 });
  assert.equal(await notices.count(), 1);
  await notice.getByRole('button').click();
  check('Blocked browser dialogs explain cancellation only in the calling view; local dialogs and file pickers still work');
  assert.equal(discoveries, 0, 'opening multiple views and reading HTTP data does not connect MCP');
  assert.equal(mcpRequests, 0, 'UI readiness and HTTP data do not request MCP');
  assert.equal(resourceReads, 0);
  const firstCall = b.evaluate(() => window.startupClient.agentRead());
  void firstCall.catch(() => {});
  await wait(() => discoveries === 1, 'first actual MCP call starts one handshake');
  await close('first');
  assert.equal(listAppViews(project).length, 1);
  release(); gate = undefined;
  await b.getByText('data-ready', { exact: true }).waitFor();
  assert.equal(capabilityRequests, 0);
  assert.equal(pageRequests, 0);
  assert.equal(discoveries, 1);
  assert.deepEqual(await firstCall, { ok: true });
  assert.deepEqual(await b.evaluate(() => window.startupClient.agentRead()), { ok: true });
  assert.equal(discoveries, 1, 'Agent tool calls reuse the connected MCP runtime');
  assert.equal(await page.locator('.app-host-error').count(), 0);
  check('Multiple App views and HTTP data make zero MCP requests; first explicit call connects and later calls reuse it');
  await close('second');

  const beforeBusiness = discoveries;
  writeFileSync(httpGate, 'wait');
  await open('first'); const busy = await initialized('first');
  await wait(() => existsSync(httpEntered), 'initial HTTP is running');
  await page.waitForTimeout(300);
  assert.equal(discoveries, beforeBusiness, 'pending HTTP does not start MCP');
  assert.deepEqual(await busy.evaluate(() => window.startupClient.agentRead()), { ok: true });
  assert.equal(discoveries, beforeBusiness + 1, 'explicit MCP does not wait for HTTP');
  rmSync(httpGate); await busy.getByText('data-ready', { exact: true }).waitFor();
  await close('first');
  check('An explicit MCP call connects on demand while HTTP is pending, without a startup queue');

  const beforeNoData = discoveries;
  const beforeNoDataRequests = mcpRequests;
  await open('no-data'); const noData = await initialized('no-data');
  await page.waitForTimeout(1200);
  assert.equal(discoveries, beforeNoData, 'an idle App with no HTTP does not connect MCP');
  assert.equal(mcpRequests, beforeNoDataRequests);
  assert.equal(await noData.locator('output').textContent(), 'ui-ready');
  assert.deepEqual(await Promise.all([noData.evaluate(() => window.startupClient.agentRead()), noData.evaluate(() => window.startupClient.agentRead())]), [{ ok: true }, { ok: true }]);
  assert.equal(discoveries, beforeNoData + 1, 'concurrent first calls share one handshake');
  await close('no-data');
  check('An idle App with no HTTP makes zero MCP requests; concurrent first calls share a single connection');

  const beforeCancel = discoveries;
  gate = new Promise(done => { release = done; });
  const abandoned = await open('first');
  const abandonedFrame = await initialized('first');
  const abandonedCall = abandonedFrame.evaluate(() => window.startupClient.agentRead()).catch(error => error);
  await wait(() => discoveries > beforeCancel, 'pending last-owner startup');
  await close('first');
  assert.throws(() => getAppConnection(abandoned.token), /失效/);
  release(); gate = undefined;
  await abandonedCall;
  await page.waitForTimeout(250);
  assert.equal(listAppViews(project).length, 0);
  assert.equal(await page.locator('iframe').count(), 0);
  check('Closing the final view during an on-demand handshake cancels it and cannot resurrect its UI');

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
  await recovered.getByText('data-ready', { exact: true }).waitFor();
  assert.equal(await page.locator('.app-host-error').count(), 0, 'MCP failures never mark the ordinary App disconnected');
  assert.equal(discoveries, beforeFailure, 'opening the UI never consumes an MCP connection attempt');
  // The public App API redacts backend HTTP errors. The stub must still consume the 503.
  await assert.rejects(recovered.evaluate(() => window.startupClient.agentRead()), /服务器内部错误/);
  assert.equal(failures, 0, 'the first MCP call reached the failing test backend');
  assert.equal(discoveries, beforeFailure + 1, 'only the actual call attempts the failed connection');
  await page.waitForTimeout(1200);
  assert.equal(discoveries, beforeFailure + 1, 'a failed call is not retried in the background');
  assert.deepEqual(await recovered.evaluate(() => window.startupClient.agentRead()), { ok: true });
  assert.equal(discoveries, beforeFailure + 2, 'Agent collaboration reconnects when needed');
  await wait(async () => await page.locator('.app-host-error').count() === 0, 'connection warning clears');
  assert.equal(await recovered.evaluate(() => window.startupClient.marker), marker);
  assert.equal(await recovered.locator('input').inputValue(), 'preserve draft on backend failure');
  check('A failed on-demand connection leaves HTTP and drafts usable; the next explicit call retries without background reconnects');

  await open('dynamic'); const dynamic = await initialized('dynamic');
  await dynamic.getByText('data-ready', { exact: true }).waitFor();
  assert.equal(await dynamic.locator('body').getAttribute('data-source'), 'resource');
  assert.match(await dynamic.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'), /https:\/\/example\.invalid/);
  assert.ok(resourceReads > 0);
  check('Dynamic UI still uses resource HTML and its CSP metadata');
  await close('dynamic');

  writeFileSync(join(packageDir, 'index.html'), html('updated'));
  invalidateAppConnections('startup', project);
  await page.getByText('The app needs to reload. Your page was kept.', { exact: false }).waitFor();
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
  const report = { passed: true, executionMode: 'host-unrestricted', checks, errors, discoveries, mcpRequests, resourceReads };
  const output = process.argv.indexOf('--output');
  writeFileSync(output < 0 ? verificationReport('app-startup.json') : resolve(process.argv[output + 1]), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  const frames = page ? await Promise.all(page.frames().map(frame => frame.locator('body').innerText().catch(() => 'detached'))) : [];
  console.error(JSON.stringify({ checks, errors, discoveries, failures, mcpRequests, resourceReads, frames, error: error.stack }, null, 2));
  throw error;
} finally {
  invalidateAppConnections(); await browser?.close();
  server.closeAllConnections(); await new Promise(done => server.close(done));
  const { disposeExtensionModules } = await import('../../app/core/extension-module-host.ts');
  const { clearSecurityRuntime } = await import('../../app/core/security/runtime.ts');
  const { closeControlPlane } = await import('../../app/core/control-plane/index.ts');
  await disposeExtensionModules(); clearSecurityRuntime(); closeControlPlane();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
