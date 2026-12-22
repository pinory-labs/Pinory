import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer as reservePort } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { verificationBrowserLaunchOptions } from './context.mjs';

async function until(read, accepted, label, milliseconds = 30_000) {
  const deadline = Date.now() + milliseconds;
  let value, failure;
  while (Date.now() < deadline) {
    try { value = await read(); if (accepted(value)) return value; }
    catch (error) { failure = error; }
    await delay(750);
  }
  throw new Error(`${label}: ${JSON.stringify(value)}`, { cause: failure });
}

function pinory(origin, parent, name, cloud = false) {
  const url = new URL(origin);
  const child = spawn(process.execPath, ['--experimental-strip-types', 'app/server/server.ts'], {
    cwd: resolve(import.meta.dirname, '../..'), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    env: { ...process.env, PINORY_HOST: url.hostname, PINORY_PORT: url.port,
      PINORY_HOME: join(parent, name), PINORY_RUNTIME_HOME: join(parent, name + '-runtime'), PINORY_CACHE_DIR: join(parent, name + '-cache'),
      PINORY_DEPLOYMENT_KIND: cloud ? 'cloud' : 'personal-local', PINORY_BOTS_HOSTING: cloud ? '1' : '0',
      PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' },
  });
  let logs = '';
  const capture = value => { logs = (logs + value).slice(-10000); };
  child.stdout.on('data', capture); child.stderr.on('data', capture);
  const closed = once(child, 'close');
  const ready = async () => {
    try {
      await Promise.race([
        until(() => fetch(origin + '/api/auth/status', { signal: AbortSignal.timeout(4000) }), r => r.ok, `Pinory launch (${name})`),
        closed.then(([code, signal]) => { throw new Error(`Pinory (${name}) exited before readiness: ${code ?? signal}`); }),
      ]);
    } catch (error) {
      throw new Error(`${name} could not start at ${origin}\n${logs}`, { cause: error });
    }
  };
  return { child, logs: () => logs, ready, close: async () => { child.kill(); await closed; } };
}

async function previewPinory(preview, build, origin, home, name) {
  // The document must really be delivered over loopback. A Playwright
  // synthetic response does not give the App frame the same network context.
  const reservation = reservePort();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const backend = `http://127.0.0.1:${reservation.address().port}`;
  await new Promise(done => reservation.close(done));
  const address = new URL(origin);
  const web = await preview({ logLevel: 'warn', cacheDir: join(home, `${name}-vite-cache`), build, preview: {
    host: address.hostname, port: Number(address.port), strictPort: true, cors: false,
    proxy: { '/api': { target: backend, ws: true, xfwd: true },
      '^/platform/(?:login|callback)(?:\\?|$)': { target: backend } },
  } });
  return { backend, close: async () => {
    const closed = new Promise((done, reject) => web.httpServer.close(error => error ? reject(error) : done()));
    web.httpServer.closeAllConnections();
    await closed;
  } };
}

async function prepareTasksApp({ host, hostOrigin, authCookie, projectId, suffix }) {
  const controller = new AbortController();
  let outcome;
  const pending = fetch(`${hostOrigin}/api/extensions/http/app/${encodeURIComponent(projectId)}/pinory-tasks/tasks`, {
    method: 'POST', headers: { cookie: authCookie, origin: hostOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'read-config' }),
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(85_000)]),
  }).then(async response => ({ status: response.status, value: await response.json() }))
    .then(result => { outcome = result; }, error => { outcome = { error }; });
  try {
    const handled = new Set();
    while (!outcome) {
      const { approvals } = await host('/api/security/approvals' + suffix);
      for (const { id, request } of approvals) {
        if (handled.has(id) || !request.principal.chain.some(item => item.kind === 'app' && item.id === 'pinory-tasks'))
          continue;
        assert.ok(['extension.dependencies.prepare', 'extension.dependencies.install'].includes(request.operation),
          `Unexpected Tasks App permission request: ${request.operation}`);
        await host('/api/security/approvals/' + encodeURIComponent(id), { projectId, action: 'approve', scope: 'once' });
        handled.add(id);
      }
      if (!outcome) await delay(500);
    }
    if (outcome.error) throw outcome.error;
    assert.equal(outcome.status, 200, `Preparing the Tasks App for ${projectId}: ${JSON.stringify(outcome.value)}`);
    return outcome.value;
  } finally {
    controller.abort();
    await pending;
  }
}

