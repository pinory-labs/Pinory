import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { isolatedEnvironment, verificationTemp } from './context.mjs';

const temporaryBase = verificationTemp();
const root = mkdtempSync(join(temporaryBase, 'measure-pruning-'));
Object.assign(process.env, isolatedEnvironment(root), { PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' });
const home = join(root, 'home'), project = join(root, 'project');
mkdirSync(join(home, '.pi'), { recursive: true });
mkdirSync(project, { recursive: true });
const requests = [];
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.url, '/v1/chat/completions');
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    const body = JSON.parse(raw.toString('utf8'));
    requests.push({ body, bytes: raw.length });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (delta, finish_reason) => response.write(`data: ${JSON.stringify({
      id: 'measure-fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta, finish_reason }]
    })}\n\n`);
    const latestUser = body.messages.findLast(message => message.role === 'user');
    const useCodemode = JSON.stringify(latestUser?.content).includes('seed-codemode-output') && !body.messages.some(message => message.role === 'tool');
    chunk(useCodemode ? { role: 'assistant', tool_calls: [{ index: 0, id: 'codemode-measure-call', type: 'function',
      function: { name: 'codemode', arguments: JSON.stringify({ code: 'text("script output record 0123456789\\n".repeat(3000));' }) } }] }
      : { role: 'assistant', content: 'Fixture complete.' }, null);
    chunk({}, useCodemode ? 'tool_calls' : 'stop');
    response.end('data: [DONE]\n\n');
  } catch (error) { response.destroy(error); }
});
let destroyAllRpcSessions;
const report = { measuredAt: new Date().toISOString(), method: 'Real Pinory session wrapper, SDK serializer, and local HTTP request capture; synthetic histories, real tool outputs.',
  paidRequests: 0, cases: [] };
