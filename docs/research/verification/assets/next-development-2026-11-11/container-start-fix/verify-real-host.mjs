import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'file:///F:/Pinory/node_modules/playwright/index.mjs';
import { ownerClient } from 'file:///F:/Pinory/tests/verification/control-plane.mjs';
import { isolatedEnvironment, grantProjectManagementScope, verificationBrowserLaunchOptions } from 'file:///F:/Pinory/tests/verification/context.mjs';
import { projectExtensionDataLabels, projectExtensionDataVolumeName } from 'file:///F:/Pinory/app/core/security/sandbox/project-containers.ts';
import { runContainerCommand } from 'file:///F:/Pinory/app/core/security/sandbox/container-command.ts';

const output='E:/pinory-next-validation/20261111/container-start-fix';
const root=mkdtempSync(join(output,'ui-')),home=join(root,'home'),project=join(root,'project');
mkdirSync(join(home,'.pi/pinory'),{recursive:true});
copyFileSync('F:/Pinory/userdata/.pi/pinory/security-runner.json',join(home,'.pi/pinory/security-runner.json'));
mkdirSync(join(project,'.pi'),{recursive:true});
writeFileSync(join(project,'.pi/settings.json'),JSON.stringify({apps:{entries:{'pinory-files':{enabled:true}}}}));
writeFileSync(join(project,'runner-v5-proof.txt'),'Temporary file for Runner configuration verification');
const disabled=Object.fromEntries(['pi-channels','pi-knowledge','pinory-memory'].map(id=>[id,{enabled:false}]));
writeFileSync(join(home,'.pi/settings.json'),JSON.stringify({plugins:{entries:disabled}}));
let child,browser,client,origin,projectId,permissionProjectId,serverOutput='',released=false;
const errors=[],checks=[],failures=[];
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function api(path,body,method='POST'){
 const response=await client(origin+path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(90000)});
 const result=await response.json();assert.equal(response.status,200,JSON.stringify(result));return result;
}
try{
 const reservation=createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');
 const port=reservation.address().port;await new Promise(resolve=>reservation.close(resolve));origin='http://127.0.0.1:'+port;
 const env={...isolatedEnvironment(root),PINORY_HOME:home,PINORY_HOST:'127.0.0.1',PINORY_PORT:String(port),PI_OFFLINE:'1',PI_SKIP_VERSION_CHECK:'1'};
 delete env.PINORY_CONTAINER_IMAGE;
 child=spawn(process.execPath,['--experimental-strip-types','F:/Pinory/app/server/server.ts'],{cwd:'F:/Pinory',env,windowsHide:true,stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',chunk=>serverOutput+=chunk);child.stderr.on('data',chunk=>serverOutput+=chunk);
 const deadline=Date.now()+45000;
 for(;;){try{if((await(await fetch(origin+'/api/auth/status')).json()).required)break;}catch{}assert.ok(child.exitCode===null&&Date.now()<deadline,serverOutput);await pause(100);}
 client=await ownerClient(origin);
 permissionProjectId=await grantProjectManagementScope(origin,client);
 const created=await api('/api/projects',{name:'Runner configuration verification',path:project,permissionProjectId});projectId=created.project.id;
 await api('/api/project-runtime-settings',{projectId,executionMode:'project-isolated',approvalMode:'trusted'},'PATCH');
 const runtime={name:'docker',executable:'C:/Program Files/WSL/wsl.exe',distribution:'Ubuntu'};
 const volume=projectExtensionDataVolumeName(project),labels=projectExtensionDataLabels(project);
 const volumeCreated=await runContainerCommand(runtime,['volume','create','--label','com.pinory.installation='+labels.installation,'--label','com.pinory.project='+labels.project,volume],15000);
 assert.equal(volumeCreated.code,0,volumeCreated.stderr);
 const seeded=await runContainerCommand(runtime,['run','--rm','--user','0:0','--mount',`type=volume,source=${volume},target=/data`,'--entrypoint','/bin/sh','pinory-security-runner:supervisor-v5','-ec','echo retained > /data/retained-proof.txt; chown 65532:65532 /data; chmod 755 /data'],15000);
 assert.equal(seeded.code,0,seeded.stderr);
 checks.push('Seeded a private volume with the same non-root ownership and permissions as the failing live project');
 const status=await(await client(origin+'/api/security/runner-status')).json();
 assert.equal(status.effective.image,'pinory-security-runner:supervisor-v5');assert.equal(status.effective.overridden.image,false);
 browser=await chromium.launch(verificationBrowserLaunchOptions({width:1280,height:900}));
 const context=await browser.newContext({viewport:{width:1280,height:900}});await client.addBrowserSession(context);
 await context.addInitScript(id=>{if(window===window.top)localStorage.setItem('pinory.activeProjectId',id);},projectId);
 const page=await context.newPage();page.setDefaultTimeout(30000);page.on('pageerror',error=>errors.push(error.message));
 await page.goto(origin,{waitUntil:'domcontentloaded'});await page.locator('.workspace').waitFor();
 await page.locator('.sidebar .apps-all-button').click();await page.getByRole('button',{name:'打开 文件',exact:true}).click();
 let frame=await(await page.locator('iframe[title="文件"]').elementHandle()).contentFrame();
 await frame.locator('.native-file-app').waitFor({timeout:90000});
 await frame.getByText('runner-v5-proof.txt',{exact:true}).first().waitFor({timeout:90000});
 await page.locator('.app-host-status').waitFor({state:'hidden',timeout:90000});
 checks.push('Real host opens the Docker-isolated Files App with the retained non-root-owned volume and saved configuration');
 await page.screenshot({path:join(output,'files-open.png')});
 await page.getByRole('button',{name:'应用操作',exact:true}).click();
 const reloaded=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname.endsWith('/reload'),{timeout:90000});
 await page.getByRole('menuitem',{name:'重载应用',exact:true}).click();
 const response=await reloaded;assert.equal(response.status(),200,await response.text());
 await page.locator('.app-host-status').waitFor({state:'hidden',timeout:90000});
 frame=await(await page.locator('iframe[title="文件"]').elementHandle()).contentFrame();
 await frame.getByText('runner-v5-proof.txt',{exact:true}).first().waitFor({timeout:90000});
 checks.push('Production host lifecycle reloads Files successfully and the project file remains visible');
 assert.deepEqual(errors,[]);await page.screenshot({path:join(output,'files-reloaded.png')});
}catch(error){failures.push(error);console.error(error);}
finally{
 await browser?.close();
 if(projectId&&client&&child?.exitCode===null){
  try{await api('/api/project-delete',{projectId,permissionProjectId,mode:'keepData'});released=true;checks.push('Temporary project, container and private volume removed through the production deletion API');}
  catch(error){failures.push(error);console.error(error);}
 }else if(!projectId)released=true;
 if(child?.exitCode===null&&child.signalCode===null){
  const exited=once(child,'exit');child.kill();await Promise.race([exited,pause(10000)]);
  if(child.exitCode===null&&child.signalCode===null){failures.push(new Error('Temporary host did not exit'));released=false;}
 }
 writeFileSync(join(output,'real-host-server.log'),serverOutput);
 if(released)rmSync(root,{recursive:true,force:true,maxRetries:6,retryDelay:100});else console.error('Retained test directory:',root);
 const result={checkedAt:new Date().toISOString(),checks,errors,failures:failures.map(error=>error.message),temporaryResourcesReleased:released,scope:'Temporary real source host and current built frontend; saved live Runner configuration copied without image override'};
 writeFileSync(join(output,'real-host-result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
}
if(failures.length)process.exitCode=1;
