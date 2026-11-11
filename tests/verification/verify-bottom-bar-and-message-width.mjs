import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createServer} from 'vite';
import {chromium} from 'playwright';
import {hostUiPlugins} from '../../scripts/host-ui-plugins.mjs';
import {verificationTemp,verificationBrowserLaunchOptions} from './context.mjs';

const root=mkdtempSync(join(verificationTemp(),'pinory-bottom-width-'));
const reports=resolve(process.env.PINORY_SCREENSHOT_DIR||'docs/research/verification/assets/ui-interaction-2026-11-10/bottom-bar');
mkdirSync(reports,{recursive:true});
const source=path=>'/@fs/'+resolve(path).replaceAll('\\','/');
writeFileSync(join(root,'index.html'),'<html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="/main.tsx"></script></html>');
writeFileSync(join(root,'main.tsx'),`
import {useState,StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {StandaloneBottomBar} from '${source('app/ui/react/StandaloneBottomBar.tsx')}';
import {ConversationMessages} from '${source('app/ui/react/ConversationMessages.tsx')}';
import '${source('app/ui/styles.css')}';
const apps=Array.from({length:12},(_,i)=>({key:'app-'+i,label:i===11?'早安收银':'应用'+i,icon:i===2?'folder':'app'}));
const no=()=>{};
function App(){
 const [active,setActive]=useState('app-11'),[close,setClose]=useState(false),[dark,setDark]=useState(false),[unpin,setUnpin]=useState(false);
 const [last,setLast]=useState('');
 const compact={message:{id:'compaction-one',role:'system',time:'14:14',text:''},className:'message system-message compact-marker-message',compact:true,compactText:'已总结上下文及项目文件位置 '+('reports/very-long-path-name/').repeat(30)};
 const path='reports/'+('very-long-file-name').repeat(30)+'.csv';
 const code={type:'code',language:'typescript',code:'const path = "'+path+'";'};
 const plain={message:{id:'long',role:'assistant',time:'14:15',text:''},className:'message assistant-message',compact:false,header:null,items:[{key:'path',kind:'block',visible:true,content:{index:0,block:{type:'text',text:path}}},{key:'code',kind:'block',visible:true,content:{index:1,block:code,language:'typescript',copied:false}}]};
 return <main className={'app-shell'+(dark?' dark':'')}>
  <div style={{display:'flex',gap:4,flexWrap:'wrap',padding:6}}>
   <button onClick={()=>setClose(!close)}>显示或隐藏关闭</button><button onClick={()=>setActive('app-0')}>首项</button><button onClick={()=>setActive('app-11')}>末项</button><button onClick={()=>setUnpin(!unpin)}>切换固定</button>
  </div>
  <section className="chat-panel" style={{height:400,display:'flex',flexDirection:'column'}}><div className="message-list"><div className="message-list-content">
   <ConversationMessages rows={[compact,plain]} hasEarlier={false} loadingEarlier={false} summary="" empty={false} loading={false} blankSession={false} onEarlier={no} onCopy={no} onCopyCode={no} onToggleTool={no} onExpandProcess={no}/>
   <div className="tool-activity-details"><pre>{path}</pre></div>
  </div></div></section>
  <StandaloneBottomBar apps={unpin?apps.slice(0,11):apps} activeApp={active==='app-11'?apps[11]:apps[0]} activeKey={active} sidebarOpen={false} dark={dark} showClose={close} showChat={close} chatOpen={false} onOpenSidebar={no} onOpenApp={app=>{setActive(app.key);setLast(app.key)}} onCloseApp={()=>setLast(active)} onToggleTheme={()=>setDark(!dark)} onOpenChat={no}/>
  <output data-testid="last">{last}</output>
 </main>;
}createRoot(document.querySelector('#root')).render(<StrictMode><App/></StrictMode>);
`);
const report={passed:false,checks:[],measurements:[],errors:[]};let web,browser,page;
try{
 web=await createServer({configFile:false,root,plugins:hostUiPlugins(),optimizeDeps:{noDiscovery:true,include:['react','react-dom/client']},server:{host:'127.0.0.1',port:0,fs:{allow:[resolve('.'),root]}},logLevel:'error'});await web.listen();
 browser=await chromium.launch(verificationBrowserLaunchOptions({width:390,height:844}));
 page=await browser.newPage({viewport:{width:390,height:844}});page.on('pageerror',e=>report.errors.push(e.message));
 await page.goto('http://127.0.0.1:'+web.httpServer.address().port,{waitUntil:'commit'});
 await page.locator('.standalone-bottom-app.active').waitFor();
 const visible=async label=>{
  await page.waitForFunction(()=>{const rail=document.querySelector('.standalone-bottom-apps')?.getBoundingClientRect(),active=document.querySelector('.standalone-bottom-app.active')?.getBoundingClientRect();return rail&&active&&active.left>=rail.left-1&&active.right<=rail.right+1;});
  report.measurements.push({label,...await page.locator('.standalone-bottom-apps').evaluate(rail=>{const r=rail.getBoundingClientRect(),a=rail.querySelector('.active').getBoundingClientRect();return {railLeft:r.left,railRight:r.right,activeLeft:a.left,activeRight:a.right,scrollLeft:rail.scrollLeft};})});
 };
 await visible('initial last app');
 await page.getByRole('button',{name:'显示或隐藏关闭'}).click();await visible('close and chat shrink rail');
 await page.screenshot({path:join(reports,'390-current-app.png')});
 await page.getByRole('button',{name:'切换固定'}).click();await visible('active unpinned app remains visible');
 await page.getByRole('button',{name:'首项',exact:true}).click();await visible('switch to first');
 await page.getByRole('button',{name:'末项',exact:true}).click();await visible('switch to last');
 for(const width of [320,390,768]){
  await page.setViewportSize({width,height:844});await visible('resize '+width);
  const bounds=await page.evaluate(()=>{
   const list=document.querySelector('.message-list'),pill=document.querySelector('.compact-marker-pill'),span=pill.querySelector('span'),code=document.querySelector('.message-code-body'),tool=document.querySelector('.tool-activity-details pre');
   return {viewport:innerWidth,page:document.documentElement.scrollWidth,list:list.clientWidth,listScroll:list.scrollWidth,pill:pill.getBoundingClientRect().width,pillText:span.clientWidth,pillTextScroll:span.scrollWidth,ellipsis:getComputedStyle(span).textOverflow,nowrap:getComputedStyle(span).whiteSpace,code:code.clientWidth,codeScroll:code.scrollWidth,codeWrap:getComputedStyle(code).whiteSpace,tool:tool.clientWidth,toolScroll:tool.scrollWidth};
  });
  assert.ok(bounds.page<=width,JSON.stringify(bounds));assert.ok(bounds.listScroll<=bounds.list+1,JSON.stringify(bounds));assert.ok(bounds.pillTextScroll>bounds.pillText);assert.equal(bounds.ellipsis,'ellipsis');assert.equal(bounds.nowrap,'nowrap');assert.equal(bounds.codeWrap,'pre-wrap');assert.ok(bounds.codeScroll<=bounds.code+1);assert.ok(bounds.toolScroll<=bounds.tool+1);
  report.measurements.push({width,...bounds});
  await page.screenshot({path:join(reports,width+'-message-width.png')});
 }
 await page.setViewportSize({width:390,height:844});await visible('return mobile');
 const theme=page.locator('.standalone-bottom-theme');assert.equal(await theme.locator('circle').count(),1);await theme.click();assert.equal(await theme.locator('circle').count(),0);
 await page.locator('.standalone-bottom-close').click();assert.equal(await page.getByTestId('last').innerText(),'app-11');
 const rail=page.locator('.standalone-bottom-apps');await rail.evaluate(el=>el.scrollLeft=0);assert.equal(await rail.evaluate(el=>el.scrollLeft),0,'User can scroll freely after automatic reveal');
 report.checks.push('Current pinned and unpinned App stays fully visible on activation, close/chat appearance and resize; user scrolling remains free','Summary stays one line with ellipsis; long paths, code and tool results wrap without overflowing 320/390/768px','Day sun/night moon and close targets current App');
 assert.deepEqual(report.errors,[]);report.passed=true;
}catch(error){report.failure=String(error.stack);await page?.screenshot({path:join(reports,'failure.png')}).catch(()=>{});process.exitCode=1;}
finally{await browser?.close();await web?.close();writeFileSync(join(reports,'result.json'),JSON.stringify(report,null,2));rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
console.log(JSON.stringify(report));
