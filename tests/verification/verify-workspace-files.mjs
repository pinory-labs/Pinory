// Real release UI and server, synthetic project data, no model requests.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { isolatedEnvironment } from './context.mjs';

const root=mkdtempSync(join(tmpdir(),'pinory-workspace-files-')), project=join(root,'project');
mkdirSync(project); mkdirSync(join(root,'home/.pi'),{recursive:true});
writeFileSync(join(root,'home/.pi/settings.json'),JSON.stringify({approvalMode:'trusted'}));
mkdirSync(join(project,'reports'));
writeFileSync(join(project,'reports/linked.md'),'# 第二份文档\n\n[返回报告](readme.md)\n\n'+Array.from({length:60},(_,i)=>`第 ${i+1} 行内容\n`).join('')+'\n## 末尾标题\n');
writeFileSync(join(project,'reports/readme.md'),`# 目录\n\n[相对文档](linked.md)\n\n[Windows 或 Linux 绝对路径](<${project.replaceAll('\\','/')}/reports/linked.md>)\n\n[文件 URL](<${pathToFileURL(join(project,'reports/linked.md'))}>)\n\n[跨文档标题](linked.md#末尾标题)\n\n[指定行号](linked.md:35)\n\n[网页](https://example.invalid/help)\n\n[容器不可用的旧盘符](Z:/old-project/readme.md)\n\n[本页标题](#目录)\n`);
let child,browser,page,output='',release;
let gate=new Promise(done=>{release=done;});
const checks=[],errors=[],requests=[],measurements=[];
const check=label=>{checks.push(label);console.log('PASS',label);};
const pause=ms=>new Promise(done=>setTimeout(done,ms));
const waitForScroll=async frame=>{const deadline=Date.now()+5000;while(Date.now()<deadline){if(await frame.locator('.right-panel-preview-content').evaluate(element=>element.scrollTop>0))return;await pause(25);}assert.fail('preview scrolled to requested location');};
try{
 const reservation=createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');
 const port=reservation.address().port;await new Promise(done=>reservation.close(done));const origin=`http://127.0.0.1:${port}`;
 child=spawn(process.execPath,['build/server/server.js'],{windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...isolatedEnvironment(root),PINORY_HOST:'127.0.0.1',PINORY_PORT:String(port),PI_OFFLINE:'1',PI_SKIP_VERSION_CHECK:'1'}});
 child.stdout.on('data',data=>output+=data);child.stderr.on('data',data=>output+=data);
 const deadline=Date.now()+25000;
 while(true){try{if((await(await fetch(origin+'/api/health')).json()).ok)break;}catch{}assert.ok(Date.now()<deadline&&child.exitCode===null,output);await pause(50);}
 const post=async(path,body)=>{const response=await fetch(origin+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const data=await response.json();assert.equal(response.status,200,JSON.stringify(data));return data;};
 const {project:registered}=await post('/api/projects',{path:project,name:'File fixture'});
 const initialPolicy=await fetch(origin+'/api/project-runtime-settings',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({projectId:registered.id,directoryRestriction:'project',approvalMode:'trusted',executionProfile:'trusted-local'})});assert.equal(initialPolicy.status,200);
 const firstProject=join(root,'first-project');mkdirSync(firstProject);
 await post('/api/projects',{path:firstProject,name:'Bootstrap first project'});
 const bootstrap=await(await fetch(origin+'/api/bootstrap')).json();
 assert.notEqual(bootstrap.projects[0].id,registered.id,'exercise restored project instead of bootstrap first-project shortcut');
 const session=SessionManager.create(project,join(root,'home/.pi/sessions'));
 session.appendMessage({role:'user',content:[{type:'text',text:'测试文件打开'}],timestamp:Date.now()});
 session.appendMessage({role:'assistant',content:[{type:'text',text:`报告在 [查看报告](<${project.replaceAll('\\','/')}/reports/readme.md>)，也可点击 \`reports/readme.md\`。`}],api:'openai-completions',provider:'fixture',model:'fixture',usage:{input:10,output:10,cacheRead:0,cacheWrite:0,totalTokens:20,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:'stop',timestamp:Date.now()});
 const outsidePath=join(root,'outside.md');writeFileSync(outsidePath,'# 项目外原件\n\n外部内容');
 const originalReport=readFileSync(join(project,'reports/readme.md'),'utf8');
 writeFileSync(join(project,'reports/readme.md'),originalReport+'\n[项目外文件](<'+outsidePath.replaceAll('\\','/')+'>)\n\n[未知格式](../unsupported.bin)\n');
 writeFileSync(join(project,'unsupported.bin'),'unsupported');
 const sessionId=session.getSessionId();
 browser=await chromium.launch({headless:true,executablePath:process.env.PINORY_CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe'});
 const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'});
 await context.addInitScript(projectId=>{if(window!==window.top)return;localStorage.setItem('pinory.activeProjectId',projectId);Object.defineProperty(navigator,'standalone',{value:true});},registered.id);
 page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',error=>errors.push(error.message));
 let historyStarted=false,historyFinished=false;
 await page.route('**/api/sessions/'+sessionId+'?*',async route=>{historyStarted=true;await gate;if(!page.isClosed()){await route.continue().catch(()=>{});historyFinished=true;}});
 page.on('request',request=>requests.push({path:new URL(request.url()).pathname,at:Date.now()}));
 await context.route('https://example.invalid/**',route=>route.fulfill({contentType:'text/html',body:'external link opened'}));
 const start=Date.now();await page.goto(origin,{waitUntil:'domcontentloaded'});
 await page.locator('.workspace').waitFor();
 const until=Date.now()+20000;while(!historyStarted){assert.ok(Date.now()<until,'history request started');await pause(30);}
 // Menus are independently usable while the selected conversation never replies.
 await page.getByRole('button',{name:'显示侧边栏',exact:true}).click();
 await page.locator('.sidebar .apps-all-button').click();
 await page.getByRole('button',{name:'打开 文件',exact:true}).click();
 const element=await page.locator('iframe[title="文件"]').elementHandle(),frame=await element.contentFrame();
 await frame.locator('.native-file-app').waitFor();
 await frame.getByText('reports',{exact:true}).first().waitFor();
 assert.equal(historyFinished,false);assert.equal(page.isClosed(),false);
 for(const path of ['/api/skills','/api/resources','/api/config-summary','/api/prompt-files'])assert.ok(requests.some(row=>row.path===path),'independent menu '+path);
 measurements.push({name:'mobile App usable with history blocked',elapsedMs:Date.now()-start});
 check('iPhone standalone workspace loads menus and opens Files while chat history is deliberately blocked');
 release();gate=Promise.resolve();
 // Reload restores chat and allows testing the actual message link UI.
 await page.reload({waitUntil:'domcontentloaded'});
 await page.getByRole('link',{name:'查看报告',exact:true}).waitFor();
 await page.getByRole('link',{name:'查看报告',exact:true}).click();
 await page.getByRole('dialog',{name:'打开方式'}).waitFor();
 const download=page.getByRole('link',{name:'下载文件',exact:true});
 assert.match(await download.getAttribute('href'),/operation=download/);
 const downloaded=await fetch(origin+await download.getAttribute('href'));assert.equal(downloaded.status,200);assert.match(await downloaded.text(),/相对文档/);
 const downloadEvent=page.waitForEvent('download');await download.click();
 assert.equal((await downloadEvent).suggestedFilename(),'readme.md');
 await page.getByRole('link',{name:'查看报告',exact:true}).click();
 await page.getByRole('checkbox',{name:'以后用所选应用打开这类文件'}).check();
 await page.locator('.app-share-target').filter({hasText:'文件'}).click();
 const files=await(await page.locator('iframe[title="文件"]').elementHandle()).contentFrame();
 await files.locator('.markdown-preview').getByRole('link',{name:'相对文档',exact:true}).waitFor();
 assert.equal(existsSync(join(project,'Attachments')),false,'preview must open original file without importing a copy');
 check('Chat links choose an App, remember it only after success, and open the original without copying');
 const associations=await(await fetch(origin+'/api/file-associations')).json();assert.equal(associations.associations['.md'],'pinory-files:files');
 await files.getByRole('link',{name:'相对文档',exact:true}).click();
 await files.locator('.markdown-preview').getByRole('heading',{name:'第二份文档',exact:true}).waitFor();
 check('Markdown relative links resolve from the document directory inside the Files App');
 for(const label of ['Windows 或 Linux 绝对路径','文件 URL','跨文档标题']){
   await files.getByRole('link',{name:'返回报告',exact:true}).click();
   await files.getByRole('link',{name:label,exact:true}).click();
   await files.getByRole('heading',{name:'第二份文档',exact:true}).waitFor();
   if(label==='跨文档标题')await waitForScroll(files);
 }
 await files.getByRole('link',{name:'返回报告',exact:true}).click();
 await files.getByRole('link',{name:'指定行号',exact:true}).click();
 await files.locator('.right-panel-preview-content pre').waitFor();await waitForScroll(files);
 check('Markdown absolute/file URL links and cross-document heading/line locations work in the real Files UI');
 // Navigate back via chat's path link, retaining the same App and using its normal navigation contract.
 await page.reload({waitUntil:'domcontentloaded'});
 await page.getByRole('link',{name:'查看报告',exact:true}).click();
 const reopened=await(await page.locator('iframe[title="文件"]').elementHandle()).contentFrame();
 await reopened.getByRole('link',{name:'容器不可用的旧盘符',exact:true}).click();
 await reopened.locator('.native-file-status.error').filter({hasText:/Z:|ENOENT|不存在/}).waitFor();
 await reopened.getByRole('link',{name:'本页标题',exact:true}).click();
 await reopened.locator('.markdown-preview').getByRole('heading',{name:'目录',exact:true}).waitFor();
 const popupPromise=context.waitForEvent('page');await reopened.getByRole('link',{name:'网页',exact:true}).click();
 const popup=await popupPromise;await popup.waitForURL('https://example.invalid/help');await popup.close();
 check('Remembered defaults survive reload; sandboxed Markdown routes web links through the host and reports unavailable server paths');
 await page.evaluate(()=>{window.open=()=>null;});
 await reopened.getByRole('link',{name:'网页',exact:true}).click();
 await page.getByRole('dialog',{name:'打开外部链接',exact:true}).waitFor();
 const fallbackPage=context.waitForEvent('page');await page.getByRole('link',{name:'打开链接',exact:true}).click();
 const fallback=await fallbackPage;await fallback.waitForURL('https://example.invalid/help');await fallback.close();
 check('Popup blocking offers a real user-click link instead of silently failing');
 // Direct save edits the original. A concurrent outside edit must preserve the draft.
 if(await page.getByRole('dialog',{name:'打开外部链接',exact:true}).count()) await page.getByRole('dialog',{name:'打开外部链接',exact:true}).getByRole('button',{name:'关闭',exact:true}).click();
 await reopened.getByRole('button',{name:'编辑文本',exact:true}).click();
 const reportContent=readFileSync(join(project,'reports/readme.md'),'utf8');
 await reopened.locator('textarea.preview-editor').fill(reportContent+'\n本次直接保存\n');
 await reopened.getByRole('button',{name:'保存',exact:true}).click();
 await reopened.getByText('已保存 readme.md。',{exact:true}).waitFor();
 assert.match(readFileSync(join(project,'reports/readme.md'),'utf8'),/本次直接保存/);
 await reopened.getByRole('button',{name:'编辑文本',exact:true}).click();
 await reopened.locator('textarea.preview-editor').fill('必须保留的草稿');
 writeFileSync(join(project,'reports/readme.md'),reportContent+'\n其他程序修改\n');
 await reopened.getByRole('button',{name:'保存',exact:true}).click();
 await reopened.locator('.native-file-status.error').filter({hasText:'已被修改'}).waitFor();
 assert.equal(await reopened.locator('textarea.preview-editor').inputValue(),'必须保留的草稿');
 assert.match(readFileSync(join(project,'reports/readme.md'),'utf8'),/其他程序修改/);
 await reopened.getByRole('button',{name:'取消编辑',exact:true}).click();
 check('Editing saves the server original; stale save keeps both external edits and the App draft');
 // Unknown formats offer download without choosing an arbitrary App.
 await reopened.getByRole('link',{name:'未知格式',exact:true}).click();
 await page.getByRole('dialog',{name:'打开方式',exact:true}).waitFor();
 assert.equal(await page.locator('.app-share-target').count(),0);
 await page.getByRole('dialog',{name:'打开方式',exact:true}).getByRole('button',{name:'取消',exact:true}).click();
 check('Unsupported files retain download and are not silently assigned to Files');
 // Host scope controls the same external file, including App-origin requests.
 await reopened.getByRole('link',{name:'项目外文件',exact:true}).click();
 await reopened.locator('.native-file-status.error').filter({hasText:/超出|权限|根目录/}).waitFor();
 const policy=await fetch(origin+'/api/project-runtime-settings',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({projectId:registered.id,directoryRestriction:'unrestricted'})});assert.equal(policy.status,200);
 await reopened.getByRole('link',{name:'项目外文件',exact:true}).click();
 await reopened.getByRole('heading',{name:'项目外原件',exact:true}).waitFor();
 await reopened.getByRole('button',{name:'编辑文本',exact:true}).click();
 await reopened.locator('textarea.preview-editor').fill('# 项目外原件\n\n直接改回外部原件');
 await reopened.getByRole('button',{name:'保存',exact:true}).click();
 await reopened.getByText('已保存 outside.md。',{exact:true}).waitFor();
 assert.match(readFileSync(outsidePath,'utf8'),/直接改回外部原件/);
 check('Project scope rejects external opens; unrestricted allows opening and saving that same original');
 // Save As explicitly creates a different server file; subsequent Save follows the new binding.
 await reopened.getByRole('button',{name:'另存为',exact:true}).click();
 const saveDialog=page.getByRole('dialog',{name:'保存文件',exact:true});await saveDialog.waitFor();
 const copyPath=join(root,'copy.md').replaceAll('\\','/');
 await saveDialog.getByLabel('服务器文件路径').fill(copyPath);await saveDialog.getByRole('button',{name:'保存文件',exact:true}).click();
 await reopened.getByText('已另存为 '+copyPath,{exact:true}).waitFor();
 assert.match(readFileSync(join(root,'copy.md'),'utf8'),/直接改回外部原件/);
 await reopened.getByRole('button',{name:'编辑文本',exact:true}).click();await reopened.locator('textarea.preview-editor').fill('# 新绑定文件');
 await reopened.getByRole('button',{name:'保存',exact:true}).click();await reopened.getByText('已保存 copy.md。',{exact:true}).waitFor();
 assert.equal(readFileSync(join(root,'copy.md'),'utf8'),'# 新绑定文件');assert.match(readFileSync(outsidePath,'utf8'),/直接改回外部原件/);
 assert.equal(existsSync(join(project,'Attachments')),false);
 check('Save As creates an explicit new file; later saves update the new binding and leave the prior original intact');
 // Settings remove the shared association through the existing single Save button.
 await page.getByRole('button',{name:'打开设置导航',exact:true}).click();await page.locator('.brand-button').click();
 const settingsDialog=page.getByRole('dialog',{name:'设置',exact:true});await settingsDialog.waitFor();
 await settingsDialog.getByRole('button',{name:'取消关联',exact:true}).scrollIntoViewIfNeeded();await page.screenshot({path:join(root,'settings-mobile.png')});
 await settingsDialog.getByRole('button',{name:'取消关联',exact:true}).click();const savedSettings=page.waitForResponse(response=>response.url().includes('/api/file-associations')&&response.request().method()==='PATCH');
 await settingsDialog.getByRole('button',{name:'保存设置',exact:true}).click();await savedSettings;
 const removed=await(await fetch(origin+'/api/file-associations')).json();assert.equal(removed.associations['.md'],undefined);
 check('Settings cancel file associations through the existing single Save settings button');
 assert.deepEqual(errors,[]);
 writeFileSync(resolve('reports/file-associations-results-2026-10-23.json'),JSON.stringify({passed:true,checks,measurements,errors,root,modelRequests:0},null,2));
}catch(error){
 const frames=page?await Promise.all(page.frames().map(frame=>frame.locator('body').innerText().catch(()=>''))):[];
 writeFileSync(resolve('reports/file-associations-failure-2026-10-23.json'),JSON.stringify({checks,errors,output,requests,error:error.stack,root,frames},null,2));throw error;
}finally{release?.();await browser?.close();if(child&&child.exitCode===null){child.kill();await once(child,'exit');}}
