import { chromium } from "playwright";
import { join } from "node:path";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { isolatedEnvironment, verificationBrowserLaunchOptions, verificationTemp } from "./context.mjs";
import { ownerClient, provisionProjects } from "./control-plane.mjs";
import { startVerificationServer } from "./local-server.mjs";

// Production assets and an isolated account. Never measure against a user's workspace.
const root = await mkdtemp(join(verificationTemp(), "workspace-entry-"));
let browser, server;
try {
  const env = isolatedEnvironment(root), project = join(root, "project");
  await mkdir(project);
  await provisionProjects(env.PINORY_HOME, [{id:"entry",path:project,name:"Entry",summary:"",executionMode:"host-unrestricted"}]);
  server = await startVerificationServer(env);
  const api = await ownerClient(server.origin), viewport = {width:1366,height:900};
  browser = await chromium.launch(verificationBrowserLaunchOptions(viewport));
  const ctx = await browser.newContext({viewport});
  await api.addBrowserSession(ctx);
  for (let i=0;i<4;i++) {
    const page=await ctx.newPage(), counts={};
    page.on("request",r=>{const path=new URL(r.url()).pathname;if(path.startsWith("/api/"))counts[path]=(counts[path]??0)+1;});
    const start=performance.now();
    await page.goto(server.origin,{waitUntil:"commit"});
    await page.locator(".chat-panel:visible .composer textarea").waitFor();
    const readyMs=Math.round(performance.now()-start);
    // Fixed observation window, independent of long-lived event sockets.
    await page.waitForTimeout(1500);
    console.log(JSON.stringify({sample:i+1,readyMs,counts}));
    await page.close();
  }
} finally { await browser?.close(); await server?.close(); await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}); }
