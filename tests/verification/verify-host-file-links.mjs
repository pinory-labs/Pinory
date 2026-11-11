import { ownerClient } from "./control-plane.mjs";
let fetch = globalThis.fetch;
// Build first. Real host/UI with isolated fixtures; no model requests.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, devices } from 'playwright';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { grantProjectManagementScope, isolatedEnvironment } from './context.mjs';

const root = mkdtempSync(join(tmpdir(), 'pinory-host-links-')), project = join(root, 'project');
mkdirSync(join(project, 'reports'), { recursive: true });
const pkg = join(project, '.pi/apps/code-fixture'); mkdirSync(pkg, { recursive: true });
writeFileSync(join(pkg, 'app.json'), JSON.stringify({ id: 'code-fixture', apps: [] }));
writeFileSync(join(pkg, 'runtime.mjs'), 'export const sourcePreviewFixture = 42;');
writeFileSync(join(pkg, 'auth.json'), '{"secret":"never-expose"}');
writeFileSync(join(project, 'reports/readme.md'), '# HTTP report fixture\n\n[Next](next.md)');
writeFileSync(join(project, 'reports/next.md'), '# Relative link fixture');
const env = isolatedEnvironment(root);
let child, browser, page, logs = ''; const checks = [], errors = [];
function check(name) { checks.push(name); console.log('PASS', name); }
try {
  const socket = createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
  const port = socket.address().port; await new Promise(done => socket.close(done));
  const apiOrigin = `http://127.0.0.1:${port}`, browserOrigin = `http://pinory-http:${port}`;
  child = spawn(process.execPath, ['build/server/server.js'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, PINORY_HOST: '127.0.0.1', PINORY_PORT: String(port) } });
  child.stdout.on('data', data => { logs += data; }); child.stderr.on('data', data => { logs += data; });
  const deadline = Date.now() + 30000;
  for (;;) {
    try { if ((await fetch(apiOrigin + '/api/auth/status', { signal: AbortSignal.timeout(1000) })).ok) break; } catch {}
    assert.ok(Date.now() < deadline && child.exitCode === null, logs); await delay(100);
  }
  fetch = await ownerClient(apiOrigin);
  const permissionProjectId = await grantProjectManagementScope(apiOrigin, fetch);
  const response = await fetch(apiOrigin + '/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: project, name: 'HTTP link fixture', permissionProjectId }) });
  assert.equal(response.status, 200); const { project: registered } = await response.json();
  await fetch(apiOrigin + '/api/project-runtime-settings', { method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: registered.id, executionMode: 'project-isolated', approvalMode: 'trusted' }) });
  const session = SessionManager.create(project, join(root, 'home/.pi/sessions'));
  session.appendMessage({ role: 'user', content: [{ type: 'text', text: 'File link fixture' }], timestamp: Date.now() });
  session.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'Use `functions.bash`, save `.mjs`, protect `.pi`. See [HTTP report](reports/readme.md) and `.pi/apps/code-fixture/runtime.mjs`.' }],
    api: 'openai-completions', provider: 'fixture', model: 'fixture', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'stop', timestamp: Date.now() });
  browser = await chromium.launch({ headless: true, executablePath: process.env.PINORY_TEST_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args: ['--host-resolver-rules=MAP pinory-http 127.0.0.1', '--no-proxy-server'] });
  for (const mobile of [false, true]) {
    const context = await browser.newContext(mobile ? { ...devices['iPhone 13'] } : { viewport: { width: 1440, height: 1000 } });
  await fetch.addBrowserSession(context);
    await context.addInitScript(({ id, mobile }) => { if (window !== window.top) return; localStorage.setItem('pinory.activeProjectId', id); if (mobile) Object.defineProperty(navigator, 'standalone', { value: true }); }, { id: registered.id, mobile });
    page = await context.newPage(); page.setDefaultTimeout(25000); page.on('pageerror', error => errors.push(error.message));
    await page.goto(browserOrigin, { waitUntil: 'domcontentloaded' });
    assert.deepEqual(await page.evaluate(() => ({ secure: isSecureContext, uuid: typeof crypto.randomUUID })), { secure: false, uuid: 'undefined' });
    await page.getByRole('link', { name: 'HTTP report', exact: true }).waitFor();
    for (const name of ['functions.bash', '.mjs', '.pi']) assert.equal(await page.getByRole('link', { name, exact: true }).count(), 0);
    check(`${mobile ? 'Mobile standalone' : 'Desktop'} HTTP: bare extensions and tool names stay unlinked`);
    await page.getByRole('link', { name: 'HTTP report', exact: true }).click();
    await page.getByRole('dialog', { name: '打开方式', exact: true }).waitFor();
    await page.locator('.app-share-target').filter({ hasText: '文件' }).click();
    let frame = await (await page.locator('iframe[title="文件"]').elementHandle()).contentFrame();
    await frame.getByRole('heading', { name: 'HTTP report fixture', exact: true }).waitFor();
    await frame.getByRole('link', { name: 'Next', exact: true }).click();
    await page.getByRole('dialog', { name: '打开方式', exact: true }).waitFor();
    await page.locator('.app-share-target').filter({ hasText: '文件' }).click();
    await frame.getByRole('heading', { name: 'Relative link fixture', exact: true }).waitFor();
    check(`${mobile ? 'Mobile standalone' : 'Desktop'} HTTP: file chooser, delivery and Markdown navigation work without randomUUID`);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: '.pi/apps/code-fixture/runtime.mjs', exact: true }).click();
    await page.getByRole('dialog', { name: '打开方式', exact: true }).waitFor();
    const download = page.getByRole('link', { name: '下载文件', exact: true });
    const downloaded = await fetch(apiOrigin + await download.getAttribute('href'));
    assert.equal(downloaded.status, 200); assert.match(await downloaded.text(), /sourcePreviewFixture/);
    await page.locator('.app-share-target').filter({ hasText: '文件' }).click();
    frame = await (await page.locator('iframe[title="文件"]').elementHandle()).contentFrame();
    await frame.locator('.right-panel-preview-content').filter({ hasText: 'sourcePreviewFixture' }).waitFor();
    const edit = frame.getByRole('button', { name: '编辑文本', exact: true });
    assert.ok(await edit.count() === 0 || await edit.isDisabled());
    check(`${mobile ? 'Mobile standalone' : 'Desktop'} HTTP: installed source opens read-only in Files and downloads`);
    await context.close();
  }
  for (const operation of ['inspect', 'download']) {
    const denied = await fetch(apiOrigin + `/api/attachments?operation=${operation}&projectId=${registered.id}&path=` + encodeURIComponent('.pi/apps/code-fixture/auth.json'));
    assert.notEqual(denied.status, 200); assert.doesNotMatch(await denied.text(), /never-expose/);
  }
  assert.deepEqual(errors, []); check('Private credentials remain blocked; no browser script errors');
  writeFileSync(resolve('reports/nas-host-file-links-browser-2026-10-27.json'), JSON.stringify({ passed: true, checks, errors, modelRequests: 0 }, null, 2));
} catch (error) {
  const frames = page ? await Promise.all(page.frames().map(frame => frame.locator('body').innerText().catch(() => ''))) : [];
  writeFileSync(resolve('reports/nas-host-file-links-browser-2026-10-27.json'), JSON.stringify({ passed: false, checks, errors, error: error.stack, frames, logs, root }, null, 2)); throw error;
} finally {
  await browser?.close();
  if (child && child.exitCode === null) { child.kill(); await once(child, 'exit'); }
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
