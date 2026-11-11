import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {spawn,execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,createWriteStream,readdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isolatedEnvironment,verificationBrowserExecutable,verificationTemp,verificationReport} from './context.mjs';
import {preview} from 'vite';
import {chromium} from 'playwright';
import {permissionSettings} from '../../app/shared/permission-settings.ts';
const installation=fileURLToPath(new URL('../../',import.meta.url));
const out=process.env.PINORY_PERMISSION_SCREENSHOT_DIR??verificationReport('ios-permissions');mkdirSync(out,{recursive:true});
const uiDir=process.env.PINORY_PERMISSION_UI_DIR??join(installation,'dist');
const root=mkdtempSync(join(verificationTemp(),'privacy-ui-'));
const reservation=createServer();
await new Promise(resolve=>reservation.listen(0,'127.0.0.1',resolve));
const coreOrigin=`http://127.0.0.1:${reservation.address().port}`;
const corePort=String(reservation.address().port);
await new Promise(resolve=>reservation.close(resolve));
const environment={...isolatedEnvironment(root),PINORY_PORT:corePort,PINORY_HOST:'127.0.0.1',PI_OFFLINE:'1',PI_SKIP_VERSION_CHECK:'1'};
Object.assign(process.env,environment);
const home=environment.PINORY_HOME;mkdirSync(join(home,'.pi'),{recursive:true});
const off=folder=>Object.fromEntries(readdirSync(join(installation,folder),{withFileTypes:true}).filter(e=>e.isDirectory()).map(e=>[e.name,{enabled:false}]));
writeFileSync(join(home,'.pi/settings.json'),JSON.stringify({plugins:{entries:off('resources/extensions')},apps:{entries:off('resources/apps')}}));
const {addProject}=await import(new URL('../../app/core/project-store.ts',import.meta.url).href);
const {writeProjectRuntimeSettings}=await import(new URL('../../app/core/project-settings.ts',import.meta.url).href);
const {setSourcePermission}=await import(new URL('../../app/core/security/permission-settings.ts',import.meta.url).href);
const {getSecurityRuntime}=await import(new URL('../../app/core/security/runtime.ts',import.meta.url).href);
const {createSystemPrincipal}=await import(new URL('../../app/core/security/broker.ts',import.meta.url).href);
const path=join(root,'Privacy project');mkdirSync(path);execFileSync('git',['init',path],{windowsHide:true,stdio:'ignore'});
const project=addProject(path);writeProjectRuntimeSettings(path,{approvalMode:'trusted',executionMode: 'project-isolated'});
const recipientPath=join(root,'Recipient project');mkdirSync(recipientPath);execFileSync('git',['init',recipientPath],{windowsHide:true,stdio:'ignore'});
addProject(recipientPath);writeProjectRuntimeSettings(recipientPath,{approvalMode:'trusted',executionMode:'project-isolated'});
mkdirSync(join(path,'Shared folder'));
const plugin={kind:'plugin',id:'privacy-fixture'},app={kind:'app',id:'pinory-files'};
const install=join(path,'.pi/extensions/privacy-fixture');mkdirSync(install,{recursive:true});
writeFileSync(join(install,'plugin.json'),JSON.stringify({id:plugin.id,name:'权限测试插件',version:'1.0.0',runtimeEntries:['./index.ts'],configPanel:{entry:'./panel.html',height:180},configSchema:{type:'object',properties:{note:{type:'string',default:''}}},uiHints:{note:{label:'测试配置'}}}));
writeFileSync(join(install,'index.ts'),'export default function() {}');
writeFileSync(join(install,'panel.html'),'<!doctype html><html><meta charset="utf-8"><label>面板草稿<input aria-label="面板草稿"></label></html>');
const projectSettingsPath=join(path,'.pi/settings.json');writeFileSync(projectSettingsPath,JSON.stringify({...JSON.parse(readFileSync(projectSettingsPath,'utf8')),plugins:{entries:{[plugin.id]:{enabled:true}}}}));
setSourcePermission(path,plugin,'network','ask');setSourcePermission(path,app,'agent-cooperation','allow');
const runtime=getSecurityRuntime(path);
await runtime.approvals.request({capability:'net.connect',operation:'privacy.test',interactive:false,
 principal:createSystemPrincipal({projectId:path,projectPath:path,taskId:'privacy-test-task',chain:[plugin]}),
 resource:{kind:'network',host:'example.invalid'}},100,undefined,false);
