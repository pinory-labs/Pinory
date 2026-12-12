import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {generateKeyPair,SignJWT} from 'jose';
import {promisify} from 'node:util';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright';
import {isolatedEnvironment,verificationBrowserLaunchOptions} from './context.mjs';
import {startVerificationServer} from './local-server.mjs';
import {ownerClient,provisionProjects} from './control-plane.mjs';

const run=promisify(execFile), desktop={width:1280,height:850},mobile={width:390,height:844};
const browser=await chromium.launch(verificationBrowserLaunchOptions(desktop));
// Independent loopback issuers make the actual authorization destination observable.
async function testIssuer() {
  const {privateKey}=await generateKeyPair('RS256');
  let heldToken;
  const server=createServer(async(req,res)=>{
    const issuer=origin+'/api/auth';
    res.setHeader('content-type','application/json');
    if(req.url.endsWith('/.well-known/openid-configuration'))res.end(JSON.stringify({issuer,device_authorization_endpoint:origin+'/device',token_endpoint:origin+'/token'}));
    else if(req.url==='/device')res.end(JSON.stringify({device_code:'test-device',user_code:'test-code',verification_uri:origin+'/approve',expires_in:60,interval:1}));
    else if(req.url==='/token'){
      if (heldToken) await heldToken.promise;
      const id_token=await new SignJWT({name:'Test owner'}).setProtectedHeader({alg:'RS256'}).setIssuer(issuer).setSubject('owner').setAudience('pinory-native').setIssuedAt().setExpirationTime('3m').sign(privateKey);
      res.end(JSON.stringify({access_token:'test-token',token_type:'Bearer',id_token,expires_in:180}));
    }else if(req.url.startsWith('/api/v1/services'))res.end(JSON.stringify({version:1,issuer,subject:'owner',serviceId:'test',name:'Test service',revision:'1',expiresAt:new Date(Date.now()+60000).toISOString(),markets:[],models:null}));
    else {res.statusCode=404;res.end('{}');}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${server.address().port}`;
  return {origin,server,holdToken() {
    heldToken = Promise.withResolvers();
    return () => { heldToken.resolve(); heldToken = undefined; };
  }};
}
const official=await testIssuer(),custom=await testIssuer();
try { for(const [commercial,hasAddress] of [[false,false],[false,true],[true,false],[true,true]]) {
  const root=await mkdtemp(join(tmpdir(),'pinory-owner-maint-')), env=isolatedEnvironment(root);
  const address=official.origin,file=join(root,'edition.json');env.PINORY_SYSTEM_CONFIG=file;
  const expectedAddress=hasAddress?address:'https://account.pinory.org';
  if(commercial || hasAddress)await writeFile(file,JSON.stringify({commercial,...(hasAddress && {accountUrl:address})}));
  const status=async()=>JSON.parse((await run(process.execPath,['scripts/pinory-cli.mjs','--deployment','native','--home',env.PINORY_HOME,'account-status','--json'],{env})).stdout);
  const empty=await status();assert.equal(empty.mode,'uninitialized');assert.equal(existsSync(empty.database),false);
  assert.equal(empty.edition,commercial?'commercial':'community');
  const projects = [['stable', 'host-unrestricted'], ['sandbox', 'project-isolated']].map(([id, executionMode]) =>
    ({ id, name: id, path: join(root, id), summary: '', executionMode }));
  await Promise.all(projects.map(project => mkdir(project.path)));
  await provisionProjects(env.PINORY_HOME, projects);
  const server=await startVerificationServer(env);const {origin}=server;let db,context;
  try {
    const client=await ownerClient(origin);assert.equal((await status()).username,'test-owner');
    const api=(path,method='GET',body,projectId='stable')=>client(origin+'/api/platform/'+path+
      (projectId === null ? '' : '?projectId='+encodeURIComponent(projectId)),{method,...(body&&{headers:{'content-type':'application/json'},body:JSON.stringify(body)})});
    const cache='connection/download-cache';
    const read=await api('connection');assert.equal(read.status,200);
    assert.equal((await read.json()).defaultAddress,expectedAddress);
    for(const [path,method,body] of [['connection','GET'], ['connection','POST',{mode:'personal'}],
      ['connection','POST',{mode:'managed',address}], ['connection/personal.unused','GET'],
      ['connection/personal.unused','DELETE'], ['connection/previous-issuer','DELETE',{issuer:address}],
      ['accounts','GET'], ['accounts/unused','DELETE'], [cache,'GET'], [cache,'PUT',{capacity:0,optOut:true}]]) {
      assert.equal((await api(path,method,body,'sandbox')).status,403,`${method} ${path} from isolated project`);
    }
    for (const project of [null,'unknown']) assert.equal((await api('connection','GET',undefined,project)).status,403);
    assert.equal((await api(cache)).status,403);
    const auth=await (await client(origin+'/api/auth/status')).json();
    assert.deepEqual(auth.accountServices,{personalBinding:true,systemSettings:commercial});
    if(!commercial)assert.equal((await api('connection','POST',{mode:'managed',address})).status,403);
    if(!commercial)assert.equal((await api('connection','POST',{mode:'personal',address:custom.origin})).status,403);
    context=await browser.newContext({viewport:desktop,locale:'en-US'});
    const page=await context.newPage();page.setDefaultTimeout(10000);
    for(const viewport of [mobile,desktop]){await page.setViewportSize(viewport);await page.goto(origin);await page.locator('.auth-recovery summary').click();assert.equal(await page.locator('.auth-recovery code').innerText(),'pinory recover-owner');}
    await client.addBrowserSession(context);await page.goto(origin+'/?projectId=stable');
    await page.locator('.settings-nav summary').click();await page.locator('.settings-nav').getByRole('button',{name:'Account',exact:true}).click();
    const prefs=page.locator('.owner-account-settings');await prefs.waitFor();
    const about = page.getByRole('region', { name: 'About Pinory' });
    const { default: core } = await import('../../package.json', { with: { type: 'json' } });
    assert.ok((await about.getByRole('heading').innerText()).includes(core.version));
    assert.ok((await about.innerText()).includes('LiuXuan'));
    assert.equal(await about.getByRole('link', { name: 'loyos@foxmail.com' }).getAttribute('href'), 'mailto:loyos@foxmail.com');
    assert.equal(await about.getByRole('link', { name: 'pinory.org' }).getAttribute('href'), 'https://pinory.org/');
    const edit=prefs.getByRole('button',{name:'Edit sign-in name'});
    const editor=prefs.getByRole('form',{name:'Edit sign-in name'});
    const name=editor.getByLabel('New sign-in name');
    const password=editor.getByLabel('Current password');
    for(const viewport of [desktop,mobile]){
      await page.setViewportSize(viewport);await edit.click();
      assert.equal(await name.inputValue(),'test-owner');
      assert.ok(await name.evaluate(input=>input===document.activeElement));
      const first=await name.boundingBox(), second=await password.boundingBox();
      if(viewport===mobile)assert.ok(second.y>=first.y+first.height);
      else assert.equal(second.y,first.y);
      assert.ok(await editor.evaluate(form=>form.scrollWidth<=form.clientWidth));
      await name.fill('discard-this');
      if(viewport===desktop)await name.press('Escape');
      else await editor.getByRole('button',{name:'Cancel'}).click();
      assert.ok(await edit.evaluate(button=>button===document.activeElement));
    }
    await edit.click();await name.fill('renamed-owner');await password.fill('incorrect');
    await editor.getByRole('button',{name:'Save name'}).click();
    await editor.getByRole('alert').waitFor();assert.equal(await name.inputValue(),'renamed-owner');
    await password.fill('temporary test password');await password.press('Enter');
    await prefs.locator('.account-identity-list').getByText('renamed-owner',{exact:true}).waitFor();
    assert.equal((await status()).username,'renamed-owner');
    await page.setViewportSize(desktop);
    assert.equal(await prefs.locator('.account-system-settings').count(),commercial?1:0);
    const link=prefs.locator('.account-identity-actions').getByRole('button',{name:'Link Pinory account'});
    await link.waitFor();
    if(commercial){
      const system=prefs.locator('.account-system-settings'),field=system.locator('#account-system-address');
      assert.equal(await field.inputValue(),expectedAddress);
      await field.fill(custom.origin);
      await system.getByRole('button',{name:'Switch to multi-user access'}).click();
      await system.getByRole('button',{name:'Back to personal use'}).click();
      assert.equal(await field.inputValue(),custom.origin);
      if(hasAddress){
        await link.click();
        const identity=prefs.locator('.account-settings-group').first();
        assert.equal(await identity.getByRole('link',{name:'Open confirmation page'}).getAttribute('href'),address+'/approve');
        await identity.getByRole('button',{name:'Cancel',exact:true}).click();
      }
      await system.getByRole('button',{name:'Link account',exact:true}).click();
      assert.equal(await system.getByRole('link',{name:'Open confirmation page'}).getAttribute('href'),custom.origin+'/approve');
      const unlink=prefs.getByRole('button',{name:'Unlink',exact:true});await unlink.waitFor();
      const connection=await(await api('connection')).json();
      assert.equal(connection.mode,'personal');assert.equal(connection.binding.issuer,custom.origin+'/api/auth');
      assert.equal(connection.accounts[0].issuer,connection.binding.issuer);assert.equal((await status()).linked,true);
      assert.equal((await(await fetch(origin+'/api/auth/status')).json()).onlineLogin.name,new URL(custom.origin).host);
      assert.equal((await api(cache)).status,403);
      page.once('dialog',dialog=>dialog.accept());await unlink.click();await unlink.waitFor({state:'detached'});
    }
    if(hasAddress){
      db=new DatabaseSync(empty.database);const issuer=address+'/api/auth',subject='fixture';
      const binding=db.prepare("INSERT OR REPLACE INTO metadata VALUES('owner_online_identity',?)");binding.run(JSON.stringify({issuer,subject,name:'Fixture'}));
      db.prepare('INSERT INTO platform_accounts(id,issuer,summary,credentials) VALUES(?,?,?,?)').run('fixture',issuer,JSON.stringify({id:'fixture',issuer,subject,name:'Fixture',state:'connected'}),'unused');
      assert.equal((await api(cache,'PUT',{capacity:4194304,optOut:true})).status,200);assert.equal((await(await api(cache)).json()).capacity,4194304);
      await page.reload();await page.locator('.settings-nav summary').click();await page.locator('.settings-nav').getByRole('button',{name:'Account',exact:true}).click();
      const downloads=prefs.locator('details').filter({has:page.getByText('Downloads and cache',{exact:true})});await downloads.locator('summary').click();assert.equal(await downloads.locator('[name=size]').inputValue(),'4');
      db.exec(`UPDATE platform_accounts SET summary=json_set(summary,'$.state','expired')`);assert.equal((await api(cache,'DELETE')).status,403);
      const previous='https://previous.example/api/auth';binding.run(JSON.stringify({issuer:previous,subject,name:'Previous'}));
      assert.equal((await api('connection/previous-issuer','DELETE',{issuer:previous})).status,200);assert.equal((await status()).linked,false);
    }
    await page.locator('.settings-page-close').click();
    await page.getByRole('button',{name:'Project menu',exact:true}).click();
    const loaded=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/config-summary' &&
      new URL(response.url()).searchParams.get('projectId')==='sandbox' && response.ok());
    let settingsRequests=0;
    page.on('request', req=>{if(/^\/api\/platform\/(connection|accounts)(?:[/?]|$)/.test(new URL(req.url()).pathname))settingsRequests++;});
    await page.locator('.project-menu-item').filter({hasText:'sandbox'}).click();await loaded;
    const settings=page.locator('.settings-nav');
    if(!(await settings.getByRole('button',{name:'Account',exact:true}).isVisible()))await settings.locator('summary').click();
    await settings.getByRole('button',{name:'Account',exact:true}).click();
    await prefs.locator('.account-identity-list').getByText('renamed-owner',{exact:true}).waitFor();
    assert.equal(await link.count(),0);
    assert.equal(await prefs.locator('.account-system-settings, .account-system-card').count(),0);
    assert.equal(settingsRequests,0,'isolated settings must not request host account data');
    assert.equal(new URL(page.url()).searchParams.get('projectId'),'sandbox');
    if (commercial && hasAddress) {
      await page.goto(origin+'/?projectId=stable');
      await page.locator('.settings-nav summary').click();
      await page.locator('.settings-nav').getByRole('button',{name:'Account',exact:true}).click();
      await link.waitFor();
      await page.goto(origin+'/?projectId=sandbox');
      await page.locator('.settings-nav summary').click();
      await page.locator('.settings-nav').getByRole('button',{name:'Account',exact:true}).click();
      await prefs.locator('.account-identity-list').waitFor();
      assert.equal(await link.count(),0);
      assert.equal(await prefs.locator('.account-system-settings').count(),0);
      const setMode=async executionMode=>{
        const result=await client(origin+'/api/project-runtime-settings',{method:'PATCH',headers:{'content-type':'application/json'},
          body:JSON.stringify({projectId:'sandbox',executionMode})});
        assert.equal(result.status,200,await result.text());
      };
      await setMode('host-unrestricted');
      const release=official.holdToken();
      let flow;
      try {
        const started=await api('connection','POST',{mode:'personal'},'sandbox');
        assert.equal(started.status,200);flow=await started.json();
        await setMode('project-isolated');
      } finally { release(); }
      const deadline=Date.now()+10000;
      for(;;){
        const state=await(await api('connection/'+flow.id)).json();
        if(state.state!=='pending'){
          assert.equal(state.state,'failed');break;
        }
        assert.ok(Date.now()<deadline,'device authorization did not finish');
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      assert.equal((await status()).linked,false);
    }
    console.log(`${commercial?'Commercial':'Community'}, ${hasAddress?'with':'without'} accountUrl: CLI, API and account controls passed`);
  } finally {db?.close();await context?.close();await server.close();assert.equal(dirname(root),resolve(tmpdir()));await rm(root,{recursive:true,force:true,maxRetries:4});}
} } finally {official.server.close();custom.server.close();await browser.close();}
