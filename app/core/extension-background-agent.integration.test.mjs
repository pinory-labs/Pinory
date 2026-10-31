import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
const root = mkdtempSync(join(tmpdir(), 'pinory-bg-agent-'));
process.env.PINORY_HOME = join(root, 'home');
process.env.PINORY_RUNTIME_HOME = join(root, 'runtime');
process.env.PI_OFFLINE = '1';
const { writeProjectRuntimeSettings } = await import("./project-settings.ts");
after(async () => {
  const bg=await import('./extension-background.ts'), modules=await import('./extension-module-host.ts');
  const {destroyAllRpcSessions}=await import('./rpc-manager.ts');
  await bg.stopExtensionBackground();await destroyAllRpcSessions();await modules.disposeExtensionModules();
  rmSync(root, {recursive:true,force:true,maxRetries:5,retryDelay:100});
});

test('a real accepted Agent keeps running after its scheduled Worker naturally exits and resumes in a new Worker without another model request', {timeout:150000}, async t => {
  const { createAgentProvider } = await import('../../tests/fixtures/agent-provider.ts');
  let release; const gate = new Promise(resolve => {release=resolve});
  const provider = await createAgentProvider(process.env.PINORY_HOME, () => gate);
  const settingsFile=join(process.env.PINORY_HOME,'.pi/settings.json'), settings=JSON.parse(readFileSync(settingsFile,'utf8'));
  const disabled = directory => Object.fromEntries(readdirSync(new URL(directory, import.meta.url), {withFileTypes:true}).filter(row=>row.isDirectory()).map(row=>[row.name,{enabled:false}]));
  settings.plugins={entries:{...disabled('../../resources/extensions/'),'scheduled-agent-example':{enabled:true,backgroundEnabled:true}}}; settings.apps={entries:disabled('../../resources/apps/')};
  settings.retry={enabled:false}; writeFileSync(settingsFile,JSON.stringify(settings));
  const pkg=join(process.env.PINORY_HOME,'.pi/extensions/scheduled-agent-example'), project=join(root,'project');
  cpSync(new URL('../../docs/examples/scheduled-agent-plugin/',import.meta.url),pkg,{recursive:true}); mkdirSync(join(project,'.pi'),{recursive:true});
  writeFileSync(join(project,'.pi/settings.json'),JSON.stringify({pinory:{approvalMode:'trusted'}}));
  writeProjectRuntimeSettings(project, { executionMode: 'host-unrestricted' });
  const bg=await import('./extension-background.ts'), modules=await import('./extension-module-host.ts');
  const {destroyAllRpcSessions}=await import('./rpc-manager.ts'), {projectBackgroundDb}=await import('./paths.ts');
  const until=async condition=>{const end=Date.now()+85000;while(!await condition()){t.signal.throwIfAborted();assert.ok(Date.now()<end,'scheduled Agent must make progress');await delay(30);}};
  const statuses=()=>{const db=new DatabaseSync(projectBackgroundDb(project),{readOnly:true});try{return db.prepare('SELECT state,error FROM executions').all()}finally{db.close()}};
  try {
    await bg.startExtensionBackground();
    await bg.scheduleExtensionBackground({projectDir:project,extensionId:'scheduled-agent-example',extensionKind:'plugin'},{serviceId:'work',planId:'one',dueAt:Date.now(),payload:{text:'durable-local-test'}});
    await until(()=>provider.requests.length===1 || statuses().some(row=>row.state==='failed'));
    assert.equal(provider.requests.length,1,JSON.stringify(statuses()));
    await until(()=>statuses().some(row=>row.state==='waiting'));
    const original=modules.extensionModuleStatus(pkg).instances[0];assert.ok(original);
    await until(()=>{const status=modules.extensionModuleStatus(pkg);return status.instances.length===0 && status.retiring===0});
    assert.equal(provider.requests.length,1,'waiting did not restart the accepted request');
    release();
    const resultFile=join(project,'.pi/data/plugin.scheduled-agent-example/result.json'); await until(()=>existsSync(resultFile));
    const result=JSON.parse(readFileSync(resultFile,'utf8'));assert.equal(result.work.status,'completed',JSON.stringify(result));
    assert.match(result.work.text,/fixture-reply: durable-local-test/);assert.deepEqual(result.state,{businessId:'one'});
    assert.equal(provider.requests.length,1,'continuation must never submit a duplicate model request');
    assert.notEqual(modules.extensionModuleStatus(pkg).instances[0]?.id,original.id);
    assert.doesNotMatch(JSON.stringify(provider.requests[0]),/businessId|executionId|stepId/,'scheduling metadata must stay outside the model prompt');
  } finally {release();await bg.stopExtensionBackground();await destroyAllRpcSessions();await modules.disposeExtensionModules();await provider.close();}
});

