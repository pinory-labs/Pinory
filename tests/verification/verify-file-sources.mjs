import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { ownerClient, provisionProjects } from './control-plane.mjs';
import { verificationRelease } from './release.mjs';
import { verificationTemp, verificationBrowserLaunchOptions } from './context.mjs';

const output=resolve(process.env.PINORY_VERIFY_OUTPUT ?? join(verificationTemp(),'file-sources-result'));
mkdirSync(output,{recursive:true});
// An incomplete run must not leave an older success marker looking current.
rmSync(join(output,'result.json'),{force:true});
const root=mkdtempSync(join(verificationTemp(),'pinory-source-ui-')),home=join(root,'home');
const release=process.env.PINORY_VERIFY_RELEASE ?? join(root,'release');
const projects=['a','b'].map((id,i)=>({id,name:i?'财务管理':'小白',path:join(root,id),summary:'',executionMode:'host-unrestricted'}));
if (process.env.PINORY_VERIFY_ISOLATED === '1') projects[1].executionMode='project-isolated';
const checks=[],errors=[],requests=[],responses=[];let child,browser,client,origin,serverOutput='';
const pause=ms=>new Promise(done=>setTimeout(done,ms));
const settled=frame=>frame.locator('.project-tree-status:visible,.file-workspace-status:visible')
  .filter({hasText:'加载中...'}).first().waitFor({state:'hidden'});
