import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createServer as reservePort} from 'node:net';
import {createServer} from 'vite';
import {chromium} from 'playwright';
import {hostUiPlugins} from '../../scripts/host-ui-plugins.mjs';
import {provisionProjects} from '../fixtures/control-plane.ts';
import {ownerClient} from './control-plane.mjs';
import {isolatedEnvironment,verificationTemp,verificationBrowserExecutable} from './context.mjs';

const root=mkdtempSync(join(verificationTemp(),'pinory-app-reload-'));
const env=isolatedEnvironment(root), project=join(root,'project');
const reports=resolve('docs/research/verification/assets/runtime-audit-2026-11-10/reload');
mkdirSync(project);mkdirSync(reports,{recursive:true});
writeFileSync(join(project,'reload-proof.txt'),'Temporary file for real Files App listing verification.');
mkdirSync(join(project,'shared-original'));writeFileSync(join(project,'shared-original','source.txt'),'original');
const recipient=join(root,'recipient');mkdirSync(recipient);
await provisionProjects(env.PINORY_HOME,[{id:'reload-test',name:'重载验证',path:project,summary:'',executionMode:'host-unrestricted'},{id:'share-recipient',name:'共享接收验证',path:recipient,summary:'',executionMode:'project-isolated'}]);
const probeDir=join(project,'.pi/apps/approval-probe');mkdirSync(probeDir,{recursive:true});
writeFileSync(join(probeDir,'app.json'),JSON.stringify({id:'approval-probe',name:'临时审批验证',apps:[{id:'main',label:'临时审批验证',entry:'index.html',connection:'page',instanceScope:'project'}],serverApis:{probe:{transport:'http',entry:'probe.mjs',handler:'handle'}}}));
writeFileSync(join(probeDir,'index.html'),'<p>Temporary approval probe</p>');
writeFileSync(join(probeDir,'probe.mjs'),`export async function handle({context}) {
 const host=globalThis.__pinoryExtensionHostApi.get({extensionId:'approval-probe',cwd:context.projectDir,extensionKind:'app'});
 try { await host.security.enforceExecution({capability:'command-execute',source:'app',command:'node --version',background:false});
 context.response.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({allowed:true}));
 } catch(error) { context.response.writeHead(403,{'content-type':'application/json'}).end(JSON.stringify({error:error.message})); }
}`);
mkdirSync(join(env.PINORY_HOME,'.pi'),{recursive:true});
writeFileSync(join(env.PINORY_HOME,'.pi/settings.json'),JSON.stringify({plugins:{entries:{'pi-channels':{enabled:false},'pi-knowledge':{enabled:false},'pi-vault':{enabled:false}}}}));
const reservation=reservePort();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');
const port=reservation.address().port;await new Promise(done=>reservation.close(done));
const origin=`http://127.0.0.1:${port}`;
let child,web,browser,page,output='',opened,api,mode;
const errors=[],requests=[],checks=[];
const wait=async(fn,label)=>{const deadline=Date.now()+90000;while(!await fn()){if(Date.now()>deadline)throw Error(label+'; errors='+errors.join(' | '));await new Promise(done=>setTimeout(done,50));}};
try{
 child=spawn(process.execPath,['--experimental-strip-types',resolve('app/server/server.ts')],{env:{...env,PINORY_PORT:String(port),PINORY_HOST:'127.0.0.1',PI_OFFLINE:'1',PI_SKIP_VERSION_CHECK:'1'},windowsHide:true,stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',s=>output+=s);child.stderr.on('data',s=>output+=s);
 await wait(async()=>{try{return(await fetch(origin+'/api/auth/status')).ok;}catch{return false;}},'server startup');
 api=await ownerClient(origin);
 mode=process.argv.includes('--docker')?'project-isolated':'host-unrestricted';
 const settings=await api(origin+'/api/project-runtime-settings',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({projectId:'reload-test',executionMode:mode,approvalMode:'smart'})});
 assert.equal(settings.status,200,await settings.clone().text());
 web=await createServer({configFile:false,cacheDir:join(root,'vite-cache'),plugins:hostUiPlugins(),server:{host:'127.0.0.1',port:0,cors:false,proxy:{'/api':{target:origin,ws:true,xfwd:true}},watch:null}});await web.listen();
 const webOrigin=`http://127.0.0.1:${web.httpServer.address().port}`;
 browser=await chromium.launch({headless:true,executablePath:verificationBrowserExecutable()});
 const context=await browser.newContext({viewport:{width:1366,height:900}});await api.addBrowserSession(context);
 page=await context.newPage();page.on('pageerror',e=>errors.push(e.stack ?? e.message));
 page.on('console',message=>{if(message.type()==='error')errors.push('console: '+message.text()+' '+message.location().url);});
 page.on('requestfailed',request=>requests.push({url:new URL(request.url()).pathname,failed:request.failure()?.errorText}));
 page.on('response',r=>{if(r.url().includes('/api/apps/')||r.status()>=400)void r.text().then(body=>{requests.push({url:new URL(r.url()).pathname,status:r.status(),body:r.status()>=400?body:''});if(new URL(r.url()).pathname==='/api/apps/open'&&r.ok())opened=JSON.parse(body);}).catch(()=>{});});
 if(process.argv.includes('--broken-ui')){
  let first=true;
  await page.route('**/api/apps/open',async route=>{
   const response=await route.fetch();
   const data=await response.json();
   if(first&&response.ok()){
    first=false;
    data.startup={...data.startup,html:'<main data-broken-ui>模拟界面脚本未启动</main>'};
   }
   await route.fulfill({response,json:data});
  });
 }
 await page.goto(webOrigin,{waitUntil:'commit',timeout:120000});
 await wait(async()=>await page.getByRole('button',{name:'全部',exact:true}).count()>0,'workspace launcher ready');
 const approveInstallations=async()=>{
  const pending=await api(origin+'/api/security/approvals?projectId=reload-test').then(r=>r.json());
  for(const approval of pending.approvals){
   assert.ok(['extension.dependencies.install','runtime.download','runtime.install'].includes(approval.request.operation),'Only first-time installation may require preparation approval: '+JSON.stringify(approval));
   const panel=page.locator('.security-approval-panel:visible');
   await panel.waitFor({timeout:10000});
   const expand=panel.getByRole('button',{name:'查看',exact:true});
   if(await expand.count())await expand.click();
   await page.screenshot({path:join(reports,mode+'-prepare-approval.png')});
   const decided=page.waitForResponse(response=>response.url().includes('/api/security/approvals/')&&response.request().method()==='POST');
   await panel.getByRole('button',{name:'允许',exact:true}).click();
   assert.equal((await decided).status(),200);
   checks.push('First-time installation explicitly approved: '+approval.request.operation);
  }
 };
 for(const appName of process.argv.includes('--all')?['星环弹球','任务','文件']:[process.argv.includes('--files')?'文件':process.argv.includes('--tasks')?'任务':'星环弹球']){
 opened=undefined;
 let releaseData,dataRoute;
 if(appName!=='星环弹球'){
  const dataGate=new Promise(done=>{releaseData=done;});
  dataRoute=async route=>{await dataGate;await route.continue();};
  await page.route('**/_api/'+(appName==='任务'?'tasks':'files')+'*',dataRoute);
 }
 await page.getByRole('button',{name:'全部',exact:true}).click();
 await page.getByRole('button',{name:'打开 '+appName,exact:true}).click();
 if(appName!=='星环弹球'){
  await page.getByText('正在载入应用数据…',{exact:true}).waitFor({timeout:45000});
  const mask=await page.locator('.app-host-status').boundingBox(),host=await page.locator('.app-host:visible').boundingBox();
  assert.ok(mask&&host&&Math.abs(mask.width-host.width)<2&&Math.abs(mask.height-host.height)<2,'Loading mask covers App');
  await page.screenshot({path:join(reports,mode+'-'+appName+'-loading.png')});
  releaseData();await page.unroute('**/_api/'+(appName==='任务'?'tasks':'files')+'*',dataRoute);
 }
 if(process.argv.includes('--broken-ui')){
  await page.locator('.app-host-error').waitFor({timeout:45000});
  assert.ok((await page.locator('.app-host-error').innerText()).includes('应用启动失败'));
  assert.equal(await page.locator('.app-host-status').count(),0);
  await page.getByRole('button',{name:'查看详情',exact:true}).click();
  await page.getByText(/未在 30 秒内完成初始化/).first().waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.app-host-error').getByRole('button',{name:'重载应用',exact:true}).click();
  checks.push('Broken UI initialization times out with details and manual reload');
 }
 const warmMcp=async()=>{
  await wait(()=>Boolean(opened),'App connection captured');
  let done=false;
  const pendingResponse=api(origin+'/api/apps/mcp',{method:'POST',headers:{'content-type':'application/json','x-pinory-app-connection':opened.token},body:JSON.stringify({method:'tools/list',params:{}})}).finally(()=>{done=true;});
  await wait(async()=>{
   if(done)return true;
   await approveInstallations();
   return done;
  },appName+' MCP preparation');
  const response=await pendingResponse;
  assert.equal(response.status,200,await response.clone().text());
  checks.push(appName+' real MCP started');
 };
 if(appName!=='星环弹球'){
  const app=page.frameLocator('iframe[title="'+appName+'"]');
  const dataReady=async()=>appName==='任务'?await app.locator('.manager-detail .settings-section').count()>0:await app.getByText('reload-proof.txt',{exact:true}).count()>0;
  await wait(async()=>{if(await dataReady())return true;await approveInstallations();return false;},appName+' business data loaded');
  checks.push(appName+' business data loaded');
  if(appName==='任务'){
   await page.getByRole('button',{name:'隐藏右侧栏',exact:true}).first().click();
   const preference=await api(origin+'/api/workspace',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({projectId:'reload-test',action:'permission',source:{kind:'app',id:'approval-probe'},category:'execution',choice:'ask'})});
   assert.equal(preference.status,200,await preference.clone().text());
   const pendingProbe=api(origin+'/api/extensions/http/app/reload-test/approval-probe/probe/',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
   const panel=page.locator('.workspace-approval-overlay');
   await panel.getByRole('button',{name:'查看',exact:true}).waitFor({timeout:20000});
   assert.ok(await panel.isVisible(),'App approval visible without opening chat');
   await panel.getByRole('button',{name:'查看',exact:true}).click();
   await panel.getByText('前台操作',{exact:true}).waitFor();
   assert.equal(await page.locator('.security-approval-panel:visible').count(),1,'Only one approval surface is visible');
   await page.screenshot({path:join(reports,mode+'-app-approval.png')});
   await panel.getByRole('button',{name:'允许',exact:true}).click();
   const probe=await pendingProbe;
   assert.equal(probe.status,200,await probe.clone().text());
   await panel.waitFor({state:'detached'});
   checks.push('Real App permission is visible and can be approved');
   const askAgain=await api(origin+'/api/workspace',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({projectId:'reload-test',action:'permission',source:{kind:'app',id:'approval-probe'},category:'execution',choice:'ask'})});
   assert.equal(askAgain.status,200,await askAgain.clone().text());
   await page.getByRole('button',{name:'显示右侧栏',exact:true}).first().click();
   const deniedProbe=api(origin+'/api/extensions/http/app/reload-test/approval-probe/probe/',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
   const chatApproval=page.locator('.chat-panel .security-approval-panel:visible');
   await chatApproval.getByRole('button',{name:'查看',exact:true}).click({timeout:20000});
   assert.equal(await panel.count(),0,'Visible chat owns approval instead of a duplicate overlay');
   assert.equal(await page.locator('.security-approval-panel:visible').count(),1);
   await chatApproval.getByRole('button',{name:'不允许',exact:true}).click();
   const denied=await deniedProbe;
   assert.equal(denied.status,403,await denied.clone().text());
   await chatApproval.waitFor({state:'detached'});
   checks.push('Real App permission can be denied without execution; chat and overlay never duplicate');
  }
  await warmMcp();
  for(let iteration=0;iteration<2;iteration++){
  await app.locator('body').evaluate(body=>{body.dataset.reloadProbe='old';});
  await page.getByRole('button',{name:'应用操作',exact:true}).click();
  await page.getByRole('menuitem',{name:'重载应用',exact:true}).click();
  await wait(async()=>!await page.locator('.app-host-status').count() && await app.locator('body').getAttribute('data-reload-probe').catch(()=>'old')===null,appName+' reload replaces iframe');
  await wait(dataReady,appName+' data after reload');
  const pending=await api(origin+'/api/security/approvals?projectId=reload-test').then(r=>r.json());
  assert.deepEqual(pending.approvals,[],'Reload must not queue a metadata-refresh approval');
  checks.push(appName+' reload replaces iframe #'+(iteration+1)+' without hidden approvals');
  }
  if(appName==='文件'){
   await app.getByRole('button',{name:'管理共享位置…',exact:true}).click();
   const shares=page.getByRole('dialog',{name:'共享文件与文件夹',exact:true});
   await shares.getByRole('button',{name:'共享文件或文件夹',exact:true}).waitFor();
   await shares.getByRole('button',{name:'共享文件或文件夹',exact:true}).click();
   await shares.getByLabel('名称',{exact:true}).fill('UI original share');
   await shares.getByLabel('原件位置',{exact:true}).fill('shared-original');
   await shares.locator('label').filter({hasText:'共享接收验证'}).getByRole('checkbox').check();
   await shares.getByLabel('共享接收验证访问权限',{exact:true}).selectOption('edit');
   await shares.getByRole('button',{name:'保存',exact:true}).click();
   await shares.getByText('UI original share',{exact:true}).waitFor();
   const sources=await api(origin+'/api/file-sources?projectId=share-recipient').then(r=>r.json());
   assert.equal(sources.sources.length,1);assert.equal(sources.sources[0].owned,false);assert.equal(sources.sources[0].access,'edit');
   assert.ok(sources.sources[0].path.startsWith('pinory-share://'));
   checks.push('Files UI creates original share; recipient receives editable stable reference');
   await page.screenshot({path:join(reports,mode+'-files-shares.png')});
   await shares.getByRole('button',{name:'完成',exact:true}).click();
   await shares.waitFor({state:'detached'});
   checks.push('Files App retains the shared-folder management entry');
   if(!await page.getByRole('button',{name:'项目菜单',exact:true}).isVisible().catch(()=>false))
    await page.getByRole('button',{name:'显示侧边栏',exact:true}).first().click();
   await page.getByRole('button',{name:'项目菜单',exact:true}).click();
   await page.locator('.project-menu-item').filter({hasText:'共享接收验证'}).click();
   const recipientFiles=page.getByRole('button',{name:'打开 文件',exact:true});
   await wait(async()=>{
    if(await recipientFiles.isVisible().catch(()=>false))return true;
    const all=page.getByRole('button',{name:'全部',exact:true});
    if(await all.isVisible().catch(()=>false))await all.click();
    return false;
   },'Receiving project application list ready');
   await recipientFiles.click();
   await page.locator('iframe[title="文件"]').waitFor({timeout:45000});
   await wait(async()=>{
    const pending=await api(origin+'/api/security/approvals?projectId=share-recipient').then(r=>r.json());
    for(const item of pending.approvals){
     assert.ok(['extension.dependencies.install','runtime.download','runtime.install'].includes(item.request.operation));
     const allowed=await api(origin+'/api/security/approvals/'+encodeURIComponent(item.id),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({projectId:'share-recipient',action:'approve',scope:'project'})});
     assert.equal(allowed.status,200,await allowed.clone().text());
    }
    return !await page.locator('.app-host-status').count()&&await app.getByRole('button',{name:'UI original share',exact:true}).count().catch(()=>0)>0;
   },'Recipient Files App exposes incoming share');
   await app.getByRole('button',{name:'UI original share',exact:true}).click();
   await app.getByText('source.txt',{exact:true}).waitFor();
   await app.getByText('source.txt',{exact:true}).dblclick();
   const openWith=page.getByRole('dialog',{name:'打开方式',exact:true});
   await openWith.getByRole('button',{name:'文件',exact:true}).click();
   await openWith.waitFor({state:'detached'});
   await app.getByRole('button',{name:'编辑文本',exact:true}).click();
   await app.locator('textarea.preview-editor').fill('Updated through receiving File App');
   await app.getByRole('button',{name:'保存',exact:true}).click();
   await wait(()=>readFileSync(join(project,'shared-original/source.txt'),'utf8')==='Updated through receiving File App','File App edits source directly');
   await app.getByText('已保存 source.txt。',{exact:true}).waitFor();
   await app.locator('textarea.preview-editor').waitFor({state:'detached'});
   await app.locator('.file-workspace-status').filter({hasText:'加载中...'}).waitFor({state:'detached'});
   checks.push('Receiving real File App lists share and edits original source directly');
   await page.screenshot({path:join(reports,mode+'-files-receiver.png')});

   await page.setViewportSize({width:390,height:844});await page.screenshot({path:join(reports,mode+'-mobile.png')});
  }
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,mode,checks,requests}));
  process.exitCode=0;
 }else{
 const frame=page.frameLocator('iframe[title="星环弹球"]');
 await wait(async()=>await frame.locator('.game-shell').getAttribute('data-connected').catch(()=>null)==='true','Starbreaker connected');
 checks.push('Starbreaker connects');
 await warmMcp();
 await frame.getByRole('button',{name:'开始游戏',exact:true}).click();
 await wait(async()=>await frame.locator('.game-shell').getAttribute('data-phase')==='playing','Starbreaker playable');
 checks.push('Starbreaker plays');
 if(process.argv.includes('--idle')){
  // Close the page, let both the MCP lease and module Worker expire, then open
  // again before reload. This exercises the user's actual failure sequence.
  await page.getByRole('button',{name:'应用操作',exact:true}).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'关闭 星环弹球',exact:true}).click();
  for(let elapsed=0;elapsed<(process.argv.includes("--fast-idle")?0:360);elapsed+=30){console.log('idle wait '+elapsed+'s');await new Promise(done=>setTimeout(done,30000));}
  await page.screenshot({path:join(reports,mode+'-after-idle.png')});
  const openButton=page.getByRole('button',{name:'打开 星环弹球',exact:true});
  if(!await openButton.isVisible().catch(()=>false)){
   const sidebar=page.getByRole('button',{name:'显示侧边栏',exact:true});
   if(await sidebar.isVisible().catch(()=>false))await sidebar.click();
   const all=page.getByRole('button',{name:'全部',exact:true});
   if(await all.isVisible().catch(()=>false))await all.click();
  }
  await openButton.click();
  await wait(async()=>await frame.locator('.game-shell').getAttribute('data-connected').catch(()=>null)==='true','Starbreaker reopens after idle');
  await warmMcp();
  checks.push('Reopened after actual six-minute Worker retirement');
 }

 await frame.locator('body').evaluate(body=>{body.dataset.reloadProbe='old';});
 await page.getByRole('button',{name:'应用操作',exact:true}).click();
 await page.getByRole('menuitem',{name:'重载应用',exact:true}).click();
 await wait(async()=>!await page.locator('.app-host-status').count(),'reload finishes');
 await wait(async()=>await frame.locator('body').getAttribute('data-reload-probe').catch(()=>'old')===null,'Starbreaker reload replaces iframe');
 await wait(async()=>await frame.locator('.game-shell').getAttribute('data-connected').catch(()=>null)==='true','Starbreaker reconnects');
 assert.deepEqual(errors,[]);
 checks.push('Reload reconnects');
 }
 writeFileSync(join(reports,mode+'-'+appName+(process.argv.includes('--broken-ui')?'-broken-ui':'')+'.json'),JSON.stringify({passed:true,mode,checks,errors,requests},null,2));
 console.log(JSON.stringify({passed:true,mode,checks}));
 if(process.argv.includes('--all')&&appName!=='文件'){
  await page.close();
  page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.stack ?? e.message));
  page.on('console',message=>{if(message.type()==='error')errors.push('console: '+message.text()+' '+message.location().url);});
  page.on('requestfailed',request=>requests.push({url:new URL(request.url()).pathname,failed:request.failure()?.errorText}));
  page.on('response',r=>{if(r.url().includes('/api/apps/')||r.status()>=400)void r.text().then(body=>{requests.push({url:new URL(r.url()).pathname,status:r.status(),body:r.status()>=400?body:''});if(new URL(r.url()).pathname==='/api/apps/open'&&r.ok())opened=JSON.parse(body);}).catch(()=>{});});
  await page.goto(webOrigin,{waitUntil:'commit',timeout:120000});
  await wait(async()=>await page.getByRole('button',{name:'全部',exact:true}).count()>0,'workspace launcher ready for next App');
 }
 }
}catch(error){
 const state=await page?.evaluate(()=>({text:document.body.innerText,frames:[...document.querySelectorAll('iframe')].map(f=>({title:f.title,srcdocLength:f.srcdoc.length}))})).catch(()=>null);
 const frameText=await Promise.all((page?.frames()??[]).slice(1).map(frame=>frame.locator('body').innerText().catch(()=>'')));
 writeFileSync(join(reports,'failure.json'),JSON.stringify({error:String(error.stack),errors,requests,checks,state,frameText,output:output.slice(-12000)},null,2));
 await page?.screenshot({path:join(reports,'failure.png')}).catch(()=>{});throw error;
}finally{
 await browser?.close();
 if(api&&child&&child.exitCode===null){
  // Project management requires a local-mode permission project, including in QA.
  await api(origin+'/api/project-runtime-settings',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({projectId:'reload-test',executionMode:'host-unrestricted'})});
  // The harness removes its own temporary root below. KeepData avoids asking
  // the product to erase a test path inside the installation's runtime home.
  const results=[];
  for(const id of ['share-recipient','reload-test']){
   const cleanup=await api(origin+'/api/project-delete',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({projectId:id,permissionProjectId:'reload-test',mode:'keepData'})}).catch(error=>({ok:false,status:0,text:async()=>String(error)}));
   results.push({projectId:id,status:cleanup.status,body:cleanup.ok?'':await cleanup.text().catch(()=>'')});
   if(!cleanup.ok){console.error('Temporary project cleanup failed',JSON.stringify(results.at(-1)));process.exitCode=1;}
  }
  const details={results,project};
  writeFileSync(join(reports,mode+'-cleanup.json'),JSON.stringify(details,null,2));
 }
 await web?.close();
 if(child&&child.exitCode===null){child.kill();await once(child,'exit');}
 rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}

