// Read the ephemeral fixture session on stdin; never put it in URLs or command lines.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {verificationBrowserLaunchOptions} from './context.mjs';
const {origin,cookie,projectId}=JSON.parse(readFileSync(0,'utf8'));
const browser=await chromium.launch(verificationBrowserLaunchOptions({width:1366,height:900}));
try {
  const ctx=await browser.newContext({viewport:{width:1366,height:900},locale:'en-US'});
  const pos=cookie.indexOf('=');
  await ctx.addCookies([{name:cookie.slice(0,pos),value:cookie.slice(pos+1),url:origin,httpOnly:true,sameSite:'Lax'}]);
  const preference=await ctx.request.put(origin+'/api/interface-preference',{data:{scope:'global',preference:'en'}});
  if(!preference.ok())throw new Error(`Saving language preference failed: ${preference.status()}`);
  await ctx.addInitScript(id=>{if(top===window)localStorage.setItem('pinory.activeProjectId',id);},projectId);
  const page=await ctx.newPage();await page.goto(origin);await page.locator('main.workspace').waitFor();
  const link=page.getByText('Open fixture site',{exact:true}).first();
  if(!await link.isVisible())await page.getByText('Preview fixture',{exact:true}).filter({visible:true}).last().click();
  await link.click();const doc=page.frameLocator('.document-preview-frame').frameLocator('iframe');
  await doc.getByText('Local script loaded').waitFor();
  assert.equal(await doc.locator('img').evaluate(async img=>{await img.decode();return img.naturalWidth;}),160);
  console.log('PASS independent Linux browser opened the container site over HTTP and decoded its root-relative image.');
} finally {await browser.close();}
