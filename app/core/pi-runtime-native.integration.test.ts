import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fauxProvider, fauxAssistantMessage, fauxToolCall, type TranscriptContext } from '@earendil-works/pi-ai';
import { createAgentSessionServices, createAgentSessionFromServices, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { bindPackagePiRuntime } from './pi-runtime-bridge.ts';
import { PiRuntimeOwner } from './pi-runtime-owner.ts';
import { AgentSessionWrapper, startRpcSession } from './rpc-manager.ts';
import type { AgentSessionLike } from './pi-types.ts';
import { findExtensionResource } from './extension-index.ts';
import { agentDir } from './paths.ts';
import { writeProjectRuntimeSettings } from './project-settings.ts';
import { setSourcePermission } from './security/permission-settings.ts';
import { addProject, deleteProject } from './project-store.ts';
import { defaultProjectAgentId, updateProjectAgent } from './project-agents.ts';
import { terminateExtensionChildTree } from './security/extension-child-processes.ts';
import { withProjectAgent } from './agent-context.ts';
import { clearSecurityRuntime } from './security/runtime.ts';
import { flushSecurityAuditLogs } from './security/audit.ts';

for (const shutdownMode of ['normal', 'package-hang', 'native-hang']) test('native Pi owns Worker callback ordering, context aggregation and prompt state across tool turns: '
  + shutdownMode, { timeout: 120_000 }, async () => {
  const stalledShutdown = shutdownMode === 'package-hang', blockedBeforePackage = shutdownMode === 'native-hang';
  const owner = new PiRuntimeOwner();
  const root = mkdtempSync(join(tmpdir(), 'pinory-pi-native-worker-'));
  const registered = addProject(root), agentId = defaultProjectAgentId(root), packagePath = join(root, '.pi/extensions/pi-native-fixture');
  const identity = { projectDir: root, projectId: registered.id, agentId };
  mkdirSync(packagePath, { recursive: true });
  writeProjectRuntimeSettings(root, { executionMode: 'host-unrestricted', approvalMode: 'trusted' });
  setSourcePermission(root, { kind: 'plugin', id: 'pi-native-fixture' }, 'agent-use', 'allow');
  writeFileSync(join(root, '.pi/settings.json'), JSON.stringify({ plugins: { entries: { 'pi-native-fixture': { enabled: true } } } }));
  writeFileSync(join(packagePath, 'plugin.json'), JSON.stringify({ id: 'pi-native-fixture', name: 'Fixture', runtimeEntries: ['./index.mjs'] }));
  writeFileSync(join(packagePath, 'index.mjs'), String.raw`
    import { appendFileSync } from 'node:fs';
    import { join } from 'node:path';
    export default function(pi) {
      function trace(ctx, data) { appendFileSync(join(ctx.cwd, 'trace.jsonl'), JSON.stringify(data) + '\n'); }
      pi.on('before_agent_start', (event, ctx) => {
        trace(ctx, { type: 'before-first', sessionId: ctx.sessionManager.getSessionId() });
        event.systemPromptOptions.sections.worker = 'STABLE_NATIVE_WORKER_SECTION';
      });
      pi.on('before_agent_start', (event, ctx) => {
        trace(ctx, { type: 'before-second', firstVisible: event.systemPrompt.includes('STABLE_NATIVE_WORKER_SECTION') });
        return { message: { customType: 'fixture', content: 'WORKER_NATIVE_CONTEXT', display: false } };
      });
      pi.on('context', (event, ctx) => {
        trace(ctx, { type: 'context-first', count: event.messages.length });
        return { messages: [...event.messages, { role: 'user', content: [{ type: 'text', text: 'CONTEXT_AGGREGATION' }], timestamp: 0 }] };
      });
      pi.on('context', (event, ctx) => {
        trace(ctx, { type: 'context-second', firstVisible: JSON.stringify(event.messages).includes('CONTEXT_AGGREGATION') });
        return { messages: event.messages };
      });
      pi.registerTool({ name: 'fixture_echo', label: 'Echo', description: 'Echo', parameters: { type: 'object', properties: {} },
        async execute(_id, _args, _signal, onUpdate, ctx) {
          trace(ctx, { type: 'tool', sessionId: ctx.sessionManager.getSessionId(), pid: process.pid });
          onUpdate?.({ content: [{ type: 'text', text: 'working' }], details: {} });
          return { content: [{ type: 'text', text: 'done' }], details: {} };
        }
      });
      pi.on('agent_settled', (_event, ctx) => trace(ctx, { type: 'settled' }));
      pi.on('session_shutdown', async (event, ctx) => {
        trace(ctx, { type: 'shutdown', reason: event.reason });
        if (${stalledShutdown}) await new Promise(() => {});
      });
      pi.on('session_shutdown', (_event, ctx) => trace(ctx, { type: 'shutdown-second' }));
    }
  `);
  const resource = findExtensionResource({ cwd: root, agentDir, kind: 'plugin', id: 'pi-native-fixture' });
  assert.ok(resource?.enabled && !resource.error, resource?.error);
  let session: Awaited<ReturnType<typeof createAgentSessionFromServices>>['session'] | undefined;
  const closeSession = async () => {
    if (!session) { await owner.dispose(); return; }
    const closing = session;
    try { await withProjectAgent(identity, () => new AgentSessionWrapper(closing as AgentSessionLike, undefined, owner).destroy()); }
    finally { session = undefined; }
  };
  try {
    const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(root, 'auth.json'), allowModelNetwork: false });
    const provider = fauxProvider({ provider: 'fixture', models: [{ id: 'fixture' }], tokensPerSecond: 100000 });
    runtime.registerNativeProvider(provider.provider);
    const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
    settings.getCacheWarmingMode = () => 'off';
    const services = await withProjectAgent(identity, () => createAgentSessionServices({ cwd: root, agentDir,
      modelRuntime: runtime, settingsManager: settings, resourceLoaderOptions: {
        noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
        extensionFactories: [pi => {
          if (blockedBeforePackage) pi.on('session_shutdown', () => new Promise(() => {}));
          return bindPackagePiRuntime(pi, { cwd: root, resource, localModule: true, owner });
        }]
      } }));
    ({ session } = await withProjectAgent(identity, () => createAgentSessionFromServices({ services, model: provider.getModel(),
      sessionManager: SessionManager.inMemory(root) })));
    const extensionErrors: unknown[] = [];
    await withProjectAgent(identity, () => session!.bindExtensions({ onError: error => extensionErrors.push(error) }));
    session.setActiveToolsByName(['fixture_echo']);
    const requests: TranscriptContext[] = [];
    provider.setResponses([
      context => { requests.push(structuredClone(context)); return fauxAssistantMessage(fauxToolCall('fixture_echo', {})); },
      context => { requests.push(structuredClone(context)); return fauxAssistantMessage('finished'); }
    ]);
    await withProjectAgent(identity, () => session!.prompt('Use fixture_echo'));
    assert.deepEqual(extensionErrors, []);
    assert.equal(provider.state.callCount, 2, 'callbacks must not add model requests');
    assert.equal(requests.length, 2);
    const systems = requests.map(context => context.messages.filter(message => message.role === 'system'));
    assert.match(JSON.stringify(systems[0]), /STABLE_NATIVE_WORKER_SECTION/);
    assert.deepEqual(systems[1], systems[0], 'the tool loop retains the exact contributed system state');
    assert.match(JSON.stringify(requests[0]), /WORKER_NATIVE_CONTEXT/);
    const trace = readFileSync(join(root, 'trace.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(trace.map(item => item.type), ['before-first', 'before-second', 'context-first', 'context-second', 'tool', 'context-first', 'context-second', 'settled']);
    assert.ok(trace.filter(item => item.type.endsWith('-second')).every(item => item.firstVisible));
    assert.ok(trace.filter(item => item.sessionId).every(item => item.sessionId === session!.sessionManager.getSessionId()));
    const workerPid = trace.find(item => item.type === 'tool').pid;
    assert.ok(Number.isSafeInteger(workerPid) && workerPid !== process.pid);
    const closingStartedAt = performance.now();
    if (blockedBeforePackage) await assert.rejects(closeSession(), /Pi session shutdown exceeded/);
    else await closeSession();
    const shutdownTrace = readFileSync(join(root, 'trace.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(shutdownTrace.slice(trace.length).map(item => item.type), blockedBeforePackage ? [] : stalledShutdown ? ['shutdown'] : ['shutdown', 'shutdown-second']);
    assert.ok(performance.now() - closingStartedAt < 10_000, 'shutdown must not wait for the generic 120-second RPC timeout');
    assert.throws(() => process.kill(workerPid, 0), { code: 'ESRCH' }, 'the package project process must actually exit');
    assert.equal(extensionErrors.length, stalledShutdown ? 2 : 0);
  } finally {
    try { await closeSession(); await flushSecurityAuditLogs(); }
    finally { clearSecurityRuntime(root); deleteProject(registered.id, 'keepData'); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  }
});

test('failed session construction reaps package Workers already started by the real resource loader', { timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'pinory-pi-startup-failure-'));
  const project = addProject(root), agentId = defaultProjectAgentId(root);
  const packagePath = join(root, '.pi/extensions/pi-startup-fixture'), pidFile = join(root, 'worker-pid.txt');
  mkdirSync(packagePath, { recursive: true });
  writeProjectRuntimeSettings(root, { executionMode: 'host-unrestricted', approvalMode: 'trusted' });
  writeFileSync(join(root, '.pi/settings.json'), JSON.stringify({ plugins: { entries: { 'pi-startup-fixture': { enabled: true } } } }));
  writeFileSync(join(packagePath, 'plugin.json'), JSON.stringify({ id: 'pi-startup-fixture', name: 'Fixture', runtimeEntries: ['./index.mjs'] }));
  writeFileSync(join(packagePath, 'index.mjs'), [
    "import { writeFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    "export default function() { writeFileSync(join(process.cwd(), 'worker-pid.txt'), String(process.pid)); }"
  ].join(String.fromCharCode(10)));
  updateProjectAgent(root, agentId, { model: { mode: 'select', provider: 'pinory-nonexistent-fixture', modelId: 'missing' },
    extensions: { mode: 'select', extensionIds: ['plugin:pi-startup-fixture'] } });
  try {
    await assert.rejects(startRpcSession('startup-failure', '', root, undefined, { agentId }), /Agent 指定的模型不可用/);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    assert.ok(Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid, 'the package really started before the failure');
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'session startup failure must reap the real project process');
  } finally {
    // Also clean this test's own process if an assertion exposes a regression.
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, 'utf8'));
      if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid) {
        try { process.kill(pid, 0); await terminateExtensionChildTree(pid); } catch {}
      }
    }
    await flushSecurityAuditLogs(); clearSecurityRuntime(root); deleteProject(project.id, 'keepData');
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
