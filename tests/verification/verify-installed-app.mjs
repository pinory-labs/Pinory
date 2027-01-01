import { verificationBrowserExecutable, verificationReport } from "./context.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { verificationTemp as tmpdir } from "./context.mjs";
import { join, resolve, relative } from "node:path";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { pipeline } from "node:stream/promises";
import { build } from "vite";
import { hostUiPlugins } from "../../scripts/host-ui-plugins.mjs";
import { chromium, expect } from "playwright/test";

// Developer CLI only: reuse the production AppHost without adding controls to Pinory.
const flags = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  const flag = process.argv[i];
  if (!['--url', '--project', '--key', '--scenario', '--output', '--session'].includes(flag) || !process.argv[i + 1]) {
    throw new Error('Usage: verify-installed-app.mjs --url <Pinory origin> --project <project ID> --key <package:view> [--scenario <JSON>] [--output <directory>] [--session <session ID>]');
  }
  flags.set(flag, process.argv[i + 1]);
}
assert.ok(flags.has('--url') && flags.has('--project') && flags.has('--key'), 'url, project and key are required');
const target = new URL(flags.get('--url'));
assert.ok(['http:', 'https:'].includes(target.protocol) && !target.username && !target.password && target.pathname === '/' && !target.search, 'url must be an HTTP origin without credentials');
const scenario = flags.has('--scenario') ? JSON.parse(readFileSync(resolve(flags.get('--scenario')), 'utf8')) : { steps: [] };
assert.ok(Array.isArray(scenario.steps) && scenario.steps.length <= 200, 'Scenario requires at most 200 steps');
const viewport = scenario.viewport ?? { width: 1280, height: 900 };
assert.ok([viewport.width, viewport.height].every(value => Number.isInteger(value) && value >= 240 && value <= 4000), 'Invalid viewport');
const initialData = scenario.initialData;
if (initialData) assert.ok(typeof initialData.api === 'string' && typeof initialData.pendingSelector === 'string'
  && (initialData.operation === undefined || typeof initialData.operation === 'string'), 'Invalid initial data assertion');
