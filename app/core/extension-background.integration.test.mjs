import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';

const root = mkdtempSync(join(tmpdir(), 'pinory-bg-integration-'));
process.env.PINORY_HOME = join(root, 'home');
after(async () => {
  const { closeControlPlane } = await import('./control-plane/index.ts');
  closeControlPlane();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('real scheduled module serves two projects with isolated identity, locks and no MCP', { timeout: 30000 }, async () => {
  const pkg = join(root, 'home/.pi/apps/bg-fixture'); mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'index.html'), '<html>fixture</html>');
  writeFileSync(join(pkg, 'app.json'), JSON.stringify({ id: 'bg-fixture', lifecycle: 'project', projectServices: { work: { entry: './work.mjs', mode: 'scheduled', start: 'register', run: 'run' } }, apps: [{ id: 'main', label: 'Fixture', entry: 'index.html', connection: 'page', instanceScope: 'project' }] }));
  writeFileSync(join(pkg, 'work.mjs'), `import {writeFileSync} from 'node:fs';import {join} from 'node:path';
    export function register() {};
    export async function run({context,body}) { const host=context.pinory; const lease=await host.locks.acquire('state');
      try { const command=await host.security.runCommand({executable:process.execPath,arguments:['-e','process.stdout.write(process.cwd())'],cwd:'.'});
        await new Promise(r=>setTimeout(r,30));writeFileSync(join(host.data.default,'result.json'),JSON.stringify({cwd:process.cwd(),hostCwd:host.cwd,commandCwd:command.stdout,project:context.projectDir,payload:body.payload})); }
      finally { await host.locks.release(lease); } return {nextRunAt:null}; }`);
  const bg = await import('./extension-background.ts');
  const modules = await import('./extension-module-host.ts');
  const projects = ['a', 'b'].map(name => join(root, name)); projects.forEach(dir => mkdirSync(dir));
  for (const dir of projects) { mkdirSync(join(dir, '.pi'), {recursive:true}); writeFileSync(join(dir, '.pi/settings.json'), JSON.stringify({apps:{entries:{'bg-fixture':{backgroundEnabled:true}}}})); }
  const {writeProjectRuntimeSettings}=await import('./project-settings.ts');
  for(const dir of projects)writeProjectRuntimeSettings(dir,{approvalMode:'trusted',executionMode: 'host-unrestricted'});
  try {
    const {discoverExtensionResources} = await import('./extension-discovery.ts');
    const resource = discoverExtensionResources({cwd:projects[0],agentDir:join(root,'home/.pi'),kind:'app',includeDisabled:true}).find(r=>r.manifest.id==='bg-fixture');
    assert.ok(resource?.enabled, JSON.stringify(resource));
    await bg.startExtensionBackground();
    const disabled = join(root, 'background-disabled');
    mkdirSync(join(disabled, '.pi'), { recursive: true });
    writeFileSync(join(disabled, '.pi/settings.json'), JSON.stringify({ apps: { entries: { 'bg-fixture': { backgroundEnabled: false } } } }));
    const { getPinoryHostApi } = await import('../../resources/extension-runtime/pinory-host.ts');
    assert.deepEqual(await getPinoryHostApi('bg-fixture', disabled, 'app').background.schedule({ serviceId: 'work', planId: 'never' }),
      { scheduled: false, reasonCode: 'BACKGROUND_DISABLED' });
    assert.equal(existsSync(join(disabled, '.pi/pinory/background.sqlite')), false, 'disabled scheduling must not create a plan database');
    for (const [i, projectDir] of projects.entries()) assert.deepEqual(await bg.scheduleExtensionBackground({ projectDir, extensionId: 'bg-fixture', extensionKind: 'app' }, { serviceId: 'work', planId: 'once', dueAt: Date.now(), payload: { index: i } }), { scheduled: true });
    const files = projects.map(dir => join(dir, '.pi/data/app.bg-fixture/result.json'));
    const end = Date.now() + 15000;
    while (!files.every(existsSync)) {
      if (Date.now() >= end) {
        const { projectBackgroundDb } = await import('./paths.ts');
        const statuses = projects.flatMap(project => {
          const db = new DatabaseSync(projectBackgroundDb(project), { readOnly: true });
          try { return db.prepare('SELECT state,error FROM executions').all(); } finally { db.close(); }
        });
        assert.fail('both background jobs must execute: ' + JSON.stringify(statuses));
      }
      await delay(25);
    }
    for (const [i, file] of files.entries()) { const value=JSON.parse(readFileSync(file,'utf8'));assert.equal(value.cwd,projects[i]);assert.equal(value.hostCwd,projects[i]);assert.equal(value.commandCwd,projects[i]);assert.equal(value.project,projects[i]);assert.deepEqual(value.payload,{index:i}); }
    assert.equal(modules.extensionModuleStatus(pkg).instances.length, 2, 'each project owns its scheduled worker');
    await bg.removeExtensionBackground({ projectDir: projects[0] });
  } finally { await bg.stopExtensionBackground(); await modules.disposeExtensionModules(); }
});

