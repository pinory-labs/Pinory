// Production React UI and real HTTP APIs; no live projects or model requests.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,writeFileSync,rmSync,existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join,resolve} from 'node:path';
import {createServer as reservePort} from 'node:net';
import {createServer} from 'vite';
import {chromium} from 'playwright';
import {SessionManager} from '@earendil-works/pi-coding-agent';
import {hostUiPlugins} from '../../scripts/host-ui-plugins.mjs';
import {provisionProjects} from '../fixtures/control-plane.ts';
import {ownerClient} from './control-plane.mjs';
import {isolatedEnvironment,verificationTemp,verificationBrowserLaunchOptions} from './context.mjs';
import {projectAgentState,writeAgentTask,indexAgentSession,closeAgentStates} from '../../app/core/agent-state.ts';

const root=mkdtempSync(join(verificationTemp(),'pinory-seven-ui-')),env=isolatedEnvironment(root),project=join(root,'project');
const reports=resolve(process.env.PINORY_SCREENSHOT_DIR || 'docs/research/verification/assets/ui-interaction-2026-11-10/workspace');
mkdirSync(project);mkdirSync(reports,{recursive:true});
provisionProjects(env.PINORY_HOME,[{id:'seven-ui',name:'临时界面验证',path:project,summary:'',executionMode:'host-unrestricted'}]);
mkdirSync(join(env.PINORY_HOME,'.pi'),{recursive:true});
writeFileSync(join(env.PINORY_HOME,'.pi/settings.json'),JSON.stringify({plugins:{entries:{'pi-channels':{enabled:false},'pi-knowledge':{enabled:false}}}}));
const socket=reservePort();socket.listen(0,'127.0.0.1');await once(socket,'listening');
const port=socket.address().port;await new Promise(done=>socket.close(done));
const origin='http://127.0.0.1:'+port;
let child,web,browser,page,output='';const report={passed:false,checks:[],layout:[],errors:[]};
const wait=async(fn,label)=>{const until=Date.now()+90000;while(!await fn()){assert.ok(Date.now()<until,label+' '+output.slice(-2000));await new Promise(done=>setTimeout(done,75));}};
try{
 child=spawn(process.execPath,['--experimental-strip-types',resolve('app/server/server.ts')],{env:{...env,PINORY_PORT:String(port),PINORY_HOST:'127.0.0.1',PI_OFFLINE:'1',PI_SKIP_VERSION_CHECK:'1'},windowsHide:true,stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',s=>output+=s);child.stderr.on('data',s=>output+=s);
 await wait(async()=>{try{return(await fetch(origin+'/api/auth/status')).ok;}catch{return false;}},'server');
 const api=await ownerClient(origin);
 const bootstrap=await api(origin+'/api/bootstrap?projectId=seven-ui').then(r=>r.json());
 const second=await api(origin+'/api/agents?projectId=seven-ui',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'核对助手',description:'检查文稿'})});
 assert.equal(second.status,201,await second.clone().text());
 const history=SessionManager.create(project,join(project,'.pi/agents',bootstrap.agentId,'sessions'));
 history.appendMessage({role:'user',content:'临时历史会话',timestamp:Date.now()});
 history.appendMessage({role:'assistant',content:[{type:'text',text:Array.from({length:45},(_,i)=>`第 ${i+1} 段：这是手机边距与滚动位置的验收内容。`).join('\n\n')}],api:'openai-completions',provider:'fixture',model:'fixture',stopReason:'stop',timestamp:Date.now(),usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});
 const workTasks=[];
 for(const [title,status,days] of [['过期核对','completed',60],['近期核对','completed',1],['待处理核对','needs_attention',60]]){
  const id=randomUUID(),session=SessionManager.create(project,join(project,'.pi/agents',bootstrap.agentId,'sessions'));
  session.appendCustomEntry('pinory.collaboration',{taskId:id});
  session.appendMessage({role:'assistant',content:[{type:'text',text:title+'的结果'}],api:'openai-completions',provider:'fixture',model:'fixture',stopReason:'stop',timestamp:Date.now(),usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});
  const updatedAt=Date.now()-days*86400000;
  const task={id,title,status,sourceProjectId:'seven-ui',sourceAgentId:bootstrap.agentId,sourceSessionId:'deleted-source-conversation',source:{kind:'agent',id:'project-agent'},messageId:id,instruction:title,fingerprint:id,permissionConfirmed:true,members:[{agentId:bootstrap.agentId,agentName:'核对',purpose:'edit'}],branches:[{id:randomUUID(),key:'check',agentId:bootstrap.agentId,agentName:'核对',purpose:'edit',sessionId:session.getSessionId(),instruction:title,dependsOn:[],resources:[],fingerprint:id,status:status==='completed'?'completed':'needs_attention',result:title+'的结果',usage:{input:1,output:1,cacheRead:0,cacheWrite:0,cost:0,requests:1},updatedAt}],revision:1,createdAt:updatedAt,updatedAt};
  writeAgentTask(projectAgentState(project),task);indexAgentSession(project,bootstrap.agentId,session.getSessionId(),'collaboration',id);workTasks.push(task);
 }
 closeAgentStates();
 web=await createServer({configFile:false,cacheDir:join(root,'vite-cache'),plugins:hostUiPlugins(),server:{host:'127.0.0.1',port:0,cors:false,proxy:{'/api':{target:origin,ws:true}},watch:{ignored:['**/userdata/**']}}});await web.listen();
 const webOrigin='http://127.0.0.1:'+web.httpServer.address().port;
 browser=await chromium.launch(verificationBrowserLaunchOptions({width:1366,height:900}));
 for(const width of [1366,390]){
  const context=await browser.newContext({viewport:{width,height:width===390?844:900}});await api.addBrowserSession(context);
  await context.addInitScript(()=>localStorage.setItem('pinory.activeProjectId','seven-ui'));
  await context.addInitScript(()=>Object.defineProperty(navigator,'standalone',{value:true}));
  page=await context.newPage();page.on('pageerror',e=>report.errors.push(e.message));
  await page.goto(webOrigin,{waitUntil:'commit',timeout:120000});
  const showSidebar=async()=>{if(!await page.getByRole('button',{name:'Agent 菜单',exact:true}).isVisible())await page.getByRole('button',{name:/显示侧边栏|打开设置导航/}).first().click();};
  await page.locator('.composer').waitFor({timeout:90000});
  await showSidebar();await page.locator('.session-item').first().click();
  await page.getByText('第 45 段：这是手机边距与滚动位置的验收内容。',{exact:false}).first().waitFor();
  const bounds=()=>page.evaluate(()=>{
   const rect=s=>document.querySelector(s).getBoundingClientRect();
   const panel=rect('.chat-panel'),composer=rect('.composer'),list=document.querySelector('.message-list'),style=getComputedStyle(list);
   return {left:composer.left-panel.left,right:panel.right-composer.right,messageLeft:parseFloat(style.paddingLeft),messageRight:parseFloat(style.paddingRight),windowY:scrollY,scrollTop:list.scrollTop,composerTop:composer.top};
  });
  const verifyGutters=async state=>{const b=await bounds();if(width===390||state==='history'){const gutter=width===390?6:12;assert.ok(Math.abs(b.left-gutter)<1&&Math.abs(b.right-gutter)<1,JSON.stringify(b));}if(state==='history'&&width===390)assert.ok(Math.abs(b.messageLeft-18)<1&&Math.abs(b.messageRight-18)<1,JSON.stringify(b));report.layout.push({width,state,...b});};
  await verifyGutters('history');
  assert.equal(await page.getByRole('button',{name:'添加合作',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:/^Agent 合作/}).count(),0);
  assert.equal(await page.locator('.composer textarea').inputValue(),'');
  report.checks.push(width+' has no permanent manual cooperation controls or unintended draft/submit');
  await page.screenshot({path:join(reports,width+'-history.png')});
  await showSidebar();await page.getByTitle('新建会话',{exact:true}).click();
  await page.locator('.chat-panel.blank-session-start').waitFor();await verifyGutters('blank');
  await page.screenshot({path:join(reports,width+'-blank.png')});
  await showSidebar();await page.getByRole('button',{name:'工作会话',exact:true}).click();
  const workDialog=page.getByRole('dialog',{name:'工作会话',exact:true});await workDialog.waitFor();
  await page.screenshot({path:join(reports,width+'-work-sessions.png')});
  if(width===1366){
   await workDialog.getByRole('button',{name:'按天清理已结束记录…'}).click();
   await workDialog.getByLabel('工作记录保留天数').fill('30');
   await workDialog.getByRole('button',{name:'确认清理',exact:true}).click();
   await workDialog.getByRole('status').filter({hasText:'已清理 1 项'}).waitFor();
   const tasks=await api(origin+'/api/workspace/tasks?projectId=seven-ui').then(r=>r.json());assert.deepEqual(new Set(tasks.tasks.map(t=>t.id)),new Set(workTasks.slice(1).map(t=>t.id)));
   await workDialog.locator('.collaboration-finished summary').click();
   await workDialog.getByRole('button').filter({has:page.getByText('近期核对',{exact:true})}).click();
   const detail=page.getByRole('dialog',{name:'工作会话详情'});await detail.getByText('近期核对的结果',{exact:true}).waitFor();
   await detail.getByRole('button',{name:'删除合作…',exact:true}).click();
   await detail.getByRole('button',{name:'确认删除合作及工作会话',exact:true}).click();
   await workDialog.waitFor();
   assert.equal(existsSync(history.getSessionFile()),true,'Source conversation must be retained');
   report.checks.push('Real work-record listing, 30-day cleanup and individual deletion preserve source chat and needs_attention work');
  }
  await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();
  for(const dark of [false,true]){
   if(width===390&&await page.locator('.sidebar-close-button').isVisible())await page.locator('.sidebar-close-button').click();
   const bottom=page.locator('.standalone-bottom-theme');
   if(await bottom.getAttribute('aria-pressed')!==String(dark))await bottom.click();
   await page.waitForFunction(dark=>document.querySelector('.standalone-bottom-theme')?.getAttribute('aria-pressed')===String(dark),dark);
   const label=dark?'切换日间模式':'切换夜间模式';
   const top=page.locator('.chat-topbar').getByRole('button',{name:label,exact:true});
   assert.equal(await top.locator('svg').innerHTML(),await bottom.locator('svg').innerHTML());
   assert.equal(await bottom.locator('circle').count(),dark?0:1);
   await showSidebar();
   const head=page.locator('.apps-section-head'),all=head.getByRole('button',{name:'全部',exact:true});
   await head.locator('.apps-section-toggle').hover();
   const rowBg=await head.evaluate(el=>getComputedStyle(el).backgroundColor);assert.notEqual(rowBg,'rgba(0, 0, 0, 0)');
   await all.hover();assert.equal(await head.evaluate(el=>getComputedStyle(el).backgroundColor),rowBg);
   const allBg=await all.evaluate(el=>getComputedStyle(el).backgroundColor);assert.notEqual(allBg,rowBg);assert.notEqual(allBg,'rgba(0, 0, 0, 0)');
   await page.screenshot({path:join(reports,width+'-'+(dark?'night':'day')+'-hover.png')});
   const expanded=await head.getByRole('button',{name:/常用应用/}).getAttribute('aria-expanded');
   await all.click();assert.equal(await head.getByRole('button',{name:/常用应用/}).getAttribute('aria-expanded'),'true');
   await head.getByRole('button',{name:'常用',exact:true}).click();
   assert.equal(expanded,'true');
  }
  report.checks.push(width+' day/night icons agree in top and standalone bars; whole app heading hovers and All has independent highlight');
  await showSidebar();await page.getByRole('button',{name:'设置',exact:true}).click();
  await page.locator('.sidebar-footer').getByRole('button',{name:'权限',exact:true}).click();
  await page.getByText('修改项目配置',{exact:true}).first().waitFor();
  assert.equal(await page.getByRole('button',{name:/添加共享|添加权限|添加目录/}).count(),0);
  assert.equal(await page.getByRole('heading',{name:'共享文件与文件夹'}).count(),0);
  await page.screenshot({path:join(reports,width+'-permissions.png')});
  report.checks.push(width+' blank/history have outer gutters; permission settings contain no share/directory editor');
  await context.close();
 }
 assert.deepEqual(report.errors,[]);report.passed=true;
}catch(error){report.failure=String(error.stack);report.output=output.slice(-5000);report.page=await page?.locator('body').innerText().catch(()=>'');await page?.screenshot({path:join(reports,'failure.png')}).catch(()=>{});process.exitCode=1;}
finally{await browser?.close();await web?.close();if(child&&child.exitCode===null){child.kill();await once(child,'exit');}writeFileSync(join(reports,'result.json'),JSON.stringify(report,null,2));rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
console.log(JSON.stringify(report));