const stream=createWriteStream(out+'/ios-permissions-server.log');
const backend=spawn(process.execPath,[join(installation,'app/server/server.ts')],{cwd:installation,env:environment,stdio:['ignore','pipe','pipe']});
backend.stdout.pipe(stream,{end:false});backend.stderr.pipe(stream,{end:false});
let server,browser,page;
const report={root,projectId:project.id,checks:[],errors:[],requests:[]};
try{
 const origin=coreOrigin;let healthy=false;
 for(let i=0;i<200;i++){try{if((await fetch(origin+'/api/auth/status')).ok){healthy=true;break;}}catch{}if(i===199)throw new Error('Backend startup timeout');await new Promise(r=>setTimeout(r,100));}
 assert.equal(healthy,true,'Temporary Core did not become healthy');
 const setup=await fetch(origin+'/api/auth/setup',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'permission-test-owner',password:'temporary test password'})});
 assert.equal(setup.status,200,`Temporary owner setup failed: ${await setup.text()}`);
 const cookie=setup.headers.get('set-cookie')?.split(';',1)[0];
 assert.ok(cookie,'Temporary owner setup did not issue a session cookie');
 const [cookieName,cookieValue]=cookie.split('=',2);
 assert.equal((await fetch(origin+'/api/projects',{headers:{cookie}})).status,200,'Authenticated projects API did not respond');
 server=await preview({configFile:false,root:installation,build:{outDir:uiDir},preview:{cors:false,host:'127.0.0.1',port:0,strictPort:true,proxy:{'/api':{target:coreOrigin,ws:true}}}});
 const browserExecutable=verificationBrowserExecutable();
 const uiOrigin=`http://127.0.0.1:${server.httpServer.address().port}`;
 browser=await chromium.launch({...(browserExecutable?{executablePath:browserExecutable}:{}),headless:true,args:['--no-first-run','--disable-background-networking']});
 for(const width of [1024,390,320]){
  const context=await browser.newContext({viewport:{width,height:900},...(width<737?{isMobile:true,hasTouch:true}:{})});
  await context.addCookies([{url:uiOrigin,name:cookieName,value:cookieValue}]);page=await context.newPage();
  await page.addInitScript(id=>{if(window===window.top)localStorage.setItem('pinory.activeProjectId',id);},project.id);
  page.on('pageerror',e=>report.errors.push(String(e)));page.on('request',r=>{if(/\/mcp(?:[/?]|$)/.test(r.url()))report.requests.push(r.url());});
  await page.goto(uiOrigin);await page.waitForSelector('textarea',{timeout:45000});
  async function sidebar(){const nav=page.locator('.sidebar-footer');if(!await nav.isVisible())await page.locator('button[title="显示侧边栏"]').click();}
  async function settings(){await sidebar();await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'通用',exact:true}).click();await page.getByRole('region',{name:'通用',exact:true}).waitFor();assert.equal(await page.locator('.privacy-category').count(),0);}
  async function privacy(){await settings();await page.getByRole('navigation',{name:'设置页面导航'}).getByRole('button',{name:'权限',exact:true}).click();await page.locator('.privacy-category').first().waitFor();assert.equal(await page.locator('.privacy-category[data-permission=files]').count(),0);assert.equal(await page.locator('.file-association-settings').count(),0);}
  async function extensions(tab){await sidebar();await page.locator('.sidebar-footer').getByRole('button',{name:'扩展',exact:true}).click();await page.getByRole('navigation',{name:'扩展分类'}).getByRole('button',{name:tab,exact:true}).click();}
  async function close(){await page.keyboard.press('Escape');if(await page.locator('.settings-page[inert]').count())await page.getByRole('button',{name:'放弃并离开',exact:true}).click();await page.locator('.settings-page').waitFor({state:'detached',timeout:5000});}
  async function checkSwitch(name,value){await page.getByRole('switch',{name,exact:true}).waitFor();await page.waitForFunction(({name,value})=>{const b=[...document.querySelectorAll('[role="switch"]')].find(b=>b.getAttribute('aria-label')===name);return b?.getAttribute('aria-checked')===String(value)&&!b.disabled&&b.getAttribute('aria-disabled')!=='true';},{name,value});return page.getByRole('switch',{name,exact:true});}
  async function delayedRefresh(pattern,patch){
   const gate=Promise.withResolvers();
   const handler=async route=>{const response=await route.fetch();const data=await response.json();await gate.promise;await route.fulfill({response,json:patch(data)});};
   await page.route(pattern,handler);
   return {release:()=>gate.resolve(),stop:()=>page.unroute(pattern,handler)};
  }
  const url=new URL('/api/workspace?projectId='+project.id,uiOrigin).href;
  if(width===1024){
   // The real host route derives the source from a persisted background request.
   await privacy();await page.locator('.permissions-manager .approval-notice').getByRole('button',{name:'查看',exact:true}).click();
   assert.equal(await page.getByLabel('允许范围',{exact:true}).count(),0);
   const decision=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().includes('/api/security/approvals/'));
   await page.locator('.security-approval-card').getByRole('button',{name:'允许',exact:true}).click();
   const response=await decision;assert.equal(response.status(),200);assert.equal(response.request().postDataJSON().remember,true);
   await page.locator('.security-approval-card').waitFor({state:'detached'});
   const authorized=await(await page.request.get(url)).json();assert.equal(authorized.sources.find(s=>s.source.id===plugin.id).permissions.find(p=>p.category==='network').allowed,true);
   await page.locator('.privacy-category').filter({hasText:'调用在线服务'}).first().click();
   await page.waitForFunction(()=>document.activeElement?.classList.contains('privacy-back'));
   await checkSwitch('权限测试插件 · 调用在线服务',true);
   report.checks.push({firstRequestAllowsPersistently:true,noScopeDropdownForExtensions:true});await close();
  }
  await privacy();assert.equal(await page.locator('.privacy-category').count(),permissionSettings.length);
  if(width===1024){
   await page.getByRole('button',{name:'添加共享',exact:true}).click();
   const shareDialog=page.getByRole('dialog',{name:'添加共享'});
   await shareDialog.getByLabel('名称').fill('UI shared folder');
   await shareDialog.getByRole('button',{name:'选择服务器位置',exact:true}).click();
   const sharedFolder=page.locator('.access-browser > button').filter({hasText:'Shared folder'});await sharedFolder.waitFor();await sharedFolder.click();
   await shareDialog.getByRole('button',{name:'使用此文件夹',exact:true}).click();
   const recipientRow=shareDialog.locator('.access-share-participant').filter({hasText:'Recipient project'});
   await recipientRow.locator('input[type=checkbox]').check();await recipientRow.locator('select').selectOption('edit');
   await shareDialog.getByRole('button',{name:'确定',exact:true}).click();
   const shareRow=page.locator('.access-share').filter({hasText:'UI shared folder'});await shareRow.waitFor();
   assert.match(await shareRow.innerText(),/Recipient project · 协作编辑/);
   await shareRow.getByRole('button',{name:'管理',exact:true}).click();
   const editDialog=page.getByRole('dialog',{name:'管理共享'});
   const editRecipient=editDialog.locator('.access-share-participant').filter({hasText:'Recipient project'});
   assert.equal(await editRecipient.locator('select').inputValue(),'edit');await editRecipient.locator('select').selectOption('read');
   await editDialog.getByRole('button',{name:'确定',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.access-share')?.textContent?.includes('Recipient project · 查看'));
   await shareRow.getByRole('button',{name:'管理',exact:true}).click();
   await page.getByRole('dialog',{name:'管理共享'}).getByRole('button',{name:'停止共享',exact:true}).click();
   await shareRow.waitFor({state:'detached'});
   report.checks.push({shareCreateThroughBrowse:true,recipientAccessEdited:true,shareRevoked:true});
  }
  const firstCategory=page.locator('.privacy-category').first();await firstCategory.focus();await page.keyboard.press('Enter');
  const backToPermissions=page.getByRole('button',{name:'‹ 所有权限',exact:true});await backToPermissions.waitFor();
  assert.equal(await backToPermissions.evaluate(element=>element===document.activeElement),true,'Opening a permission must focus the back control');
  await page.keyboard.press('Enter');assert.equal(await firstCategory.evaluate(element=>element===document.activeElement),true,'Returning from a permission must restore its category focus');
  for(const label of ['文件与文件夹','操作浏览器','安排任务','设备','提供网络服务','系统设置','调用其他应用与插件'])assert.equal(await page.locator('.privacy-category').filter({hasText:label}).count(),0);
  await page.locator('.privacy-category').filter({hasText:'使用 Agent 与模型'}).click();await page.getByRole('switch',{name:'权限测试插件 · 使用 Agent 与模型',exact:true}).waitFor();await page.getByRole('button',{name:'所有权限'}).click();
  const timeoutSetting=page.getByRole('combobox',{name:'审批等待时间',exact:true}),timeoutDraft=await timeoutSetting.inputValue()==='120000'?'300000':'120000';
  await timeoutSetting.selectOption(timeoutDraft);
  const settingsNavigation=page.getByRole('navigation',{name:'设置页面导航'});
  await settingsNavigation.getByRole('button',{name:'通用',exact:true}).click();assert.equal(await page.locator('.privacy-category').count(),0);
  await settingsNavigation.getByRole('button',{name:'权限',exact:true}).focus();await page.keyboard.press('Enter');await page.getByRole('region',{name:'权限',exact:true}).waitFor();
  assert.equal(await page.getByRole('combobox',{name:'审批等待时间',exact:true}).inputValue(),timeoutDraft);
  await page.getByRole('button',{name:'保存设置',exact:true}).click();await page.locator('.permission-save-state').filter({hasText:'已保存'}).waitFor();
  report.checks.push({width,separateSettingsPages:true,permissionDraftSurvivesPageChange:true,keyboardNavigation:true});
  await page.locator('.privacy-category').filter({hasText:'调用应用与工具'}).click();await page.getByRole('switch',{name:'权限测试插件 · 调用应用与工具',exact:true}).waitFor();await page.getByRole('button',{name:'所有权限'}).click();
  await page.locator('.privacy-category').filter({hasText:'调用在线服务'}).click();
  await page.getByRole('switch',{name:'文件 · 调用在线服务',exact:true}).waitFor();
  const files=await checkSwitch('文件 · 调用在线服务',true);await files.click();await checkSwitch('文件 · 调用在线服务',false);
  const scope=(await(await page.request.get(url)).json()).sources.find(s=>s.source.kind==='app'&&s.source.id===app.id);assert.equal('mode' in scope,false);assert.equal(scope.permissions.find(p=>p.category==='network').allowed,false);
  const fit=await page.locator('.privacy-row').filter({has:page.getByRole('switch',{name:'文件 · 调用在线服务',exact:true})}).evaluate(e=>({row:e.getBoundingClientRect().toJSON(),button:e.querySelector('[role="switch"]').getBoundingClientRect().toJSON(),viewport:innerWidth}));
  assert.ok(fit.row.left>=0&&fit.button.right<=fit.viewport);await page.screenshot({path:out+`/ios-permission-files-${width}.png`,fullPage:true});await close();
  const appRefresh=await delayedRefresh('**/api/apps/catalog?*',data=>({...data,apps:data.apps.map(a=>a.packageId===app.id?{...a,description:'应用配置刷新已完成'}:a)}));
  const appRefreshStarted=page.waitForRequest(r=>r.url().includes('/api/apps/catalog?'));
  await extensions('应用');await appRefreshStarted;await page.locator('.manager-list-item').filter({hasText:/^文件$/}).click();
  const appConfigField=page.locator('.plugin-config-field').filter({hasText:'显示隐藏文件'}).locator('input');
  const appConfigValue=!(await appConfigField.isChecked());await appConfigField.setChecked(appConfigValue);
  await appRefresh.release();await page.getByText('应用配置刷新已完成',{exact:true}).waitFor();
  assert.equal(await appConfigField.isChecked(),appConfigValue,'late App catalog must preserve configuration drafts');
  await appRefresh.stop();
  assert.equal(await page.locator('.privacy-settings').count(),0);await page.getByRole('tab',{name:'权限',exact:true}).click();
  const detail=await checkSwitch('文件 · 调用在线服务',false);assert.equal(await page.locator('.privacy-settings select').count(),0);assert.equal(await page.locator('.privacy-back').count(),0);
  await detail.click();await checkSwitch('文件 · 调用在线服务',true);await page.screenshot({path:out+`/ios-app-permissions-${width}.png`,fullPage:true});await close();
  await privacy();await page.locator('.privacy-category').filter({hasText:'调用在线服务'}).click();await checkSwitch('文件 · 调用在线服务',true);await close();
  const pluginRefresh=await delayedRefresh('**/api/resources?*',data=>({...data,resources:data.resources.map(r=>r.pluginId===plugin.id?{...r,description:'插件配置刷新已完成'}:r)}));
  const pluginRefreshStarted=page.waitForRequest(r=>r.url().includes('/api/resources?'));
  await extensions('插件');await pluginRefreshStarted;await page.locator('.manager-list-item').filter({hasText:'权限测试插件'}).click();
  assert.equal(await page.locator('.privacy-settings').count(),0);
  const configField=page.locator('.plugin-config-field').filter({hasText:'测试配置'}).locator('input');await configField.fill('Unsaved configuration');
  const configPanel=page.frameLocator('iframe[title="插件配置面板"]');await configPanel.getByRole('textbox',{name:'面板草稿'}).fill('Unsaved panel draft');
  await pluginRefresh.release();await page.getByText('插件配置刷新已完成',{exact:true}).waitFor();
  assert.equal(await configField.inputValue(),'Unsaved configuration','late resource responses must preserve configuration drafts');
  await pluginRefresh.stop();
  await page.getByRole('tab',{name:'权限',exact:true}).click();
  await page.getByRole('tab',{name:'设置',exact:true}).click();assert.equal(await configField.inputValue(),'Unsaved configuration');assert.equal(await configPanel.getByRole('textbox',{name:'面板草稿'}).inputValue(),'Unsaved panel draft');
  await page.getByRole('tab',{name:'权限',exact:true}).click();
  const net=await checkSwitch('权限测试插件 · 调用在线服务',true);await net.click();await checkSwitch('权限测试插件 · 调用在线服务',false);await page.screenshot({path:out+`/ios-plugin-permissions-${width}.png`,fullPage:true});await close();
  await privacy();await page.locator('.privacy-category').filter({hasText:'调用在线服务'}).first().click();
  const mirror=await checkSwitch('权限测试插件 · 调用在线服务',false);await mirror.click();await checkSwitch('权限测试插件 · 调用在线服务',true);await close();
  await extensions('插件');await page.locator('.manager-list-item').filter({hasText:'权限测试插件'}).click();await page.getByRole('tab',{name:'权限',exact:true}).click();await checkSwitch('权限测试插件 · 调用在线服务',true);await close();
  report.checks.push({width,permissionToAppSync:true,appToPermissionSync:true,pluginToPermissionSync:true,permissionToPluginSync:true,allPermissionsListedBeforeFirstUse:true,switchFits:true,extensionSettingsAndPermissionsSeparated:true,extensionConfigDraftRetained:true,customPanelNotReloadedOnTabChange:true,lateAppCatalogPreservesDraft:true,latePluginCatalogPreservesDraft:true});await context.close();
 }
 assert.deepEqual(report.errors,[]);assert.equal(report.requests.length,0);report.passed=true;
}catch(e){report.error=String(e);console.error(e);process.exitCode=1;try{report.activeElement=await page.evaluate(()=>({tag:document.activeElement?.tagName,className:document.activeElement?.getAttribute('class'),text:document.activeElement?.textContent?.trim().slice(0,100),insideSettings:Boolean(document.activeElement?.closest('.settings-page'))}));report.failureText=await page.locator('body').innerText({timeout:3000});await page.screenshot({path:out+'/ios-permissions-failure.png',fullPage:true,timeout:5000});}catch{}}
finally{
 writeFileSync(out+'/ios-permissions-ui.json',JSON.stringify(report,null,2));
 await browser?.close();
 if(server)await new Promise(resolve=>server.httpServer.close(resolve));
 if(backend.exitCode===null){
  backend.kill('SIGTERM');
  await Promise.race([new Promise(resolve=>backend.once('exit',resolve)),new Promise(resolve=>setTimeout(resolve,5000))]);
  if(backend.exitCode===null){try{execFileSync('taskkill',['/pid',String(backend.pid),'/t','/f'],{windowsHide:true,stdio:'ignore'});}catch{backend.kill('SIGKILL');}}
 }
 stream.end();
 await (await import('../../app/core/security/audit.ts')).flushSecurityAuditLogs();
 (await import('../../app/core/security/runtime.ts')).clearSecurityRuntime(path);
 (await import('../../app/core/control-plane/index.ts')).closeControlPlane();
 rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
