import { ownerClient } from "./control-plane.mjs";
import { verificationBrowserExecutable, verificationReport } from "./context.mjs";
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync, existsSync, lstatSync, unlinkSync } from 'node:fs';
import { verificationTemp as tmpdir } from "./context.mjs";
import {join,resolve,relative} from 'node:path';
import {spawn} from 'node:child_process';
import {createServer as socketServer} from 'node:net';
import {createServer} from 'node:http';
import {build} from 'vite';
import { hostUiPlugins } from '../../scripts/host-ui-plugins.mjs';
import {chromium} from 'playwright';
const workspace=resolve(import.meta.dirname,'../..');
const reportArgument=process.argv.indexOf('--report-dir');
const reportDir=reportArgument<0?verificationReport('app-interaction-verification'):resolve(process.argv[reportArgument+1]);mkdirSync(reportDir,{recursive:true});
const directory=mkdtempSync(join(tmpdir(),'pinory-production-apps-'));
function removeVerificationDirectory(){
 const nodeModules=join(directory,'package','node_modules');
 try{if(lstatSync(nodeModules).isSymbolicLink())unlinkSync(nodeModules);}catch(error){if(error.code!=='ENOENT')throw error;}
 rmSync(directory,{recursive:true,force:true,maxRetries:30,retryDelay:250});
}
process.once('exit',()=>{try{removeVerificationDirectory();}catch(error){console.warn('Temporary app verification directory still in use:',directory,String(error));}});
process.env.PINORY_HOME=join(directory,'home');process.env.PINORY_CACHE_DIR=join(directory,'cache');mkdirSync(process.env.PINORY_HOME);
const withModel=process.argv.includes('--with-model');
if(withModel){const data=join(process.env.PINORY_HOME,'.pi');mkdirSync(data);for(const file of ['settings.json','models.json','auth.json']){const live=join(workspace,'userdata/.pi',file);if(existsSync(live))cpSync(live,join(data,file));}}
const projects=new Map(['a','b'].map(id=>{const path=join(directory,id);mkdirSync(path);writeFileSync(join(path,'note.txt'),'This is a test document.');return [id,{id,path}];}));
const {handleAppApi}=await import('../../app/server/app-api.ts');
const {upgradeAppEvents}=await import('../../app/server/app-event-bridge.ts');
const {closeControlPlane}=await import('../../app/core/control-plane/index.ts');
const {installExtensionHostApi}=await import('../../app/core/extension-host-api.ts');installExtensionHostApi();
const {appMcp,listAppViews,callAppUi,invalidateAppConnections,subscribeApp,getAppConnection}=await import('../../app/core/apps/service.ts');
const {writeProjectRuntimeSettings}=await import('../../app/core/project-settings.ts');
const {getSecurityRuntime}=await import('../../app/core/security/runtime.ts');
for(const project of projects.values()){
  // Keep this verification on the real authorization path. `smart` is the
  // production default; the model call is allowed by an explicit project
  // grant rather than by an unsupported approval mode or a test bypass.
  writeProjectRuntimeSettings(project.path,{approvalMode:'smart',executionMode:'host-unrestricted'});
  const broker=getSecurityRuntime(project.path).broker;
  broker.addGrant({effect:'allow',scope:'project',projectId:project.path,principalId:'*',capability:'net.connect',resourceKind:'network',resourcePattern:'*',reason:'App workspace verification model access'});
  broker.addGrant({effect:'allow',scope:'project',projectId:project.path,principalId:'*',capability:'net.connect',category:'network',operation:'extension.dependencies.install',reason:'Temporary App verification dependency preparation'});
}
await build({configFile:false,plugins:hostUiPlugins(),build:{outDir:join(directory,'web'),emptyOutDir:true,rollupOptions:{input:join(import.meta.dirname,'../fixtures/app-host-react.tsx'),output:{entryFileNames:'host.js',assetFileNames:'host.[ext]'}}},logLevel:'warn'});
const errors=[],expectedErrors=[],checks=[];let origin,expectedSaveConflicts=0,expectedSaveConflictViewId="",expectedSocketFailures=0;
const appSockets = new Set();
const server=createServer(async(req,res)=>{
 try {const url=new URL(req.url,origin);
  if(await handleAppApi({request:req,response:res,url,findProject:id=>projects.get(id),readBody:async req=>{const chunks=[];for await(const chunk of req)chunks.push(chunk);return JSON.parse(Buffer.concat(chunks).toString()||'{}');}}))return;
  if(url.pathname==='/'){res.writeHead(200,{'content-type':'text/html'}).end('<link rel="stylesheet" href="/host.css"><div id="root"></div><script type="module" src="/host.js"></script>');return;}
  if(url.pathname==='/favicon.ico'){res.writeHead(204).end();return;}
  if(url.pathname.includes('..'))throw Error('invalid asset');res.writeHead(200,{'content-type':url.pathname.endsWith('.css')?'text/css':'text/javascript'}).end(readFileSync(join(directory,'web',url.pathname)));
 }catch(error){
   if(res.headersSent){console.error('App verification server failed after headers:',error);res.destroy(error);}
   else res.writeHead(500).end(String(error));
 }
});
server.on('upgrade',(request,socket,head)=>{
  if(!upgradeAppEvents(request,socket,head)){socket.destroy();return;}
  appSockets.add(socket);socket.on('close',()=>appSockets.delete(socket));
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));origin='http://127.0.0.1:'+server.address().port;
let browser;
try{
const executablePath=verificationBrowserExecutable();
browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{})});const page=await browser.newPage({viewport:{width:1200,height:950}});
page.on('pageerror',error=>errors.push(error.message));page.on('console',msg=>{
 if(msg.type()!=='error')return;
 // The test deliberately drops two App WebSocket connections. Other browser
 // console errors remain failures.
 if(expectedSocketFailures>0 && msg.text().includes('/api/apps/events/ws')){
  expectedSocketFailures--;expectedErrors.push(msg.text());
  }else if(msg.text().includes('400 (Bad Request)')){
   const location=new URL(msg.location().url);
   const expectedPath=expectedSaveConflictViewId&&location.pathname==='/api/apps/view/'+expectedSaveConflictViewId+'/_api/files'&&location.searchParams.get('operation')==='text';
   if(expectedPath){expectedSaveConflicts=0;expectedErrors.push(msg.text());}
   else errors.push(msg.text()+' @ '+JSON.stringify(msg.location()));
  }
 else errors.push(msg.text());
 });
 const check=name=>{checks.push(name);console.log('PASS',name);};