test('the bundled Tasks App suspends a scheduled Agent, frees its data lock, and finalizes the original run without repeating generation', {timeout:120000}, async t => {
  const {createAgentProvider}=await import('../../tests/fixtures/agent-provider.ts');
  let release;const gate=new Promise(resolve=>{release=resolve});const provider=await createAgentProvider(process.env.PINORY_HOME,()=>gate);
  const settingsFile=join(process.env.PINORY_HOME,'.pi/settings.json'), settings=JSON.parse(readFileSync(settingsFile,'utf8'));
  settings.apps={entries:{'pinory-tasks':{enabled:true,backgroundEnabled:true},'durable-fixture':{enabled:false}}};
  settings.retry={enabled:false};writeFileSync(settingsFile,JSON.stringify(settings));
  const project=join(root,'tasks-project');mkdirSync(join(project,'.pi'),{recursive:true});
  writeFileSync(join(project,'.pi/settings.json'),JSON.stringify({pinory:{approvalMode:'trusted'}}));
  writeProjectRuntimeSettings(project, { executionMode: 'host-unrestricted' });
  const bg=await import('./extension-background.ts'), modules=await import('./extension-module-host.ts');
  const {createExtensionHostApi}=await import('./extension-host-api.ts'),{destroyAllRpcSessions}=await import('./rpc-manager.ts');
  const {createPiTask,readPiTasksConfig}=await import('../../resources/apps/pinory-tasks/runtime/lib/task-config.ts');
  const {resourceAppsDir}=await import('./paths.ts');const pkg=join(resourceAppsDir,'pinory-tasks');
  const until=async condition=>{const end=Date.now()+45000;while(!await condition()){t.signal.throwIfAborted();assert.ok(Date.now()<end,'Tasks must continue');await delay(30)}};
  try{
    const task=createPiTask(project,{title:'Durable task',mode:'agent',prompt:'scheduled-durable-task',scheduleKind:'once',onceAt:'2020-01-01T00:00:00Z',delivery:'new-session'}).tasks.find(row=>row.title==='Durable task');
    assert.ok(task);await bg.startExtensionBackground();
    await bg.scheduleExtensionBackground({projectDir:project,extensionId:'pinory-tasks',extensionKind:'app'},{serviceId:'scheduler',planId:'project',dueAt:Date.now()});
    await until(()=>provider.requests.length===1);
    const host=createExtensionHostApi({cwd:project,extensionId:'pinory-tasks',extensionKind:'app'});
    await until(()=>modules.extensionModuleStatus(pkg).instances.every(row=>row.active===0));
    const lease=await host.locks.acquire('task-state',{wait:false});await host.locks.release(lease);
    assert.equal(readPiTasksConfig(project).runs[0].status,'queued');release();
    await until(()=>readPiTasksConfig(project).runs.some(row=>row.status==='success'));
    const result=readPiTasksConfig(project);assert.equal(result.runs.length,1);assert.match(result.runs[0].message,/fixture-reply: .*Durable task/);
    assert.equal(provider.requests.length,1);
    assert.match(JSON.stringify(provider.requests[0]),/scheduled-durable-task/);
    assert.doesNotMatch(JSON.stringify(provider.requests[0]),/executionId|stepId|agentWorkId/);
  }finally{release();await bg.stopExtensionBackground();await destroyAllRpcSessions();await modules.disposeExtensionModules();await provider.close();}
});
