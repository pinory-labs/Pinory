import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Type } from 'typebox';
import { fauxProvider, fauxAssistantMessage, fauxToolCall, type TranscriptContext } from '@earendil-works/pi-ai';
import { createAgentSessionServices, createAgentSessionFromServices, ModelRuntime, SessionManager, SettingsManager, type ExtensionAPI, type ExtensionFactory } from '@earendil-works/pi-coding-agent';
import { governedCodemodeExtension } from './governed-codemode.ts';

async function fixture(factories: ExtensionFactory[] = []) {
  const root = mkdtempSync(join(tmpdir(), 'pi-native-'));
  const cwd = join(root, 'project'), agentDir = join(root, 'agent');
  mkdirSync(cwd); mkdirSync(agentDir);
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(agentDir, 'auth.json'), allowModelNetwork: false });
  const provider = fauxProvider({ provider: 'fixture', models: [{ id: 'fixture' }], tokensPerSecond: 100000 });
  runtime.registerNativeProvider(provider.provider);
  const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
  settings.getCacheWarmingMode = () => 'off';
  const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: runtime, settingsManager: settings,
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: factories } });
  const sessions: Awaited<ReturnType<typeof createAgentSessionFromServices>>['session'][] = [];
  return { provider, async session() {
    const { session } = await createAgentSessionFromServices({ services, model: provider.getModel(), sessionManager: SessionManager.inMemory(cwd) });
    sessions.push(session); await session.bindExtensions({});
    session.setActiveToolsByName(session.getAllTools().map(tool => tool.name).filter(name => name.startsWith('fixture_') || name === 'codemode'));
    return session;
  }, async dispose() { for (const session of sessions) await session.dispose(); rmSync(root, { recursive: true, force: true }); } };
}

test('custom turns retain contributed system sections after tool execution and report native duration', async () => {
  let api!: ExtensionAPI;
  const f = await fixture([pi => {
    api = pi;
    pi.on('before_agent_start', event => {
      assert.equal(event.messageType, 'custom');
      event.systemPromptOptions.sections.fixture = 'STABLE_SECTION_20261024';
    });
    pi.registerTool({ name: 'fixture_echo', label: 'Echo', description: 'Echo', parameters: Type.Object({}),
      async execute() { return { content: [{ type: 'text', text: 'tool result' }], details: {} }; } });
  }]);
  try {
    const session = await f.session(), requests: TranscriptContext[] = [], durations: number[] = [];
    f.provider.setResponses([
      context => { requests.push(structuredClone(context)); return fauxAssistantMessage(fauxToolCall('fixture_echo', {})); },
      context => { requests.push(structuredClone(context)); return fauxAssistantMessage('done'); }
    ]);
    const settled = new Promise<void>(resolve => session.subscribe(event => {
      if (event.type === 'tool_execution_end') {
        assert.equal(event.isError, false);
        assert.equal(typeof event.durationMs, 'number');
        durations.push(event.durationMs!);
      }
      if (event.type === 'agent_settled') { assert.equal(event.aborted, false); resolve(); }
    }));
    api.sendMessage({ customType: 'fixture', content: 'Run a custom turn', display: false }, { triggerTurn: true });
    await settled;
    assert.equal(requests.length, 2);
    const systems = requests.map(ctx => ctx.messages.filter(message => message.role === 'system'));
    assert.match(JSON.stringify(systems[0]), /STABLE_SECTION_20261024/);
    assert.deepEqual(systems[1], systems[0]);
    assert.equal(durations.length, 1); assert.ok(durations[0]! >= 0);
  } finally { await f.dispose(); }
});

test('stop during asynchronous turn preparation settles as aborted without contacting the model', async () => {
  let prepared!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { prepared = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture([pi => { pi.on('before_agent_start', async () => { prepared(); await wait; }); }]);
  try {
    const session = await f.session();
    let aborted: boolean | undefined;
    session.subscribe(event => { if (event.type === 'agent_settled') aborted = event.aborted; });
    const pending = session.prompt('Never send this');
    await entered;
    assert.equal(session.isStreaming, true);
    const cancel = session.abort(); release();
    await Promise.all([pending, cancel]);
    assert.equal(aborted, true); assert.equal(f.provider.state.callCount, 0);
    assert.equal(session.isStreaming, false);
  } finally { release(); await f.dispose(); }
});

test('codemode shares the native worker limit across sessions and a cancelled waiter never runs', async () => {
  const previousLimit = process.env.PI_CODEMODE_MAX_WORKERS;
  process.env.PI_CODEMODE_MAX_WORKERS = '1';
  let started!: () => void, release!: () => void, calls = 0;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture([governedCodemodeExtension, pi => {
    pi.registerTool({ name: 'fixture_hold', label: 'Hold', description: 'Hold', parameters: Type.Object({}),
      async execute() { calls++; started(); await hold; return { content: [{ type: 'text', text: 'released' }], details: {} }; } });
  }]);
  try {
    const a = await f.session(), b = await f.session();
    a.agent.state.messages = [fauxAssistantMessage(fauxToolCall('codemode', { code: 'fixture' }, { id: 'first' }))];
    b.agent.state.messages = [fauxAssistantMessage(fauxToolCall('codemode', { code: 'fixture' }, { id: 'waiting' }))];
    const get = (session: typeof a) => session.agent.state.tools.find(tool => tool.name === 'codemode')!;
    const running = get(a).execute('first', { code: 'text(await tools.fixture_hold({}));' });
    await Promise.race([entered, running.then(result => { throw new Error(`Worker did not reach nested tool: ${JSON.stringify(result)}`); })]);
    const controller = new AbortController();
    const waiting = get(b).execute('waiting', { code: 'text(await tools.fixture_hold({}));' }, controller.signal);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(calls, 1, 'another session must wait for the shared worker slot');
    controller.abort();
    assert.match(JSON.stringify(await waiting), /aborted/);
    release(); await running;
    for (let i = 0; i < 3; i++) {
      const stop = new AbortController();
      const work = get(b).execute(`cancel-${i}`, { code: 'while(true) {}' }, stop.signal);
      setTimeout(() => stop.abort(), 50);
      assert.match(JSON.stringify(await work), /aborted/);
    }
    assert.match(JSON.stringify(await get(a).execute('resumed', { code: 'text("available");' })), /available/);
    assert.equal(calls, 1, 'the cancelled queued script must never execute');
  } finally {
    release(); await f.dispose();
    if (previousLimit === undefined) delete process.env.PI_CODEMODE_MAX_WORKERS; else process.env.PI_CODEMODE_MAX_WORKERS = previousLimit;
  }
});
