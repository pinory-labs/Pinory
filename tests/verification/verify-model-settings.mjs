import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { chromium } from 'playwright';

// Build first. All upstream requests go to an isolated local fixture.
const tempBase = resolve(tmpdir());
const root = mkdtempSync(join(tempBase, 'pi-model-settings-ui-'));
const screenshots = process.env.PINORY_SCREENSHOT_DIR;
const chromePath = process.env.PINORY_CHROME_PATH;
let child, browser, page;
let catalogAvailable = true;
const upstreamRequests = [];
const upstream = createHttpServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
  upstreamRequests.push({ url: request.url, body });
  if (request.url === '/v1/models') {
    response.setHeader('content-type', 'application/json');
    response.statusCode = catalogAvailable ? 200 : 503;
    response.end(JSON.stringify(catalogAvailable ? { data: [
      { id: 'fixture-reasoner', supported_parameters: ['reasoning'], reasoning: { mandatory: true, supported_efforts: ['low', 'high'] }, architecture: { input_modalities: ['text', 'image'] }, context_length: 64000, top_provider: { max_completion_tokens: 4000 } },
      { id: 'fixture-chat-extra', supported_parameters: [], architecture: { input_modalities: ['text'] } }
    ] } : { error: { message: 'fixture catalog unavailable' } }));
    return;
  }
  if (request.url === '/v1/chat/completions') {
    response.setHeader('content-type', 'text/event-stream');
    const delta = body.tools?.length ? { role: 'assistant', tool_calls: [{ index: 0, id: 'fixture-call', type: 'function', function: { name: 'pinory_model_test', arguments: '{"value":"ok"}' } }] } : { role: 'assistant', content: 'ok' };
    response.end('data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: null }] })
      + '\n\ndata: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta: {}, finish_reason: body.tools?.length ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }) + '\n\ndata: [DONE]\n\n');
    return;
  }
  response.statusCode = 404; response.end('{}');
});

