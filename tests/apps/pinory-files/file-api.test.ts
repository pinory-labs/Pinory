import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { handleFileApi } from "../../../resources/apps/pinory-files/runtime/file-api.ts";
import { workspaceFiles } from "../../../app/core/workspace-files.ts";
import { workspaceAccess } from "../../../app/core/workspace-access.ts";
import { enforceExecutionAsync } from "../../../app/core/execution-policy.ts";
import { createFileAccess } from "../../../resources/apps/pinory-files/runtime/file-access.ts";

test("Files uploads leave shared chat attachments intact and the unused temporary upload route is absent", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-upload-ownership-"));
  const shared = join(projectDir, ".pi", "tmp"); mkdirSync(shared, { recursive: true });
  const attachment = join(shared, "chat-owned.txt"); writeFileSync(attachment, "Chat attachment");
  const old = new Date(Date.now() - 20 * 86400000); utimesSync(attachment, old, old);
  const server = createServer((request, response) => {
    void handleFileApi({ request, response, url: new URL(request.url!, "http://127.0.0.1"),
      project: { id: "fixture", path: projectDir }, files:{request:input=>workspaceFiles(projectDir,input)}, access: async () => {}, onProjectFilesChanged: async () => {} })
      .then(handled => { if (!handled) response.writeHead(404).end(); })
      .catch(error => response.writeHead(500).end(String(error)));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const body = JSON.stringify({ name: "uploaded.txt", directory: "", contentBase64: Buffer.from("App upload").toString("base64") });
  try {
    assert.equal((await fetch(base + "/?operation=upload-temp", { method: "POST", body })).status, 404);
    const result = await fetch(base + "/?operation=upload", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    assert.equal(result.status, 200, await result.text());
    assert.equal(readFileSync(join(projectDir, "uploaded.txt"), "utf8"), "App upload");
    assert.equal(readFileSync(attachment, "utf8"), "Chat attachment");
    const download = await fetch(base + "/?operation=download&path=uploaded.txt");
    assert.equal(download.status, 200);
    assert.equal(await download.text(), "App upload");
  } finally {
    server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("Files HTTP shows effective shared permissions, preserves originals and rejects stale writes", async()=>{
  const root=mkdtempSync(join(tmpdir(),"pinory-files-sharing-")),projectDir=join(root,"project"),shared=join(root,"shared");
  mkdirSync(projectDir);mkdirSync(shared);mkdirSync(join(projectDir,".pi"));writeFileSync(join(shared,"quote.md"),"base\n");
  const resource=workspaceAccess.save({name:"quote",path:shared,participants:[{projectId:"fixture",projectPath:projectDir,access:"read"}]});
  const identity={source:"app" as const,extensionId:"pinory-files",extensionKind:"app" as const};
  const access=createFileAccess(projectDir,request=>enforceExecutionAsync({...request,...identity,projectDir}));
  const server=createServer((request,response)=>{void handleFileApi({request,response,url:new URL(request.url!,"http://localhost"),project:{id:"fixture",path:projectDir},access,files:{request:input=>workspaceFiles(projectDir,input,undefined,identity)},onProjectFilesChanged:async()=>{}}).catch(e=>response.writeHead(400).end(JSON.stringify({error:String(e)})));});
  server.listen(0,"127.0.0.1");await once(server,"listening");const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const read=(operation:string,path:string)=>fetch(`${origin}/?operation=${operation}&path=${encodeURIComponent(path)}`);
  const save=(expectedRevision:string,content:string)=>fetch(origin+'/?operation=text',{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({path:join(shared,"quote.md"),expectedRevision,content})});
  try {
    const project=await(await read("directory","")).json();assert.ok(!project.entries.some((e:any)=>e.name===".pi"));
    let directory=await(await read("directory",shared)).json();assert.equal(directory.canWrite,false);assert.equal(directory.entries[0].canWrite,false);assert.equal(directory.entries[0].canDelete,false);
    const preview=await(await read("preview",join(shared,"quote.md"))).json();assert.equal(preview.canWrite,false);
    assert.equal((await save(preview.revision,"denied")).status,400);assert.equal(readFileSync(join(shared,"quote.md"),"utf8"),"base\n");
    const edit=workspaceAccess.save({...resource,participants:[{projectId:"fixture",projectPath:projectDir,access:"edit"}]});
    directory=await(await read("directory",shared)).json();assert.equal(directory.entries[0].canWrite,true);
    assert.equal((await save(preview.revision,"updated\n")).status,200);assert.equal((await save(preview.revision,"stale\n")).status,400);assert.equal(readFileSync(join(shared,"quote.md"),"utf8"),"updated\n");
    workspaceAccess.remove(edit.id,edit.revision);assert.equal((await read("preview",join(shared,"quote.md"))).status,400);
  }finally{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));rmSync(root,{recursive:true,force:true});}
});