const wait=async(fn)=>{for(let i=0;i<100;i++){if(await fn())return;await new Promise(done=>setTimeout(done,100));}throw Error('Timeout; '+JSON.stringify(errors));};
 await page.goto(origin);await page.waitForFunction(()=>window.fixture);
 const files=await page.evaluate(([path])=>window.fixture.open('a','pinory-files:files',path),[projects.get('a').path]);
 await wait(()=>listAppViews(projects.get('a').path).some(view=>view.tools.length>0));
 const frame=page.frames().find(frame=>frame.parentFrame());await frame.waitForSelector('.native-file-app',{timeout:12000});check('Production Files UI initializes through MCP resource and official AppBridge');
 const liveView = getAppConnection(files.token);
 liveView.expiresAt = 0;
 assert.ok((await callAppUi(projects.get('a').path,files.instanceId,'read_view_context',{})).structuredContent);
 assert.equal(getAppConnection(files.token), liveView);
 check('An attached production iframe survives a delayed connection expiry check');
 for (let attempt = 0; attempt < 2; attempt++) {
   const previousSocket = [...appSockets][0];
   assert.ok(previousSocket, 'Production App WebSocket must be attached');
   expectedSocketFailures++;
   previousSocket.destroy();
   await wait(() => [...appSockets].some(socket=>socket!==previousSocket) && liveView.uiTools.length > 0);
   assert.equal(getAppConnection(files.token), liveView);
   assert.ok((await callAppUi(projects.get('a').path,files.instanceId,'read_view_context',{})).structuredContent);
   await wait(() => page.locator('.app-host-error').count().then(count => count === 0));
   assert.equal(await frame.locator('.native-file-app').count(), 1);
   assert.equal(await page.evaluate(() => window.fixture.state.views[0].error), undefined);
 }
 check('Repeated App WebSocket loss reconnects the same iframe and restores UI tools without invalidation');
 const filesClient=await appMcp(files.token);const tools=await filesClient.listTools();assert.ok(tools.some(tool=>tool._meta?.ui?.resourceUri==='ui://pinory-files/main.html'));check('Real Files tools preserve MCP Apps metadata');
 const receipt=await callAppUi(projects.get('a').path,files.instanceId,'navigate',{path:'note.txt',type:'file'});assert.equal(receipt.structuredContent.result.status,'applied');check('Agent UI tool opens a real file and returns an applied receipt');
 await filesClient.callTool({name:'files.write',arguments:{path:'note.txt',content:'Agent updated content',expectedRevision:(await filesClient.callTool({name:'files.read',arguments:{path:'note.txt'}})).structuredContent.revision}});
 await wait(async()=> (await callAppUi(projects.get('a').path,files.instanceId,'read_view_context',{})).structuredContent.result.draft==='Agent updated content');
 check('MCP write refreshes the current clean file preview');
 await frame.getByRole('button',{name:'编辑文本',exact:true}).click();await frame.locator('textarea').first().fill('Unsaved local draft');
 const original=(await filesClient.callTool({name:'files.read',arguments:{path:'note.txt'}})).structuredContent;
 await filesClient.callTool({name:'files.write',arguments:{path:'note.txt',content:'Concurrent change',expectedRevision:original.revision}});
 await new Promise(done=>setTimeout(done,250));
 assert.equal((await callAppUi(projects.get('a').path,files.instanceId,'read_view_context',{})).structuredContent.result.draft,'Unsaved local draft');
 expectedSaveConflicts++;expectedSaveConflictViewId=files.instanceId;await frame.getByRole('button',{name:'保存',exact:true}).click();await wait(async()=> (await frame.locator('body').innerText()).includes('保存失败'));
 assert.equal(readFileSync(join(projects.get('a').path,'note.txt'),'utf8'),'Concurrent change');check('Resource updates preserve dirty draft and conflicting saves fail');
 const blocked=await callAppUi(projects.get('a').path,files.instanceId,'navigate',{path:'',type:'folder'});assert.equal(blocked.isError,true);check('UI navigation reports a real dirty-draft failure');
 const tasks=await page.evaluate(([path])=>window.fixture.open('a','pinory-tasks:tasks',path),[projects.get('a').path]);
 await wait(()=>listAppViews(projects.get('a').path).some(view=>view.instanceId===tasks.instanceId&&view.tools.length>0));
 const taskFrame=page.frames().filter(frame=>frame.parentFrame()).at(-1);await taskFrame.waitForSelector('.tasks-app',{timeout:3000}).catch(()=>{});
 const tasksClient=await appMcp(tasks.token);const created=await tasksClient.callTool({name:'tasks.manage',arguments:{action:'create-todo',text:'Subscription verified task'}});assert.ok(created.structuredContent.tasks.some(task=>task.title==='Subscription verified task'));
 await wait(async()=> (await taskFrame.locator('body').innerText()).includes('Subscription verified task'));check('Real task creation notifies and refreshes the production Tasks UI');
 const taskId=created.structuredContent.tasks.find(task=>task.title==='Subscription verified task').id;
 const selected=await callAppUi(projects.get('a').path,tasks.instanceId,'select_task',{id:taskId});assert.equal(selected.structuredContent.result.status,'applied');check('Tasks UI tool selects the actual task');
 const sessionTarget='11111111-1111-4111-8111-111111111111';
 await page.evaluate(id=>{window.fixture.state.sessionId=id;},sessionTarget);
 const scheduledDraft={title:'UI session binding',mode:'agent',prompt:'Reply in the saved session',scheduleKind:'once',onceAt:'2030-01-01T00:00:00Z',delivery:'headless'};
 const scheduled=(await tasksClient.callTool({name:'tasks.manage',arguments:{action:'create-task',draft:scheduledDraft}})).structuredContent.tasks.find(task=>task.title===scheduledDraft.title);
 await callAppUi(projects.get('a').path,tasks.instanceId,'select_task',{id:scheduled.id});
 await taskFrame.locator(`[data-task-id="${scheduled.id}"]`).getByRole('button',{name:'任务详情',exact:true}).click();
 const deliverySelect=taskFrame.locator('.task-draft-grid label').filter({hasText:'执行方式'}).locator('select');
 await deliverySelect.waitFor({timeout:12000}).catch(async error=>{
   console.error('Task draft did not open:',(await taskFrame.locator('body').innerText()).slice(0,1800));
   console.error('AppHost state:',await page.evaluate(()=>window.fixture.state.views.map(view=>({key:view.connection.definition.key,ready:view.ready,error:view.error,details:view.details}))));
   throw error;
 });
 await deliverySelect.selectOption('current-session');
 await taskFrame.getByRole('button',{name:'确认保存',exact:true}).click();
 const readScheduled=async()=> (await tasksClient.callTool({name:'tasks.read',arguments:{action:'read-config'}})).structuredContent.tasks.find(task=>task.id===scheduled.id);
 await wait(async()=> (await readScheduled()).sessionTarget?.sessionId===sessionTarget);
 assert.deepEqual((await readScheduled()).sessionTarget,{sessionId:sessionTarget,createSession:false});
 await page.evaluate(()=>{window.fixture.state.sessionId='22222222-2222-4222-8222-222222222222';});
 await taskFrame.locator(`[data-task-id="${scheduled.id}"]`).getByRole('button',{name:'任务详情',exact:true}).click();
 await taskFrame.locator('.task-draft-grid label').filter({hasText:'任务内容'}).locator('input').fill('Edited after UI session switch');
 await taskFrame.getByRole('button',{name:'确认保存',exact:true}).click();
 await wait(async()=> (await readScheduled()).title==='Edited after UI session switch');
 assert.deepEqual((await readScheduled()).sessionTarget,{sessionId:sessionTarget,createSession:false});
 check('Tasks UI saves the host session address and editing after a session switch preserves that address');
 const hostSettingsPath=join(projects.get('a').path,'.pi/settings.json');
 const originalHostSettings=readFileSync(hostSettingsPath,'utf8');
 const settingsWrite=await tasksClient.callTool({name:'tasks.manage',arguments:{action:'write-settings',heartbeat:{conditions:{daysOfWeek:[1],requireFiles:['README.md'],timeWindows:[{start:'22:00',end:'06:00'}]}}}});
 assert.notEqual(settingsWrite.isError,true,JSON.stringify(settingsWrite));
 await callAppUi(projects.get('a').path,tasks.instanceId,'select_task',{id:'heartbeat'});
 await taskFrame.locator('.task-conditions summary').click();
 await wait(()=>taskFrame.getByLabel('这些文件都存在时执行').inputValue().then(value=>value==='README.md'));
 assert.equal(await taskFrame.getByLabel('周一',{exact:true}).isChecked(),true);
 assert.equal(await taskFrame.getByLabel('开始',{exact:true}).inputValue(),'22:00');
 await taskFrame.getByLabel('周三',{exact:true}).check();
 await taskFrame.getByLabel('这些文件都存在时执行').fill('README.md\nnotes.md');
 await taskFrame.getByLabel('未满足条件时重试（秒）').fill('45');
 await taskFrame.getByRole('button',{name:'保存设置',exact:true}).click();
 await wait(()=>taskFrame.locator('.task-toolbar [role="status"]').innerText().then(value=>value==='已保存'));
 let saved=(await tasksClient.callTool({name:'tasks.read',arguments:{action:'read-config'}})).structuredContent;
 assert.deepEqual(saved.tasks.find(task=>task.id==='heartbeat').conditions.daysOfWeek,[1,3]);
 assert.deepEqual(saved.tasks.find(task=>task.id==='heartbeat').conditions.requireFiles,['README.md','notes.md']);
 assert.equal(saved.tasks.find(task=>task.id==='heartbeat').conditions.retryAfterMs,45000);
 await taskFrame.getByRole('button',{name:'刷新',exact:true}).click();
 assert.equal(await taskFrame.getByLabel('这些文件都存在时执行').inputValue(),'README.md\nnotes.md');
 check('Heartbeat conditions are edited, saved and reloaded inside the App');
 assert.equal(readFileSync(hostSettingsPath,'utf8'),originalHostSettings);
 const appSettings=JSON.parse(readFileSync(join(projects.get('a').path,'.pi/data/app.pinory-tasks/settings.json'),'utf8'));
 assert.deepEqual(appSettings.heartbeat.conditions.daysOfWeek,[1,3]);
 assert.equal('tickIntervalMs' in appSettings,false);
 check('App settings save to App-owned project data and leave host configuration unchanged');
 await page.setViewportSize({width:390,height:844});
 await page.addStyleTag({content:'#root > div > div {width:100% !important;} body {margin:0;}'});
 assert.equal(await taskFrame.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await page.screenshot({path:join(reportDir,'task-conditions-mobile.png')});
 await page.setViewportSize({width:1200,height:950});
 check('Task condition editor fits a mobile viewport');
 if(withModel)await verifyModelScenarios({files,tasks,frame,taskFrame});
 await page.evaluate(id=>window.fixture.hide(id,true),files.instanceId);assert.equal((await callAppUi(projects.get('a').path,files.instanceId,'read_view_context',{})).structuredContent.result.path,'note.txt');await page.evaluate(id=>window.fixture.hide(id,false),files.instanceId);check('Hidden Files view retains its instance and selection');
 assert.throws(()=>callAppUi(projects.get('b').path,files.instanceId,'read_view_context',{}),/project/);check('Cross-project UI tool calls are rejected');
 await page.evaluate(id=>window.fixture.close(id),tasks.instanceId);assert.throws(()=>callAppUi(projects.get('a').path,tasks.instanceId,'refresh',{}),/unavailable/);check('Closing Tasks removes its UI tools');
 await wait(()=>expectedSaveConflicts===0);
 assert.equal(errors.length,0,JSON.stringify(errors));
 await verifyCoreWithoutApps();
 await page.screenshot({path:join(reportDir,'apps.png')});
 writeFileSync(join(reportDir,'report.json'),JSON.stringify({passed:true,withModel,checks,errors,expectedErrors},null,2));
}finally{
 invalidateAppConnections();
 await (await import('../../app/core/extension-module-host.ts')).disposeExtensionModules();
 if(withModel){const {destroyAllRpcSessions}=await import('../../app/core/rpc-manager.ts');await destroyAllRpcSessions();}
 await browser?.close().catch(()=>{});
 for(const socket of appSockets)socket.destroy();
 appSockets.clear();
 server.closeAllConnections();
 await new Promise(done=>server.close(done));
 closeControlPlane();
 try{removeVerificationDirectory();}catch(error){console.warn('Temporary app verification directory still in use:',directory,String(error));}
}