try {
  if(!process.env.PINORY_VERIFY_RELEASE)await verificationRelease(release);
  assert.equal(existsSync(join(release,'app')),false,'No Core source in release');
  mkdirSync(join(home,'.pi'),{recursive:true});
  const disabled=Object.fromEntries(['pi-channels','pi-knowledge','pinory-memory'].map(id=>[id,{enabled:false}]));
  writeFileSync(join(home,'.pi/settings.json'),JSON.stringify({plugins:{entries:disabled}}));
  for(const project of projects){mkdirSync(join(project.path,'.pi'),{recursive:true});writeFileSync(join(project.path,'.pi/settings.json'),JSON.stringify({pinory:{approvalMode:'trusted'}}));}
  mkdirSync(join(projects[0].path,'销售报表'));writeFileSync(join(projects[0].path,'销售报表','report.txt'),'original');
  mkdirSync(join(projects[0].path,'销售报表','分页目录'));
  for(let i=0;i<37;i++)writeFileSync(join(projects[0].path,'销售报表','分页目录','item-'+i+'.txt'),String(i));
  await provisionProjects(home,projects,release);
  const {openControlPlane}=await import(pathToFileURL(join(release,'build/server/control-plane.js')).href);
  const plane=openControlPlane(join(home,'.pi/pinory/control.sqlite'));
  for(const project of projects)plane.policies.replace(project.id,{'app:pinory-files':{'file-sharing':'allow','files-read':'allow','files-write':'allow',network:'allow'}});
  plane.database.close();
  const reservation=createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');
  const port=reservation.address().port;await new Promise(done=>reservation.close(done));origin='http://127.0.0.1:'+port;
  child=spawn(process.execPath,[join(release,'build/server/server.js')],{cwd:release,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,PINORY_HOME:home,PINORY_RUNTIME_HOME:join(root,'runtime'),PINORY_CACHE_DIR:join(root,'cache'),PINORY_HOST:'127.0.0.1',PINORY_PORT:String(port),NODE_ENV:'production',PI_OFFLINE:'1',PI_SKIP_VERSION_CHECK:'1'}});
  child.stdout.on('data',chunk=>{serverOutput+=chunk;});child.stderr.on('data',chunk=>{serverOutput+=chunk;});
  const deadline=Date.now()+30000;for(;;){try{if((await(await fetch(origin+'/api/auth/status')).json()).required)break;}catch{}assert.ok(child.exitCode===null&&Date.now()<deadline,serverOutput);await pause(50);}
  client=await ownerClient(origin);
  browser=await chromium.launch(verificationBrowserLaunchOptions({width:1280,height:900}));
  async function open(project,viewport={width:1280,height:900},theme='light') {
    const context=await browser.newContext({viewport});await client.addBrowserSession(context);
    await context.addInitScript(({id,theme})=>{if(window===window.top){localStorage.setItem('pinory.activeProjectId',id);localStorage.setItem('pinory.theme',theme);}},{id:project.id,theme});
    const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));
    page.on('request',request=>requests.push({method:request.method(),url:request.url()}));
    page.on('response',response=>{if(response.url().includes('operation=directory'))void response.json().then(body=>{responses.push({status:response.status(),url:response.url(),body});if(response.status()>=400)console.error(JSON.stringify(responses.at(-1)));},()=>{});});
    page.on('response',response=>{if(response.url().includes('/api/apps/platform')||response.url().includes('operation=sources'))void response.json().then(body=>responses.push({project:project.id,url:response.url(),request:response.request().postData(),body}),()=>{});});
    await page.goto(origin,{waitUntil:'domcontentloaded'});await page.locator('.workspace').waitFor();
    if(viewport.width<700)await page.getByRole('button',{name:'显示侧边栏',exact:true}).click();
    await page.locator('.sidebar .apps-all-button').click();await page.getByRole('button',{name:'打开 文件',exact:true}).click();
    const frame=await(await page.locator('iframe[title="文件"]').elementHandle()).contentFrame();
    await frame.locator('.native-file-app').waitFor();
    await page.locator('.app-host-status').waitFor({state:'hidden',timeout:120000});
    const modeButton=page.getByRole('button',{name:theme==='dark'?'切换日间模式':'切换夜间模式',exact:true});
    await modeButton.waitFor();
    assert.equal(await modeButton.locator('svg circle').count(),theme==='dark'?0:1,'App top bar shows the current mode: daytime sun, nighttime moon');
    return {context,page,frame};
  }
  const a=await open(projects[0]);
  await a.frame.getByRole('button',{name:'管理共享位置…',exact:true}).click();
  const dialog=a.frame.getByRole('dialog',{name:'共享文件与文件夹'});await dialog.waitFor();
  assert.equal(new URL(a.page.url()).pathname,'/');
  await dialog.getByRole('button',{name:'我的共享',exact:true}).click();
  await dialog.getByRole('button',{name:'新建共享',exact:true}).click();
  await dialog.getByLabel('名称',{exact:true}).fill('销售报表');await dialog.getByLabel('原件位置',{exact:true}).fill('销售报表');
  await dialog.getByRole('checkbox',{name:/财务管理/}).check();
  await dialog.getByLabel('财务管理访问权限').selectOption('edit');
  const before=requests.length;await dialog.getByRole('button',{name:'保存',exact:true}).click();
  await dialog.getByRole('button',{name:'管理',exact:true}).waitFor();
  assert.equal(requests.slice(before).filter(item=>item.method==='POST'&&item.url.includes('operation=sources')).length,1,'Save returns new state without repeated list');
  await dialog.getByRole('button',{name:'我的共享',exact:true}).click();
  await dialog.getByText('财务管理 · 待接收',{exact:true}).waitFor();
  await dialog.getByRole('button',{name:'关闭共享管理'}).focus();
  await a.frame.page().keyboard.press('Shift+Tab');
  assert.equal(await dialog.evaluate(element=>element.contains(document.activeElement)),true,'Focus stays in the App dialog');
  await a.page.screenshot({path:join(output,'sources-desktop-day.png')});
  await dialog.getByRole('button',{name:'关闭共享管理'}).click();
  assert.equal(a.page.frames().filter(frame=>frame===a.frame).length,1,'No iframe reload after management');
  checks.push('App owns sharing form; save does not repeat listing; iframe and host navigation remain stable');
  const b=await open(projects[1]);
  assert.equal(await b.frame.getByText('小白的共享',{exact:true}).count(),0,'Pending invitation is not a directory');
  await b.frame.getByRole('button',{name:'管理共享位置…',exact:true}).click();
  const incoming=b.frame.getByRole('dialog',{name:'共享文件与文件夹'});await incoming.getByRole('button',{name:'接收',exact:true}).click();
  await incoming.getByRole('button',{name:'断开',exact:true}).waitFor();await incoming.getByRole('button',{name:'关闭共享管理'}).click();
  await b.frame.getByText('小白的共享',{exact:true}).waitFor();
  await b.frame.getByRole('button',{name:'销售报表',exact:true}).first().click();
  await b.frame.getByText('report.txt',{exact:true}).first().waitFor();
  await pause(300);
  await b.frame.getByRole('listbox').waitFor();
  const sourceRequest=requests.findLast(item=>item.url.includes('/_api/files')&&item.url.includes('operation=directory'));
  assert.ok(sourceRequest);const locationsUrl=new URL(sourceRequest.url);locationsUrl.search='?operation=locations';
  const locations=await(await client(locationsUrl)).json();const shared=locations.locations.find(item=>item.originId==='a');assert.ok(shared);
  const directoryUrl=new URL(locationsUrl);directoryUrl.search='';
  directoryUrl.searchParams.set('operation','directory');directoryUrl.searchParams.set('path',shared.path+'/分页目录');directoryUrl.searchParams.set('limit','7');
  const firstPageResponse=await client(directoryUrl);assert.equal(firstPageResponse.status,200);const firstPage=await firstPageResponse.json();
  assert.equal(firstPage.entries.length,7);assert.ok(firstPage.nextCursor);assert.equal(Number.isFinite(Number(firstPage.nextCursor)),false,'Native directory cursors are opaque');
  directoryUrl.searchParams.set('cursor',firstPage.nextCursor);
  const secondPageResponse=await client(directoryUrl);assert.equal(secondPageResponse.status,200);const secondPage=await secondPageResponse.json();
  assert.equal(secondPage.entries.length,7);assert.equal(new Set([...firstPage.entries,...secondPage.entries].map(item=>item.path)).size,14);
  assert.equal((await client(directoryUrl)).status,400,'A consumed native cursor cannot replay a page');
  directoryUrl.searchParams.set('cursor',secondPage.nextCursor);
  checks.push('Real compiled host and Files App continue opaque native directory cursors without overlap or replay');
  const commitUrl=new URL(locationsUrl);commitUrl.search='?operation=text';
  const previewUrl=new URL(locationsUrl);previewUrl.search='';previewUrl.searchParams.set('operation','preview');previewUrl.searchParams.set('path',shared.path+'/report.txt');
  const preview=await(await client(previewUrl)).json();
  // The App backend and bound Host API must resolve the same accepted source.
  const response=await client(commitUrl,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({path:shared.path+'/report.txt',content:'changed by receiver',expectedRevision:preview.preview?.revision??preview.revision})});
  assert.equal(response.status,200,await response.text());assert.equal(readFileSync(join(projects[0].path,'销售报表','report.txt'),'utf8'),'changed by receiver');
  checks.push('Pending invitation has no directory; accepted source groups by owner and edits original');
  await settled(b.frame);
  await b.frame.getByText('report.txt',{exact:true}).first().waitFor();
  await b.page.screenshot({path:join(output,'sources-tree-desktop.png')});
  const sourceHeading=b.frame.getByRole('button',{name:'小白的共享',exact:true});
  const sourceFolder=b.frame.getByRole('navigation',{name:'文件位置',exact:true}).getByRole('button',{name:'销售报表',exact:true});
  await sourceHeading.click();await sourceFolder.waitFor({state:'hidden'});
  await sourceHeading.click();await sourceFolder.waitFor();
  const caption=await sourceHeading.evaluate(element=>({font:getComputedStyle(element).fontSize,height:element.getBoundingClientRect().height}));
  assert.equal(caption.font,'11px');assert.ok(caption.height<=28);
  await b.page.setViewportSize({width:390,height:844});
  await b.frame.getByRole('button',{name:'浏览位置与文件夹',exact:true}).click();
  await settled(b.frame);
  await b.page.screenshot({path:join(output,'sources-sidebar-mobile-day.png')});
  await b.frame.locator('.file-navigation-close').click();
  await b.page.setViewportSize({width:1280,height:900});
  await b.page.evaluate(()=>localStorage.setItem('pinory.theme','dark'));
  const night=await open(projects[1],{width:1280,height:900},'dark');
  await night.frame.locator('.app-shell.dark').waitFor();
  await night.frame.getByRole('button',{name:'小白的共享',exact:true}).waitFor();
  await night.frame.getByRole('button',{name:'销售报表',exact:true}).first().click();
  await night.frame.getByText('report.txt',{exact:true}).first().waitFor();
  await settled(night.frame);
  await pause(300);
  await night.frame.getByRole('listbox').waitFor();
  await night.page.screenshot({path:join(output,'sources-tree-desktop-night.png')});
  await night.page.setViewportSize({width:390,height:844});
  await night.frame.getByRole('button',{name:'浏览位置与文件夹',exact:true}).click();
  await settled(night.frame);
  await night.page.screenshot({path:join(output,'sources-sidebar-mobile-night.png')});
  await b.frame.getByRole('button',{name:'管理共享位置…',exact:true}).click();
  await incoming.getByRole('button',{name:'断开',exact:true}).click();
  await incoming.getByText('尚未收到共享',{exact:true}).waitFor();
  await incoming.getByRole('button',{name:'关闭共享管理'}).click();
  await b.frame.getByText('小白的共享',{exact:true}).waitFor({state:'hidden'}).catch(async error=>{console.log(JSON.stringify({responses,locations:await(await client(locationsUrl)).json()}));throw error;});
  await settled(b.frame);assert.equal(await b.frame.locator('.file-workspace-status.error:visible').count(),0,'Disconnect returns to a usable project directory');
  assert.equal((await client(previewUrl)).status,400,'Old reference is denied after disconnect');
  assert.equal((await client(directoryUrl)).status,400,'A remaining directory cursor cannot survive disconnect');
  checks.push('Disconnect removes source from tree and invalidates an existing file reference');
  if(process.env.PINORY_VERIFY_SERVER_URL){
    const serverProtocol=new URL(process.env.PINORY_VERIFY_SERVER_URL).protocol==='smb:'?'SMB':'WebDAV';
    await b.frame.getByRole('button',{name:'连接服务器…',exact:true}).click();
    const serverDialog=b.frame.getByRole('dialog',{name:'共享文件与文件夹'});
    await serverDialog.getByLabel('显示名称',{exact:true}).fill('NAS资料');
    await serverDialog.getByLabel('服务器地址',{exact:true}).fill(process.env.PINORY_VERIFY_SERVER_URL);
    await serverDialog.getByLabel('访问方式',{exact:true}).selectOption('edit');
    await b.page.screenshot({path:join(output,'server-connect-desktop-day.png')});
    const beforeConnect=requests.length;await serverDialog.getByRole('button',{name:'保存连接',exact:true}).click();
    await serverDialog.getByText('NAS资料',{exact:true}).waitFor();
    assert.equal(requests.slice(beforeConnect).filter(item=>item.method==='POST'&&item.url.includes('operation=sources')).length,1);
    await serverDialog.getByRole('button',{name:'关闭共享管理'}).click();
    await b.frame.getByRole('button',{name:'NAS资料',exact:true}).first().click();
    await b.frame.getByText('remote-report.txt',{exact:true}).first().waitFor();
    assert.equal(await b.frame.getByRole('button',{name:'新建文件',exact:true}).isDisabled(),true);
    assert.equal(await b.frame.getByRole('button',{name:'上传到当前目录',exact:true}).isDisabled(),true);
    assert.equal(await b.frame.getByRole('searchbox',{name:'搜索文件',exact:true}).isDisabled(),true);
    await settled(b.frame);await b.page.screenshot({path:join(output,'server-tree-desktop-day.png')});
    const locations=(await(await client(locationsUrl)).json()).locations,connection=locations.find(item=>item.protocol===serverProtocol);assert.ok(connection);
    const remotePreviewUrl=new URL(previewUrl);remotePreviewUrl.searchParams.set('path',connection.path+'/remote-report.txt');
    const remotePreviewResponse=await client(remotePreviewUrl);assert.equal(remotePreviewResponse.status,200);const remotePreview=await remotePreviewResponse.json();assert.equal(remotePreview.content,'remote original');
    const updated=await client(commitUrl,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({path:connection.path+'/remote-report.txt',content:'changed through Files App',expectedRevision:remotePreview.revision})});assert.equal(updated.status,200,await updated.text());
    if(process.env.PINORY_VERIFY_SERVER_ROOT)assert.equal(readFileSync(join(process.env.PINORY_VERIFY_SERVER_ROOT,'remote-report.txt'),'utf8'),'changed through Files App');
    await b.page.setViewportSize({width:390,height:844});await b.frame.getByRole('button',{name:'浏览位置与文件夹',exact:true}).click();await b.page.screenshot({path:join(output,'server-tree-mobile-day.png')});await b.frame.locator('.file-navigation-close').click();
    const remoteNight=await open(projects[1],{width:1280,height:900},'dark');
    await remoteNight.frame.getByRole('button',{name:'NAS资料',exact:true}).first().click();await remoteNight.frame.getByText('remote-report.txt',{exact:true}).first().waitFor();await settled(remoteNight.frame);
    await remoteNight.page.screenshot({path:join(output,'server-tree-desktop-night.png')});
    await remoteNight.page.setViewportSize({width:390,height:844});await remoteNight.frame.getByRole('button',{name:'浏览位置与文件夹',exact:true}).click();await remoteNight.page.screenshot({path:join(output,'server-tree-mobile-night.png')});
    await remoteNight.context.close();
    await b.page.setViewportSize({width:1280,height:900});await b.frame.getByRole('button',{name:'管理共享位置…',exact:true}).click();await serverDialog.getByRole('button',{name:'服务器',exact:true}).click();
    await serverDialog.getByRole('button',{name:'断开',exact:true}).click();await serverDialog.getByText('尚未连接服务器',{exact:true}).waitFor();await serverDialog.getByRole('button',{name:'关闭共享管理'}).click();
    await b.frame.getByRole('button',{name:'NAS资料',exact:true}).waitFor({state:'hidden'});assert.equal((await client(remotePreviewUrl)).status,400);
    await settled(b.frame);assert.equal(await b.frame.locator('.file-workspace-status.error:visible').count(),0,'External disconnect keeps the current project usable');
    checks.push('Real Files App saves one external connection, browses actual '+serverProtocol+' original, edits it, shows compact source tree and self-disconnects');
  }
  const mobile=await open(projects[0],{width:390,height:844});
  await mobile.frame.getByRole('button',{name:'浏览位置与文件夹',exact:true}).click();
  await mobile.frame.getByRole('button',{name:'管理共享位置…',exact:true}).click();
  const mobileDialog=mobile.frame.getByRole('dialog',{name:'共享文件与文件夹'});
  await mobileDialog.getByRole('button',{name:'我的共享',exact:true}).waitFor();
  await mobileDialog.getByRole('button',{name:'我的共享',exact:true}).click();
  await mobileDialog.getByRole('button',{name:'管理',exact:true}).waitFor();
  await mobile.page.screenshot({path:join(output,'sources-mobile-day.png')});
  assert.equal(await mobile.frame.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  checks.push('390px App dialog fits viewport without horizontal overflow');
  const dark=await open(projects[0],{width:1280,height:900},'dark');
  await dark.frame.getByRole('button',{name:'管理共享位置…',exact:true}).click();
  await dark.frame.locator('.app-shell.dark .file-sources-panel').waitFor();
  await dark.frame.getByRole('button',{name:'我的共享',exact:true}).waitFor();
  await dark.page.screenshot({path:join(output,'sources-desktop-night.png')});
  await dark.page.setViewportSize({width:390,height:844});
  await dark.page.screenshot({path:join(output,'sources-mobile-night.png')});
  assert.deepEqual(errors,[]);
  assert.equal(responses.some(item=>/EPIPE|Worker RPC closed|Extension runtime has been replaced/.test(String(item.body?.error??''))),false,'No request is sent to a retiring Worker');
  writeFileSync(join(output,'result.json'),JSON.stringify({checks,errors,release,platform:process.platform,scope:'Temporary compiled host + real Files App; Chromium responsive, not Safari/physical device'},null,2));
  console.log(JSON.stringify({checks,output}));
} finally {
  await browser?.close();
  // If a started server died, it cannot confirm Docker cleanup. Keep its
  // fixture instead of deleting files underneath a potentially live container.
  let resourcesReleased=!child;
  if(client&&origin&&child&&child.exitCode===null) {
    resourcesReleased=true;
    for(const project of [...projects].reverse()) {
      try {
        const response=await client(origin+'/api/project-delete',{method:'POST',headers:{'content-type':'application/json'},
          body:JSON.stringify({projectId:project.id,permissionProjectId:projects[0].id,mode:'keepData'}),signal:AbortSignal.timeout(30000)});
        if(!response.ok)throw new Error(await response.text());
      }catch(error){resourcesReleased=false;console.error('Temporary project cleanup failed',project.path,error.message);process.exitCode=1;}
    }
  }
  writeFileSync(join(output,'server.log'),serverOutput);
  if(child&&child.exitCode===null){const exited=once(child,'exit');child.kill();await Promise.race([exited,pause(5000)]);}
  if(resourcesReleased)try{rmSync(root,{recursive:true,force:true,maxRetries:6,retryDelay:100});}catch(error){console.error('Temporary cleanup failed',root,error.message);process.exitCode=1;}
  else console.error('Retained temporary data until container cleanup is confirmed:',root);
}
