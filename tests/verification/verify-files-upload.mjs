import { ownerClient } from "./control-plane.mjs";
let fetch = globalThis.fetch;
// Build the Files UI first. Isolated real host, sandboxed iframe and native file drops; no model requests.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { grantProjectManagementScope, isolatedEnvironment } from './context.mjs';

const root = mkdtempSync(join(tmpdir(), 'pinory-files-upload-')), project = join(root, 'project');
mkdirSync(join(project, 'docs'), { recursive: true });
writeFileSync(join(project, 'docs/note.txt'), 'Original preview');
const env = isolatedEnvironment(root);
let child, browser, page, frame, logs = '';
const errors = [], checks = [];
function check(label) { checks.push(label); console.log('PASS', label); }
async function eventually(read, message) {
  const deadline = Date.now() + 20000;
  while (!await read()) { assert.ok(Date.now() < deadline, message); await delay(50); }
}
try {
  const socket = createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
  const port = socket.address().port; await new Promise(done => socket.close(done));
  const origin = `http://127.0.0.1:${port}`, browserOrigin = `http://pinory-upload-http:${port}`;
  child = spawn(process.execPath, ['--experimental-strip-types', 'app/server/server.ts'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, PINORY_HOST: '127.0.0.1', PINORY_PORT: String(port), PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' },
  });
  child.stdout.on('data', data => { logs += data; }); child.stderr.on('data', data => { logs += data; });
  await eventually(async () => {
    assert.equal(child.exitCode, null, logs);
    try { return (await fetch(origin + '/api/auth/status', { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; }
  }, 'isolated server started');
  fetch = await ownerClient(origin);
  const permissionProjectId = await grantProjectManagementScope(origin, fetch);
  const registered = await fetch(origin + '/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: project, name: 'Upload fixture', permissionProjectId }) });
  assert.equal(registered.status, 200); const { project: definition } = await registered.json();
  const policy = await fetch(origin + '/api/project-runtime-settings', { method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: definition.id, executionMode: 'project-isolated', approvalMode: 'trusted' }) });
  assert.equal(policy.status, 200);
  browser = await chromium.launch({ headless: true, executablePath: process.env.PINORY_TEST_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args: ['--host-resolver-rules=MAP pinory-upload-http 127.0.0.1', '--no-proxy-server'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await fetch.addBrowserSession(context);
  await context.addInitScript(id => { if (window === window.top) localStorage.setItem('pinory.activeProjectId', id); }, definition.id);
  page = await context.newPage(); page.setDefaultTimeout(25000); page.on('pageerror', error => errors.push(error.message));
  await page.goto(browserOrigin, { waitUntil: 'domcontentloaded' });
  assert.equal(await page.evaluate(() => isSecureContext), false);
  await page.locator('.sidebar .apps-all-button').click();
  await page.getByRole('button', { name: '打开 文件', exact: true }).click();
  frame = await (await page.locator('iframe[title="文件"]').elementHandle()).contentFrame();
  await frame.locator('.file-list-row').filter({ hasText: 'docs' }).dblclick();
  await frame.locator('.file-list-row').filter({ hasText: 'note.txt' }).waitFor();
  const cdp = await context.newCDPSession(page);
  async function nativeDrop(selector, name, content) {
    const path = join(root, name); writeFileSync(path, content);
    const rect = await frame.locator(selector).boundingBox(); assert.ok(rect);
    const data = { items: [], files: [path], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver']) await cdp.send('Input.dispatchDragEvent', { type, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, data });
    await frame.locator('.files-upload-target').waitFor();
    await cdp.send('Input.dispatchDragEvent', { type: 'drop', x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, data });
    await eventually(() => existsSync(join(project, 'docs', name)), `${name} saved after native drop`);
    assert.equal(readFileSync(join(project, 'docs', name), 'utf8'), content);
    await frame.locator('.native-file-status').filter({ hasText: '已上传 1 个文件。' }).waitFor();
    assert.equal(await frame.locator('.files-upload-target').count(), 0);
    assert.equal(existsSync(join(project, name)), false, 'use the current directory');
  }
  await nativeDrop('.file-list-pane', 'list-drop.txt', 'native file upload');
  check('Native OS file drop uploads once to the current directory through the sandbox and worker');
  await frame.locator('input[type="file"]').setInputFiles({ name: 'input.json', mimeType: 'application/json', buffer: Buffer.from('{"file":true}\n') });
  await eventually(() => existsSync(join(project, 'docs/input.json')), 'JSON file picker upload');
  assert.equal(readFileSync(join(project, 'docs/input.json'), 'utf8'), '{"file":true}\n');
  check('JSON files upload as bytes from the file picker');
  await frame.locator('.file-list-row').filter({ hasText: 'note.txt' }).click();
  await frame.locator('.file-preview-panel').waitFor();
  await nativeDrop('.file-preview-panel', 'preview-drop.json', '{"preview":true}');
  assert.match(await frame.locator('.file-preview-panel').innerText(), /Original preview/);
  check('Desktop preview accepts native JSON file drops and preserves the open document');
  await page.setViewportSize({ width: 700, height: 900 });
  await eventually(async () => !await frame.locator('.file-workspace').isVisible(), 'compact preview hides directory browser');
  await frame.getByRole('button', { name: '编辑文本', exact: true }).click();
  await frame.locator('textarea.preview-editor').fill('Unsaved draft');
  await nativeDrop('textarea.preview-editor', 'compact-drop.txt', 'compact upload');
  assert.equal(await frame.locator('textarea.preview-editor').inputValue(), 'Unsaved draft');
  assert.equal(readFileSync(join(project, 'docs/note.txt'), 'utf8'), 'Original preview');
  check('Compact preview accepts native drops with directory hidden and retains the unsaved draft');
  await page.route('**/*operation=upload*', route => route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"Upload fixture denied"}' }));
  await frame.locator('.file-preview-panel').evaluate(element => {
    const transfer = new DataTransfer(); transfer.items.add(new File(['denied'], 'denied.txt', { type: 'text/plain' }));
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await frame.locator('.native-file-status.error').filter({ hasText: 'Upload fixture denied' }).waitFor();
  assert.equal(existsSync(join(project, 'docs/denied.txt')), false);
  check('Upload errors remain visible in the compact preview');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, checks, browserErrors: errors, modelRequests: 0 }));
} catch (error) {
  console.error('Upload verification failed:', error.message);
  console.error('UI:', await frame?.locator('body').innerText().catch(() => 'unavailable') ?? await page?.locator('body').innerText().catch(() => 'unavailable'));
  console.error('Server:', logs.slice(-8000));
  throw error;
} finally {
  await browser?.close();
  if (child && child.exitCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