async function verifyCoreWithoutApps(){
 let fetch = globalThis.fetch;
 let child;const root=directory,report={checks};
 if(!existsSync(join(workspace,'build/server/server.js')))throw Error('Build the backend before verification');
 try{  // Start the compiled Core from a package that contains no apps directory.
  const packageRoot = join(root, "package"); mkdirSync(packageRoot);
  cpSync(join(workspace, "build"), join(packageRoot, "build"), { recursive: true });
  cpSync(join(workspace, "resources"), join(packageRoot, "resources"), { recursive: true, filter: path => { const rel = relative(join(workspace, "resources"), path).replaceAll("\\", "/"); return rel !== "apps" && !rel.startsWith("apps/"); } });
  symlinkSync(join(workspace, "node_modules"), join(packageRoot, "node_modules"), "junction");
  const socket = socketServer(); await new Promise(done => socket.listen(0, "127.0.0.1", done)); const port = socket.address().port; await new Promise(done => socket.close(done));
  const coreOrigin = `http://127.0.0.1:${port}`; let log = "";
  child = spawn(process.execPath, [join(packageRoot, "build/server/server.js")], { cwd: packageRoot, windowsHide: true, env: { ...process.env, PINORY_HOME: join(packageRoot, "userdata"), PINORY_PORT: String(port), PINORY_HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", data => { log += data; }); child.stderr.on("data", data => { log += data; });
  let healthy = false;
  for (let i = 0; i < 100; i++) { try { const response = await fetch(coreOrigin + "/api/auth/status"); if (response.ok) { healthy = true; break; } } catch {} await new Promise(done => setTimeout(done, 200)); }
  assert.equal(healthy, true, log);
  fetch = await ownerClient(coreOrigin);
  const bootstrap = await (await fetch(coreOrigin + "/api/bootstrap")).json();
  const coreProject = bootstrap.projects[0];
  mkdirSync(join(coreProject.path, ".pi"), { recursive: true });
  writeFileSync(join(coreProject.path, ".pi", "settings.json"), JSON.stringify({ pinory: { approvalMode: "off" } }));
  assert.deepEqual((await (await fetch(coreOrigin + `/api/apps/catalog?projectId=${coreProject.id}`)).json()).apps, []);
  const uploaded = await (await fetch(coreOrigin + `/api/attachments?operation=upload&projectId=${coreProject.id}&name=sample.txt`, { method: "POST", headers: { "content-type": "text/plain" }, body: "Core independent attachment" })).json();
  assert.ok(uploaded.relativePath, JSON.stringify(uploaded));
  const download = await fetch(coreOrigin + `/api/attachments?operation=download&projectId=${coreProject.id}&path=${encodeURIComponent(uploaded.relativePath)}`);
  assert.equal(await download.text(), "Core independent attachment");
  report.checks.push("Compiled Core starts with all Apps removed and chat attachments still upload/download");

console.log('PASS',checks.at(-1));}
 finally{
  if(child&&child.exitCode===null){
   const waitForClose=()=>new Promise(resolveClose=>{
    const timer=setTimeout(()=>resolveClose(false),3000);
    child.once('close',()=>{clearTimeout(timer);resolveClose(true);});
   });
   child.kill();
   if(!await waitForClose()){
    child.kill('SIGKILL');
    if(!await waitForClose())console.warn('Compiled Core verification process did not close before cleanup:',child.pid);
   }
  }
 }
}

async function verifyModelScenarios({files,tasks,frame,taskFrame}){
 const {SettingsManager}=await import('@earendil-works/pi-coding-agent');
 const {collectMcpServerPlans}=await import('../../app/core/mcp-plan.ts');const {refreshMcpToolCaches}=await import('../../app/core/mcp-cache.ts');
 const cwd=projects.get('a').path,agentDir=join(process.env.PINORY_HOME,'.pi');
 const plans=await collectMcpServerPlans({cwd,agentDir,settingsManager:SettingsManager.create(cwd,agentDir)});
 const refreshed=await refreshMcpToolCaches(plans.filter(plan=>plan.extensionKind==='app'),{force:true});assert.ok(refreshed.every(item=>item.success),JSON.stringify(refreshed));
 const {readExtensionWork}=await import('../../app/core/extension-ai.ts');
 const response=await fetch(origin+'/api/apps/agent',{method:'POST',headers:{'content-type':'application/json','x-pinory-app-connection':tasks.token},body:JSON.stringify({text:'Use the task App tasks.manage MCP tool to create exactly one todo with action=create-todo and text="Model verified todo". Do not use create-draft, do not run tasks, and do not modify other files. Then report completion.'})});
 const accepted=await response.json();assert.equal(response.status,202,JSON.stringify(accepted));
 for(let i=0;i<180;i++){const work=readExtensionWork(cwd,accepted.id);if(['failed','cancelled'].includes(work.status))throw Error('Task Agent: '+work.error);if(work.status==='completed')break;if(i===179)throw Error('Agent deadline exceeded');await new Promise(done=>setTimeout(done,500));}
 const final=readExtensionWork(cwd,accepted.id);writeFileSync(join(reportDir,'agent-evidence.json'),JSON.stringify({work:final,plans:plans.filter(plan=>plan.extensionKind==='app').map(plan=>({id:plan.pluginId,tools:plan.config.tools?.map(tool=>tool.name)}))},null,2));
 await wait(async()=>(await taskFrame.locator('body').innerText()).includes('Model verified todo'));check('Real Agent creates a task through App MCP and production UI refreshes');
 await frame.getByRole('button',{name:'取消编辑',exact:true}).click();await callAppUi(cwd,files.instanceId,'refresh',{});
 await frame.getByRole('button',{name:'分析此文件',exact:true}).click();
 for(let i=0;i<180;i++){const text=await frame.locator('body').innerText();if(text.includes('分析已完成'))break;if(text.includes('分析失败')||text.includes('Error:'))throw Error(text);if(i===179)throw Error('File analysis deadline exceeded');await new Promise(done=>setTimeout(done,500));}
 check('Production Files UI sends selected-file context to a real Agent and receives completion');
 const progress=[],foreign=[];const stop=subscribeApp(files.token,event=>{if(event.type==='notification'&&event.notification.method==='notifications/progress')progress.push(event.notification);});
 const stopForeign=subscribeApp(tasks.token,event=>{if(event.type==='notification'&&event.notification.method==='notifications/progress')foreign.push(event.notification);});
 try{await frame.getByRole('button',{name:'润色',exact:true}).click();for(let i=0;i<180;i++){if((await frame.locator('body').innerText()).includes('候选已生成'))break;if(i===179)throw Error('Polish deadline exceeded');await new Promise(done=>setTimeout(done,500));}
 assert.ok(progress.length>0,'No standard progress received');assert.equal(foreign.length,0);assert.ok((await frame.locator('.files-ai-candidate').innerText()).trim());
 assert.equal(readFileSync(join(cwd,'note.txt'),'utf8'),'Concurrent change');check('Real model streams a UI candidate to the owning view without overwriting the file');
 }finally{stop();stopForeign();}
}
