// Windows measurements on a disposable local page and Profile only.
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { verificationTemp as tmpdir } from "../verification/context.mjs";
import { join } from "node:path";
import { browserCall, browserPanelCall, stopBrowserServices } from "../../app/builtin-apps/browser/service.ts";
import { coreBrowserTools } from "../../app/builtin-apps/browser/plan.ts";
import { writeProjectRuntimeSettings } from "../../app/core/project-settings.ts";
import { listMcpRuntimes } from "../../app/core/mcp-runtime-registry.ts";
const root=mkdtempSync(join(tmpdir(),"pinory-browser-perf-")); mkdirSync(join(root,".pi")); writeProjectRuntimeSettings(root,{approvalMode:"off"});
const rows=[], output=process.env.PINORY_BROWSER_PERF_FILE; let browserPid;
const site=createServer((_req,res)=>res.end('<title>Local performance fixture</title><h1>Browser core measurement</h1><input>')); site.listen(0,"127.0.0.1"); await new Promise(r=>site.once("listening",r));
function memory(state, extra={}) {
  const runtime=listMcpRuntimes({cwd:root}).find(r=>r.pluginId==="pinory-browser"), pid=runtime?.pid;
  let components=[];
  if(process.platform==="win32"&&pid) {
    const code=`$all=Get-CimInstance Win32_Process; $ids=[System.Collections.Generic.HashSet[int]]::new(); [void]$ids.Add(${pid}); $parent=$all | Where-Object ProcessId -eq ${pid}; if($parent){[void]$ids.Add([int]$parent.ParentProcessId)}; do{$changed=$false; foreach($p in $all){if($ids.Contains([int]$p.ParentProcessId)-and $ids.Add([int]$p.ProcessId)){$changed=$true}}}while($changed); @($all|Where-Object {$ids.Contains([int]$_.ProcessId)}|ForEach-Object {$p=Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; if($p){[pscustomobject]@{name=$_.Name;workingSetBytes=$p.WorkingSet64;privateBytes=$p.PrivateMemorySize64}}})|ConvertTo-Json -Compress`;
    const read=spawnSync("powershell.exe",["-NoProfile","-Command",code],{encoding:"utf8",windowsHide:true}); if(read.status===0&&read.stdout.trim()) components=JSON.parse(read.stdout);
  }
  rows.push({state,hostRssBytes:process.memoryUsage().rss,workerCount:listMcpRuntimes({cwd:root}).filter(r=>r.pluginId==="pinory-browser"&&r.status==="running").length,components,...extra});
}
async function call(name,args){const r=await browserCall(root,name,args);if(r.isError)throw new Error(JSON.stringify(r.structuredContent));return r.structuredContent;}
try {
  const started=performance.now(); const tools=coreBrowserTools(); memory("unused",{schemaReadMs:performance.now()-started,tools:tools.length});
  const cold=performance.now(); await call("account_save",{accountId:"default",mode:"fingerprint",fingerprintSeed:2048069166,disableSpoofing:["canvas"],allowedDomains:["127.0.0.1"],confirm:true}); const workerStartMs=performance.now()-cold;
  const launchedAt=performance.now(); const launched=await call("browser_launch",{session:"perf",accountId:"default",headed:false,url:`http://127.0.0.1:${site.address().port}/`,confirm:true});browserPid=launched.pid;
  memory("headless",{workerStartMs,browserLaunchMs:performance.now()-launchedAt});
  const frameAt=performance.now(); const view=await browserPanelCall(root,"perf-viewer","bootstrap");memory("watch",{firstFrameMs:performance.now()-frameAt,frameBytes:Buffer.from(view.view.image.split(",")[1],"base64").length});
  await new Promise(r=>setTimeout(r,1600));const takeoverAt=performance.now(); await browserPanelCall(root,"perf-viewer","take_control"); memory("takeover",{takeoverMs:performance.now()-takeoverAt});
  await browserPanelCall(root,"perf-viewer","release_control"); await browserPanelCall(root,"perf-viewer","close_panel"); await call("browser_stop",{session:"perf",confirm:true}); await stopBrowserServices(root); memory("stopped");
  const result={platform:process.platform,node:process.version,note:"Single local fixture sample; host RSS includes the measurement process and imported core. No model calls made.",rows};if(output)writeFileSync(output,JSON.stringify(result,null,2));console.log(JSON.stringify(result));
} finally {await stopBrowserServices(root);site.close();rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
