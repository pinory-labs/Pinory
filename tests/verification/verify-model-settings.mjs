import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { verificationTemp as tmpdir } from "./context.mjs";
import { join, resolve, relative, isAbsolute } from 'node:path';
import { chromium } from 'playwright';
import { ownerClient, provisionProjects, saveVerificationLanguage } from './control-plane.mjs';
import { verificationBrowserLaunchOptions } from './context.mjs';

// Build first. All upstream requests go to an isolated local fixture.
const tempBase = resolve(tmpdir());
const root = mkdtempSync(join(tempBase, 'pi-model-settings-ui-'));
const project = join(root, 'project');
const screenshots = process.env.PINORY_SCREENSHOT_DIR;
const runtime = resolve(process.env.PINORY_VERIFICATION_RELEASE ?? ".");
const globalKeyOnly = process.argv.includes("--global-key");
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
      { id: 'fixture-chat-extra', supported_parameters: [], architecture: { input_modalities: ['text'] } },
      { id: 'fixture-chat-second' },
      { id: 'fixture-catalog-media' },
      { id: 'fixture-batch-a' }, { id: 'fixture-batch-b' },
      ...Array.from({ length: 16 }, (_, index) => ({ id: `fixture-scroll-${index}` })),
      { id: 'gpt-6.1-sol' }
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
  mkdirSync(join(project, '.pi'), { recursive: true });
  const isolated = join(root, 'isolated');
  mkdirSync(isolated, { recursive: true });
  await provisionProjects(root, [
    { id: 'models-ui-project', name: '模型设置验收', summary: '', path: project, executionMode: 'host-unrestricted' },
    { id: 'models-isolated', name: '隔离项目', summary: '', path: isolated, executionMode: 'project-isolated' },
  ]);
  const modelsFile = join(project, '.pi', 'models.json');
  const declarations = { providers: {
    fixture: { name: '工作账号', api: 'openai-completions', baseUrl: upstreamOrigin + '/v1', apiKey: 'fixture-key', models: [{ id: 'fixture-reasoner' }, { id: 'gpt-6.1-sol' }] },
    other: { name: '备用账号', api: 'openai-completions', baseUrl: upstreamOrigin + '/v1', apiKey: 'other-fixture-key', models: [{ id: 'plain-chat' }] }
  }, pinory: { providerProfiles: { fixture: 'custom', other: 'custom' }, capabilityModels: {
    imageGeneration: { defaultModel: 'fixture/fixture-image', models: [{ id: 'fixture-image', name: '图片模型', provider: 'fixture', api: 'openai-images', protocolMode: 'auto', defaults: { size: '1024x1024', quality: 'low' } }] },
    textToSpeech: { defaultModel: 'fixture/fixture-speech', models: [{ id: 'fixture-speech', name: '语音模型', provider: 'fixture', api: 'openai-audio-speech', protocolMode: 'auto' }] }
  } } };
  if (globalKeyOnly) {
    delete declarations.providers.fixture.apiKey;
    writeFileSync(join(root, '.pi', 'models.json'), JSON.stringify(declarations));
  } else writeFileSync(modelsFile, JSON.stringify(declarations));
  writeFileSync(join(project, '.pi', 'settings.json'), JSON.stringify(globalKeyOnly ? { custom: 'preserved' }
    : { custom: 'preserved', defaultProvider: 'fixture', defaultModel: 'fixture-reasoner' }));
  const socket = createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
  const port = socket.address().port; await new Promise(done => socket.close(done));
  const origin = 'http://127.0.0.1:' + port;
  child = spawn(process.execPath, [join(runtime, 'build/server/server.js')], { cwd: runtime, env: { ...process.env, PINORY_HOME: root, PINORY_RUNTIME_HOME: join(root, 'runtime-home'), PINORY_PORT: String(port), PINORY_HOST: '127.0.0.1', PINORY_SECRET_BROKER_URL: origin }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((ready, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Isolated UI startup timed out')), 15000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error('Isolated server exited ' + code)); });
    child.stdout.on('data', chunk => { output += String(chunk); if (output.includes('server listening')) { clearTimeout(timer); ready(); } });
    child.stderr.resume();
  });
  const authenticated = await ownerClient(origin);
  await saveVerificationLanguage(origin, authenticated, "zh-CN");
  const viewport = { width: 1440, height: 1000 };
  browser = await chromium.launch(verificationBrowserLaunchOptions(viewport));
  page = await browser.newPage({ viewport, locale: "zh-CN" });
  await authenticated.addBrowserSession(page.context());
  await page.addInitScript(() => localStorage.setItem('pinory.activeProjectId', 'models-ui-project'));
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const configWrites = [];
  page.on('request', request => {
    if (request.method() === 'POST' && /\/api\/models-config\/(provider|capabilities|typed-models)$/.test(request.url())) configWrites.push(request.url());
  });
  await page.route('**/*', route => route.request().url().startsWith(origin) || route.request().url().startsWith('data:') ? route.continue() : route.abort());
  const manager = page.locator('.model-settings-dialog');
  const supplier = () => page.locator('.provider-node').filter({ hasText: '工作账号' });
  const modelNode = name => page.locator('.model-provider-tree .model-node').filter({ hasText: name });
  const save = async (...endpoints) => {
    const pending = page.waitForResponse(response => endpoints.some(endpoint => response.url().endsWith('/api/models-config/' + endpoint)) && response.request().method() === 'POST');
    await manager.getByRole('button', { name: '保存设置', exact: true }).click();
    const response = await pending; assert.equal(response.status(), 200);
    const result = await response.json();
    await manager.getByRole('button', { name: '保存设置', exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('.model-settings-dialog .dialog-save-button')?.disabled === true);
    return result;
  };
  const screenshot = async name => { if (screenshots) { mkdirSync(screenshots, { recursive: true }); await manager.screenshot({ path: join(screenshots, name + '.png') }); } };
  const openModelSettings = async view => {
    await view.locator("main[data-workspace-layout]").waitFor();
    const theme = view.frameLocator("iframe.workspace-frontend").frameLocator("iframe");
    const entry = theme.locator("#settings, #tab-settings").filter({ visible: true }).first();
    const directory = theme.locator("#directory");
    const sidebar = theme.locator(".sidebar-footer").getByRole("button", { name: "模型", exact: true });
    const fallback = view.locator(".sidebar-footer").getByRole("button", { name: "模型", exact: true });
    const target = await Promise.any(Object.entries({ entry, sidebar, fallback, directory })
      .map(([name, locator]) => locator.waitFor().then(() => name)));
    if (target === "entry") {
      await entry.click();
      const navigation = theme.getByRole("navigation", { name: "设置页面导航" });
      await navigation.waitFor();
      const selector = navigation.getByLabel("选择设置", { exact: true });
      if (await selector.isVisible()) await selector.click();
      await navigation.getByRole("button", { name: "模型", exact: true }).click();
    } else {
      if (target === "directory") await directory.click();
      await (target === "fallback" ? fallback : sidebar).click();
    }
  };
  await page.goto(origin + '/?projectId=models-ui-project');
  await page.locator('main.workspace').waitFor();
  if (screenshots) { mkdirSync(screenshots, { recursive: true }); await page.screenshot({ path: join(screenshots, 'pinory-settings-desktop.png') }); }
  await openModelSettings(page);
  await manager.waitFor();
  await supplier().click();
  if (globalKeyOnly) {
    assert.equal(await manager.getByRole('checkbox', { name: '跟随全局模型配置' }).isChecked(), true);
    const key = 'fixture-global-written-in-browser';
    await manager.getByLabel('API Key', { exact: true }).fill(key);
    await manager.getByRole('button', { name: '默认用途与工具', exact: true }).click();
    await manager.getByLabel('默认聊天模型', { exact: true }).selectOption('other:plain-chat');
    const saved = await save('typed-models');
    const check = config => {
      const provider = config.providers.find(item => item.name === 'fixture');
      assert.equal(provider.credentialConfigured, true);
      assert.equal(provider.apiKey, '');
      assert.equal(config.defaultChatModel.provider, 'other');
      assert.ok(!JSON.stringify(config).includes(key));
    };
    check(saved.config);
    const isolatedConfig = await (await page.request.get(origin + '/api/models-config?projectId=models-isolated')).json();
    check(isolatedConfig);
    assert.equal(isolatedConfig.canEditGlobalModels, false);
    assert.deepEqual(errors, []);
    console.log('PASS: saving from Defaults writes the global provider credential and default together; no key is returned to the isolated project.');
  } else {
  await page.setViewportSize({ width: 390, height: 844 });
  const globalScope = manager.getByRole('checkbox', { name: '跟随全局模型配置' });
  assert.equal(await globalScope.isChecked(), false);
  async function checkScopeLayout(view) {
    const sidebar = view.locator('.model-manager-sidebar');
    const label = sidebar.locator('.model-scope-toggle');
    await label.waitFor();
    assert.equal(await sidebar.getByRole('searchbox').count(), 0);
    const [scopeBox, usageBox] = await Promise.all([
      label.boundingBox(), sidebar.getByRole('combobox').boundingBox()
    ]);
    assert.ok(scopeBox && usageBox && scopeBox.y + scopeBox.height <= usageBox.y);
    assert.ok(Math.abs(scopeBox.x - usageBox.x) < 1 && Math.abs(scopeBox.width - usageBox.width) < 1);
    assert.ok(await label.evaluate(el => el.scrollWidth <= el.clientWidth && [...el.querySelectorAll('span')].every(span => {
      const range = document.createRange();
      range.selectNodeContents(span);
      return range.getClientRects().length === 1;
    })), 'Model source and read-only status must fit on one line');
  }
  await checkScopeLayout(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const previous = readFileSync(modelsFile, 'utf8');
  await globalScope.click();
  await supplier().waitFor({ state: 'detached' });
  assert.equal(readFileSync(modelsFile, 'utf8'), previous);
  await globalScope.click();
  await supplier().click();
  assert.equal(readFileSync(modelsFile, 'utf8'), previous);
  const otherSupplier = () => manager.locator('.provider-node').filter({ hasText: '备用账号' });
  const navigationConfirm = page.locator('.model-navigation-confirm-dialog');
  const displayName = () => manager.getByLabel('显示名称（可选）', { exact: true });
  const newProvider = () => manager.getByRole('button', { name: '新增', exact: true });
  const unsaved = () => manager.locator('.settings-page-footer .dialog-status').filter({ hasText: '有未保存的修改' });
  const reopen = async () => {
    const loaded = page.waitForResponse(response => response.url().includes('/api/models-config') && response.request().method() === 'GET');
    await openModelSettings(page);
    assert.equal((await loaded).status(), 200);
    await supplier().click();
  };
  const initialModels = readFileSync(modelsFile, 'utf8');
  const initialSettings = readFileSync(join(project, '.pi', 'settings.json'), 'utf8');
  await displayName().fill('工作账号未保存');
  await modelNode('fixture-reasoner').click();
  await manager.getByLabel('单次输入预算（token）', { exact: true }).fill('128000');
  await manager.getByLabel('思考能力', { exact: true }).selectOption('unsupported');
  await modelNode('图片模型').click();
  await manager.locator('[data-default-field="quality"]').fill('high');
  await manager.getByRole('button', { name: '默认用途与工具', exact: true }).click();
  await manager.getByLabel('默认聊天模型', { exact: true }).selectOption('other:plain-chat');
  const imageTool = manager.locator('.model-default-row').filter({ hasText: '图片生成默认模型' }).getByRole('checkbox');
  const initialImageTool = await imageTool.isChecked();
  await imageTool.setChecked(!initialImageTool);
  await unsaved().waitFor();
  await manager.locator('.settings-page-close').click();
  await page.getByRole('dialog', { name: '有未保存的设置', exact: true }).getByRole('button', { name: '放弃并离开', exact: true }).click();
  await reopen();
  assert.equal(await displayName().inputValue(), '工作账号');
  assert.equal(await navigationConfirm.count(), 0);
  await modelNode('fixture-reasoner').click();
  assert.equal(await manager.getByLabel('单次输入预算（token）', { exact: true }).inputValue(), '');
  assert.equal(await manager.getByLabel('思考能力', { exact: true }).inputValue(), 'auto');
  await modelNode('图片模型').click();
  assert.equal(await manager.locator('[data-default-field="quality"]').inputValue(), 'low');
  await manager.getByRole('button', { name: '默认用途与工具', exact: true }).click();
  assert.equal(await manager.getByLabel('默认聊天模型', { exact: true }).inputValue(), 'fixture:fixture-reasoner');
  assert.equal(await imageTool.isChecked(), initialImageTool);
  await supplier().click();
  for (const close of [
    () => manager.locator('.settings-page-close').click(),
    () => page.keyboard.press('Escape'),
    () => manager.locator('.settings-page-back').click()
  ]) {
    await displayName().fill('工作账号未保存');
    await close();
    await page.getByRole('dialog', { name: '有未保存的设置', exact: true }).getByRole('button', { name: '放弃并离开', exact: true }).click();
    await reopen();
    assert.equal(await displayName().inputValue(), '工作账号');
    assert.equal(await manager.getByRole('button', { name: '保存设置', exact: true }).isDisabled(), true);
    assert.equal(await navigationConfirm.count(), 0);
  }
  await newProvider().click();
  await displayName().fill('未保存的新供应商');
  await manager.getByLabel('手动添加模型', { exact: true }).selectOption('chat');
  await manager.locator('.model-section input').first().fill('unsaved-new-model');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: '有未保存的设置', exact: true }).getByRole('button', { name: '放弃并离开', exact: true }).click();
  await reopen();
  assert.equal(await manager.locator('.provider-node').filter({ hasText: '未保存的新供应商' }).count(), 0);
  assert.equal(await modelNode('unsaved-new-model').count(), 0);
  assert.deepEqual(configWrites, []);
  assert.equal(readFileSync(modelsFile, 'utf8'), initialModels);
  assert.equal(readFileSync(join(project, '.pi', 'settings.json'), 'utf8'), initialSettings);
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
  await manager.getByLabel('单次输入预算（token）', { exact: true }).fill('128000');
  await otherSupplier().click();
  await navigationConfirm.waitFor();
  assert.equal(await manager.getByLabel('单次输入预算（token）', { exact: true }).inputValue(), '128000');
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
  await manager.locator('.settings-page-close').click();
  await page.getByRole('dialog', { name: '有未保存的设置', exact: true }).getByRole('button', { name: '放弃并离开', exact: true }).click();
  await reopen();
  assert.equal(await displayName().inputValue(), '工作账号保存切换');
  await displayName().fill('工作账号');
  await save('provider');
  await manager.locator('.settings-page-footer .dialog-status').filter({ hasText: /已保存/ }).waitFor();
  await displayName().fill('工作账号再次修改');
  await unsaved().waitFor();
  assert.doesNotMatch(await manager.locator('.settings-page-footer .dialog-status').innerText(), /已保存/);
  await manager.locator('.settings-page-close').click();
  await page.getByRole('dialog', { name: '有未保存的设置', exact: true }).getByRole('button', { name: '放弃并离开', exact: true }).click();
  await reopen();
  assert.equal(await displayName().inputValue(), '工作账号');
  const assertAutomaticGpt = async () => {
    await modelNode('gpt-6.1-sol').click();
    const ability = manager.getByLabel('思考能力', { exact: true });
    assert.equal(await ability.inputValue(), 'auto');
    assert.match(await ability.innerText(), /自动 · 支持/);
    await manager.getByText(/思考等级：低 \/ 中 \/ 高 \/ 很高 \/ 最高/).waitFor();
    const chatModels = await (await page.request.get(origin + '/api/models?projectId=models-ui-project')).json();
    assert.deepEqual(chatModels.thinkingLevels['fixture:gpt-6.1-sol'], ['low', 'medium', 'high', 'xhigh', 'max']);
  };
  await assertAutomaticGpt();
  await manager.getByLabel('思考能力', { exact: true }).selectOption('unsupported');
  assert.equal(await manager.getByText(/^思考等级：/).count(), 0);
  await manager.getByLabel('思考能力', { exact: true }).selectOption('auto');
  await assertAutomaticGpt();
  await supplier().click();
  assert.equal(await modelNode('图片模型').count(), 1);
  assert.equal(await modelNode('语音模型').count(), 1);
  const advanced = manager.locator('.model-auth-card summary');
  await advanced.click();
  assert.equal(await manager.getByLabel('认证覆盖', { exact: true }).inputValue(), 'false');
  await advanced.click();
  await screenshot('model-settings-supplier');
  await page.route('**/api/models-config/fetch', route => route.fulfill({ status: 503, json: { error: 'catalog offline' } }), { times: 1 });
  await manager.getByRole('button', { name: '拉取模型', exact: true }).click();
  await manager.getByRole('alert').filter({hasText: 'catalog offline'}).waitFor();
  await manager.getByRole('button', { name: '拉取模型', exact: true }).click();
  await manager.getByText('服务器目录', { exact: false }).waitFor();
  assert.equal(await manager.getByRole('alert').count(), 0);
  const search = manager.getByLabel('搜索目录模型', {exact: true});
  const catalog = manager.locator('.fetched-model-list');
  const checkbox = id => catalog.getByRole('checkbox', {name: id, exact: true});
  const rowType = id => catalog.getByLabel(`${id} 的模型类型`, {exact: true});
  const batchType = manager.getByLabel('批量改用途', {exact: true});
  const selectAll = manager.getByRole('button', {name: '全选结果', exact: true});
  const clearSelected = manager.getByRole('button', {name: '取消选择', exact: true});
  const saveSettings = manager.getByRole('button', {name: '保存设置', exact: true});
  assert.ok(await saveSettings.isDisabled());
  assert.ok(await checkbox('fixture-reasoner').isDisabled());
  await search.fill('fixture-chat');
  await selectAll.click();
  assert.ok(await saveSettings.isEnabled());
  await clearSelected.click();
  assert.ok(await saveSettings.isDisabled());
  await checkbox('fixture-chat-extra').check();
  assert.equal(await rowType('fixture-chat-extra').inputValue(), 'chat');
  await search.fill('fixture-scroll');
  const scrolled = await catalog.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
  assert.ok(scrolled > 0);
  await catalog.locator('select').last().selectOption('embedding');
  assert.equal(await catalog.evaluate(el => el.scrollTop), scrolled);
  assert.equal(await search.inputValue(), 'fixture-scroll');
  await clearSelected.click();
  await search.fill('fixture-chat');
  assert.ok(await checkbox('fixture-chat-extra').isChecked());
  await checkbox('fixture-chat-second').check();
  await manager.locator('.settings-page-footer').getByText('待添加 2 个模型').waitFor();
  await search.clear();
  await catalog.evaluate(el => { el.scrollTop = 0; });
  await manager.locator('.fetched-models-panel').scrollIntoViewIfNeeded();
  await screenshot('model-catalog');
  await page.setViewportSize({ width: 390, height: 844 });
  await manager.locator('.model-catalog-toolbar').scrollIntoViewIfNeeded();
  for (const selector of ['.manager-detail', '.model-catalog-toolbar', '.fetched-model-row']) {
    assert.ok(await manager.locator(selector).first().evaluate(el => el.scrollWidth <= el.clientWidth + 1), selector);
  }
  await screenshot('model-catalog-mobile');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await search.fill('fixture-chat');
  const writesBeforeBatch = configWrites.length;
  await save('provider');
  assert.equal(configWrites.length, writesBeforeBatch + 1);
  assert.equal(await search.inputValue(), 'fixture-chat');
  assert.equal(await catalog.getByText('已添加', {exact: true}).count(), 2);
  assert.ok(await checkbox('fixture-chat-extra').isDisabled());
  assert.ok(await saveSettings.isDisabled());
  assert.deepEqual(JSON.parse(readFileSync(modelsFile, 'utf8')).providers.fixture.models.map(model => model.id).sort(),
    ['fixture-chat-extra', 'fixture-chat-second', 'fixture-reasoner', 'gpt-6.1-sol']);
  await manager.locator('.settings-page-close').click();
  await reopen();
  await supplier().click();
  await manager.getByRole('button', {name: '拉取模型', exact: true}).click();
  assert.ok(await checkbox('fixture-chat-extra').isDisabled());
  const catalogType = () => rowType('fixture-catalog-media');
  await catalogType().selectOption('imageGeneration');
  const type = () => manager.getByLabel('模型类型', {exact: true});
  assert.equal(await catalogType().inputValue(), 'imageGeneration');
  assert.ok(await checkbox('fixture-catalog-media').isChecked());
  assert.equal(await type().count(), 0);
  assert.ok(!readFileSync(modelsFile, 'utf8').includes('fixture-catalog-media'));
  await save('capabilities', 'typed-models');
  await modelNode('fixture-catalog-media').click();
  assert.equal(await type().inputValue(), 'imageGeneration');
  await type().selectOption('chat');
  await save('typed-models');
  assert.ok(JSON.parse(readFileSync(modelsFile, 'utf8')).providers.fixture.models.some(m => m.id === 'fixture-catalog-media'));
  const beforeFailedMove = readFileSync(modelsFile, 'utf8');
  await type().selectOption('videoGeneration');
  await page.route('**/api/models-config/typed-models', route => route.fulfill({status: 404, body: ''}));
  await manager.getByRole('button', {name: '保存设置', exact: true}).click();
  await manager.locator('.dialog-status.error').filter({hasText: '重启 Pinory'}).waitFor();
  assert.equal(readFileSync(modelsFile, 'utf8'), beforeFailedMove);
  await page.unroute('**/api/models-config/typed-models');
  await page.route('**/api/models-config/typed-models', route => {
    const payload = route.request().postDataJSON();
    payload.capabilityModels.videoGeneration.models.find(m => m.id === 'fixture-catalog-media').timeoutMs = -1;
    return route.continue({postData: JSON.stringify(payload)});
  });
  const failed = page.waitForResponse(r => r.url().endsWith('/api/models-config/typed-models'));
  await manager.getByRole('button', {name: '保存设置', exact: true}).click();
  assert.ok(!(await failed).ok());
  await manager.locator('.dialog-status.error').waitFor();
  assert.equal(readFileSync(modelsFile, 'utf8'), beforeFailedMove);
  await page.unroute('**/api/models-config/typed-models');
  await save('typed-models');
  const moved = JSON.parse(readFileSync(modelsFile, 'utf8'));
  assert.equal(moved.providers.fixture.models.filter(m => m.id === 'fixture-catalog-media').length, 0);
  assert.equal(moved.pinory.capabilityModels.videoGeneration.models.filter(m => m.id === 'fixture-catalog-media').length, 1);
  await supplier().click();
  await manager.getByRole('button', {name: '拉取模型', exact: true}).click();
  assert.equal(await catalogType().inputValue(), 'videoGeneration');
  await search.fill('fixture-batch-');
  await selectAll.click();
  await batchType.selectOption('embedding');
  assert.equal(await search.inputValue(), 'fixture-batch-');
  assert.equal(await rowType('fixture-batch-a').inputValue(), 'embedding');
  assert.equal(await rowType('fixture-batch-b').inputValue(), 'embedding');
  await save('capabilities', 'typed-models');
  const batched = JSON.parse(readFileSync(modelsFile, 'utf8'));
  assert.deepEqual(batched.pinory.capabilityModels.embedding.models.map(m => m.id).sort(), ['fixture-batch-a', 'fixture-batch-b']);
  assert.ok(!batched.providers.fixture.models.some(m => m.id.startsWith('fixture-batch-')));
  await assertAutomaticGpt();
  await modelNode('fixture-reasoner').click();
  await page.waitForFunction(() => document.querySelector('.model-section input')?.value === 'fixture-reasoner');
  assert.equal(await manager.getByLabel('思考能力', { exact: true }).inputValue(), 'auto');
  assert.equal(await manager.getByLabel('图像输入', { exact: true }).inputValue(), 'auto');
  assert.equal(await manager.getByLabel('单次输入预算（token）', { exact: true }).getAttribute('placeholder'), '留空使用默认策略');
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
  assert.match(await manager.getByLabel('图像输入', { exact: true }).innerText(), /自动 · 资料未知/);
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
  const settings = JSON.parse(readFileSync(join(project, '.pi', 'settings.json'), 'utf8'));
  assert.equal(settings.defaultModel, 'fixture-chat-extra');
  assert.equal(settings.custom, 'preserved');
  await screenshot('model-settings-defaults');
  await page.reload();
  await page.locator('.sidebar-footer').getByRole('button', { name: '模型', exact: true }).click();
  await supplier().click();
  await assertAutomaticGpt();
  await supplier().click();
  catalogAvailable = false;
  await manager.getByRole('button', { name: '拉取模型', exact: true }).click();
  await manager.getByText('缓存目录', { exact: false }).waitFor();
  await manager.locator('.model-catalog-warning').waitFor();
  assert.equal(await modelNode('fixture-reasoner').count(), 1);
  assert.equal(await modelNode('图片模型').count(), 1);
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
  await manager.locator('.settings-page-close').click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.reload();
  await page.locator('.sidebar-footer').getByRole('button', { name: '设置', exact: true }).click();
  const settingsNav = page.getByRole('navigation', { name: '设置分类' });
  assert.equal(await settingsNav.getByRole('button', { name: '上下文总结', exact: true }).count(), 0);
  await settingsNav.getByRole('button', { name: '权限', exact: true }).click();
  const permissions = page.locator('.permission-settings-dialog');
  await permissions.getByRole('button', { name: '保存设置', exact: true }).waitFor();
  assert.equal(await permissions.locator('.compaction-settings-section').count(), 0);
  await permissions.locator('.settings-page-close').click();
  await page.locator('.sidebar-footer').getByRole('button', { name: '模型', exact: true }).click();
  await modelNode('fixture-reasoner').click();
  await manager.getByLabel('单次输入预算（token）', { exact: true }).waitFor();
  await manager.getByLabel('单次回复输出上限（token）', { exact: true }).waitFor();
  await manager.getByText('输入预算包含系统提示、工具、历史、图片和缓存输入，也适用于总结请求。准确计数超过预算时会先缩减并重新检查。模型总容量还要留出回复空间。留空时使用默认总结策略，不额外计数。', { exact: true }).waitFor();
  // A previously partial move left a chat entry beside the configured image entry.
  const duplicateConfig = JSON.parse(readFileSync(modelsFile, 'utf8'));
  const originalImage = duplicateConfig.pinory.capabilityModels.imageGeneration.models.find(m => m.id === 'fixture-image');
  duplicateConfig.providers.fixture.models.push({id: originalImage.id, name: '重复的聊天条目'});
  writeFileSync(modelsFile, JSON.stringify(duplicateConfig));
  await page.reload();
  await reopen();
  await modelNode('重复的聊天条目').click();
  await type().selectOption('imageGeneration');
  await manager.locator('.dialog-status').filter({hasText: '移除原类型中的条目'}).waitFor();
  assert.equal(await manager.locator('[data-default-field="quality"]').inputValue(), originalImage.defaults.quality);
  await save('provider');
  const repaired = JSON.parse(readFileSync(modelsFile, 'utf8'));
  assert.ok(!repaired.providers.fixture.models.some(m => m.id === originalImage.id));
  assert.deepEqual(repaired.pinory.capabilityModels.imageGeneration.models.filter(m => m.id === originalImage.id), [originalImage]);
  await page.reload();
  await reopen();
  assert.equal(await modelNode('重复的聊天条目').count(), 0);
  assert.equal(await modelNode('图片模型').count(), 1);
  catalogAvailable = true;
  await newProvider().click();
  await displayName().fill('全新供应商');
  await manager.getByLabel('默认 API 地址', {exact: true}).fill(upstreamOrigin + '/v1');
  await manager.getByLabel('API Key', {exact: true}).fill('new-fixture-key');
  const newId = await manager.getByLabel('供应商标识（Provider ID）', {exact: true}).inputValue();
  await manager.getByRole('button', {name: '拉取模型', exact: true}).click();
  await checkbox('fixture-chat-extra').check();
  await rowType('fixture-catalog-media').selectOption('imageGeneration');
  assert.equal(await type().count(), 0);
  const writesBeforeCreate = configWrites.length;
  await save('typed-models');
  assert.equal(configWrites.length, writesBeforeCreate + 1);
  const created = JSON.parse(readFileSync(modelsFile, 'utf8'));
  assert.deepEqual(created.providers[newId].models.map(model => model.id), ['fixture-chat-extra']);
  assert.deepEqual(created.pinory.capabilityModels.imageGeneration.models.filter(model => model.provider === newId).map(model => model.id), ['fixture-catalog-media']);
  assert.deepEqual(created.providers.fixture, repaired.providers.fixture);
  assert.deepEqual(errors, []);
  await globalScope.click();
  await supplier().waitFor({ state: 'detached' });
  const dialog = page.waitForEvent('dialog');
  const cancelClick = manager.locator('.dialog-save-button').click();
  await (await dialog).dismiss();
  await cancelClick;
  assert.ok(JSON.parse(readFileSync(modelsFile, 'utf8')).providers.fixture);
  page.once('dialog', dialog => dialog.accept());
  await save('selection');
  assert.deepEqual(JSON.parse(readFileSync(modelsFile, 'utf8')).providers, {});
  assert.equal(JSON.parse(readFileSync(join(project, '.pi', 'settings.json'), 'utf8')).custom, 'preserved');
  const globalProvider = { name: 'global-test', displayName: 'Shared fixture', api: 'openai-completions', baseUrl: upstreamOrigin + '/v1', apiKey: 'global-only-key', models: [] };
  const postConfig = (endpoint, data) => page.request.post(origin + '/api/models-config/' + endpoint, { headers: { Origin: origin }, data });
  const globalSave = await postConfig('provider', { ...globalProvider, projectId: 'models-ui-project' });
  assert.equal(globalSave.status(), 200, await globalSave.text());
  assert.deepEqual(JSON.parse(readFileSync(modelsFile, 'utf8')).providers, {});
  const isolatedConfig = await (await page.request.get(origin + '/api/models-config?projectId=models-isolated')).json();
  assert.equal(isolatedConfig.scope, 'global');
  assert.equal(isolatedConfig.canEditGlobalModels, false);
  const isolatedView = await browser.newPage({ viewport: { width: 1440, height: 844 } });
  try {
    await authenticated.addBrowserSession(isolatedView.context());
    isolatedView.setDefaultTimeout(10000);
    await isolatedView.addInitScript(() => {
      localStorage.setItem('pinory.activeProjectId', 'models-isolated');
    });
    await isolatedView.route('**/*', route => route.request().url().startsWith(origin) || route.request().url().startsWith('data:') ? route.continue() : route.abort());
    await isolatedView.goto(origin);
    await openModelSettings(isolatedView);
    const source = isolatedView.getByRole('checkbox', { name: /跟随全局模型配置\s*只读/ });
    await isolatedView.locator('.model-provider-tree').getByText('Shared fixture', { exact: true }).waitFor();
    await source.waitFor();
    assert.equal(await source.isChecked(), true);
    assert.equal(await source.isEnabled(), true);
    for (const width of [1440, 820, 390, 320]) {
      await isolatedView.setViewportSize({ width, height: 844 });
      if (screenshots) await isolatedView.locator('.model-manager-sidebar').screenshot({ path: join(screenshots, 'model-scope-' + width + '.png') });
      await checkScopeLayout(isolatedView);
    }
  } finally { await isolatedView.close(); }
  assert.equal(isolatedConfig.providers.find(p => p.name === globalProvider.name)?.apiKey, '');
  const forbidden = await postConfig('provider', { ...globalProvider, scope: 'global', projectId: 'models-isolated', apiKey: 'forbidden' });
  assert.equal(forbidden.status(), 403, await forbidden.text());
  const toggle = await postConfig('selection', { projectId: 'models-isolated', scope: 'global', disabledCapabilityTools: ['textToSpeech'] });
  assert.equal(toggle.status(), 200, await toggle.text());
  assert.deepEqual((await toggle.json()).config.projectDisabledCapabilityTools, ['textToSpeech']);
  const globalConfig = await (await page.request.get(origin + '/api/models-config?projectId=models-ui-project')).json();
  assert.equal(globalConfig.providers.find(p => p.name === globalProvider.name)?.apiKey, '');
  assert.equal(globalConfig.providers.find(p => p.name === globalProvider.name)?.credentialConfigured, true);
  await globalScope.click();
  await page.waitForFunction(() => !document.querySelector('.model-scope-toggle input')?.checked);
  await save('selection');
  assert.equal(JSON.parse(readFileSync(modelsFile, 'utf8')).pinory.modelScope, 'project');
  console.log('PASS: unsaved provider/chat/capability/default/tool edits discarded after confirmation on close, Escape and return; new drafts discarded, failed saves stay unsaved, saved edits persist, further edits clear saved feedback; automatic proxy reasoning, navigation, model tests, defaults, cached fallback, model-based compaction settings; no page errors.');
  }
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
