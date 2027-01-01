import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createServer} from 'vite';
import {chromium} from 'playwright';
import {hostUiPlugins} from '../../scripts/host-ui-plugins.mjs';
import {hostFixtureResolve,verificationTemp,verificationBrowserLaunchOptions} from './context.mjs';

const root=mkdtempSync(join(verificationTemp(),'pinory-bottom-width-'));
const reports=resolve(process.env.PINORY_SCREENSHOT_DIR||'reports/verification/bottom-bar');
mkdirSync(reports,{recursive:true});
const source=path=>'/@fs/'+resolve(path).replaceAll('\\','/');
writeFileSync(join(root,'index.html'),'<html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="/main.tsx"></script></html>');
writeFileSync(join(root,'main.tsx'),`
import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';

import {ConversationMessages} from '${source('app/ui/react/ConversationMessages.tsx')}';
import '${source('app/ui/styles.css')}';
const no=()=>{};
function App(){
 const summary={kind:'compaction',key:'summary',time:'14:14',detail:'Summary details '+('reports/very-long-path-name/').repeat(30)};
 const path='reports/'+('very-long-file-name').repeat(30)+'.csv';
 const code={type:'code',language:'typescript',code:'const path = "'+path+'";'};
 const plain={message:{id:'long',role:'assistant',time:'14:15',text:''},className:'message assistant-message',header:null,items:[{key:'process',kind:'processGroup',visible:true,expanded:true,entries:[summary]},{key:'path',kind:'block',visible:true,content:{index:0,block:{type:'text',text:path}}},{key:'code',kind:'block',visible:true,content:{index:1,block:code,language:'typescript',copied:false}}]};
 return <main className="app-shell">
  <section className="chat-panel" style={{height:400,display:'flex',flexDirection:'column'}}><div className="message-list"><div className="message-list-content">
   <ConversationMessages rows={[plain]} hasEarlier={false} loadingEarlier={false} summary="" empty={false} loading={false} blankSession={false} onEarlier={no} actions={{onCopy:no,onCopyCode:no,onToggleTool:no,onExpandProcess:no,onExpandProcessGroup:no}}/>
   <div className="tool-activity-details"><pre>{path}</pre></div>
  </div></div></section>
 </main>;
}createRoot(document.querySelector('#root')).render(<StrictMode><App/></StrictMode>);
`);
const report={passed:false,checks:[],measurements:[],errors:[]};let web,browser,page;
try{
 web=await createServer({configFile:false,root,resolve:hostFixtureResolve,plugins:hostUiPlugins(),optimizeDeps:{noDiscovery:true,include:['react','react-dom/client']},server:{host:'127.0.0.1',port:0,fs:{allow:[resolve('.'),root]}},logLevel:'error'});await web.listen();
 browser=await chromium.launch(verificationBrowserLaunchOptions({width:390,height:844}));
 page=await browser.newPage({viewport:{width:390,height:844}});page.on('pageerror',e=>report.errors.push(e.message));
 await page.goto('http://127.0.0.1:'+web.httpServer.address().port,{waitUntil:'commit'});
 await page.locator('.assistant-process-summary').waitFor();
 for(const width of [320,390,768]){
  await page.setViewportSize({width,height:844});
  const bounds=await page.evaluate(()=>{
   const list=document.querySelector('.message-list'),summary=document.querySelector('.assistant-process-summary'),label=summary.querySelector('.assistant-process-summary-label'),detail=summary.querySelector('.assistant-process-summary-detail'),code=document.querySelector('.message-code-body'),tool=document.querySelector('.tool-activity-details pre');
   return {viewport:innerWidth,page:document.documentElement.scrollWidth,list:list.clientWidth,listScroll:list.scrollWidth,labelHeight:label.offsetHeight,labelLineHeight:parseFloat(getComputedStyle(label).lineHeight),labelWeight:Number(getComputedStyle(label).fontWeight),detail:detail.clientWidth,detailScroll:detail.scrollWidth,ellipsis:getComputedStyle(detail).textOverflow,nowrap:getComputedStyle(detail).whiteSpace,code:code.clientWidth,codeScroll:code.scrollWidth,codeWrap:getComputedStyle(code).whiteSpace,tool:tool.clientWidth,toolScroll:tool.scrollWidth};
  });
  assert.ok(bounds.page<=width,JSON.stringify(bounds));assert.ok(bounds.listScroll<=bounds.list+1,JSON.stringify(bounds));assert.ok(bounds.detailScroll>bounds.detail);assert.equal(bounds.ellipsis,'ellipsis');assert.equal(bounds.nowrap,'nowrap');assert.equal(bounds.codeWrap,'pre-wrap');assert.ok(bounds.codeScroll<=bounds.code+1);assert.ok(bounds.toolScroll<=bounds.tool+1);
  assert.ok(bounds.labelHeight<=bounds.labelLineHeight+1 && bounds.labelWeight>=600,JSON.stringify(bounds));
  report.measurements.push({width,...bounds});
  await page.screenshot({path:join(reports,width+'-message-width.png')});
 }
 report.checks.push('Summary stays one line with ellipsis; long paths, code and tool results wrap without overflowing 320/390/768px');
 assert.deepEqual(report.errors,[]);report.passed=true;
}catch(error){report.failure=String(error.stack);await page?.screenshot({path:join(reports,'failure.png')}).catch(()=>{});process.exitCode=1;}
finally{await browser?.close();await web?.close();writeFileSync(join(reports,'result.json'),JSON.stringify(report,null,2));rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
console.log(JSON.stringify(report));