const allowed = new Set(['click', 'fill', 'select', 'check', 'visible', 'hidden', 'text', 'value', 'count']);
for (const step of scenario.steps) {
  assert.ok(allowed.has(step.action) && step.target && typeof step.target === 'object', 'Invalid scenario action');
  const { target: locator } = step;
  assert.equal(['role', 'text', 'css'].filter(key => typeof locator[key] === 'string').length, 1, 'Each target requires exactly one role, text or css selector');
  if (locator.role) assert.equal(typeof locator.name, 'string', 'Role selectors require a name');
  if (['fill', 'select', 'text', 'value'].includes(step.action)) assert.equal(typeof step.value, 'string', 'Action requires a string value');
  if (step.action === 'count') assert.ok(Number.isInteger(step.value) && step.value >= 0, 'Count requires a nonnegative integer');
}
const directory = mkdtempSync(join(tmpdir(), 'pinory-installed-app-'));
const output = resolve(flags.get('--output') ?? verificationReport('app-verification')); mkdirSync(output, { recursive: true });
const auth = {
  ...(process.env.PINORY_VERIFY_COOKIE ? { cookie: process.env.PINORY_VERIFY_COOKIE } : {})
};
const report = { passed: false, correlationId: randomUUID(), mode: scenario.steps.length ? 'scenario' : 'mount-only', projectId: flags.get('--project'), key: flags.get('--key'), viewport, steps: [], pageErrors: [], resourceFailures: [] };
let browser, page, connection, origin, server, releaseInitialData;
let phase = 'project-lookup';
async function captureDiagnostics() {
  if (!page) return;
  report.view = await page.evaluate(() => window.fixture?.state.views.map(({ ready, error, details }) => ({ ready, error, details }))).catch(() => undefined);
  if (connection?.token) report.diagnostics = await page.evaluate(async token => {
    const response = await fetch('/api/apps/diagnostics', { method: 'POST', headers: { 'content-type': 'application/json', 'x-pinory-app-connection': token }, body: '{}' });
    return response.ok ? response.json() : { status: response.status };
  }, connection.token).catch(() => undefined);
}
try {
  const response = await fetch(new URL('/api/projects', target), { headers: auth, signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200, 'Cannot read projects; set PINORY_VERIFY_COOKIE if authentication is enabled');
  const project = (await response.json()).projects?.find(item => item.id === flags.get('--project'));
  assert.ok(project?.path, 'Project ID was not found');
  phase = 'build';
  await build({ configFile: false, plugins: hostUiPlugins(), logLevel: 'silent', build: { outDir: join(directory, 'web'), emptyOutDir: true,
    rollupOptions: { input: resolve(import.meta.dirname, '../fixtures/app-host-react.tsx'), output: { entryFileNames: 'host.js', assetFileNames: 'host.[ext]' } } } });
  const assets = new Map();
  const collect = path => { for (const entry of readdirSync(path, { withFileTypes: true })) {
    const file = join(path, entry.name); if (entry.isDirectory()) collect(file); else assets.set('/' + relative(join(directory, 'web'), file).replaceAll('\\', '/'), file);
  } }; collect(join(directory, 'web'));
  const upstreamRequest = request => {
    const url = new URL(request.url, target), send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    return send(url, { method: request.method, headers: { ...request.headers, ...auth, host: target.host, origin: target.origin } });
  };
  server = createServer(async (request, response) => {
    if (/^\/api\/apps(?:\/|\?|$)/.test(request.url)) {
      const upstream = upstreamRequest(request);
      upstream.once('response', incoming => {
        response.writeHead(incoming.statusCode ?? 502, incoming.headers); void pipeline(incoming, response).catch(() => {});
      });
      upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
      response.once('close', () => upstream.destroy()); void pipeline(request, upstream).catch(() => upstream.destroy()); return;
    }
    if (request.url === '/') {
      response.writeHead(200, { 'content-type': 'text/html' }).end('<link rel="stylesheet" href="/host.css"><div id="root"></div><script type="module" src="/host.js"></script>'); return;
    }
    const file = assets.get(request.url);
    if (!file) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': file.endsWith('.css') ? 'text/css' : 'text/javascript' }).end(readFileSync(file));
  });
  server.on('upgrade', (request, socket, head) => {
    if (request.url !== '/api/apps/events/ws') { socket.destroy(); return; }
    const upstream = upstreamRequest(request);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
    upstream.once('response', response => { response.resume(); socket.destroy(); });
    upstream.once('upgrade', (response, peer, buffered) => {
      if (socket.destroyed) { peer.destroy(); return; }
      peer.on('error', () => peer.destroy());
      peer.once('close', () => socket.destroy());
      socket.once('close', () => peer.destroy());
      let headers = `HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n`;
      for (let i = 0; i < response.rawHeaders.length; i += 2) headers += `${response.rawHeaders[i]}: ${response.rawHeaders[i + 1]}\r\n`;
      socket.write(headers + '\r\n');
      if (buffered.length) socket.write(buffered);
      if (head.length) peer.write(head);
      socket.pipe(peer).pipe(socket);
    });
    upstream.end();
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done)); origin = `http://127.0.0.1:${server.address().port}`;
  const executablePath = verificationBrowserExecutable();
  phase = 'browser-launch';
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); page = await browser.newPage({ viewport });
  report.browser = { version: browser.version(), engine: 'chromium' };
  if (auth.cookie) {
    const split = auth.cookie.indexOf('=');
    await page.context().addCookies([{ name: auth.cookie.slice(0, split), value: auth.cookie.slice(split + 1), url: target.origin, httpOnly: true, sameSite: 'Lax' }]);
  }
  page.on('pageerror', error => report.pageErrors.push({ type: error.name }));
  page.on('response', response => { if (response.status() >= 400) report.resourceFailures.push({ status: response.status(), route: new URL(response.url()).pathname, correlationId: response.headers()['x-request-id'] }); });
  if (initialData) {
    const gate = new Promise(resolve => { releaseInitialData = resolve; });
    await page.route(url => url.origin === origin && url.pathname.endsWith('/_api/' + initialData.api)
      && (initialData.operation === undefined || url.searchParams.get('operation') === initialData.operation), async route => {
      await gate;
      await route.continue();
    }, { times: 1 });
  }
  phase = 'resource-load';
  await page.goto(origin); await page.waitForFunction(() => window.fixture);
  await page.evaluate(session => { window.fixture.state.sessionId = session ?? ''; }, flags.get('--session'));
  phase = 'connection';
  connection = await page.evaluate(([id, key, path]) => window.fixture.open(id, key, path), [project.id, flags.get('--key'), project.path]);
  assert.ok(connection.token && connection.instanceId, 'App connection could not be opened');
  const frame = page.frameLocator('iframe');
  phase = 'resource-load';
  await expect(frame.locator('body')).not.toBeEmpty({ timeout: 30000 });
  phase = 'handshake';
  await page.waitForFunction(() => window.fixture.state.views[0]?.ready === true, undefined, { timeout: 30000 });
  if (initialData) {
    phase = 'initial-data';
    await expect(frame.locator(initialData.pendingSelector)).toBeVisible({ timeout: 10000 });
    await expect(page.locator('.app-host-status')).toHaveCount(0, { timeout: 10000 });
    releaseInitialData();
    report.inlineLoading = true;
  }
  for (let i = 0; i < scenario.steps.length; i++) {
    const step = scenario.steps[i], target = step.target;
    phase = ['text', 'value', 'count'].includes(step.action) ? 'business-result' : 'ui-action';
    let locator = target.role ? frame.getByRole(target.role, { name: target.name, exact: target.exact !== false })
      : target.text ? frame.getByText(target.text, { exact: target.exact !== false }) : frame.locator(target.css);
    if (target.index !== undefined) { assert.ok(Number.isInteger(target.index) && target.index >= 0, 'Invalid target index'); locator = locator.nth(target.index); }
    const options = { timeout: 15000 }, entry = { index: i + 1, action: step.action, target, passed: false }; report.steps.push(entry);
    if (step.action === 'click') await locator.click(options);
    else if (step.action === 'fill') await locator.fill(step.value, options);
    else if (step.action === 'select') await locator.selectOption(step.value, options);
    else if (step.action === 'check') await locator.setChecked(step.value !== false, options);
    else if (step.action === 'visible') await expect(locator).toBeVisible(options);
    else if (step.action === 'hidden') await expect(locator).toBeHidden(options);
    else if (step.action === 'text') await expect(locator).toContainText(step.value, options);
    else if (step.action === 'value') await expect(locator).toHaveValue(step.value, options);
    else await expect(locator).toHaveCount(step.value, options);
    entry.passed = true;
  }
  await expect(page.locator('.app-host-error')).toHaveCount(0, { timeout: 10000 });
  assert.equal(report.pageErrors.length, 0, 'App raised a page error');
  assert.equal(report.resourceFailures.length, 0, 'App request or asset failed');
  phase = 'runtime-validation';
  await captureDiagnostics();
  report.passed = true;
} catch (error) {
  console.error(error);
  await captureDiagnostics();
  report.failure = { type: error?.name ?? 'Error', phase, reasonCode: `APP_VERIFY_${phase.replaceAll('-', '_').toUpperCase()}_FAILED`, step: report.steps.find(step => !step.passed)?.index ?? 'mount' };
  process.exitCode = 1;
} finally {
  releaseInitialData?.();
  await page?.screenshot({ path: join(output, 'app.png'), fullPage: true }).catch(() => {});
  if (connection?.instanceId) await page?.evaluate(id => window.fixture.close(id), connection.instanceId).catch(() => {});
  await browser?.close(); server?.closeAllConnections(); if (server?.listening) await new Promise(done => server.close(done));
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
console.log(`${report.passed ? 'PASS' : 'FAIL'} ${report.mode}; ${report.steps.filter(step => step.passed).length}/${report.steps.length} steps; report: ${join(output, 'report.json')}`);
