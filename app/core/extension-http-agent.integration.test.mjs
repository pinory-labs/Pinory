import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';

test('HTTP process releases its Runner while waiting for Agent, then finalizes once in a new process', { timeout: 150000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'pinory-http-agent-'));
  process.env.PINORY_HOME = join(root, 'home'); process.env.PINORY_RUNTIME_HOME = join(root, 'runtime'); process.env.PI_OFFLINE = '1';
  const { createAgentProvider } = await import('../../tests/fixtures/agent-provider.ts');
  let release; const gate = new Promise(resolve => { release = resolve; });
  const provider = await createAgentProvider(process.env.PINORY_HOME, () => gate);
  const settingsFile = join(process.env.PINORY_HOME, '.pi/settings.json');
  const settings = JSON.parse(readFileSync(settingsFile, 'utf8'));
  const disabled = directory => Object.fromEntries(readdirSync(new URL(directory, import.meta.url), { withFileTypes: true }).filter(row => row.isDirectory()).map(row => [row.name, { enabled: false }]));
  settings.apps = { entries: disabled('../../resources/apps/') };
  settings.plugins = { entries: { ...disabled('../../resources/extensions/'), 'http-agent': { enabled: true, backgroundEnabled: true } } };
  settings.retry = { enabled: false }; writeFileSync(settingsFile, JSON.stringify(settings));
  const projectDir = join(root, 'project'), pkg = join(projectDir, '.pi/extensions/http-agent'); mkdirSync(pkg, { recursive: true });
  const { writeProjectRuntimeSettings } = await import('./project-settings.ts');
  writeProjectRuntimeSettings(projectDir, { executionMode: 'host-unrestricted', approvalMode: 'trusted' });
  writeFileSync(join(projectDir, '.pi/settings.json'), JSON.stringify({
    plugins: { entries: { 'http-agent': { enabled: true, backgroundEnabled: true } } } }));
  writeFileSync(join(pkg, 'plugin.json'), JSON.stringify({ id: 'http-agent', lifecycle: 'project',
    serverApis: { business: { transport: 'http', process: { command: process.execPath, entry: './backend.mjs' } } },
    projectServices: { work: { api: 'business', mode: 'scheduled', start: '/register', run: '/run' } } }));
  writeFileSync(join(pkg, 'backend.mjs'), `
    import {createServer} from 'node:http'; import {writeFileSync} from 'node:fs'; import {join} from 'node:path';
    async function handle(q,r){let body='';for await(const c of q)body+=c;const input=JSON.parse(body||'{}');let result={};
      if(q.url==='/run'){
        const data=JSON.parse(process.env.PINORY_DATA_DIRS).default;
        if(input.continuation)writeFileSync(join(data,'result.json'),JSON.stringify({...input.continuation,pid:process.pid}));
        else {
          const response=await fetch(process.env.PINORY_HOST_URL+'/v1/call/agent.start',{method:'POST',headers:{authorization:'Bearer '+process.env.PINORY_HOST_TOKEN,'content-type':'application/json','x-pinory-context':q.headers['x-pinory-context']},
            body:JSON.stringify({text:'http-durable-test',session:{mode:'temporary'},tools:false,output:'final',background:{stepId:'reply',state:{businessId:'http-one'}}})});
          if(!response.ok)throw Error(await response.text());const {result:work}=await response.json();
          writeFileSync(join(data,'first-pid'),String(process.pid));result={waitFor:{requestId:work.id}};
        }
      }r.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(result));
    }
    const server=createServer((q,r)=>void handle(q,r).catch(e=>r.writeHead(500).end(String(e))));
    server.listen(0,'127.0.0.1',()=>console.log('PINORY_READY '+JSON.stringify({port:server.address().port})));
  `);
  const bg = await import('./extension-background.ts'), modules = await import('./extension-module-host.ts');
  const { destroyAllRpcSessions } = await import('./rpc-manager.ts'), { projectBackgroundDb } = await import('./paths.ts');
  const statuses = () => { const db = new DatabaseSync(projectBackgroundDb(projectDir), { readOnly: true });
    try { return db.prepare('SELECT state,error FROM executions').all(); } finally { db.close(); } };
  const until = async check => { const end = Date.now() + 85000; while (!await check()) { t.signal.throwIfAborted(); assert.ok(Date.now() < end, JSON.stringify(statuses())); await delay(30); } };
  try {
    await bg.startExtensionBackground();
    const { discoverExtensionResources } = await import('./extension-discovery.ts'), { agentDir } = await import('./paths.ts');
    const discovered = discoverExtensionResources({ cwd: projectDir, agentDir, kind: 'plugin', includeDisabled: true, tolerateInvalid: true }).find(row => row.manifest.id === 'http-agent');
    assert.ok(discovered?.enabled && !discovered.error, JSON.stringify(discovered));
    await bg.scheduleExtensionBackground({ projectDir, extensionId: 'http-agent', extensionKind: 'plugin' }, { serviceId: 'work', planId: 'one', dueAt: Date.now() });
    await until(() => provider.requests.length === 1 || statuses().some(row => row.state === 'failed'));
    assert.equal(provider.requests.length, 1, JSON.stringify(statuses()));
    await until(() => statuses().some(row => row.state === 'waiting'));
    const data = join(projectDir, '.pi/data/plugin.http-agent'), first = Number(readFileSync(join(data, 'first-pid'), 'utf8'));
    // Reclaim explicitly to exercise durable continuation without waiting for
    // the five-minute backend idle window (covered by process-runtime tests).
    await modules.disposeExtensionModules(pkg);
    await until(() => { const status = modules.extensionModuleStatus(pkg); return !status.instances.length && !status.retiring; });
    assert.throws(() => process.kill(first, 0), /ESRCH/);
    release(); const file = join(data, 'result.json'); await until(() => existsSync(file));
    const result = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(result.work.status, 'completed'); assert.deepEqual(result.state, { businessId: 'http-one' }); assert.notEqual(result.pid, first);
    assert.equal(provider.requests.length, 1, 'continuation must not submit another generation');
    assert.doesNotMatch(JSON.stringify(provider.requests[0]), /businessId|executionId|stepId/);
  } finally {
    release(); await bg.stopExtensionBackground(); await destroyAllRpcSessions(); await modules.disposeExtensionModules(); await provider.close();
    const { clearSecurityRuntime } = await import('./security/runtime.ts');
    clearSecurityRuntime(projectDir);
    await (await import('./security/audit.ts')).flushSecurityAuditLogs();
    (await import('./control-plane/index.ts')).closeControlPlane();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