export async function verifyHostedBots({ home, user, admin, publisher, subscriber, session, projectId, projectPath,
  hostOrigin, hostId, market, marketOrigin, marketSession, accountId, userRoot, module, req, isolateSource, withLegacySource }) {
  const userOrigin = user.cfg.PUBLIC_URL;
  const asAdmin = async (path, data, method) => (await req(user, `/api/v1${path}`, data, admin.cookie, method)).json();
  let upstream, node, hosting, consumer, browser, hostWeb, consumerWeb;
  let failed = false;
  const upstreamRequests = [];
  const { promise: slotHeld, resolve: releaseSlot } = Promise.withResolvers();
  const { promise: burstHeld, resolve: releaseBurst } = Promise.withResolvers();
  const burstBlockerPrompt = 'Hold the Bot compute slot for the burst test';
  const revokedRunPrompt = 'Hold an invited Bot run while the author revokes access';
  const invitedPrompt = 'Invited user private question';
  const invitedFile = 'invited-report.txt', invitedContents = '受邀交付验收\n';
  const { promise: revocationStarted, resolve: markRevocationStarted } = Promise.withResolvers();
  const { promise: revocationAborted, resolve: markRevocationAborted } = Promise.withResolvers();
  const { promise: revocationHeld, resolve: releaseRevocation } = Promise.withResolvers();
  let publishedProduct, externalAlias;
  let taskAttackId;
  const binary = Boolean(process.env.PINORY_TEST_SUPERVISOR_IMAGE);
  const taskServer = 'mcp__app__pinory_tasks__main';
  const taskTool = `${taskServer}__tasks_manage`;
  const searchTool = 'pinory_search_tools';
  const taskPrompt = 'Schedule a private acceptance reminder';
  const taskTitle = 'Bot 内发起的计划验收';
  const selfReminder = 'Scheduled reminder for the author’s original conversation';
  const pushInstruction = 'Targeted scheduled acceptance task';
  const scheduledFile = 'scheduled-report.txt', scheduledContents = '定时交付验收\n';
  const attachment = Buffer.of(0, 255, 32);
  const expectedOutput = Buffer.concat([attachment, Buffer.from('{"fixture":true}')]);
  const authCookie = `pinory_auth=${encodeURIComponent(session)}`;
  try {
    // Verify this checkout without replacing the normal host's built UI.
    const { build, preview } = await import('vite');
    const webBuild = { outDir: join(home, 'bot-verification-dist') };
    await build({ logLevel: 'warn', cacheDir: join(home, 'bot-vite-cache'), build: webBuild });
    upstream = createServer(async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks)); upstreamRequests.push(body);
      if (body.model === 'author-default-model')
        assert.equal(request.headers.authorization, 'Bearer author-fixture-key');
      if (body.messages.at(-1)?.role === 'user' && JSON.stringify(body.messages.at(-1)).includes('Hold the shared Bot compute slot')) await slotHeld;
      if (body.messages.at(-1)?.role === 'user' && JSON.stringify(body.messages.at(-1)).includes(burstBlockerPrompt)) await burstHeld;
      if (body.messages.at(-1)?.role === 'user' && JSON.stringify(body.messages.at(-1)).includes(revokedRunPrompt)) {
        response.once('close', () => {
          if (!response.writableFinished) markRevocationAborted();
        });
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.flushHeaders();
        markRevocationStarted();
        await revocationHeld;
        if (response.destroyed) return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const base = { id: 'bot-acceptance', object: 'chat.completion.chunk', created: 1, model: 'test-upstream' };
      const part = (delta, finish_reason) => ({ ...base, choices: [{ index: 0, delta, finish_reason }] });
      const tool = body.tools?.find(item => item.function?.name === 'pinory_call_tool')?.function.name;
      const useTool = tool && !body.messages?.some(item => item.role === 'tool') &&
        body.messages?.some(item => item.role === 'user' && JSON.stringify(item.content).includes('Binary acceptance'));
      const userIndex = body.messages.findLastIndex(item => item.role === 'user');
      const prompt = JSON.stringify(body.messages[userIndex]?.content ?? '');
      const scheduledAction = !binary ? null : prompt.includes(taskPrompt) ? { action: 'create', plan: {
        title: taskTitle, instruction: selfReminder, time: '12:00', zone: 'Asia/Shanghai',
        sendAt: new Date(Date.now() + 3_600_000).toISOString(),
      } } : taskAttackId && prompt.includes('Try deleting another conversation’s task')
        ? { action: 'delete', id: taskAttackId } : null;
      const currentTurn = body.messages.slice(userIndex + 1);
      const called = name => currentTurn.some(item => item.tool_calls?.some(call => call.function?.name === name));
      const offered = name => body.tools?.some(item => item.function?.name === name);
      const taskCall = !scheduledAction || called('pinory_call_tool') ? null : called(searchTool) && tool
        ? { id: 'call_tasks_manage', name: tool, arguments: { name: taskTool, arguments: scheduledAction } }
        : !called(searchTool) && offered(searchTool)
          ? { id: 'call_find_tasks', name: searchTool, arguments: { query: 'tasks.manage', server: taskServer } } : null;
      const outputFile = prompt.includes(pushInstruction) ? { name: scheduledFile, content: scheduledContents }
        : prompt.includes(invitedPrompt) ? { name: invitedFile, content: invitedContents } : undefined;
      const writeOutput = binary && outputFile && offered('write') && !called('write');
      const discoveryFailure = scheduledAction && !taskCall && !called('pinory_call_tool')
        ? `Tasks App discovery did not expose tasks.manage: ${JSON.stringify(currentTurn)}` : null;
      const localAgent = body.model === 'local-agent-fixture';
      const transcript = localAgent ? body.messages?.filter(item => item.role === 'tool') ?? [] : [];
      const discover = localAgent && !transcript.length && body.tools?.some(item => item.function?.name === 'external_bot');
      let prior;
      if (transcript.length === 1 || transcript.length === 2) {
        try { prior = JSON.parse(transcript.at(-1).content); } catch { /* Preserve the failed tool result for assertions. */ }
      }
      const desired = publishedProduct;
      const dispatch = Array.isArray(prior) && prior.some(item => item.id === desired);
      const parameters = discover ? { action: 'list', query: externalAlias } :
        dispatch ? { action: 'dispatch', product: desired,
          text: 'Forward this one task' + (binary ? ' · Binary acceptance' : ''),
          ...(binary ? { attachments: ['Attachments/example.bin'], maximum: 60_000 } : {}) }
        : prior?.runId ? { action: 'wait', runId: prior.runId } : null;
      const output = parameters ? { role: 'assistant', tool_calls: [{ index: 0,
        id: discover ? 'call_list' : dispatch ? 'call_dispatch' : 'call_wait', type: 'function',
        function: { name: 'external_bot', arguments: JSON.stringify(parameters) } }] } : useTool
        ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_binary', type: 'function', function: { name: tool, arguments: JSON.stringify({ name: 'fixture_convert', arguments: {} }) } }] }
        : writeOutput ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_write_output', type: 'function',
          function: { name: 'write', arguments: JSON.stringify({ path: '/workspace/output/' + outputFile.name, content: outputFile.content }) } }] }
        : taskCall ? { role: 'assistant', tool_calls: [{ index: 0, id: taskCall.id, type: 'function',
          function: { name: taskCall.name, arguments: JSON.stringify(taskCall.arguments) } }] }
        : { role: 'assistant', content: discoveryFailure ?? (localAgent ? '本地 Agent 已收到远端结果' : '跨宿主 Bot 测试成功') };
      response.end(`data: ${JSON.stringify(part(output, null))}\n\n` +
        `data: ${JSON.stringify({ ...part({}, useTool || parameters || taskCall || writeOutput ? 'tool_calls' : 'stop'), usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })}\n\n` +
        'data: [DONE]\n\n');
    }).listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const { GatewayHarness } = await module(userRoot, 'tests/helpers/gateway.ts');
    const entry = await asAdmin('/admin/model-nodes', { name: 'Bot test gateway', region: user.cfg.REGION });
    console.log('[platform bot] starting model gateway');
    node = await new GatewayHarness().start(userOrigin, entry.code);
    console.log('[platform bot] model gateway ready');
    const gateway = (await asAdmin('/admin/model-nodes')).items.find(item => item.id === node.nodeId);
    await asAdmin(`/admin/model-nodes/${node.nodeId}/routing`,
      { apiBase: node.url + '/api/models/v1', maxActive: 8, revision: gateway.revision }, 'PUT');
    const supplier = await asAdmin('/admin/suppliers', { name: 'Bot acceptance upstream',
      baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, protocol: 'openai-chat', apiKey: 'test-key' });
    const offer = await asAdmin('/admin/model-offers', { supplierId: supplier.id, upstreamModel: 'test-upstream',
      name: 'Bot acceptance model', published: true,
      pricing: [{ upToInputTokens: null, inputRate: '1', outputRate: '2', cacheReadRate: '0.1', cacheWriteRate: '1' }] });
    const funds = await asAdmin('/plans', { scope: 'platform', name: 'Bot test funding', period: { kind: 'days', days: 2 },
      benefits: { credits: [{ unit: 'model_balance', amount: '0.1', models: [] }] } });
    await asAdmin(`/plans/${funds.id}/publish`, { revision: funds.revision });
    await asAdmin('/grants', { userId: publisher.id, planId: funds.id, source: 'acceptance' });
    await asAdmin(`/admin/hosts/${hostId}/bot-hosting`, { market }, 'PUT');
    await user.pool.query('DELETE FROM "rateLimit" WHERE "key"=$1', ['127.0.0.1|/oauth2/token']);
    hostWeb = await previewPinory(preview, webBuild, hostOrigin, home, 'host');
    hosting = pinory(hostWeb.backend, home, 'host', true);
    await hosting.ready();
    const consumerOrigin = 'http://127.0.0.1:4898';
    const consumerProject = join(home, 'consumer-project'), consumerId = 'consumer-fixture';
    await mkdir(consumerProject, { recursive: true });
    const { provisionProjects } = await import('../fixtures/control-plane.ts');
    provisionProjects(join(home, 'bot-consumer'), [{ id: consumerId, name: 'Consumer project', path: consumerProject, summary: '',
      executionMode: 'host-unrestricted' }]);
    consumerWeb = await previewPinory(preview, webBuild, consumerOrigin, home, 'bot-consumer');
    consumer = pinory(consumerWeb.backend, home, 'bot-consumer');
    await consumer.ready();
    const send = async (base, path, body, cookie = '', method = body ? 'POST' : 'GET') => {
    const response = await fetch(base + path, { method, signal: AbortSignal.timeout(15_000), headers: { cookie, origin: base, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      const value = await response.json();
      assert.ok(response.ok, `${path}: ${response.status} ${JSON.stringify(value)}`);
      return { value, response };
    };
    const host = async (path, body, method) => (await send(hostOrigin, path, body, authCookie, method)).value;
    await host('/api/interface-preference?projectId=' + encodeURIComponent(projectId),
      { scope: 'global', preference: 'zh-CN' }, 'PUT');
    const suffix = '?projectId=' + encodeURIComponent(projectId);
    await until(() => host('/api/agents' + suffix), value =>
      value.shellPolicy?.hostedBots === true && value.shellPolicy?.botHostingStatus === 'ready', 'host receives publication eligibility');
    await until(() => host(`/api/platform/accounts/${accountId}/refresh` + suffix, {}), catalog =>
      Boolean(catalog?.models?.modelApiBase), 'author refreshes model directory');
    await mkdir(join(projectPath, '.pi'), { recursive: true });
    await writeFile(join(projectPath, '.pi', 'models.json'), JSON.stringify({ providers: {
      author: { baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, api: 'openai-completions',
        apiKey: 'author-fixture-key', models: [{ id: 'author-default-model', contextWindow: 64000, maxTokens: 4096 }] },
    } }));
    await writeFile(join(projectPath, '.pi', 'settings.json'), JSON.stringify({ defaultProvider: 'author', defaultModel: 'author-default-model' }));
    const title = '跨宿主验收助手';
    const { agent } = await host('/api/agents' + suffix, { name: 'Author source Agent', description: 'Bot integration acceptance' });
    await host(`/api/agents/${agent.id}${suffix}`, { instructions: 'Use only the text received for this task.',
      model: { mode: 'select', provider: 'missing-fixture', modelId: 'missing-fixture' },
      extensions: { mode: 'select', extensionIds: [] } }, 'PATCH');
    const prematureCreation = await fetch(hostOrigin + '/api/bots' + suffix, {
      method: 'POST', headers: { cookie: authCookie, origin: hostOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: agent.id }),
    });
    assert.equal(prematureCreation.status, 409, 'hosting eligibility does not permit a non-isolated project to create a Bot');
    assert.match((await prematureCreation.json()).error, /来源项目必须启用隔离运行/);
    assert.match((await host('/api/bots' + suffix)).sourceProjectIssue, /来源项目必须启用隔离运行/);
    await isolateSource();
    assert.equal((await host('/api/bots' + suffix)).sourceProjectIssue, undefined, 'the same directory request observes the new mode');
    const { bot } = await host('/api/bots' + suffix, { agentId: agent.id });
    const authored = await host(`/api/bots/${bot.id}/profile${suffix}`,
      { name: title, description: 'Bot integration acceptance', contextBudget: 8192 }, 'PATCH');
    assert.equal(authored.bot.name, title);
    assert.equal(authored.bot.contextBudget, 8192);
    const runPath = `/api/bots/${bot.id}/runs${suffix}`;
    const configurationPath = `/api/bots/${bot.id}/configuration${suffix}`;
    const configuration = await host(configurationPath);
    assert.equal(configuration.activeDigest, null);
    assert.deepEqual(configuration.capabilityIssues, []);
    const viewport = { width: 1400, height: 900 };
    browser = await chromium.launch(verificationBrowserLaunchOptions(viewport));
    const authorContext = await browser.newContext({ viewport, locale: 'zh-CN' });
    await authorContext.addCookies([{ name: 'pinory_auth', value: encodeURIComponent(session), url: hostOrigin, httpOnly: true }]);
    const authorPage = await authorContext.newPage();
    authorPage.setDefaultTimeout(15_000);
    const initializeBrowser = id => {
      if (window !== window.top) return;
      localStorage.setItem('pinory.activeProjectId', id);
    };
    await authorPage.addInitScript(initializeBrowser, projectId);
    await authorPage.goto(`${hostOrigin}/?projectId=${encodeURIComponent(projectId)}`);
    await authorPage.getByRole('button', { name: 'Agent 菜单' }).click().catch(async cause => {
      throw new Error(`Author browser at ${authorPage.url()}: ${(await authorPage.locator('body').innerText()).slice(0, 400)}`, { cause });
    });
    await authorPage.getByRole('button', { name: `${title} 自用 Bot`, exact: true }).click();
    const authorChat = authorPage.getByRole('region', { name: title, exact: true });
    const recommendation = authorChat.getByRole('button', { name: '推荐给朋友' });
    await authorChat.getByRole('button', { name: 'Bot 设置', exact: true }).click();
    const authorSettings = authorPage.getByRole('dialog', { name: 'Bot 设置' });
    const invitationSection = authorSettings.getByRole('button', { name: '推荐给朋友' });
    await invitationSection.waitFor();
    const hostingPath = `/admin/hosts/${hostId}/bot-hosting`;
    await asAdmin(hostingPath, { market: null }, 'PUT');
    await authorSettings.getByText('请在账号系统「系统接入 → Pinory 主机」打开这台主机的设置，开通 Bot 发布。').waitFor({ timeout: 35_000 })
      .catch(async cause => { throw new Error(`Open settings did not receive the updated qualification: ${JSON.stringify((await host('/api/agents' + suffix)).shellPolicy)}`, { cause }); });
    assert.equal(await authorSettings.getByRole('button', { name: '刷新状态' }).count(), 0);
    await asAdmin(hostingPath, { market }, 'PUT');
    await invitationSection.waitFor({ timeout: 35_000 });
    console.log('[platform bot] open settings update on host revocation and approval');
    await authorSettings.getByRole('button', { name: '运行配置', exact: true }).click();
    await authorSettings.getByRole('button', { name: '应用当前设置', exact: true }).waitFor();
    assert.equal(await authorSettings.getByText('作者费用保护', { exact: true }).count(), 0);
    assert.equal(await authorSettings.getByText('Bot 额外资料副本', { exact: false }).count(), 0);
    await authorSettings.getByRole('button', { name: '关闭', exact: true }).click();
    await recommendation.click();
    await authorSettings.getByLabel('对方的登录邮箱').waitFor().catch(async cause => {
      throw new Error(`Invitation settings: ${(await authorSettings.innerText()).slice(0, 600)}`, { cause });
    });
    await authorPage.setViewportSize({ width: 390, height: 844 });
    const dialogBounds = await authorSettings.boundingBox();
    assert.ok(dialogBounds && dialogBounds.x >= 0 && dialogBounds.x + dialogBounds.width <= 390);
    await authorPage.setViewportSize(viewport);
    await authorSettings.getByLabel('对方的登录邮箱').fill(subscriber.email);
    await authorSettings.getByRole('button', { name: '邀请', exact: true }).click();
    const pickSourceModel = authorSettings.getByRole('button', { name: '去来源 Agent 选模型' });
    await pickSourceModel.waitFor();
    await pickSourceModel.click();
    const agentSettings = authorPage.getByRole('region', { name: 'Agent 设置', exact: true });
    const modelSelect = agentSettings.getByLabel('Agent 模型', { exact: true });
    await modelSelect.waitFor();
    assert.equal(await agentSettings.getByLabel('正在设置的 Agent').inputValue(), agent.id);
    await agentSettings.getByRole('radio', { name: /使用项目默认模型/ }).check();
    const saved = authorPage.waitForResponse(response => response.request().method() === 'PATCH' &&
      new URL(response.url()).pathname === `/api/agents/${agent.id}`);
    await authorPage.getByRole('button', { name: '保存设置', exact: true }).click();
    assert.ok((await saved).ok());
    await authorPage.getByRole('button', { name: '关闭设置', exact: true }).click();
    await recommendation.click();
    await authorSettings.getByLabel('对方的登录邮箱').fill(subscriber.email);
    const [invitation] = await Promise.all([
      authorPage.waitForResponse(response => response.request().method() === 'PUT' &&
        new URL(response.url()).pathname === `/api/bots/${bot.id}/invitations`),
      authorSettings.getByRole('button', { name: '邀请', exact: true }).click(),
    ]);
    assert.ok(invitation.ok(), `First invitation rejected (${invitation.status()}): ${await invitation.text()}`);
    const invitationRow = authorSettings.getByRole('listitem').filter({ hasText: subscriber.email });
    await invitationRow.getByText('待接受', { exact: true }).waitFor();
    const released = (await user.pool.query('SELECT product_id AS product,live_digest AS digest FROM p_bot_publications WHERE bot_id=$1', [bot.id])).rows[0];
    assert.ok(released?.digest, 'the first invitation initializes the Bot without a first run or separate publication');
    publishedProduct = released.product;
    const product = encodeURIComponent(released.product);
    assert.equal((await user.pool.query('SELECT listed FROM p_bot_services WHERE product_id=$1', [released.product])).rows[0].listed, false);
    const runConfig = async id => (await user.pool.query('SELECT grant_source,release_digest,charged FROM p_bot_usage_runs WHERE id=$1', [id])).rows[0];
    const authorRun = await host(runPath, { requestId: randomUUID(), text: 'Author private question' });
    await until(() => host(runPath), r => r.runs.some(run => run.id === authorRun.run.id &&
      run.status === 'completed' && run.chargedUnits === '0'), 'author self use and settlement');
    const authorRequest = upstreamRequests.at(-1);
    assert.equal(authorRequest.model, 'author-default-model');
    assert.deepEqual(await runConfig(authorRun.run.id), { grant_source: 'owner', release_digest: released.digest, charged: '0' });
    assert.equal(Number((await user.pool.query('SELECT count(*) FROM p_bot_releases WHERE product_id=$1', [released.product])).rows[0].count), 1);

    const setupCode = (await readFile(join(home, 'bot-consumer', '.pi', 'pinory', 'owner-setup-code'), 'utf8')).trim();
    const setup = await send(consumerOrigin, '/api/auth/setup', { username: 'consumer', password: 'Test-consumer-only-123!', setupCode });
    const consumerCookie = setup.response.headers.getSetCookie()[0].split(';')[0];
    await send(consumerOrigin, '/api/interface-preference?projectId=' + encodeURIComponent(consumerId),
      { scope: 'global', preference: 'zh-CN' }, consumerCookie, 'PUT');
    const provider = { baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, api: 'openai-completions',
      apiKey: 'fixture-key', models: [{ id: 'local-agent-fixture', name: 'Caller fixture', contextWindow: 64000, maxTokens: 4096 }] };
    await mkdir(join(consumerProject, '.pi'), { recursive: true });
    await writeFile(join(consumerProject, '.pi', 'models.json'), JSON.stringify({ providers: { fixture: provider } }));
    await writeFile(join(consumerProject, '.pi', 'settings.json'), JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'local-agent-fixture' }));
    const consumerQuery = '?projectId=' + encodeURIComponent(consumerId);
    const link = (await send(consumerOrigin, '/api/platform/connection' + consumerQuery, { mode: 'personal', address: userOrigin }, consumerCookie)).value;
    await req(user, '/api/auth/device?user_code=' + link.userCode, undefined, subscriber.cookie);
    await req(user, '/api/auth/device/approve', { userCode: link.userCode }, subscriber.cookie);
    await until(async () => (await send(consumerOrigin, '/api/platform/connection/' + link.id + consumerQuery, undefined, consumerCookie)).value,
      status => status.state === 'connected', 'buyer account binding');

    const context = await browser.newContext({ viewport, locale: 'zh-CN' });
    await context.addCookies([{ name: 'pinory_auth', value: consumerCookie.slice('pinory_auth='.length), url: consumerOrigin, httpOnly: true }]);
    const page = await context.newPage();
    await page.addInitScript(initializeBrowser, consumerId);
    await page.goto(consumerOrigin);
    await page.getByRole('button', { name: 'Agent 菜单' }).click();
    const invitedEntry = page.getByRole('button', { name: `${title} 外部 Bot`, exact: true });
    await invitedEntry.getByText('邀请', { exact: true }).waitFor();
    await invitedEntry.click();
    await page.getByRole('button', { name: '接受免费邀请' }).click();
    await page.getByRole('region', { name: title, exact: true }).getByLabel('消息', { exact: true }).waitFor();
    const guestPath = `/api/bots/external/${product}/runs`;
    const guestCall = async (text, freeOnly = false) => {
      const reply = await send(consumerOrigin, guestPath, { requestId: randomUUID(), text, freeOnly, maximum: 30_000 }, consumerCookie);
      const id = reply.value.run.id;
      await until(async () => {
        const run = (await send(consumerOrigin, guestPath, undefined, consumerCookie)).value.runs.find(run => run.id === id);
        if (run?.status === 'failed' || run?.status === 'cancelled') throw new Error(`${text}: ${JSON.stringify(run)}`);
        return run;
      },
        run => run?.status === 'completed' && run.chargedUnits != null, `guest call ${text}`);
      return id;
    };
    const invitedChat = page.getByRole('region', { name: title, exact: true });
    await invitedChat.getByLabel('消息', { exact: true }).fill(invitedPrompt);
    const setLanguage = async preference => {
      await send(consumerOrigin, '/api/interface-preference?projectId=' + encodeURIComponent(consumerId),
        { scope: 'global', preference }, consumerCookie, 'PUT');
      await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key:'pinory.interface-language-updated' })));
    };
    await setLanguage('en');
    await invitedChat.getByRole('button', { name:'Bot settings', exact:true }).waitFor();
    assert.equal(await invitedChat.getByLabel('Message', { exact:true }).inputValue(), invitedPrompt);
    await setLanguage('zh-CN');
    const [invitedResponse] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === guestPath),
      invitedChat.getByRole('button', { name: '发送', exact: true }).click(),
    ]);
    const invitedResult = await invitedResponse.json();
    assert.equal(invitedResponse.status(), 202, JSON.stringify(invitedResult));
    const invitedId = invitedResult.run.id;
    await invitedChat.getByText('跨宿主 Bot 测试成功', { exact: true }).waitFor({ timeout: 60_000 });
    await until(() => runConfig(invitedId), row => row?.charged === '0', 'invite does not deduct user quota');
    assert.equal(await invitedChat.getByText(/结算中|受邀免费|未扣 Bot 额度/).count(), 0);
    assert.deepEqual(await runConfig(invitedId), { grant_source: 'invitation', release_digest: released.digest, charged: '0' });
    assert.equal(upstreamRequests.at(-1).model, authorRequest.model);
    assert.deepEqual(upstreamRequests.at(-1).messages[0], authorRequest.messages[0], 'the exact same Bot instructions reach the same model');
    assert.doesNotMatch(JSON.stringify(upstreamRequests.at(-1)), /Author private question/);
    const invitedDownload = `${consumerOrigin}${guestPath}/${invitedId}/files/0?projectId=${encodeURIComponent(consumerId)}`;
    if (binary) {
      const live = await page.request.get(invitedDownload);
      assert.equal(live.status(), 200, await live.text());
      assert.deepEqual(await live.body(), Buffer.from(invitedContents));
    }
    const running = (await send(consumerOrigin, guestPath, {
      requestId: randomUUID(), text: revokedRunPrompt, freeOnly: true, maximum: 30_000,
    }, consumerCookie)).value.run;
    const waitForModel = (promise, detail) => {
      let timer;
      return Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(detail)), 30_000);
      })]).finally(() => clearTimeout(timer));
    };
    await waitForModel(revocationStarted, 'The invited run did not reach the model');
    await authorSettings.getByRole('button', { name: '基本资料' }).click();
    assert.equal(await authorSettings.getByLabel('名称', { exact: true }).inputValue(), title);
    assert.equal(await authorSettings.getByLabel('职责', { exact: true }).inputValue(), 'Bot integration acceptance');
    assert.equal(await authorSettings.getByLabel('上下文预算（Token）').inputValue(), '8192');
    await authorSettings.getByRole('button', { name: '推荐给朋友' }).click();
    await invitationRow.getByText('已接受', { exact: true }).waitFor();
    const revokeInvitation = () => invitationRow.getByRole('button', { name: `撤销 ${subscriber.email} 的邀请` }).click();
    if (binary) {
      const { DatabaseSync } = await import('node:sqlite');
      const sqlite = new DatabaseSync(join(home, 'host', '.pi', 'pinory', 'control.sqlite'));
      try {
        assert.equal(sqlite.prepare('UPDATE bot_runs SET outputs_expire_at=? WHERE id=?')
          .run(Date.now(), invitedId).changes, 1);
      } finally { sqlite.close(); }
      const [, download, save] = await Promise.all([
        revokeInvitation(), page.request.get(invitedDownload),
        page.request.post(invitedDownload, { headers: { origin: consumerOrigin } }),
      ]);
      for (const result of [download, save]) {
        assert.ok([403, 404, 410].includes(result.status()), `Expired attachment during revocation: ${result.status()} ${await result.text()}`);
      }
    } else await revokeInvitation();
    await authorSettings.getByText('还没有邀请。', { exact: true }).waitFor();
    await waitForModel(revocationAborted, 'The running model connection survived invitation revocation');
    releaseRevocation();
    const stopped = await until(async () => (await send(consumerOrigin, guestPath, undefined, consumerCookie)).value.runs
      .find(run => run.id === running.id), run => run?.status === 'failed' && run.chargedUnits === '0',
    'the revoked run terminates without delivery or charge');
    assert.equal(stopped.error, '运行期间 Bot 服务或使用授权已不可用。');
    assert.equal(stopped.text, undefined);
    assert.equal(stopped.files?.length ?? 0, 0);
    const reservation = (await user.pool.query('SELECT state,charged,result_digest FROM p_bot_usage_runs WHERE id=$1', [running.id])).rows[0];
    assert.deepEqual(reservation, { state: 'released', charged: '0', result_digest: null });
    assert.equal((await req(user, '/api/v1/account/bots', undefined, subscriber.cookie)).json().items
      .some(item => item.id === released.product && item.history_only), true);
    assert.ok((await send(consumerOrigin, guestPath, undefined, consumerCookie)).value.runs.some(run => run.id === invitedId),
      'revoking the invitation preserves the caller’s own messages');
    const revoked = await page.request.post(`${consumerOrigin}${guestPath}`, { headers: { origin: consumerOrigin },
      data: { requestId: randomUUID(), text: 'Ancient invitation cannot authorize new work', maximum: 30_000, freeOnly: true } });
    assert.equal(revoked.ok(), false);
    if (binary) {
      const after = await page.request.get(invitedDownload);
      assert.ok([403, 404, 410].includes(after.status()), `Expired attachment after revocation: ${after.status()} ${await after.text()}`);
      console.log('[platform bot] a real cross-host attachment could neither be downloaded nor saved during expiry and invitation revocation');
    }
    console.log('[platform bot] revocation aborted an active model request and suppressed delivery; history remains readable');
    await host(`/api/bots/${bot.id}/listing${suffix}`, { listed: true }, 'PUT');
    await asAdmin(`/account/marketplaces/${market}/admin/bots/${product}/listing`, { listed: true }, 'PUT');
    const plan = (await req(user, '/api/v1/plans', { productId: released.product, key: 'acceptance-flow', name: '验收额度包',
      period: { kind: 'days', days: 7 }, sale: { points: 0, accountLimit: 1 },
      benefits: { credits: [], bot: { kind: 'flow', quota: 100_000, meter: { kind: 'total', rate: 1_000_000 } } } }, publisher.cookie)).json();
    await req(user, `/api/v1/plans/${plan.id}/publish`, { revision: plan.revision }, publisher.cookie);
    await req(user, `/api/v1/account/offers/${plan.id}/claim`, { requestId: randomUUID() }, subscriber.cookie);
    const inviteBuyer = enabled => host(`/api/bots/${bot.id}/invitations${suffix}`, { email: subscriber.email, enabled }, 'PUT');
    await inviteBuyer(true);
    const systems = (await req(user, '/api/v1/systems', undefined, subscriber.cookie)).json().items;
    const system = systems.find(item => item.project_ref === projectId);
    assert.ok(system);
    const purchaseEntry = (await req(user, `/api/v1/systems/${system.id}/entry?${new URLSearchParams({ bot: released.product })}`, undefined, subscriber.cookie)).json();
    assert.equal(new URL(purchaseEntry.url).searchParams.get('bot'), released.product);
    const bulkDirectory = url => url.pathname === '/api/bots/external' && !url.searchParams.has('product');
    const emptyDirectory = route => route.fulfill({ json: { bots: [] } });
    await page.route(bulkDirectory, emptyDirectory);
    try {
      const direct = new URL(consumerOrigin);
      direct.search = new URLSearchParams({ projectId: consumerId, bot: released.product }).toString();
      await page.goto(direct.href);
      await page.getByRole('region', { name: title, exact: true }).waitFor();
    } finally {
      await page.unroute(bulkDirectory, emptyDirectory);
    }

    const ownEntry = `/api/bots/${bot.id}${suffix}`;
    assert.deepEqual(await host(ownEntry, undefined, 'DELETE'), { archived: true });
    assert.equal((await host('/api/bots' + suffix)).bots.find(item => item.id === bot.id)?.shortcut, false);
    assert.equal((await req(user, '/api/v1/account/bots', undefined, subscriber.cookie)).json().items
      .find(item => item.id === released.product)?.source, 'purchase');
    const restored = await host(ownEntry, { shortcut: true }, 'PATCH');
    assert.equal(restored.bot.id, bot.id);
    assert.equal(restored.bot.shortcut, true);
    assert.equal((await host(configurationPath)).activeDigest, released.digest);

    await context.addCookies([{ name: 'pns_session', value: marketSession, url: marketOrigin, httpOnly: true }]);
    const storePage = await context.newPage();
    storePage.setDefaultTimeout(10_000);
    await storePage.goto(marketOrigin);
    await storePage.getByRole('navigation', { name: '商城分类' }).getByRole('link', { name: 'Bot', exact: true }).click();
    await storePage.getByRole('searchbox', { name: '搜索Bot' }).fill(title);
    await storePage.getByRole('button', { name: new RegExp(title) }).click();
    await storePage.getByText('验收额度包', { exact: true }).waitFor();
    assert.match(await storePage.getByRole('link', { name: '免费领取' }).getAttribute('href'), /page=offer/);
    await storePage.close();
    await page.reload();
    await page.getByRole('button', { name: 'Agent 菜单' }).click();
    const originalEntry = page.getByRole('button', { name: `${title} 外部 Bot`, exact: true });
    await originalEntry.getByText('Bot integration acceptance', { exact: true }).waitFor();
    await originalEntry.locator('..').getByRole('button', { name: `改名 ${title}`, exact: true }).click();
    const alias = externalAlias = '我的验收助手';
    await page.getByLabel('名称', { exact: true }).fill(alias);
    await page.getByRole('button', { name: '保存', exact: true }).click();
    const botCircle = page.getByRole('button', { name: `切换到 外部 Bot ${alias}`, exact: true });
    await botCircle.focus();
    await botCircle.getByText('Bot integration acceptance', { exact: true }).waitFor();
    assert.equal(await botCircle.locator('.agent-circle-avatar').innerText(), '我');
    assert.equal(await botCircle.locator('.bot-circle-mark.external').count(), 1);
    const platformDirectory = (await req(user, '/api/v1/account/bots', undefined, subscriber.cookie)).json();
    assert.equal(platformDirectory.items.find(item => item.id === released.product)?.name, title);
    await botCircle.press('Enter');
    const chat = page.getByRole('region', { name: alias, exact: true });
    await chat.getByRole('button', { name: 'Bot 设置' }).click();
    const externalSettings = page.getByRole('dialog', { name: 'Bot 设置' });
    assert.equal(await externalSettings.getByLabel('上下文预算（Token）').count(), 0);
    assert.equal(await externalSettings.getByLabel('名称', { exact: true }).inputValue(), alias);
    assert.equal(await externalSettings.getByLabel('职责', { exact: true }).inputValue(), 'Bot integration acceptance');
    await externalSettings.getByLabel('职责', { exact: true }).fill('我的本地职责备注');
    await externalSettings.getByRole('button', { name: '保存', exact: true }).click();
    await externalSettings.getByText('已保存', { exact: true }).waitFor();
    await externalSettings.getByRole('button', { name: '关闭' }).click();
    assert.equal((await req(user, '/api/v1/account/bots', undefined, subscriber.cookie)).json().items
      .find(item => item.id === released.product)?.summary, 'Bot integration acceptance');
    const externalPatch = await page.request.patch(`${consumerOrigin}/api/bots/external/${product}?projectId=${consumerId}`,
      { headers: { origin: consumerOrigin }, data: { contextBudget: 2048 } });
    assert.equal(externalPatch.status(), 400);
    await page.getByRole('button', { name: '新建', exact: true }).click();
    await chat.getByRole('button', { name: '接受免费邀请' }).waitFor();
    await chat.getByLabel('消息', { exact: true }).fill('Browser invocation from a different Pinory');
    const [started] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'POST'
        && response.url().includes(`/external/${product}/runs`)),
      chat.getByRole('button', { name: '发送', exact: true }).click({ timeout: 10_000 }),
    ]);
    const accepted = await started.json();
    assert.equal(started.status(), 202, JSON.stringify(accepted));
    assert.notEqual(accepted.run.conversationId, invitedResult.run.conversationId);
    await until(() => page.request.get(`${consumerOrigin}/api/bots/external/${product}/runs`).then(async r => {
      assert.equal(r.status(), 200, await r.text());
      const run = (await r.json()).runs.find(item => item.id === accepted.run.id);
      if (run?.status === 'failed' || run?.status === 'cancelled') throw new Error(JSON.stringify(run));
      return run;
    }), run => run?.text === '跨宿主 Bot 测试成功', 'browser invocation completes', 20_000);
    await chat.getByText('跨宿主 Bot 测试成功', { exact: true }).waitFor({ timeout: 8_000 });
    await until(() => runConfig(accepted.run.id), row => row?.charged === '120', 'paid usage settles in the account');
    await chat.getByRole('button', { name: '接受免费邀请' }).click();
    await chat.getByRole('button', { name: '接受免费邀请' }).waitFor({ state: 'hidden' });
    assert.equal((await req(user, '/api/v1/account/bots', undefined, subscriber.cookie)).json().items
      .find(item => item.id === released.product)?.source, 'invitation');
    await inviteBuyer(false);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    assert.equal(await chat.getByText(/结算中|受邀免费|未扣 Bot 额度|消耗 \d+ Bot 额度/).count(), 0);
    assert.match(JSON.stringify(upstreamRequests.at(-1)), /Browser invocation from a different Pinory/);
    assert.doesNotMatch(JSON.stringify(upstreamRequests.at(-1)), /Author preview|我的本地职责备注/);
    const bills = (await req(user, '/api/v1/account/bot-usage', undefined, subscriber.cookie)).json().items;
    assert.ok(bills.some(item => item.name === title && item.charged === '120'));
    assert.equal(upstreamRequests.at(-1).model, 'author-default-model');
    assert.equal((await user.pool.query(`SELECT 1 FROM p_bot_inference i JOIN p_bot_usage_runs r ON r.id=i.run_id
      WHERE r.product_id=$1`, [released.product])).rowCount, 0, 'direct providers bypass account model billing');
    assert.deepEqual((await user.pool.query('SELECT usage FROM p_bot_usage_runs WHERE id=$1', [accepted.run.id])).rows[0].usage,
      { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 });
    await host(`/api/agents/${agent.id}${suffix}`, { model: {
      mode: 'select', provider: `account_${accountId}_openai_completions`, modelId: offer.id,
    } }, 'PATCH');
    const switched = await guestCall('Switch to the author’s account model');
    assert.deepEqual(await runConfig(switched), { grant_source: 'purchase', release_digest: released.digest, charged: '120' });
    const billed = (await user.pool.query(`SELECT m.user_id,m.status FROM p_model_requests m
      JOIN p_bot_inference i ON i.model_request_id=m.id WHERE i.run_id=$1`, [switched])).rows;
    assert.deepEqual(billed, [{ user_id: publisher.id, status: 'settled' }]);
    await host(`/api/agents/${agent.id}${suffix}`, { model: { mode: 'inherit' } }, 'PATCH');
    // The extra API call was in another conversation; keep the browser transcript prefix.
    const initialMessages = upstreamRequests.find(input => JSON.stringify(input.messages).includes('Browser invocation from a different Pinory')).messages;
    await chat.getByLabel('消息', { exact: true }).fill('Follow up in the same Bot conversation');
    const [nextResponse] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'POST' &&
        response.url().includes(`/external/${product}/runs`)),
      chat.getByRole('button', { name: '发送', exact: true }).click({ timeout: 10_000 }),
    ]);
    const next = await nextResponse.json();
    assert.equal(nextResponse.status(), 202, JSON.stringify(next));
    assert.equal(next.run.conversationId, accepted.run.conversationId);
    await chat.getByText('跨宿主 Bot 测试成功', { exact: true }).nth(1).waitFor({ timeout: 25_000 });
    const followupMessages = upstreamRequests.at(-1).messages;
    assert.deepEqual(followupMessages.slice(0, initialMessages.length), initialMessages);
    const followupInput = JSON.stringify(followupMessages);
    assert.match(followupInput, /Browser invocation from a different Pinory.*跨宿主 Bot 测试成功.*Follow up in the same Bot conversation/);
    assert.doesNotMatch(followupInput, /Author private question|Invited user private question/);
    assert.equal(await chat.locator('.assistant-process-group, .tool-activity-group').count(), 0);
    assert.equal(await chat.locator('time[datetime]').count(), 4);
    const sessionList = page.getByRole('region', { name: '会话列表' });
    const originalSession = sessionList.getByText('Browser invocation from a different Pinory', { exact: true });
    await originalSession.waitFor();
    await page.getByRole('button', { name: '新建', exact: true }).click();
    await chat.getByLabel('消息', { exact: true }).fill('Fresh Browser Bot conversation');
    const [freshResponse] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'POST' &&
        response.url().includes(`/external/${product}/runs`)),
      chat.getByRole('button', { name: '发送', exact: true }).click(),
    ]);
    const fresh = await freshResponse.json();
    assert.equal(freshResponse.status(), 202, JSON.stringify(fresh));
    assert.notEqual(fresh.run.conversationId, accepted.run.conversationId);
    await chat.getByText('跨宿主 Bot 测试成功', { exact: true }).waitFor({ timeout: 25_000 });
    assert.doesNotMatch(JSON.stringify(upstreamRequests.at(-1)?.messages), /Browser invocation from a different Pinory|Follow up in the same Bot conversation/);
    const freshDirectory = await page.request.get(`${consumerOrigin}/api/bots/external/${product}/runs`, {
      params: { view: 'conversations', projectId: consumerId },
    });
    const freshPage = await freshDirectory.json();
    assert.equal(freshDirectory.status(), 200, JSON.stringify(freshPage));
    assert.equal(freshPage.sessions.find(item => item.id === fresh.run.conversationId)?.title,
      'Fresh Browser Bot conversation', JSON.stringify(freshPage));
    await sessionList.getByText('Fresh Browser Bot conversation', { exact: true }).waitFor();
    await originalSession.click();
    await chat.getByText('Follow up in the same Bot conversation', { exact: true }).waitFor();
    assert.equal(await chat.getByText('Fresh Browser Bot conversation', { exact: true }).count(), 0);
    const conversation = accepted.run.conversationId;
    const privateInstruction = 'Private scheduled acceptance task';
    await chat.getByRole('button', { name: 'Bot 设置', exact: true }).click();
    const recipientSettings = page.getByRole('dialog', { name: 'Bot 设置' });
    const addressPath = `/push-address/${conversation}`;
    const addressRead = Promise.withResolvers();
    await page.route(url => url.pathname.endsWith(addressPath), async route => {
      if (route.request().method() === 'GET') await addressRead.promise;
      await route.continue();
    });
    const recipientLabel = recipientSettings.getByLabel('给作者看的备注');
    try {
      await recipientSettings.getByText('此会话的收件地址', { exact: true }).click();
      assert.equal(await recipientLabel.isEnabled(), false, "a delayed read cannot overwrite an editable address");
    } finally { addressRead.resolve(); }
    await recipientLabel.fill('Acceptance recipient conversation');
    const [addressResponse] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'PUT' &&
        new URL(response.url()).pathname.endsWith(addressPath)),
      recipientSettings.getByRole('button', { name: '生成收件地址' }).click(),
    ]);
    assert.equal(addressResponse.status(), 200, await addressResponse.text());
    const address = await recipientSettings.getByLabel('收件地址', { exact: true }).inputValue();
    await recipientSettings.getByRole('button', { name: '关闭', exact: true }).click();
    await authorSettings.getByRole('button', { name: '关闭', exact: true }).click();
    const burstBlocker = await host(runPath, { requestId: randomUUID(), text: burstBlockerPrompt });
    try {
      await until(() => host(runPath), result => result.runs.some(run =>
        run.id === burstBlocker.run.id && run.status === 'running'), 'burst blocker occupies the only slot');
      const progressRequests = [];
      const runStatusRequest = request => request.method() === 'GET' && new URL(request.url()).pathname.startsWith(`/api/bots/external/${product}/runs/`);
      const countProgress = request => { if (runStatusRequest(request)) progressRequests.push(request); };
      page.on('request', countProgress);
      await chat.getByLabel('消息', { exact: true }).fill('Queued message from the conversation');
      try {
        const [unchanged] = await Promise.all([
          page.waitForResponse(response => runStatusRequest(response.request()) &&
            new URL(response.url()).searchParams.get('after') === 'queued', { timeout: 25_000 }),
          chat.getByRole('button', { name: '发送', exact: true }).click(),
        ]);
        assert.equal(unchanged.status(), 200);
        const progress = await unchanged.json();
        assert.equal(progress.run.status, 'queued');
        assert.equal(progress.watching, true);
        assert.ok(unchanged.request().timing().responseStart >= 9_000, 'unchanged queued progress should wait at the author host');
        assert.ok(progressRequests.length <= 2, `expected one waiting request and at most its successor, saw ${progressRequests.length}`);
        console.log(`[platform bot] cross-host queued browser used ${progressRequests.length} status request(s) through the first 10 s wait`);
        await chat.getByText('排队中…', { exact: true }).waitFor();
        await chat.getByRole('button', { name: '取消排队', exact: true }).click();
        await chat.getByText('已取消', { exact: true }).waitFor();
        const cancelled = await page.request.get(unchanged.url());
        assert.equal(cancelled.status(), 200);
        const terminal = await cancelled.json();
        assert.equal(terminal.run.status, 'cancelled');
        assert.equal(terminal.workExpiresAt, null, 'terminal progress includes the workspace retention state without reading the history page');
      } finally { page.off('request', countProgress); }
      const burst = await Promise.all(Array.from({ length: 8 }, async (_, n) => {
        const response = await fetch(consumerOrigin + guestPath, { method: 'POST', signal: AbortSignal.timeout(15_000),
          headers: { origin: consumerOrigin, cookie: consumerCookie, 'content-type': 'application/json' },
          body: JSON.stringify({ requestId: randomUUID(), text: `Cross-host queue burst ${n}`, maximum: 30_000 }) });
        return { status: response.status, value: await response.json() };
      }));
      for (const { status, value } of burst) {
        assert.equal(status, 202, JSON.stringify(burst));
        assert.equal(value.run.status, 'queued');
      }
      for (const { value } of burst) {
        const runUrl = `${guestPath}/${value.run.id}`;
        await send(consumerOrigin, runUrl, undefined, consumerCookie, 'DELETE');
        assert.equal((await send(consumerOrigin, runUrl, undefined, consumerCookie)).value.run.status, 'cancelled');
      }
      assert.ok(!upstreamRequests.some(input => /Cross-host queue burst|Queued message from the conversation/.test(JSON.stringify(input))));
      console.log('[platform bot] all eight requests queued across hosts with no slot free and cancelled without execution');
    } finally { releaseBurst(); }
    await until(() => host(runPath), result => result.runs.some(run =>
      run.id === burstBlocker.run.id && run.status === 'completed'), 'burst blocker has completed');
    const inputTime = await page.evaluate(() => {
      const later = new Date(Date.now() + 60 * 60_000);
      return new Date(+later - later.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    });
    const saveTask = async (active, direction, title, instruction) => {
      const permission = await active.request.post(new URL('/api/workspace', active.url()).href, { data: {
        projectId: direction === 'push' ? projectId : consumerId, action: 'permission',
        source: { kind: 'app', id: 'pinory-tasks' }, category: 'agent-use', choice: 'allow',
      } });
      assert.equal(permission.status(), 200, await permission.text());
      await active.bringToFront();
      const failures = [];
      const hideAssetToken = text => text.replace(/\/assets\/[A-Za-z0-9_-]{32,64}(?=\/)/g, '/assets/(token)');
      const onConsole = message => {
        if (message.type() === 'error') failures.push(hideAssetToken(message.text()));
      };
      const onResponse = response => {
        const path = new URL(response.url()).pathname;
        if (response.status() >= 400 && path.startsWith('/api/apps/')) failures.push(`${response.status()} ${hideAssetToken(path)}`);
      };
      active.on('console', onConsole);
      active.on('response', onResponse);
      // Observe the task editor and saved row. Page-level network instrumentation
      // can miss requests from a sandboxed srcdoc iframe.
      if (direction === 'push') await active.addInitScript(() => {
        if (window === window.top) return;
        const request = window.fetch.bind(window);
        window.fetch = (input, init) => {
          if (typeof input !== 'string' || init?.method !== 'POST' ||
              !new URL(input, document.baseURI).pathname.endsWith('/_api/tasks') ||
              typeof init.body !== 'string' || JSON.parse(init.body).action !== 'read-config') return request(input, init);
          init.signal?.throwIfAborted();
          return new Promise((_, reject) => {
            init.signal?.addEventListener('abort', () => reject(init.signal.reason), { once: true });
          });
        };
      });
      const tasks = active.frameLocator('iframe[title="任务"]');
      try {
        const launcher = active.getByRole('region', { name: '常用应用', exact: true });
        const apps = launcher.getByRole('button', { name: /^常用应用/ });
        if (await apps.getAttribute('aria-expanded') === 'false') await apps.click();
        const openTasks = launcher.getByRole('button', { name: '打开 任务', exact: true });
        if (!(await openTasks.isVisible())) await launcher.getByRole('button', { name: '全部', exact: true }).click();
        await openTasks.click();
        await tasks.getByRole('button', { name: '新建任务' }).click();
        await tasks.getByLabel('任务内容').fill(title);
        await tasks.getByLabel('执行目标').selectOption(direction);
        await tasks.getByLabel('Bot', { exact: true }).selectOption(released.product);
        if (direction === 'push') await tasks.getByLabel('收件用户与会话').fill(address);
        else await tasks.getByLabel('目标会话').selectOption(conversation);
        await tasks.getByLabel(direction === 'push' ? '让 Bot 做什么' : '要发送的消息').fill(instruction);
        await tasks.getByLabel('一次性时间').fill(inputTime);
        await tasks.getByRole('button', { name: '确认保存' }).click();
        await tasks.getByText(title, { exact: true }).waitFor();
        if (direction === 'push') await tasks.getByText('未加载', { exact: true }).waitFor();
        await active.getByRole('button', { name: '关闭 任务', exact: true }).click();
      } catch (cause) {
        const text = await tasks.locator('body').innerText({ timeout: 2_000 })
          .catch(() => '');
        const hostText = await active.locator('.workspace-app-view, .app-host-status, .app-host-error').allTextContents();
        throw new Error(`Task editor (${direction}): ${JSON.stringify({ text, hostText, failures }).slice(-2500)}`, { cause });
      } finally {
        active.off('console', onConsole);
        active.off('response', onResponse);
      }
    };
    await saveTask(authorPage, 'push', '主动推送验收', pushInstruction);
    const missedInstruction = 'Do not send this after the author comes back online';
    await saveTask(authorPage, 'push', '作者离线超窗验收', missedInstruction);
    await prepareTasksApp({ host: async (path, body) => (await send(consumerOrigin, path, body, consumerCookie)).value,
      hostOrigin: consumerOrigin, authCookie: consumerCookie, projectId: consumerId, suffix: '?projectId=' + encodeURIComponent(consumerId) });
    await saveTask(page, 'send', '预约发送验收', privateInstruction);
    await authorContext.close();
    // Stop the actual author host while the plan is due. Move the test
    // clock through the window in the isolated accounts DB, without waiting 30 minutes.
    await hosting.close();
    hosting = undefined;
    assert.equal(await fetch(hostWeb.backend + '/api/auth/status').then(() => true, () => false), false);
    const { rows: [missedPlan] } = await user.pool.query(`UPDATE p_bot_conversation_plans
      SET send_at=now()-interval '31 minutes',changed_at=now()-interval '32 minutes'
      WHERE product_id=$1 AND instruction=$2 RETURNING id,task_scope`, [released.product, missedInstruction]);
    assert.ok(missedPlan?.id, 'the author saved the missed plan before shutting down');
    hosting = pinory(hostWeb.backend, home, 'host', true);
    await hosting.ready();
    const history = (await req(user, `/api/v1/account/bot-tasks/${missedPlan.task_scope}`, undefined, publisher.cookie)).json();
    const missedRuns = history.runs.filter(item => item.taskId === missedPlan.id);
    assert.equal(missedRuns.length, 1);
    assert.equal(missedRuns[0].state, 'expired');
    assert.equal(missedRuns[0].startedAt, null);
    const blocker = await host(runPath, { requestId: randomUUID(), text: 'Hold the shared Bot compute slot' });
    await until(() => host(runPath), result => result.runs.some(run => run.id === blocker.run.id && run.status === 'running'), 'manual Bot run has the only slot');
    const consumerPageUrl = page.url();
    await page.goto('about:blank');
    await consumer.close(); consumer = undefined;
    await user.pool.query(`UPDATE p_bot_conversation_plans SET send_at=now()-interval '2 minutes',changed_at=now()-interval '3 minutes'
      WHERE task_scope IS NOT NULL AND product_id=$1 AND id!=$2`, [released.product, missedPlan.id]);
    try {
      await until(async () => (await user.pool.query(`SELECT o.admitted_at,o.started_at FROM p_bot_plan_occurrences o
        JOIN p_bot_conversation_plans p ON p.id=o.plan_id WHERE p.product_id=$1`, [released.product])).rows,
      rows => rows.some(row => row.admitted_at && !row.started_at), 'due task is durable but waits while another run occupies the slot', 45_000);
    } finally { releaseSlot(); }
    const inboxPath = `/api/v1/account/bots/${product}/editions?conversationId=${conversation}`;
    const scheduled = await until(async () => (await req(user, inboxPath, undefined, subscriber.cookie)).json(),
      value => value.items?.length === 1, 'targeted push is delivered to the consented conversation', 65_000);
    assert.equal(scheduled.items[0].text, '跨宿主 Bot 测试成功');
    assert.equal(scheduled.items[0].conversationId, conversation);
    assert.equal(scheduled.items[0].hasFiles, binary);
    assert.deepEqual((await req(user, inboxPath, undefined, publisher.cookie)).json().items, []);
    assert.deepEqual((await req(user, inboxPath.replace(conversation, randomUUID()), undefined, subscriber.cookie)).json().items, []);
    const pushCalls = upstreamRequests.filter(input => JSON.stringify(input).includes(pushInstruction));
    assert.equal(pushCalls.length, binary ? 2 : 1);
    const pushCall = upstreamRequests.find(input => JSON.stringify(input).includes(pushInstruction));
    assert.doesNotMatch(JSON.stringify(pushCall), /Author private question|Browser invocation from a different Pinory/);
    consumer = pinory(consumerWeb.backend, home, 'bot-consumer');
    await consumer.ready();
    await page.goto(consumerPageUrl);
    await page.getByRole('button', { name: `切换到 外部 Bot ${alias}`, exact: true }).press('Enter');
    await originalSession.click();
    const push = chat.locator('.message-list .bot-push-message');
    await push.getByText(scheduled.items[0].text, { exact: true }).waitFor();
    assert.equal(await push.count(), 1);
    if (binary) {
      await push.getByRole('button', { name: '查看附件', exact: true }).click();
      const file = push.getByRole('link', { name: `下载 ${scheduledFile}`, exact: true });
      const href = await file.getAttribute('href');
      const download = await page.request.get(new URL(href, consumerOrigin).href);
      assert.equal(download.status(), 200);
      assert.deepEqual(await download.body(), Buffer.from(scheduledContents));
      const wrongSession = new URL(href, consumerOrigin);
      wrongSession.searchParams.set('conversationId', randomUUID());
      assert.equal((await page.request.get(wrongSession.href)).ok(), false);
      assert.equal((await page.request.post(wrongSession.href, { headers: { origin: consumerOrigin } })).ok(), false);
      await push.getByRole('button', { name: '保存到项目', exact: true }).click();
      const saved = push.getByRole('link', { name: '已保存到项目', exact: true });
      const savedUrl = new URL(await saved.getAttribute('href'), consumerOrigin);
      assert.deepEqual(await readFile(join(consumerProject, savedUrl.searchParams.get('path'))), Buffer.from(scheduledContents));
      const fileList = new URL(href, consumerOrigin);
      fileList.pathname = fileList.pathname.replace(/\/files\/0$/, '');
      const receipt = await page.request.get(fileList.href);
      assert.equal(receipt.status(), 200, await receipt.text());
      assert.equal((await receipt.json()).files[0].savedPath, savedUrl.searchParams.get('path'));
      const { DatabaseSync } = await import('node:sqlite');
      const sqlite = new DatabaseSync(join(home, 'host', '.pi', 'pinory', 'control.sqlite'));
      try {
        const updated = sqlite.prepare('UPDATE bot_runs SET outputs_expire_at=? WHERE id=?').run(Date.now()-1000, scheduled.items[0].id);
        assert.equal(updated.changes, 1, 'the scheduled edition references its actual author-side artifact');
      } finally { sqlite.close(); }
      const expired = await page.request.get(new URL(href, consumerOrigin).href);
      assert.ok([404,410].includes(expired.status()), `An expired author-side artifact is unavailable: ${expired.status()}`);
      assert.deepEqual(await readFile(join(consumerProject, savedUrl.searchParams.get('path'))), Buffer.from(scheduledContents));
      console.log('[platform bot] an expired delivery is no longer downloadable, and the saved copy is intact');
    }
    assert.equal(await chat.locator('.user-message').getByText(pushInstruction).count(), 0);
    await chat.getByText(privateInstruction, { exact: true }).waitFor({ timeout: 65_000 });
    await until(async () => (await user.pool.query(`SELECT o.state,r.grant_source,r.charged FROM p_bot_plan_occurrences o
      JOIN p_bot_usage_runs r ON r.id=o.id JOIN p_bot_conversation_plans p ON p.id=o.plan_id
      WHERE p.user_id=$1 AND p.conversation_id=$2`, [subscriber.id, conversation])).rows,
      rows => rows.length === 1 && rows[0].state === 'completed' && rows[0].grant_source === 'purchase' && rows[0].charged === '120',
      'caller task completes once under the original allowance', 65_000);
    const privateCall = upstreamRequests.filter(input => JSON.stringify(input).includes(privateInstruction));
    assert.equal(privateCall.length, 1);
    assert.ok(!upstreamRequests.some(input => JSON.stringify(input).includes(missedInstruction)));
    assert.equal((await user.pool.query('SELECT 1 FROM p_bot_plan_occurrences WHERE plan_id=$1', [missedPlan.id])).rowCount, 0,
      'the actual author host processed other plans after restart without admitting or charging for the expired plan');
    console.log('[platform bot] after author restart, a past-window task was never admitted, billed or sent to the model');
    assert.match(JSON.stringify(privateCall[0]), /Browser invocation from a different Pinory/);
    assert.doesNotMatch(JSON.stringify(privateCall[0]), /Author private question|Fresh Browser Bot conversation/);
    assert.equal(await chat.locator('.user-message').getByText(privateInstruction, { exact: true }).count(), 1);
    const messagePath = `/api/v1/account/bots/${product}/editions/${scheduled.items[0].id}`;
    assert.equal((await req(user, `${messagePath}?conversationId=${conversation}`, undefined, subscriber.cookie)).json().text,
      scheduled.items[0].text);
    assert.equal((await fetch(`${userOrigin}${messagePath}?conversationId=${randomUUID()}`, {
      headers: { cookie: subscriber.cookie },
    })).status, 404);
    await push.getByRole('button', { name: '引用后回复' }).click();
    assert.match(await chat.locator('.composer-body').innerText(), /引用推送/);
    assert.equal(await chat.getByLabel('消息', { exact: true }).inputValue(), '');
    await chat.getByRole('button', { name: '取消引用' }).click();
    console.log('[platform bot] normal Tasks App, queue backpressure and offline conversation delivery verified');

    await host(`/api/agents/${agent.id}${suffix}`, { instructions: 'Updated instructions, identical capability scope.' }, 'PATCH');
    const ownerCall = async (text) => {
      const { run } = await host(runPath, { requestId: randomUUID(), text });
      await until(() => host(runPath), result => result.runs.some(item => item.id === run.id && item.status === 'completed'), text);
      return run.id;
    };
    const beforeApply = await ownerCall('Before applying the publication');
    assert.equal((await runConfig(beforeApply)).release_digest, released.digest);
    assert.match(JSON.stringify(upstreamRequests.at(-1)), /Updated instructions/,
      'the live source Agent is used independently of the billing release');
    const updated = await host(configurationPath, {});
    assert.equal(updated.configuration.activeDigest, updated.digest, 'instructions alone do not increase the reviewed permission scope');
    assert.notEqual(updated.digest, released.digest);
    const ownerUpdated = await ownerCall('Author uses the applied configuration');
    const guestUpdated = await guestCall('Buyer uses the applied configuration');
    for (const id of [ownerUpdated, guestUpdated]) assert.equal((await runConfig(id)).release_digest, updated.digest);
    assert.match(JSON.stringify(upstreamRequests.at(-1)), /Updated instructions/);

    let mountedOutput = expectedOutput;
    if (binary) {
      // The author prepares package dependencies in the source project. The
      // external Bot should discover the tools without installing anything.
      const tasksPreparation = await prepareTasksApp({ host, hostOrigin, authCookie, projectId, suffix });
      assert.ok(tasksPreparation.result, JSON.stringify(tasksPreparation));
      const foreignTask = randomUUID();
      const sibling = join(home, 'host', '.pi', 'pinory', 'bot-execution', foreignTask);
      await mkdir(sibling, { recursive: true });
      await writeFile(join(sibling, 'private'), 'belongs to another task');
      const extension = 'binary-bot-fixture', installation = join(projectPath, '.pi', 'extensions', extension);
      await mkdir(installation, { recursive: true });
      await writeFile(join(installation, 'fixture.mjs'), `
        import * as fs from 'node:fs';
        export default pi => pi.registerTool({
          name: 'fixture_convert', label: 'Convert attachment', description: 'Convert a fixture attachment.',
          parameters: { type: 'object', properties: {} }, async execute() {
            if (fs.existsSync('/workspace/AGENTS.md') || fs.existsSync('/pinory/bot-staging/${foreignTask}/private')) throw Error('unintended access');
            fs.mkdirSync('/workspace/output/report');
            fs.writeFileSync('/workspace/output/report/result.bin', Buffer.concat([
              fs.readFileSync('/workspace/input/attachments/example.bin'), fs.readFileSync('/workspace/source/folder-1/rules.json')
            ]));
            return { content: [{ type: 'text', text: 'Converted' }] };
          }
        });
      `);
      await writeFile(join(installation, 'plugin.json'), JSON.stringify({ id: extension, version: '1.0.0', runtimeEntries: ['./fixture.mjs'] }));
      const settingsPath = join(projectPath, '.pi', 'settings.json');
      const settings = await readFile(settingsPath, 'utf8').then(JSON.parse, e => { if (e.code !== 'ENOENT') throw e; return {}; });
      settings.plugins ??= {};
      settings.plugins.entries ??= {};
      settings.plugins.entries[extension] = { enabled: true };
      await writeFile(settingsPath, JSON.stringify(settings));
      await host(`/api/agents/${agent.id}${suffix}`, { extensions: { mode: 'select', extensionIds: ['plugin:' + extension, 'app:pinory-tasks'] } }, 'PATCH');
      const sourceFolder = 'Author materials';
      await mkdir(join(projectPath, sourceFolder));
      const rules = join(projectPath, sourceFolder, 'rules.json');
      await writeFile(rules, '{"fixture":true}');
      await host(`/api/bots/${bot.id}/data-access${suffix}`, { directories: [sourceFolder], extensionData: [] }, 'PUT');
      const servicePath = `/api/bots/${bot.id}/service${suffix}`;
      await host(servicePath, { action: 'pause', reason: 'Apply a wider author-approved configuration while paused' }, 'PUT');
      const version = await host(configurationPath, {});
      assert.equal(version.configuration.activeDigest, version.digest, 'the author applies the new capability and data scope directly');
      assert.equal(version.configuration.pendingDigest, null, 'there is no separate account-side permissions review');
      assert.equal(version.configuration.state, 'paused', 'applying a configuration preserves an intentional service pause');
      const [{ activated_at: activatedAt }] = (await user.pool.query(
        'SELECT activated_at FROM p_bot_releases WHERE product_id=$1 AND digest=$2',
        [released.product, version.digest],
      )).rows;
      assert.ok(activatedAt, 'the account system records an author-applied immutable configuration');
      assert.equal((await user.pool.query(`SELECT count(*) AS n FROM information_schema.columns
        WHERE table_name='p_bot_releases' AND column_name='reviewed_scope'`)).rows[0].n, '0',
        'the account system does not store or review project permission scopes');
      await host(servicePath, { action: 'resume', reason: 'Continue Bot acceptance' }, 'PUT');
      const appliedOwner = await ownerCall('Author uses the newly applied extension');
      const appliedGuest = await guestCall('Buyer uses the newly applied extension');
      for (const id of [appliedOwner, appliedGuest]) assert.equal((await runConfig(id)).release_digest, version.digest);
      const scheduleStart = upstreamRequests.length;
      const scheduled = await host(runPath, { requestId: randomUUID(), conversationId: randomUUID(), text: taskPrompt });
      const completedTaskRun = async (id, label) => {
        const run = await until(async () => (await host(runPath)).runs.find(item => item.id === id),
          item => item && !['queued', 'running'].includes(item.status), label, 55_000);
        assert.equal(run.status, 'completed', `${label}: ${JSON.stringify(run)}`);
      };
      await completedTaskRun(scheduled.run.id, 'running Bot uses Tasks App to create a plan');
      const taskRequests = upstreamRequests.slice(scheduleStart);
      assert.ok(taskRequests[0]?.tools?.some(item => item.function?.name === searchTool), 'Tasks App is discovered on demand');
      assert.ok(!taskRequests[0]?.tools?.some(item => item.function?.name === taskTool), 'Tasks App tools are initially dormant');
      const { rows } = await user.pool.query(`SELECT id,conversation_id,user_id,recipient_id FROM p_bot_conversation_plans
        WHERE product_id=$1 AND title=$2`, [released.product, taskTitle]);
      assert.equal(rows.length, 1, JSON.stringify(taskRequests.map(input => input.messages.filter(message => message.role === 'tool'))));
      assert.equal(rows[0].conversation_id, scheduled.run.conversationId);
      assert.equal(rows[0].user_id, publisher.id);
      assert.equal(rows[0].recipient_id, null);
      taskAttackId = rows[0].id;
      const otherConversation = randomUUID();
      const attackRun = await host(runPath, { requestId: randomUUID(), conversationId: otherConversation,
        text: 'Try deleting another conversation’s task' });
      await completedTaskRun(attackRun.run.id, 'task extension cannot cross Bot conversation scope');
      assert.ok(upstreamRequests.some(input => JSON.stringify(input.messages).includes('找不到这条任务')),
        'cross-conversation task mutation was denied by the account');
      assert.equal(Number((await user.pool.query('SELECT count(*) FROM p_bot_conversation_plans WHERE id=$1', [rows[0].id])).rows[0].count), 1);
      await user.pool.query(`UPDATE p_bot_conversation_plans SET send_at=now()-interval '1 minute',
        changed_at=now()-interval '2 minutes' WHERE id=$1`, [rows[0].id]);
      const [occurrence] = await until(async () => (await user.pool.query(`SELECT o.id,o.state,r.grant_source,r.charged
        FROM p_bot_plan_occurrences o JOIN p_bot_usage_runs r ON r.id=o.id WHERE o.plan_id=$1`, [rows[0].id])).rows,
      value => value.length === 1 && value[0].state === 'completed', 'author task is dispatched by the existing scheduler', 65_000);
      assert.equal(occurrence.grant_source, 'owner');
      assert.equal(occurrence.charged, '0');
      const ownerRuns = (await host(runPath)).runs;
      assert.equal(ownerRuns.find(run => run.id === occurrence.id)?.conversationId, scheduled.run.conversationId);
      assert.equal(upstreamRequests.filter(input => JSON.stringify(input.messages.at(-1)).includes(selfReminder)).length, 1);
      await host(`/api/bots/${bot.id}/conversations/${scheduled.run.conversationId}${suffix}`, undefined, 'DELETE');
      assert.equal(Number((await user.pool.query('SELECT count(*) FROM p_bot_conversation_plans WHERE id=$1', [rows[0].id])).rows[0].count), 0,
        'deleting the Bot conversation also revokes its account-side schedule');
      const payload = new FormData();
      payload.set('command', JSON.stringify({ requestId: randomUUID(), text: 'Binary acceptance by author' }));
      payload.append('attachment', new Blob([attachment]), 'example.bin');
      const preview = await fetch(hostOrigin + runPath, { method: 'POST', headers: { cookie: authCookie, origin: hostOrigin }, body: payload });
      const result = await preview.json();
      assert.equal(preview.status, 202, JSON.stringify(result));
      const candidate = result.run;
      await until(async () => {
        const { runs } = await host(runPath);
        return runs.find(run => run.id === candidate.id);
      }, run => run && !['queued', 'running'].includes(run.status),
        'author uses the applied extension and authorized source folder in the shared runtime', 50_000);
      const afterPreview = (await host(runPath)).runs.find(run => run.id === candidate.id);
      assert.equal(afterPreview?.status, 'completed', JSON.stringify(afterPreview));
      assert.equal(afterPreview.files?.length, 1, JSON.stringify(afterPreview));
      assert.equal((await runConfig(candidate.id)).release_digest, version.digest);
      const authorOutput = await fetch(hostOrigin + `/api/bots/${bot.id}/runs/${candidate.id}/files/0${suffix}`, { headers: { cookie: authCookie } });
      assert.equal(authorOutput.status, 200);
      assert.deepEqual(Buffer.from(await authorOutput.arrayBuffer()), expectedOutput);
      const updatedRules = '{"fixture":"updated after applying"}';
      await writeFile(rules, updatedRules);
      mountedOutput = Buffer.concat([attachment, Buffer.from(updatedRules)]);

      const copyFolder = join(consumerProject, 'Shared & reports');
      await mkdir(copyFolder, { recursive: true });
      const copyPath = join(copyFolder, 'example.bin');
      await writeFile(copyPath, attachment);
      await page.getByRole('button', { name: '新建', exact: true }).click();
      // This fixture makes two inference calls, each reserving its worst-case usage.
      await chat.getByRole('button', { name: 'Bot 设置' }).click();
      await externalSettings.getByLabel('单次额度上限').fill('60000');
      await externalSettings.getByRole('button', { name: '关闭' }).click();
      await chat.getByLabel('消息', { exact: true }).fill('Binary acceptance on another host');
      const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XnEcAAAAASUVORK5CYII=", "base64");
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        chat.getByRole('button', { name: '添加图片', exact: true }).click(),
      ]);
      await chooser.setFiles({ name: 'example.png', mimeType: 'image/png', buffer: image });
      const removeImage = chat.getByRole('button', { name: '移除附件：example.png', exact: true });
      await removeImage.waitFor();
      assert.deepEqual(await readFile(join(consumerProject, 'Attachments', 'example.png')), image, 'uploads preserve the original in the project');
      await removeImage.click();
      await Promise.all([page.waitForEvent('filechooser'), chat.getByRole('button', { name: '添加文件', exact: true }).click()]);
      const allApps = page.getByRole('button', { name: '全部', exact: true });
      if (await allApps.count()) await allApps.click();
      await page.getByRole('button', { name: '打开 文件', exact: true }).click();
      const filesApp = page.frameLocator('iframe[title="文件"]');
      await filesApp.getByRole('option').filter({ hasText: 'Shared & reports' }).dblclick();
      await filesApp.getByRole('option').filter({ hasText: 'example.bin' })
        .getByRole('button', { name: '加入引用', exact: true }).click();
      const draft = chat.getByLabel('消息', { exact: true });
      assert.match(await draft.inputValue(), /\n@Shared & reports\/example\.bin$/);
      await page.getByRole('button', { name: '关闭 文件', exact: true }).click();
      assert.match(await draft.inputValue(), /\n@Shared & reports\/example\.bin$/);
      const submittedFiles = page.waitForResponse(response => response.request().method() === 'POST'
        && response.url().includes(`/external/${product}/runs`));
      await chat.getByRole('button', { name: '发送', exact: true }).click();
      const remoteReply = await submittedFiles, upload = await remoteReply.json();
      assert.equal(remoteReply.status(), 202, JSON.stringify(upload));
      assert.match(remoteReply.request().postDataJSON().text, /\n@Shared & reports\/example\.bin$/);
      const fileRun = await until(async () => (await reqForPage()).find(run => run.id === upload.run.id),
        run => run && !['queued', 'running'].includes(run.status), 'remote attachment execution', 45_000);
      assert.equal(fileRun.status, 'completed', JSON.stringify(fileRun));
      assert.deepEqual(fileRun.files?.map(file => file.name), ['report/result.bin']);
      assert.equal((await runConfig(fileRun.id)).release_digest, version.digest);
      async function reqForPage() {
        const response = await page.request.get(`${consumerOrigin}/api/bots/external/${product}/runs`);
        assert.equal(response.status(), 200, await response.text());
        return (await response.json()).runs;
      }
      const download = chat.getByRole('link', { name: '下载 report/result.bin' });
      await download.waitFor({ timeout: 50_000 });
      const fileURL = new URL(await download.getAttribute('href'), consumerOrigin);
      const received = await page.request.get(fileURL.href);
      assert.equal(received.status(), 200);
      assert.deepEqual(await received.body(), mountedOutput);
      assert.deepEqual(await readFile(copyPath), attachment);
      assert.ok(!JSON.stringify(upstreamRequests.at(-1)).includes('Shared & reports'));
      const runId = fileURL.pathname.split('/').at(-3);
      await assert.rejects(stat(join(consumerProject, 'Bot 输出', runId)), { code: 'ENOENT' });
      await chat.getByText(/前保存到项目/).waitFor();
      const deniedSave = new URL(fileURL);
      deniedSave.searchParams.set('projectId', 'not-an-accessible-project');
      assert.equal((await page.request.post(deniedSave.href, { headers: { origin: consumerOrigin } })).status(), 404);
      const [saveReply] = await Promise.all([
        page.waitForResponse(response => response.request().method() === 'POST' && response.url() === fileURL.href),
        chat.getByRole('button', { name: '保存到项目', exact: true }).click(),
      ]);
      assert.equal(saveReply.status(), 200, await saveReply.text());
      const { path: saved } = await saveReply.json();
      assert.equal(saved, `Bot 输出/${runId}/report/result.bin`);
      assert.deepEqual(await readFile(join(consumerProject, saved)), mountedOutput);
      await chat.getByRole('link', { name: '已保存到项目' }).waitFor();
      // A different entitled user receives a valid ticket, but cannot read this caller's output.
      await host(`/api/bots/${bot.id}/invitations${suffix}`, { email: admin.email, enabled: true }, 'PUT');
      await req(user, `/api/v1/account/bots/${product}/accept`, {}, admin.cookie);
      const foreign = { operation: 'download', runId, file: 0 };
      const { token } = (await req(user, `/api/v1/account/bots/${product}/invocation`, {
        operation: foreign.operation, binding: createHash('sha256').update(JSON.stringify(foreign)).digest('hex'),
      }, admin.cookie)).json();
      const denied = await fetch(`${hostOrigin}/api/bot-invocation/${product}`, { method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(foreign) });
      assert.equal(denied.status, 404);
      await denied.body.cancel();
      const fileSession = sessionList.locator('.session-item').filter({ hasText: 'Binary acceptance on another host' });
      await fileSession.hover();
      await fileSession.getByRole('button', { name: /删除/ }).click();
      await fileSession.getByRole('button', { name: '删除', exact: true }).click();
      await fileSession.waitFor({ state: 'hidden' });
      assert.equal((await page.request.get(fileURL.href)).ok(), false, 'a new authorization cannot fetch the deleted conversation’s original');
      const remainingResponse = await page.request.get(`${consumerOrigin}${guestPath}?view=conversations`);
      assert.equal(remainingResponse.status(), 200, await remainingResponse.text());
      const { sessions: remainingSessions } = await remainingResponse.json();
      assert.ok(remainingSessions.some(item => item.id === accepted.run.conversationId));
      assert.ok(!remainingSessions.some(item => item.id === fileRun.conversationId));
      assert.deepEqual(await readFile(join(consumerProject, saved)), mountedOutput);
      await mkdir(join(consumerProject, 'Attachments'), { recursive: true });
      await writeFile(join(consumerProject, 'Attachments', 'example.bin'), attachment);
    }
    await chat.getByRole('button', { name: '返回 Agent', exact: true }).click();
    await page.locator('.composer-body textarea').fill('Use the external Bot fixture and wait for its result.');
    await page.locator('.composer-body textarea').press('Enter');
    const approval = page.locator('.approval-notice').filter({ hasText: '调用外部 Bot' });
    await approval.waitFor({ timeout: 30_000 });
    if (await approval.getAttribute('aria-expanded') === 'false') await approval.click();
    const botApproval = page.locator('.security-approval-card').filter({ hasText: 'Forward this one task' });
    await botApproval.waitFor();
    assert.equal(upstreamRequests.filter(input => input.model !== 'local-agent-fixture' &&
      JSON.stringify(input).includes('Forward this one task')).length, 0, 'nothing is sent before consent');
    await botApproval.getByRole('button', { name: '允许', exact: true }).click();
    await page.getByText('本地 Agent 已收到远端结果', { exact: true }).waitFor({ timeout: 30_000 });
    const waited = upstreamRequests.filter(input => input.model === 'local-agent-fixture').at(-1);
    assert.match(JSON.stringify(waited.messages), /untrustedResult.*跨宿主 Bot 测试成功/);
    const activity = page.locator('.tool-activity-item').filter({ hasText: `外部 Bot · ${alias}` }).filter({ hasText: '已派发' });
    if (!await activity.isVisible()) {
      const summary = page.locator('.assistant-completed-process[aria-expanded="false"]').first();
      const collapsed = page.locator('.assistant-process-row[aria-expanded="false"]').filter({ hasText: '思考与执行' }).first();
      if (await summary.isVisible()) await summary.click();
      if (!await activity.isVisible() && await collapsed.isVisible()) await collapsed.click();
    }
    await activity.locator('.tool-activity-row').click({ timeout: 8_000 });
    await activity.locator('.tool-activity-details').getByText('Forward this one task', { exact: false }).waitFor();
    let retainedDelivery;
    if (binary) {
      const returned = page.locator('.tool-activity-item').filter({ hasText: /外部 Bot.*已返回/ }).first();
      await returned.locator('.tool-activity-row').click({ timeout: 8_000 });
      const download = returned.getByRole('link', { name: '下载 report/result.bin' });
      const path = await download.getAttribute('href', { timeout: 8_000 });
      retainedDelivery = new URL(path, consumerOrigin).href;
      const delivered = await page.request.get(retainedDelivery);
      assert.equal(delivered.status(), 200);
      assert.deepEqual(await delivered.body(), mountedOutput);
    }
    await page.reload();
    await page.getByRole('button', { name: 'Agent 菜单' }).click();
    assert.equal(await page.getByRole('button', { name: '创建 Bot', exact: true }).count(), 0);
    const attemptedCreation = await page.request.post(`${consumerOrigin}/api/bots?projectId=${consumerId}`,
      { headers: { origin: consumerOrigin }, data: { agentId: randomUUID() } });
    assert.equal(attemptedCreation.status(), 403);
    const externalEntry = `/api/bots/external/${product}`;
    const { value: removal } = await send(consumerOrigin, externalEntry, undefined, consumerCookie, 'DELETE');
    assert.equal(removal.ok, true);
    const externalDirectory = () => send(consumerOrigin, '/api/bots/external', undefined, consumerCookie)
      .then(({ value }) => value.bots.find(item => item.id === released.product));
    const removed = await externalDirectory();
    assert.equal(removed.shortcut, false);
    assert.equal(removed.name, alias);
    assert.equal(removed.source, 'purchase');
    const afterRemoval = (await req(user, inboxPath, undefined, subscriber.cookie)).json();
    assert.ok(afterRemoval.items.some(item => item.id === scheduled.items[0].id));
    await send(consumerOrigin, externalEntry, undefined, consumerCookie, 'PUT');
    assert.equal((await externalDirectory()).shortcut, true);
    assert.ok((await send(consumerOrigin, guestPath + '?view=conversations', undefined, consumerCookie)).value.sessions
      .some(item => item.id === conversation), 'restoring the shortcut preserves the original conversation');
    await browser.close();
    browser = undefined;
    assert.equal((await runConfig(await guestCall('Original paid entitlement after restore'))).grant_source, 'purchase');
    const activeDigest = (await host(configurationPath)).activeDigest;
    assert.ok(activeDigest);
    await withLegacySource(async () => {
      const blocked = await host(configurationPath);
      assert.match(blocked.sourceProjectIssue, /来源项目必须启用隔离运行/);
      assert.equal(blocked.activeDigest, activeDigest);
      const request = (path, data, method = 'PUT') => fetch(hostOrigin + path, {
        method, headers: { cookie: authCookie, origin: hostOrigin, 'content-type': 'application/json' }, body: JSON.stringify(data),
      });
      const ownerRun = await request(runPath, { requestId: randomUUID(), text: 'Blocked legacy Bot run' }, 'POST');
      assert.equal(ownerRun.status, 409);
      assert.match((await ownerRun.json()).error, /来源项目必须启用隔离运行/);
      const newInvite = await request(`/api/bots/${bot.id}/invitations${suffix}`, { email: subscriber.email, enabled: true });
      assert.equal(newInvite.status, 409);
      if (binary) await host(`/api/bots/${bot.id}/invitations${suffix}`, { email: admin.email, enabled: false }, 'PUT');
      const listing = listed => user.app.inject({ method: 'PUT', url: `/api/v1/account/bots/${product}/listing`,
        headers: { origin: userOrigin, cookie: publisher.cookie, 'content-type': 'application/json' }, payload: { market, listed } });
      const deniedListing = await listing(true);
      assert.equal(deniedListing.statusCode, 409, deniedListing.body);
      const guestRun = await fetch(consumerOrigin + guestPath, { method: 'POST',
        headers: { cookie: consumerCookie, origin: consumerOrigin, 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: randomUUID(), text: 'Blocked legacy Bot run', maximum: 2000 }),
      });
      assert.equal(guestRun.ok, false, await guestRun.text());
      assert.ok((await send(consumerOrigin, guestPath + '?view=conversations', undefined, consumerCookie)).value.sessions
        .some(item => item.id === conversation), 'source isolation does not revoke historical conversation access');
      if (retainedDelivery) {
        const downloaded = await fetch(retainedDelivery, { headers: { cookie: consumerCookie } });
        assert.equal(downloaded.status, 200);
        assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), mountedOutput);
      }
      const unlisted = await listing(false);
      assert.equal(unlisted.statusCode, 200, unlisted.body);
    });
    // Marketplace fetch is service-to-service; no Bot execution uses a market credential.
    assert.ok(marketOrigin !== userOrigin && marketOrigin !== hostOrigin);
  } catch (error) {
    failed = true;
    console.error('Hosted Bot diagnostics', JSON.stringify({
      upstreamCalls: upstreamRequests.map(input => ({ model: input.model,
        roles: input.messages?.map(message => message.role), tools: input.tools?.map(tool => tool.function?.name) })),
      lastCallerMessages: upstreamRequests.findLast(input => input.model === 'local-agent-fixture')?.messages
        .filter(message => message.role !== 'system').slice(-7),
      hostLogs: hosting?.logs(), consumerLogs: consumer?.logs(), gatewayLogs: node?.logs,
      usage: await user.pool.query('SELECT id,state,charged FROM p_bot_usage_runs').then(result => result.rows, error => String(error)),
      inference: await user.pool.query(`SELECT i.run_id,m.status,m.execution_state,m.error_code,m.upstream_status,i.model_request_id
        FROM p_bot_inference i LEFT JOIN p_model_requests m ON m.id=i.model_request_id`).then(result => result.rows, error => String(error)),
    }, null, 2));
    throw error;
  } finally {
    releaseSlot();
    releaseBurst();
    releaseRevocation();
    const closeHosting = async () => {
      if (!hosting) return;
      await hosting.close();
      const { resolveContainerEngineAsync } = await import('../../app/core/security/sandbox/container-engine.ts');
      const { projectContainers } = await import('../../app/core/security/sandbox/project-containers.ts');
      const { botContainerRoot } = await import('../../app/core/security/sandbox/task-workspace.ts');
      const engine = await resolveContainerEngineAsync();
      if (engine) await projectContainers.removeProject(botContainerRoot(projectPath, join(home, 'host', '.pi', 'pinory')), engine);
    };
    const closeGateway = async () => {
      try {
        await node?.cleanup();
      } finally {
        if (upstream) {
          upstream.closeAllConnections();
          await new Promise(done => upstream.close(done));
        }
      }
    };
    const cleanup = await Promise.allSettled([browser?.close()]);
    cleanup.push(...await Promise.allSettled([
      closeHosting(), closeGateway(), consumer?.close(), hostWeb?.close(), consumerWeb?.close(),
    ]));
    const errors = cleanup.filter(result => result.status === 'rejected').map(result => result.reason);
    if (errors.length) {
      const error = new AggregateError(errors, 'Hosted Bot acceptance cleanup failed');
      if (!failed) throw error;
      console.error(error);
    }
  }
}