test('published scheduled plugin example registers, executes and cancels without any MCP connection', { timeout: 20000 }, async () => {
  const projectDir = join(root, 'example'), packagePath = join(projectDir, '.pi/extensions/scheduled-example');
  cpSync(new URL('../../docs/public/examples/scheduled-plugin/', import.meta.url), packagePath, { recursive: true });
  writeFileSync(join(projectDir, '.pi/settings.json'), JSON.stringify({
    plugins: { entries: { 'scheduled-example': { enabled: true, backgroundEnabled: true, config: { intervalSeconds: 1 } } } } }));
  const { writeProjectRuntimeSettings } = await import('./project-settings.ts');
  writeProjectRuntimeSettings(projectDir, { executionMode: 'host-unrestricted', approvalMode: 'trusted' });
  const bg = await import('./extension-background.ts'), modules = await import('./extension-module-host.ts');
  try {
    await bg.startExtensionBackground();
    await modules.callExtensionModuleJson({ projectDir, packagePath, extensionId: 'scheduled-example', extensionKind: 'plugin',
      entry: join(packagePath, 'background.mjs'), handler: 'register', mode: 'json',
      context: { projectDir, background: true } }, {});
    const file = join(projectDir, '.pi/data/plugin.scheduled-example/example.json'), deadline = Date.now() + 10_000;
    while (!existsSync(file)) { assert.ok(Date.now() < deadline, 'documented example must run'); await delay(25); }
    const value = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(value.project, projectDir); assert.ok(value.count >= 1); assert.equal(typeof value.executionId, 'string');
    await bg.removeExtensionBackground({ projectDir });
    const previous = readFileSync(file, 'utf8'); await delay(1200); assert.equal(readFileSync(file, 'utf8'), previous);
  } finally { await bg.stopExtensionBackground(); await modules.disposeExtensionModules(); }
});

test('removing a project during registration leaves no resurrected plan or repair', { timeout: 20000 }, async t => {
  const projectDir=join(root,'registration-race'),packagePath=join(projectDir,'.pi/extensions/scheduled-example');
  cpSync(new URL('../../docs/public/examples/scheduled-plugin/',import.meta.url),packagePath,{recursive:true});
  const {writeProjectRuntimeSettings}=await import('./project-settings.ts');
  writeProjectRuntimeSettings(projectDir,{approvalMode:'trusted',executionMode:'host-unrestricted'});
  writeFileSync(join(projectDir,'.pi/settings.json'),JSON.stringify({plugins:{entries:{'scheduled-example':{enabled:true,backgroundEnabled:true}}}}));
  const bg=await import('./extension-background.ts'),{BackgroundStorage}=await import('./extension-background-storage.ts');
  const {projectBackgroundDb}=await import('./paths.ts');
  let release,entered;const gate=new Promise(resolve=>{release=resolve}),started=new Promise(resolve=>{entered=resolve});
  const original=BackgroundStorage.prototype.call;
  t.mock.method(BackgroundStorage.prototype,'call',async function(method,...args){
    if(method==='get'&&String(args[0]).includes('registration-race')){entered();await gate}
    return original.call(this,method,...args);
  });
  try{
    await bg.startExtensionBackground();
    const registering=bg.requestExtensionRegistration({projectDir,extensionId:'scheduled-example',extensionKind:'plugin'});
    await started; const removing=bg.removeExtensionBackground({projectDir}); release();
    await Promise.all([registering,removing]);
    const db=new DatabaseSync(projectBackgroundDb(projectDir),{readOnly:true});
    try{assert.equal(db.prepare('SELECT value FROM plans').all().map(row=>JSON.parse(row.value)).some(plan=>plan.projectDir===projectDir),false)}finally{db.close()}
    assert.equal((await import('./extension-module-host.ts')).extensionModuleStatus(packagePath).instances.length,0);
  }finally{release();await bg.stopExtensionBackground()}
});