const reportPath = resolve(process.argv[2] ?? 'reports/context-pruning-measurement.json');
mkdirSync(resolve(reportPath, '..'), { recursive: true });
try {
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  writeFileSync(join(home, '.pi', 'models.json'), JSON.stringify({ providers: { fixture: {
    api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'fixture-only',
    models: [{ id: 'fixture', input: ['text'], reasoning: false, contextWindow: 1000000, maxTokens: 2000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }]
  } } }));
  writeFileSync(join(home, '.pi', 'settings.json'), JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'fixture', compaction: { enabled: false } }));
  const { getSecurityRuntime } = await import('../../app/core/security/runtime.ts');
  getSecurityRuntime(project).broker.addGrant({ effect: 'allow', scope: 'project', projectId: project, principalId: '*',
    capability: 'net.connect', resourceKind: 'network', resourcePattern: '*', reason: 'Local context-pruning measurement fixture' });
  const { SessionManager, createReadTool, createPowerShellTool } = await import('@earendil-works/pi-coding-agent');
  const rpc = await import('../../app/core/rpc-manager.ts');
  destroyAllRpcSessions = rpc.destroyAllRpcSessions;
  const { limitMcpResultForModel, MCP_TURN_RESULT_MAX_BYTES } = await import('../../app/core/pi-extensions/mcp-bridge/index.ts');
  const modelFields = { api: 'openai-completions', provider: 'fixture', model: 'fixture',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: 1 };
  const text = length => 'file record: 0123456789 abcdefghijklmnopqrstuvwxyz ABCDEFGHIJKLMNOPQRSTUVWXYZ\n'.repeat(Math.ceil(length / 74)).slice(0, length);
  writeFileSync(join(project, 'fixture-36000.txt'), text(36000));
  writeFileSync(join(project, 'fixture-90000.txt'), text(90000));
  const read = await createReadTool(project).execute('measure-read', { path: 'fixture-36000.txt' });
  const powershell = await createPowerShellTool(project).execute('measure-shell', { command: "Get-Content -Raw -LiteralPath 'fixture-36000.txt'" });
  const shellSpill = await createPowerShellTool(project).execute('measure-shell-spill', { command: "Get-Content -Raw -LiteralPath 'fixture-90000.txt'" });
  const mcp = length => limitMcpResultForModel({ content: [{ type: 'text', text: text(length) }], details: {} }, {
    cwd: project, pluginId: 'fixture', serverName: 'fixture', toolName: 'search',
    budget: { usedBytes: 0, maxBytes: MCP_TURN_RESULT_MAX_BYTES }
  });
  const mcpSmall = mcp(36000), mcpLarge = Array.from({ length: 4 }, () => mcp(90000));
  const missing = structuredClone(mcpLarge[0]);
  missing.details.mcpResultArtifactPath = `.pi/tmp/mcp-results/mcp-result-${randomUUID()}.json`;
  const short = { content: [{ type: 'text', text: 'short result' }], details: {} };
  const lengthOf = result => result.content.filter(block => block.type === 'text').map(block => block.text).join('\n').length;
  console.log('Generating actual codemode output');
  mkdirSync(join(project, '.pi'), { recursive: true });
  writeFileSync(join(project, '.pi', 'settings.json'), JSON.stringify({ pinory: { codemodeEnabled: true } }));
  getSecurityRuntime(project).broker.addGrant({ effect: 'allow', scope: 'project', projectId: project, principalId: '*',
    capability: 'codemode.run', resourceKind: 'generic', resourcePattern: '*', reason: 'Pure text isolated measurement' });
  const { session: codeSession } = await rpc.startRpcSession(randomUUID(), '', project, ['read', 'powershell', 'codemode']);
  await codeSession.send({ type: 'prompt', message: 'seed-codemode-output', compressOldToolResults: true });
  const seedDeadline = Date.now() + 30000;
  while (codeSession.inner.isStreaming || !codeSession.inner.messages.some(message => message.role === 'toolResult')) {
    assert.ok(Date.now() < seedDeadline, `Codemode seed did not finish: ${JSON.stringify(codeSession.inner.messages.at(-1))}`);
    await new Promise(done => setTimeout(done, 25));
  }
  const codemodeMessage = codeSession.inner.messages.find(message => message.role === 'toolResult');
  assert.equal(codemodeMessage.isError, false, JSON.stringify(codemodeMessage));
  const codemode = { content: codemodeMessage.content, details: codemodeMessage.details };
  assert.ok(lengthOf(codemode) >= 12000, `Expected sizeable script output, got ${lengthOf(codemode)}`);
  report.actualCodemodeExecuted = true;
  await codeSession.destroy();
  writeFileSync(join(project, '.pi', 'settings.json'), JSON.stringify({ pinory: { codemodeEnabled: false } }));
  report.actualToolResults = [ ['read', read], ['powershell', powershell], ['powershell-spilled', shellSpill], ['codemode', codemode], ['mcp-36000', mcpSmall], ['mcp-90000', mcpLarge[0]] ]
    .map(([name, result]) => ({ name, textChars: lengthOf(result), detailKeys: Object.keys(result.details ?? {}),
      savedForMcpPruning: !!result.details?.mcpResultArtifactPath, hasFullOutputPath: !!result.details?.fullOutputPath }));
  assert.ok(lengthOf(read) >= 12000 && lengthOf(powershell) >= 12000);
  assert.ok(shellSpill.details.fullOutputPath, 'Real command output should have been saved separately');
  const scenarios = [
    ['read-four', Array(4).fill(read), 'read', 2],
    ['powershell-four', Array(4).fill(powershell), 'powershell', 2],
    ['powershell-saved-four', Array(4).fill(shellSpill), 'powershell', 2],
    ['codemode-four', Array(4).fill(codemode), 'codemode', 2],
    ['mcp-medium-four', Array(4).fill(mcpSmall), 'mcp__fixture__search', 2],
    ['mcp-saved-four', mcpLarge, 'mcp__fixture__search', 2],
    ['mcp-saved-two', mcpLarge.slice(0, 2), 'mcp__fixture__search', 0],
    ['mcp-saved-four-then-two-small', [...mcpLarge, short, short], 'mcp__fixture__search', 4],
    ['mcp-missing-file-four', Array(4).fill(missing), 'mcp__fixture__search', 2]
  ];
  const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const plainText = message => typeof message.content === 'string' ? message.content :
    Array.isArray(message.content) ? message.content.filter(block => block.type === 'text').map(block => block.text).join('\n') : '';
  const measure = request => ({ requestBytes: request.bytes,
    systemTextBytes: request.body.messages.filter(message => message.role === 'system' || message.role === 'developer').reduce((sum, message) => sum + Buffer.byteLength(plainText(message)), 0),
    toolDefinitionsBytes: Buffer.byteLength(JSON.stringify(request.body.tools ?? [])),
    toolTextBytes: request.body.messages.filter(message => message.role === 'tool').reduce((sum, message) => sum + Buffer.byteLength(plainText(message)), 0),
    toolResults: request.body.messages.filter(message => message.role === 'tool').map(message => ({ id: message.tool_call_id, textChars: plainText(message).length, textBytes: Buffer.byteLength(plainText(message)), compressed: plainText(message).includes('较早的工具结果已压缩') })) });
  for (const [name, results, toolName, expectedChanged] of scenarios) {
    console.log(`Measuring ${name}`);
    const manager = SessionManager.create(project, join(home, '.pi', 'sessions'));
    manager.appendModelChange('fixture', 'fixture');
    manager.appendMessage({ role: 'user', content: 'Read the fixture results.', timestamp: 1 });
    results.forEach((result, index) => {
      const id = `fixture-call-${index}`;
      manager.appendMessage({ ...modelFields, role: 'assistant', stopReason: 'toolUse',
        content: [{ type: 'toolCall', id, name: toolName, arguments: toolName === 'read' ? { path: 'fixture-36000.txt' } : toolName === 'powershell' ? { command: 'fixture command' } : { query: 'fixture' } }] });
      manager.appendMessage({ ...structuredClone(result), role: 'toolResult', toolName, toolCallId: id, isError: false, timestamp: 1 });
    });
    manager.appendMessage({ ...modelFields, role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Fixture history complete.' }] });
    const { session } = await rpc.startRpcSession(manager.getSessionId(), manager.getSessionFile(), project, ['read', 'powershell']);
    const inner = session.inner;
    const historyHash = sha(inner.messages.filter(message => message.role === 'toolResult'));
    const pruningEvents = [];
    session.onEvent(event => { if (event.type === 'context_pruning') pruningEvents.push(event.stats); });
    const probe = async enabled => {
      await session.send({ type: 'set_context_pruning', enabled });
      const initialRequests = requests.length;
      await session.send({ type: 'prompt', message: 'Continue with the same fixture question.', compressOldToolResults: enabled });
      const deadline = Date.now() + 30000;
      while (inner.isStreaming || requests.length === initialRequests) {
        assert.ok(Date.now() < deadline, `No completed fixture request: ${name}: ${JSON.stringify(inner.messages.at(-1))}`);
        await new Promise(done => setTimeout(done, 25));
      }
      assert.equal(requests.length, initialRequests + 1);
      assert.equal(sha(inner.messages.filter(message => message.role === 'toolResult')), historyHash, 'Stored full tool results must remain unchanged');
      return requests.at(-1);
    };
    const before = await probe(false);
    const userEntry = inner.sessionManager.getBranch().findLast(entry => entry.type === 'message' && entry.message.role === 'user');
    assert.equal(userEntry.message.content[0].text, 'Continue with the same fixture question.');
    await session.send({ type: 'navigate_tree', targetId: userEntry.id });
    const after = await probe(true);
    const off = measure(before), on = measure(after);
    const changed = on.toolResults.filter(result => result.compressed).length;
    assert.equal(changed, expectedChanged, name);
    assert.equal(pruningEvents.at(-1)?.changedResults, expectedChanged, 'UI statistics match actual request projection');
    const state = await session.send({ type: 'get_state' });
    assert.equal(state.contextPruning.changedResults, expectedChanged, 'Reconnecting clients receive the latest statistics');
    const sentTools = after.body.messages.filter(message => message.role === 'tool');
    let reloadableResults = 0;
    for (let index = 0; index < sentTools.length; index++) {
      const content = plainText(sentTools[index]);
      if (!content.includes('较早的工具结果已压缩')) continue;
      const path = content.match(/\.pi\/tmp\/(?:tool-results\/tool-result-[0-9a-f]{64}\.txt|mcp-results\/mcp-result-[0-9a-f-]{36}\.json)/)?.[0];
      assert.ok(path, 'Compressed results provide a concrete reload path');
      const saved = readFileSync(join(project, path), 'utf8');
      if (path.endsWith('.txt')) assert.equal(saved, plainText(results[index]), 'Archive retains the exact original text');
      else assert.equal(plainText(JSON.parse(saved).result), text(90000), 'Existing MCP archive retains the full untruncated output');
      const reloaded = await createReadTool(project).execute('verify-reload-' + index, { path, offset: 1, limit: 10 });
      assert.notEqual(reloaded.isError, true);
      assert.ok(plainText(reloaded).includes(saved.split(/\r?\n/)[0]), 'Saved omitted text is readable with the normal read tool');
      reloadableResults++;
    }
    assert.equal(reloadableResults, expectedChanged);
    // Compare the complete HTTP payload apart from tool content to ensure a fair pair.
    const stripToolContent = body => ({ ...body, messages: body.messages.map(message => message.role === 'tool' ? { ...message, content: '<tool content>' } : message) });
    assert.deepEqual(stripToolContent(before.body), stripToolContent(after.body), 'Paired requests must differ only in historical tool content');
    const retained = readFileSync(inner.sessionFile, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)).filter(entry => entry.type === 'message' && entry.message.role === 'toolResult');
    assert.equal(retained.length, results.length);
    assert.deepEqual(retained.map(entry => lengthOf(entry.message)), results.map(lengthOf));
    report.cases.push({ name, originalResultCount: results.length, off, on, changedResults: changed,
      savedBytes: off.requestBytes - on.requestBytes, reductionPercent: Number(((1 - on.requestBytes / off.requestBytes) * 100).toFixed(2)),
      matchedInputsExceptToolContent: true, storedHistoryUnchanged: true, reloadableResultsVerified: reloadableResults, reportedStatsVerified: true });
    await session.destroy();
  }
  report.localModelRequests = requests.length;
  report.passed = true;
} catch (error) {
  report.passed = false; report.error = error.stack ?? String(error); process.exitCode = 1;
} finally {
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  await destroyAllRpcSessions?.();
  server.closeAllConnections();
  if (server.listening) await new Promise(done => server.close(done));
  const cleanupPath = relative(resolve(temporaryBase), resolve(root));
  assert.ok(cleanupPath.startsWith('measure-pruning-') && !cleanupPath.startsWith('..') && !isAbsolute(cleanupPath));
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
console.log(JSON.stringify(report, null, 2));