try {
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const upstreamOrigin = 'http://127.0.0.1:' + upstream.address().port;
  mkdirSync(join(root, '.pi'));
  const modelsFile = join(root, '.pi', 'models.json');
  writeFileSync(modelsFile, JSON.stringify({ providers: {
    fixture: { name: '工作账号', api: 'openai-completions', baseUrl: upstreamOrigin + '/v1', apiKey: 'fixture-key', models: [{ id: 'fixture-reasoner' }] },
    other: { name: '备用账号', api: 'openai-completions', baseUrl: upstreamOrigin + '/v1', apiKey: 'other-fixture-key', models: [{ id: 'plain-chat' }] }
  }, pinory: { providerProfiles: { fixture: 'custom', other: 'custom' }, capabilityModels: {
    imageGeneration: { defaultModel: 'fixture/fixture-image', models: [{ id: 'fixture-image', name: '图片模型', provider: 'fixture', api: 'openai-images', protocolMode: 'auto', defaults: { size: '1024x1024', quality: 'low' } }] },
    textToSpeech: { defaultModel: 'fixture/fixture-speech', models: [{ id: 'fixture-speech', name: '语音模型', provider: 'fixture', api: 'openai-audio-speech', protocolMode: 'auto' }] }
  } } }));
  writeFileSync(join(root, '.pi', 'settings.json'), JSON.stringify({ custom: 'preserved', defaultProvider: 'fixture', defaultModel: 'fixture-reasoner' }));
  const socket = createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
  const port = socket.address().port; await new Promise(done => socket.close(done));
  const origin = 'http://127.0.0.1:' + port;
  child = spawn(process.execPath, ['build/server/server.js'], { env: { ...process.env, PINORY_HOME: root, PINORY_RUNTIME_HOME: join(root, 'runtime-home'), PINORY_PORT: String(port), PINORY_HOST: '127.0.0.1', PINORY_SECRET_BROKER_URL: origin }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((ready, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Isolated UI startup timed out')), 15000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error('Isolated server exited ' + code)); });
    child.stdout.on('data', chunk => { output += String(chunk); if (output.includes('server listening')) { clearTimeout(timer); ready(); } });
    child.stderr.resume();
  });
  browser = await chromium.launch({ headless: true, ...(chromePath ? { executablePath: chromePath } : {}) });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith(origin) || route.request().url().startsWith('data:') ? route.continue() : route.abort());
  const manager = page.locator('.model-settings-dialog');
  const supplier = () => page.locator('.provider-node').filter({ hasText: '工作账号' });
  const modelNode = name => page.locator('.model-provider-tree .model-node').filter({ hasText: name });
  const save = async endpoint => {
    const pending = page.waitForResponse(response => response.url().endsWith('/api/models-config/' + endpoint) && response.request().method() === 'POST');
    await manager.getByRole('button', { name: '保存设置', exact: true }).click();
    const response = await pending; assert.equal(response.status(), 200);
    const result = await response.json();
    await manager.locator('.dialog-status').filter({ hasText: /已保存/ }).waitFor();
    return result;
  };
  const screenshot = async name => { if (screenshots) { mkdirSync(screenshots, { recursive: true }); await manager.screenshot({ path: join(screenshots, name + '.png') }); } };
  await page.goto(origin);
  assert.equal(await page.title(), 'Pinory｜元栖');
  await page.locator('.brand-title').filter({ hasText: 'Pinory｜元栖' }).waitFor();
  if (screenshots) { mkdirSync(screenshots, { recursive: true }); await page.screenshot({ path: join(screenshots, 'pinory-settings-desktop.png') }); }
  await page.locator('.sidebar-footer').getByRole('button', { name: '模型', exact: true }).click();
  await supplier().click();
  const otherSupplier = () => manager.locator('.provider-node').filter({ hasText: '备用账号' });
  const navigationConfirm = page.locator('.model-navigation-confirm-dialog');
  const displayName = () => manager.getByLabel('显示名称（可选）', { exact: true });
  const newProvider = () => manager.getByRole('button', { name: '新增', exact: true });
  await otherSupplier().click();
  assert.equal(await displayName().inputValue(), '备用账号');
  await supplier().click();
  assert.equal(await manager.getByRole('button', { name: '保存设置', exact: true }).isDisabled(), true);
  await newProvider().click();
  assert.equal(await displayName().inputValue(), '');
  await supplier().click();
  await displayName().fill('工作账号草稿');
  await modelNode('fixture-reasoner').click();
  await supplier().click();
  assert.equal(await displayName().inputValue(), '工作账号草稿');
  await otherSupplier().click();
  await navigationConfirm.waitFor();
  assert.equal(await displayName().inputValue(), '工作账号草稿');
  await navigationConfirm.getByRole('button', { name: '继续编辑', exact: true }).click();
  assert.equal(await displayName().inputValue(), '工作账号草稿');
  await newProvider().click();
  await navigationConfirm.getByRole('button', { name: '放弃修改并继续', exact: true }).click();
  assert.equal(await displayName().inputValue(), '');
  await supplier().click();
  assert.equal(await displayName().inputValue(), '工作账号');
  await modelNode('fixture-reasoner').click();
  await manager.getByLabel('上下文窗口', { exact: true }).fill('128000');
  await otherSupplier().click();
  await navigationConfirm.waitFor();
  assert.equal(await manager.getByLabel('上下文窗口', { exact: true }).inputValue(), '128000');
  await navigationConfirm.getByRole('button', { name: '放弃修改并继续', exact: true }).click();
  assert.equal(await displayName().inputValue(), '备用账号');
  await supplier().click();
  await displayName().fill('工作账号保存切换');
  await otherSupplier().click();
  await navigationConfirm.getByRole('button', { name: '保存并继续', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.provider-node.active')?.textContent.includes('备用账号'));
  assert.equal(JSON.parse(readFileSync(modelsFile, 'utf8')).providers.fixture.name, '工作账号保存切换');
  await supplier().click();
  await displayName().fill('保存失败草稿');
  await page.route('**/api/models-config/provider', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'fixture save failed' }) }));
  await otherSupplier().click();
  await navigationConfirm.getByRole('button', { name: '保存并继续', exact: true }).click();
  await navigationConfirm.getByText('保存失败：fixture save failed', { exact: true }).waitFor();
  assert.equal(await displayName().inputValue(), '保存失败草稿');
  assert.match(await manager.locator('.provider-node.active').innerText(), /保存失败草稿/);
  await navigationConfirm.getByRole('button', { name: '继续编辑', exact: true }).click();
  await page.unroute('**/api/models-config/provider');
  await newProvider().click();
  await navigationConfirm.getByRole('button', { name: '放弃修改并继续', exact: true }).click();
  await supplier().click();
  await displayName().fill('工作账号');
  await save('provider');
  assert.equal(await modelNode('图片模型').count(), 1);
  assert.equal(await modelNode('语音模型').count(), 1);
  assert.equal(await manager.getByLabel('认证覆盖', { exact: true }).inputValue(), 'false');
  await screenshot('model-settings-supplier');
  await manager.getByRole('button', { name: '拉取模型', exact: true }).click();
  await manager.getByText('服务器目录', { exact: false }).waitFor();
  await manager.getByLabel('搜索目录模型', { exact: true }).fill('extra');
  await manager.getByRole('button', { name: '选择筛选结果', exact: true }).click();
  await manager.getByRole('button', { name: '添加所选模型', exact: true }).click();
  await save('provider');
  assert.equal(JSON.parse(readFileSync(modelsFile, 'utf8')).providers.fixture.models.length, 2);
  await modelNode('fixture-reasoner').click();
  await page.waitForFunction(() => document.querySelector('.model-section input')?.value === 'fixture-reasoner');
  assert.equal(await manager.getByLabel('思考能力', { exact: true }).inputValue(), 'auto');
  assert.equal(await manager.getByLabel('图像输入', { exact: true }).inputValue(), 'auto');
  assert.equal(await manager.getByLabel('上下文窗口', { exact: true }).getAttribute('placeholder'), '自动 · 64000');
  const thinkingText = await manager.locator('.settings-note').allTextContents();
  assert.ok(thinkingText.some(text => text.includes('思考等级') && text.includes('低 / 高') && !text.includes('关闭')));
  assert.equal(await manager.getByLabel('认证覆盖', { exact: true }).count(), 0);
  await screenshot('model-settings-chat');
  await manager.getByRole('button', { name: '测试模型', exact: true }).click();
  await manager.locator('.model-test-result.ok').waitFor();
  await manager.getByLabel('模型测试内容').selectOption('tools');
  await manager.getByRole('button', { name: '测试模型', exact: true }).click();
  await manager.locator('.model-test-result.ok').waitFor();
  await manager.getByLabel('聊天接口', { exact: true }).selectOption('openai-responses');
  assert.match(await manager.getByLabel('图像输入', { exact: true }).innerText(), /自动 · 未知/);
  await manager.getByLabel('API 地址（可选）', { exact: true }).fill(upstreamOrigin + '/override');
  assert.match(await manager.locator('.model-availability').innerText(), /未测试/);
  await manager.getByRole('button', { name: '恢复继承', exact: true }).click();
  assert.equal(await manager.getByLabel('聊天接口', { exact: true }).inputValue(), '');
  assert.match(await manager.getByLabel('图像输入', { exact: true }).innerText(), /自动 · 支持/);
  await modelNode('图片模型').click();
  assert.equal(await manager.getByLabel('协议', { exact: true }).isVisible(), true);
  await manager.getByLabel('协议', { exact: true }).selectOption('openai-responses-images');
  await manager.getByLabel('API 地址', { exact: true }).fill(upstreamOrigin + '/media');
  await manager.getByRole('button', { name: '恢复继承', exact: true }).click();
  assert.equal(await manager.getByLabel('协议', { exact: true }).inputValue(), '');
  assert.equal(await manager.getByLabel('API 地址', { exact: true }).inputValue(), '');
  await screenshot('model-settings-functional');
  assert.equal(await manager.locator('[data-default-field="size"]').inputValue(), '1024x1024');
  assert.equal(await manager.locator('[data-default-field="quality"]').inputValue(), 'low');
  await manager.locator('[data-default-field="quality"]').fill('high');
  await manager.locator('.capability-parameter-settings').scrollIntoViewIfNeeded();
  await screenshot('model-settings-functional-parameters');
  await manager.getByRole('button', { name: '默认用途与工具', exact: true }).click();
  await manager.getByLabel('默认聊天模型', { exact: true }).selectOption('fixture:fixture-chat-extra');
  await supplier().click();
  await manager.getByLabel('显示名称（可选）', { exact: true }).fill('工作账号更新');
  const result = await save('provider'); assert.equal(result.updateScope, 'metadata');
  await modelNode('图片模型').click();
  assert.equal(await manager.locator('[data-default-field="quality"]').inputValue(), 'high');
  await manager.getByRole('button', { name: '默认用途与工具', exact: true }).click();
  assert.equal(await manager.getByLabel('默认聊天模型', { exact: true }).inputValue(), 'fixture:fixture-chat-extra');
  await save('capabilities');
  assert.equal(JSON.parse(readFileSync(modelsFile, 'utf8')).pinory.capabilityModels.imageGeneration.models[0].defaults.quality, 'high');
  const settings = JSON.parse(readFileSync(join(root, '.pi', 'settings.json'), 'utf8'));
  assert.equal(settings.defaultModel, 'fixture-chat-extra');
  assert.equal(settings.custom, 'preserved');
  await screenshot('model-settings-defaults');
  await page.reload();
  await page.locator('.sidebar-footer').getByRole('button', { name: '模型', exact: true }).click();
  await supplier().click();
  catalogAvailable = false;
  await manager.getByRole('button', { name: '拉取模型', exact: true }).click();
  await manager.getByText('缓存目录', { exact: false }).waitFor();
  await manager.locator('.model-catalog-warning').waitFor();
  await manager.getByLabel('搜索供应商或模型').fill('工作账号');
  assert.equal(await modelNode('fixture-reasoner').count(), 1);
  assert.equal(await modelNode('图片模型').count(), 1);
  await manager.getByLabel('搜索供应商或模型').fill('');
  await manager.getByLabel('按用途筛选模型').selectOption('imageGeneration');
  assert.equal(await modelNode('fixture-reasoner').count(), 0);
  assert.equal(await modelNode('图片模型').count(), 1);
  await modelNode('图片模型').click();
  await page.setViewportSize({ width: 820, height: 740 });
  const bounds = await manager.boundingBox(); assert.ok(bounds.width <= 820 && bounds.x >= 0);
  await screenshot('model-settings-narrow');
  await page.setViewportSize({ width: 390, height: 844 });
  const detailOverflow = await manager.locator('.manager-detail').evaluate(element => element.scrollWidth - element.clientWidth);
  assert.ok(detailOverflow <= 1);
  const overflow = await manager.evaluate(element => element.scrollWidth - element.clientWidth);
  assert.ok(overflow <= 1);
  await screenshot('model-settings-mobile');
  await page.locator('.app-shell').evaluate(element => element.classList.add('dark'));
  await screenshot('model-settings-dark');
  const calls = upstreamRequests.filter(request => request.url === '/v1/chat/completions');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.tools, undefined);
  assert.equal(calls[1].body.tools.length, 1);
  await manager.getByRole('button', { name: '关闭', exact: true }).first().click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  const openCompaction = async () => {
    await page.locator('.sidebar-footer').getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '上下文总结', exact: true }).click();
  };
  await openCompaction();
  const compaction = page.locator('.permission-settings-dialog');
  await compaction.getByText('上下文总结', { exact: true }).waitFor();
  assert.equal(await compaction.getByLabel('预留空间（token）', { exact: true }).inputValue(), '16384');
  assert.equal(await compaction.getByLabel('最近对话保留量（token）', { exact: true }).inputValue(), '20000');
  assert.equal(await compaction.getByLabel('提前总结上限（token）', { exact: true }).inputValue(), '0');
  let permissionWrites = 0;
  page.on('request', request => { if (request.method() === 'PATCH' && request.url().includes('/api/project-runtime-settings')) permissionWrites++; });
  await compaction.getByLabel('提前总结上限（token）', { exact: true }).fill('240000');
  const savedCompaction = page.waitForResponse(response => response.url().endsWith('/api/compaction-settings') && response.request().method() === 'PATCH');
  await compaction.getByRole('button', { name: '保存总结设置', exact: true }).click();
  assert.equal((await savedCompaction).status(), 200);
  const projectSettings = JSON.parse(readFileSync(join(root, 'default', '.pi', 'settings.json'), 'utf8'));
  assert.equal(projectSettings.compaction.reserveTokens, 16384);
  assert.equal(projectSettings.pinory.compaction.absoluteTokenLimit, 240000);
  assert.equal(permissionWrites, 0);
  await page.reload();
  await openCompaction();
  await page.waitForFunction(() => document.querySelector('input[aria-label="提前总结上限（token）"]')?.value === '240000');
  assert.deepEqual(errors, []);
  console.log('PASS: clean navigation; dirty supplier/model navigation with save, discard, cancel and save failure; unified supplier tree, metadata and catalogs, model tests, defaults, cached fallback, narrow layout, compaction settings defaults/save/reload; no page errors.');
} catch (error) {
  if (page) console.error((await page.locator('.model-settings-dialog').innerText().catch(() => '')).slice(0, 4000));
  throw error;
} finally {
  if (browser) await browser.close();
  if (child && child.exitCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
  if (upstream.listening) await new Promise(done => upstream.close(done));
  const target = relative(tempBase, resolve(root));
  if (!target || target.startsWith('..') || isAbsolute(target) || !target.startsWith('pi-model-settings-ui-')) throw new Error('Unexpected fixture cleanup target');
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
