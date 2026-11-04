import { createFilePaths } from "../../../resources/extension-runtime/file-paths.ts";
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
import { markExtensionPackage } from "../../../app/core/extension-code.ts";
import { resourceAppsDir } from "../../../app/core/paths.ts";
import { setSourcePermission } from "../../../app/core/security/permission-settings.ts";
import { flushSecurityAuditLogs } from "../../../app/core/security/audit.ts";
import { clearSecurityRuntime } from "../../../app/core/security/runtime.ts";
import { createFileAccess } from "../../../resources/apps/pinory-files/runtime/file-access.ts";

test("Files uploads leave shared chat attachments intact and the unused temporary upload route is absent", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-upload-ownership-"));
  const shared = join(projectDir, ".pi", "tmp"); mkdirSync(shared, { recursive: true });
  const attachment = join(shared, "chat-owned.txt"); writeFileSync(attachment, "Chat attachment");
  const old = new Date(Date.now() - 20 * 86400000); utimesSync(attachment, old, old);
  const server = createServer((request, response) => {
    void handleFileApi({ request, response, url: new URL(request.url!, "http://127.0.0.1"),
      project: { id: "fixture", path: projectDir }, files:{...createFilePaths({projectDir,executionProjectDir:projectDir,mounts:[]}),request:input=>workspaceFiles(projectDir,input)}, access: async () => {}, onProjectFilesChanged: async () => {} })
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
    const json = '{"name":"ordinary-file","enabled":true}\n';
    const raw = await fetch(base + "/?operation=upload&name=settings.json&directory=&mimeType=application%2Fjson", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: json
    });
    assert.equal(raw.status, 200, await raw.text());
    assert.equal(readFileSync(join(projectDir, "settings.json"), "utf8"), json);
  } finally {
    server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("Files HTTP gates project configuration while preserving outer boundaries and shared permissions", async()=>{
  const root=mkdtempSync(join(tmpdir(),"pinory-files-sharing-")),projectDir=join(root,"project"),shared=join(root,"shared");
  mkdirSync(projectDir);mkdirSync(shared);mkdirSync(join(projectDir,".pi"));writeFileSync(join(shared,"quote.md"),"base\n");
  writeFileSync(join(root, "projects.json"), '{"projects":[]}');
  writeFileSync(join(projectDir, ".pi", "settings.json"), '{}\n');
  mkdirSync(join(projectDir, ".pi", "apps", "example"), { recursive: true });
  writeFileSync(join(projectDir, ".pi", "apps", "example", "entry.mjs"), 'export default 1;\n');
  mkdirSync(join(projectDir, ".pi", "data", "plugin.example"), { recursive: true });
  writeFileSync(join(projectDir, ".pi", "data", "plugin.example", "fixture-state.json"), '{}\n');
  const resource=await workspaceAccess.save(projectDir,{name:"quote",path:shared,participants:[{projectId:"fixture",projectPath:projectDir,access:"read"}]});
  const identity=markExtensionPackage({source:"app" as const,extensionId:"pinory-files",extensionKind:"app" as const,extensionInstallationScope:"system" as const},join(resourceAppsDir,"pinory-files"));
  const access=createFileAccess(projectDir,request=>enforceExecutionAsync({...request,...identity,projectDir}));
  const server=createServer((request,response)=>{void handleFileApi({request,response,url:new URL(request.url!,"http://localhost"),project:{id:"fixture",path:projectDir},access,files:{...createFilePaths({projectDir,executionProjectDir:projectDir,mounts:workspaceAccess.mounts(projectDir).map(mount=>({...mount,target:mount.source}))}),request:input=>workspaceFiles(projectDir,input,undefined,identity)},onProjectFilesChanged:async()=>{}}).catch(e=>response.writeHead(400).end(JSON.stringify({error:String(e)})));});
  server.listen(0,"127.0.0.1");await once(server,"listening");const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const read=(operation:string,path:string)=>fetch(`${origin}/?operation=${operation}&path=${encodeURIComponent(path)}`);
  const save=(expectedRevision:string,content:string)=>fetch(origin+'/?operation=text',{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({path:join(shared,"quote.md"),expectedRevision,content})});
  try {
    const owner = { kind: "app" as const, id: "pinory-files" };
    let project=await(await read("directory","")).json();
    assert.equal(project.canWrite, true, "project root still permits creating ordinary files");
    assert.ok(!project.entries.some((e:any)=>e.name===".pi"), "configuration is hidden by default");
    assert.equal((await read("preview", ".pi/settings.json")).status, 400);
    setSourcePermission(projectDir, owner, "project-config", "allow");
    project=await(await read("directory","")).json();
    assert.ok(project.entries.some((e:any)=>e.name===".pi"));
    assert.equal(project.entries.find((e:any)=>e.name===".pi").canDelete, false);
    const config = await(await read("directory", ".pi")).json();
    assert.equal(config.canWrite, true, "grant allows creating files inside .pi");
    assert.ok(!config.entries.some((e:any)=>e.name==="pinory"), "authorization records remain private");
    assert.equal((await read("preview", ".pi/pinory/source-permissions.json")).status, 400);
    for (const path of [".pi/settings.json", ".pi/apps/example/entry.mjs", ".pi/data/plugin.example/fixture-state.json"]) {
      const response = await read("preview", path);
      assert.equal(response.status, 200, await response.clone().text());
      const file = await response.json(); assert.equal(file.canWrite, true, path);
      const content = path.endsWith(".mjs") ? 'export default 2;\n' : '{"updated":true}\n';
      const updated = await fetch(origin + '/?operation=text', { method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ path, expectedRevision: file.revision, content }) });
      assert.equal(updated.status, 200, await updated.text());
      assert.equal(readFileSync(join(projectDir, path), "utf8"), content);
    }
    setSourcePermission(projectDir, owner, "project-config", "deny");
    assert.equal((await read("preview", ".pi/settings.json")).status, 400);
    assert.ok(!(await(await read("directory", "")).json()).entries.some((e:any)=>e.name===".pi"));
    setSourcePermission(projectDir, owner, "project-config", "allow");
    const search = await (await fetch(origin + '/?operation=search&path=.pi%2Fdata&query=fixture-state')).json();
    assert.ok(search.entries.some((entry: { path: string }) => entry.path.replaceAll("\\", "/").endsWith(".pi/data/plugin.example/fixture-state.json")));
    assert.equal((await read("preview", join(root, "projects.json"))).status, 400);
    const create = await fetch(origin + '/?operation=entry', { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ parentPath: ".pi", name: "temporary.txt", type: "file" }) });
    assert.equal(create.status, 200, await create.text());
    const remove = await fetch(origin + '/?operation=batch', { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "delete", paths: [".pi/temporary.txt"] }) });
    assert.equal(remove.status, 200, await remove.text());
    let directory=await(await read("directory",shared)).json();assert.equal(directory.canWrite,false,JSON.stringify(directory));assert.equal(directory.entries[0].canWrite,false,JSON.stringify(directory));assert.equal(directory.entries[0].canDelete,false,JSON.stringify(directory));
    const preview=await(await read("preview",join(shared,"quote.md"))).json();assert.equal(preview.canWrite,false);
    assert.equal((await save(preview.revision,"denied")).status,400);assert.equal(readFileSync(join(shared,"quote.md"),"utf8"),"base\n");
    const edit=await workspaceAccess.save(projectDir,{...resource,participants:[{projectId:"fixture",projectPath:projectDir,access:"edit"}]});
    directory=await(await read("directory",shared)).json();assert.equal(directory.entries[0].canWrite,true);
    assert.equal((await save(preview.revision,"updated\n")).status,200);assert.equal((await save(preview.revision,"stale\n")).status,400);assert.equal(readFileSync(join(shared,"quote.md"),"utf8"),"updated\n");
    await workspaceAccess.remove(projectDir,edit.id,edit.revision);assert.equal((await read("preview",join(shared,"quote.md"))).status,400);
  }finally{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));await flushSecurityAuditLogs();clearSecurityRuntime(projectDir);rmSync(root,{recursive:true,force:true});}
});
