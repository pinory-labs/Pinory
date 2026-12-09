import assert from 'node:assert/strict';
import {join} from 'node:path';

// Inject only the contents of the queue. The production host UI, focus handling,
// fullscreen API and user decisions all run in the browser.
export async function verifyApprovalPlacement(page,projectId,width,out,theme='standard',chat=false) {
  const requests=[], decisions=[];
  const row=(id,interactive,sessionId)=>({id,createdAt:new Date().toISOString(),expiresAt:null,deferred:!interactive,
    request:{capability:'net.connect',operation:'network.test',interactive,
      principal:{projectId,sessionId,chain:[{kind:interactive?'app':'plugin',id:'placement-test'}]},resource:{kind:'network',host:'example.invalid'}}});
  const pending='**/api/security/approvals?*', action='**/api/security/approvals/placement-*', secret=/\/api\/secrets\/pending(?:[/?]|$)/;
  let credential, credentialDetail=false;
  await page.route(pending,r=>r.fulfill({json:{approvals:requests}}));
  await page.route(action,r=>{
    const id=new URL(r.request().url()).pathname.split('/').at(-1);
    const index=requests.findIndex(v=>v.id===id);assert.notEqual(index,-1);
    requests.splice(index,1);decisions.push(r.request().postDataJSON());return r.fulfill({json:{success:true}});
  });
  await page.route(secret,r=>{
    if(r.request().method()==='POST'){credential=undefined;return r.fulfill({json:{success:true}});}
    const list=new URL(r.request().url()).pathname.endsWith('/pending');
    if(!list)credentialDetail=true;
    return r.fulfill({json:list?{requests:credential?[credential]:[]}:{request:credential,providerStatus:{requiresUnlock:false}}});
  });
  const modal=page.locator('dialog.host-approval-dialog:modal'),banner=page.locator('.host-approval-reminder button');
  const origin=chat?page.locator('textarea:visible').first():page.getByRole('combobox',{name:'审批等待时间',exact:true});
  const dock=theme==='desktop' && width===1024;
  const entry=dock?page.locator('.workspace-desktop-dock').getByRole('button',{name:/待审批/}):banner;
  try {
    await origin.focus();
    requests.push(row('placement-background',false),row('placement-other-session',true,'another-session'));
    if(chat) await origin.fill('未发送的草稿');
    await entry.waitFor();assert.equal(await origin.evaluate(e=>e===document.activeElement),true);
    assert.equal(await modal.count(),0);assert.match(await entry.getAttribute('aria-label'),/2/);
    if(dock){
      await banner.waitFor({state:'detached'});
      await entry.click();await modal.getByRole('button',{name:'稍后处理'}).click();
      await entry.waitFor();await origin.focus();
    }
    // A full-screen host surface is the same browser primitive used by ReactAppHost.
    await origin.evaluate(el=>(el.closest('.settings-page')??el.parentElement.parentElement).requestFullscreen());
    await banner.click();await modal.getByRole('button',{name:'稍后处理'}).click();
    await banner.waitFor();assert.equal(await origin.evaluate(e=>e===document.activeElement),true);
    await banner.click();
    const card=modal.locator('.security-approval-card');
    await card.waitFor();const box=await modal.boundingBox(),vp=page.viewportSize();
    assert.ok(box.x>=-1&&box.x+box.width<=width+1);
    assert.ok(width<=600?Math.abs(box.y+box.height-vp.height)<3:Math.abs(box.y+box.height/2-vp.height/2)<3);
    await page.screenshot({path:join(out,`approval-${theme}-${width}.png`)});
    await modal.getByRole('button',{name:'本次忽略'}).click();
    await modal.getByRole('button',{name:'不允许'}).click();await modal.waitFor({state:'detached'});
    await page.evaluate(()=>document.exitFullscreen());
    await origin.focus();
    requests.push(row('placement-foreground',true));
    await card.waitFor();
    credential={kind:'use',id:'placement-secret',projectId,pluginId:'fixture',secretRef:{source:'provider',provider:'test',id:'test'},field:'secret',action:'api_auth',approvalFields:['secret'],expiresAt:null};
    const vault=page.locator('dialog.host-credential-dialog:modal');await vault.waitFor();
    assert.equal(credentialDetail,true);
    assert.equal(await modal.count(),1);assert.equal(await card.count(),0);
    await vault.getByRole('button',{name:'拒绝',exact:true}).click();await card.waitFor();
    await modal.getByRole('button',{name:'允许',exact:true}).click();await modal.waitFor({state:'detached'});
    assert.equal(await origin.evaluate(e=>e===document.activeElement),true);
    if(chat)assert.equal(await origin.inputValue(),'未发送的草稿');
    assert.deepEqual(decisions.map(({action,remember})=>[action,remember]),[['deny',false],['deny',true],['approve',true]]);
  } finally {
    await page.unroute(pending);await page.unroute(action);await page.unroute(secret);
  }
}
