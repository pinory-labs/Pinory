import { manageFileSources } from '../../../app/core/file-source-management.ts';
import { createFilePaths } from "../../../resources/extension-runtime/file-paths.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { handleFileApi } from "../../../resources/apps/pinory-files/runtime/file-api.ts";
import { workspaceFiles, uploadWorkspaceFile } from "../../../app/core/workspace-files.ts";
import { workspaceAccess } from "../../../app/core/workspace-access.ts";
import { enforceExecutionAsync } from "../../../app/core/execution-policy.ts";
import { markExtensionPackage } from "../../../app/core/extension-code.ts";
import { resourceAppsDir } from "../../../app/core/paths.ts";
import { setSourcePermission } from "../../../app/core/security/permission-settings.ts";
import { addProject } from "../../../app/core/project-store.ts";
import { appHomeDir } from "../../../app/core/paths.ts";
import { assertAgentFixtureHome } from "../../fixtures/agent-provider.ts";
import { flushSecurityAuditLogs } from "../../../app/core/security/audit.ts";
import { clearSecurityRuntime } from "../../../app/core/security/runtime.ts";
import { createFileAccess } from "../../../resources/apps/pinory-files/runtime/file-access.ts";
import { createSharedFileReference } from "../../../resources/extension-runtime/file-references.mjs";
import type { PinoryHostApi } from "../../../resources/extension-runtime/pinory-host.ts";

test("Files uploads leave shared chat attachments intact and the unused temporary upload route is absent", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-upload-ownership-"));
  const shared = join(projectDir, ".pi", "tmp"); mkdirSync(shared, { recursive: true });
  const attachment = join(shared, "chat-owned.txt"); writeFileSync(attachment, "Chat attachment");
  const old = new Date(Date.now() - 20 * 86400000); utimesSync(attachment, old, old);
  const server = createServer((request, response) => {
    void handleFileApi({ request, response, url: new URL(request.url!, "http://127.0.0.1"),
      project: { id: "fixture", path: projectDir }, files:{sources:input=>manageFileSources(projectDir,input),upload:input=>uploadWorkspaceFile(projectDir,input),path:async()=>{throw new Error("Project references must not use path conversion")},request:input=>workspaceFiles(projectDir,input)}, access: async () => {}, onProjectFilesChanged: async () => {} })
      .then(handled => { if (!handled) response.writeHead(404).end(); })
      .catch(error => response.writeHead(500).end(String(error)));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const body = "App upload";
  try {
    assert.equal((await fetch(base + "/?operation=upload-temp", { method: "POST", body })).status, 404);
    const result = await fetch(base + "/?operation=upload&name=uploaded.txt&directory=", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    assert.equal(result.status, 200, await result.text());
    assert.equal(readFileSync(join(projectDir, "uploaded.txt"), "utf8"), "App upload");
    assert.equal(readFileSync(attachment, "utf8"), "Chat attachment");
    const download = await fetch(base + "/?operation=download&path=uploaded.txt");
    assert.equal(download.status, 200);
    assert.equal(await download.text(), "App upload");
    writeFileSync(join(projectDir, "active.html"), "<script>document.body.textContent='active'</script>");
    const inline = await fetch(base + "/?operation=download&inline=1&path=active.html");
    assert.equal(inline.status, 200);
    assert.match(inline.headers.get("content-security-policy") ?? "", /^sandbox;/);
    assert.equal(inline.headers.get("x-content-type-options"), "nosniff");
    assert.match(await inline.text(), /<script>/);
    const json = '{"name":"ordinary-file","enabled":true}\n';
    const raw = await fetch(base + "/?operation=upload&name=settings.json&directory=&mimeType=application%2Fjson", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: json
    });
    assert.equal(raw.status, 200, await raw.text());
    assert.equal(readFileSync(join(projectDir, "settings.json"), "utf8"), json);
    const invalid = await fetch(base + '/?operation=preview&path=pinory-share%3A%2F%2F00000000-0000-4000-8000-000000000000%2Fmissing.txt');
    assert.equal(invalid.status, 400, 'Unavailable source errors are handled by the App endpoint, not the host 500 fallback');
    assert.match((await invalid.json()).error, /共享|引用/);
  } finally {
    server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("Files HTTP gates project configuration while preserving outer boundaries and shared permissions", async()=>{
  assertAgentFixtureHome(appHomeDir);
  const root=mkdtempSync(join(tmpdir(),"pinory-files-sharing-")),projectDir=join(root,"project"),shared=join(root,"shared");
  mkdirSync(projectDir);mkdirSync(shared);mkdirSync(join(projectDir,".pi","pinory"),{recursive:true});writeFileSync(join(shared,"quote.md"),"base\n");
  writeFileSync(join(root, "host-control.sqlite"), 'host-owned');
  writeFileSync(join(projectDir, ".pi", "pinory", "platform-activity.json"), '{"state":"project"}\n');
  writeFileSync(join(projectDir, ".pi", "settings.json"), '{}\n');
  mkdirSync(join(projectDir, ".pi", "apps", "example"), { recursive: true });
  writeFileSync(join(projectDir, ".pi", "apps", "example", "entry.mjs"), 'export default 1;\n');
  mkdirSync(join(projectDir, ".pi", "data", "plugin.example"), { recursive: true });
  writeFileSync(join(projectDir, ".pi", "data", "plugin.example", "fixture-state.json"), '{}\n');
  const registeredProject = addProject(projectDir);
  const { writeProjectRuntimeSettings } = await import("../../../app/core/project-settings.ts");
  writeProjectRuntimeSettings(projectDir, { executionMode: "project-isolated" });
  const resource=await saveAccepted(projectDir,{name:"quote",path:shared,participants:[{projectId:registeredProject.id,projectPath:projectDir,access:"read"}]});
  const identity=markExtensionPackage({source:"app" as const,extensionId:"pinory-files",extensionKind:"app" as const,extensionInstallationScope:"system" as const},join(resourceAppsDir,"pinory-files"));
  const access=createFileAccess(projectDir,request=>enforceExecutionAsync({...request,...identity,projectDir}));
  const pathMapper = createFilePaths({projectDir,executionProjectDir:projectDir,mounts:[]});
  const shareRoot=workspaceAccess.fileReference(projectDir,shared,identity),shareFile=workspaceAccess.fileReference(projectDir,join(shared,"quote.md"),identity);
  const server=createServer((request,response)=>{void handleFileApi({request,response,url:new URL(request.url!,"http://localhost"),project:{id:registeredProject.id,path:projectDir},access,files:{sources:input=>manageFileSources(projectDir,input),upload:input=>uploadWorkspaceFile(projectDir,input,undefined,identity),path:async({direction,paths})=>({paths:paths.map(path=>direction==="native"?pathMapper.nativePath(path):pathMapper.referencePath(path))}),request:input=>workspaceFiles(projectDir,input,undefined,identity)},onProjectFilesChanged:async()=>{}}).catch(e=>response.writeHead(400).end(JSON.stringify({error:String(e)})));});
  server.listen(0,"127.0.0.1");await once(server,"listening");const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const read=(operation:string,path:string)=>fetch(`${origin}/?operation=${operation}&path=${encodeURIComponent(path)}`);
  const save=(expectedRevision:string,content:string)=>fetch(origin+'/?operation=text',{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({path:shareFile,expectedRevision,content})});
  try {
    const owner = { kind: "app" as const, id: "pinory-files" };
    let project=await(await read("directory","")).json();
    assert.equal(project.canWrite, true, "project root still permits creating ordinary files");
    assert.ok(!project.entries.some((e:any)=>e.name===".pi"), "configuration is hidden by default");
    assert.equal((await read("preview", ".pi/settings.json")).status, 400);
    assert.equal((await read("preview", ".pi/pinory/platform-activity.json")).status, 400);
    setSourcePermission(projectDir, owner, "project-config", "allow");
    project=await(await read("directory","")).json();
    assert.ok(project.entries.some((e:any)=>e.name===".pi"));
    assert.equal(project.entries.find((e:any)=>e.name===".pi").canDelete, true,
      "the project-config grant applies to the current project's .pi tree");
    const config = await(await read("directory", ".pi")).json();
    assert.equal(config.canWrite, true, "grant allows creating files inside .pi");
    assert.ok(config.entries.some((e:any)=>e.name==="pinory"), "project Pinory data follows the project-config grant");
    const localState = await read("preview", ".pi/pinory/platform-activity.json");
    assert.equal(localState.status, 200, await localState.clone().text());
    const stateFile = await localState.json();
    const stateSave = await fetch(origin + '/?operation=text', { method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: stateFile.path, expectedRevision: stateFile.revision, content: '{"state":"updated"}\n' }) });
    assert.equal(stateSave.status, 200, await stateSave.text());
    assert.equal(readFileSync(join(projectDir, ".pi", "pinory", "platform-activity.json"), "utf8"), '{"state":"updated"}\n');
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
    assert.equal((await read("preview", ".pi/pinory/platform-activity.json")).status, 400);
    assert.ok(!(await(await read("directory", "")).json()).entries.some((e:any)=>e.name===".pi"));
    setSourcePermission(projectDir, owner, "project-config", "allow");
    const search = await (await fetch(origin + '/?operation=search&path=.pi%2Fdata&query=fixture-state')).json();
    assert.ok(search.entries.some((entry: { path: string }) => entry.path.replaceAll("\\", "/").endsWith(".pi/data/plugin.example/fixture-state.json")));
    assert.equal((await read("preview", join(root, "host-control.sqlite"))).status, 400,
      "project configuration permission does not open host-owned control data");
    const create = await fetch(origin + '/?operation=entry', { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ parentPath: ".pi", name: "temporary.txt", type: "file" }) });
    assert.equal(create.status, 400, "configuration access cannot create an unmanaged .pi file");
    assert.equal(existsSync(join(projectDir,'.pi/temporary.txt')), false);
    // Simulate a legacy file; it is visible and removable, but not writable.
    writeFileSync(join(projectDir,'.pi/temporary.txt'),'preserve original');
    const legacy = (await (await read("directory", ".pi")).json()).entries.find((e:any)=>e.name==="temporary.txt");
    assert.equal(legacy.canWrite, false);
    const duplicate = await fetch(origin + '/?operation=entry', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ parentPath: '.pi', name: 'temporary.txt', type: 'file' }) });
    assert.equal(duplicate.status,400);
    assert.equal(readFileSync(join(projectDir,'.pi/temporary.txt'),'utf8'),'preserve original');
    const remove = await fetch(origin + '/?operation=batch', { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "delete", paths: [".pi/temporary.txt"] }) });
    assert.equal(remove.status, 200, await remove.text());
    let directory=await(await read("directory",shareRoot)).json();assert.equal(directory.canWrite,false,JSON.stringify(directory));assert.equal(directory.entries[0].canWrite,false,JSON.stringify(directory));assert.equal(directory.entries[0].canDelete,false,JSON.stringify(directory));
    assert.equal(directory.entries[0].path,shareFile,"the Files App lists a stable reference, not a host or container path");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 16"><rect width="24" height="16"/></svg>';
    writeFileSync(join(projectDir, "figure.svg"), svg);
    writeFileSync(join(shared, "figure.svg"), svg);
    writeFileSync(join(shared, "photo.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"));
    for (const path of ["figure.svg", workspaceAccess.fileReference(projectDir, join(shared, "figure.svg"), identity)]) {
      const image = await (await read("preview", path)).json();
      assert.equal(image.kind, "image");
      assert.equal(image.mime, "image/svg+xml");
      assert.equal(image.imagePreviewBlocked, false);
      const response = await fetch(`${origin}/?operation=download&inline=1&path=${encodeURIComponent(path)}`);
      if (path !== "figure.svg") { assert.equal(response.status, 501, "only the live Core view delivers shared originals"); continue; }
      assert.equal(response.headers.get("content-type"), "image/svg+xml");
      assert.match(response.headers.get("content-security-policy") ?? "", /^sandbox;/);
      assert.equal(await response.text(), svg);
    }
    const sharedPng = workspaceAccess.fileReference(projectDir, join(shared, "photo.png"), identity);
    const raster = await (await read("preview", sharedPng)).json();
    assert.deepEqual([raster.width, raster.height, raster.imagePreviewBlocked], [1, 1, false]);
    const preview=await(await read("preview",shareFile)).json();assert.equal(preview.canWrite,false);
    assert.equal((await save(preview.revision,"denied")).status,400);assert.equal(readFileSync(join(shared,"quote.md"),"utf8"),"base\n");
    const edit=await saveAccepted(projectDir,{...resource,participants:[{projectId:registeredProject.id,projectPath:projectDir,access:"edit"}]});
    directory=await(await read("directory",shareRoot)).json();assert.equal(directory.entries[0].canWrite,true);
    const updated=await save(preview.revision,"updated\n");assert.equal(updated.status,200,await updated.text());assert.equal((await save(preview.revision,"stale\n")).status,400);assert.equal(readFileSync(join(shared,"quote.md"),"utf8"),"updated\n");
    for (let i=0;i<240;i++) writeFileSync(join(shared, 'before-'+String(i).padStart(3,'0')+'.txt'), 'entry');
    const createdResponse=await fetch(origin+'/?operation=entry',{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({parentPath:shareRoot,name:"created.txt",type:"file"})});
    assert.equal(createdResponse.status,200,await createdResponse.clone().text());
    const created=await createdResponse.json() as {entry:{path:string}};
    assert.equal(created.entry.path,`pinory-share://${resource.id}/created.txt`);
    assert.equal(readFileSync(join(shared,"created.txt"),"utf8"),"");

    const uploadResponse=await fetch(origin+'/?operation=upload&name=uploaded.txt&directory='+encodeURIComponent(shareRoot),{method:"POST",headers:{"content-type":"application/json"},
      body:"uploaded to original"});
    assert.equal(uploadResponse.status,200,await uploadResponse.clone().text());
    const uploaded=await uploadResponse.json() as {path:string};
    assert.equal(readFileSync(join(shared,"uploaded.txt"),"utf8"),"uploaded to original");
    assert.equal((await read("download",uploaded.path)).status,501);

    writeFileSync(join(projectDir,"move-into-share.txt"),"move original");
    const moveIntoShare=await fetch(origin+'/?operation=move',{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({sourcePath:"move-into-share.txt",targetDirectoryPath:shareRoot})});
    assert.equal(moveIntoShare.status,200,await moveIntoShare.clone().text());
    const movedIntoShare=await moveIntoShare.json() as {entry:{path:string}};
    assert.equal(movedIntoShare.entry.path,`pinory-share://${resource.id}/move-into-share.txt`);
    assert.equal(readFileSync(join(shared,"move-into-share.txt"),"utf8"),"move original");

    const moveOut=await fetch(origin+'/?operation=move',{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({sourcePath:uploaded.path,targetDirectoryPath:""})});
    assert.equal(moveOut.status,200,await moveOut.clone().text());
    const movedOut=await moveOut.json() as {entry:{path:string}};
    assert.equal(movedOut.entry.path,"uploaded.txt","moving a shared file root uses its original name");
    assert.equal(readFileSync(join(projectDir,"uploaded.txt"),"utf8"),"uploaded to original");
    const deleteShared=await fetch(origin+'/?operation=delete',{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({path:created.entry.path})});
    assert.equal(deleteShared.status,200,await deleteShared.text());
    assert.equal(existsSync(join(shared,"created.txt")),false,"shared delete removes the selected original");
    await workspaceAccess.remove(projectDir,edit.id,edit.revision);
    assert.equal((await read("directory",shareRoot)).status,400);
    assert.equal((await read("preview",shareFile)).status,400);
  }finally{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));await flushSecurityAuditLogs();clearSecurityRuntime(projectDir);rmSync(root,{recursive:true,force:true});}
});

test("shared media preview and its revision use metadata rather than copying the video", async () => {
  const path = createSharedFileReference("34f4a3ed-161a-4c04-ae4b-752e5bea9b61", "large.mp4");
  const actions: string[] = [];
  const size = 64 * 1024 * 1024;
  const server = createServer((request, response) => {
    void handleFileApi({ request, response, url: new URL(request.url!, "http://localhost"), project: { id: "fixture", path: tmpdir() },
      access: async () => { throw new Error("Shared references must use bound permissions"); },
      onProjectFilesChanged: async () => {},
      files: {
        request: async input => {
          actions.push(input.action);
          if (input.action === "stat") return { name: "large.mp4", size, modifiedAt: "2026-12-20", canWrite: false };
          if (input.action === "inspect") return { entries: [{ path, canRead: true, canWrite: false }] };
          throw new Error("Unexpected content read");
        },
      } as PinoryHostApi["files"],
    });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  try {
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const request = (operation: string) => fetch(`${origin}/?${new URLSearchParams({ path, operation })}`);
    const preview = await (await request("preview")).json();
    assert.equal(preview.kind, "video");
    assert.equal(preview.size, size);
    assert.deepEqual(await (await request("revision")).json(), { revision: preview.revision, canWrite: false });
    assert.deepEqual(actions, ["stat", "inspect", "stat"]);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('shared directory and search use the authorized result without a second inspect RPC', async () => {
  const projectDir = mkdtempSync(join(tmpdir(), 'pinory-shared-result-')), actions: string[] = [];
  const path = 'pinory-share://00000000-0000-4000-8000-000000000001/';
  const entry = { path: path + 'note.txt', name: 'note.txt', directory: false, size: 5, modifiedAt: new Date(0).toISOString(), canWrite: false, canDelete: false };
  const server = createServer((request, response) => {
    void handleFileApi({ request, response, url: new URL(request.url!, 'http://127.0.0.1'), project: { id: 'fixture', path: projectDir },
      access: async () => { throw new Error('Managed shared paths must not use native access'); }, onProjectFilesChanged: async () => {},
      files: { sources: async () => { throw new Error('Unexpected source management'); }, upload: async () => { throw new Error('Unexpected upload'); },
        path: async () => { throw new Error('Shared references do not become native paths'); },
        request: async input => {
          actions.push(input.action);
          if (input.action === 'list') return { path, canWrite: false, canDelete: false, entries: [entry] };
          if (input.action === 'search') return { entries: [entry], scanned: 1, truncated: false };
          throw new Error('Unexpected duplicate file request: ' + input.action);
        } } }).then(handled => { if (!handled) response.writeHead(404).end(); }).catch(error => response.writeHead(500).end(String(error)));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  try {
    for (const operation of ['directory', 'search']) {
      const response = await fetch(origin + '/?operation=' + operation + '&path=' + encodeURIComponent(path) + '&query=note');
      const result = await response.json() as { entries: Array<{ path: string; canWrite: boolean; canDelete: boolean }> };
      assert.equal(response.status, 200, JSON.stringify(result)); assert.equal(result.entries[0]!.path, entry.path);
      assert.equal(result.entries[0]!.canWrite, false); assert.equal(result.entries[0]!.canDelete, false);
    }
    assert.deepEqual(actions, ['list', 'search']);
  } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); rmSync(projectDir, { recursive: true, force: true }); }
});

async function saveAccepted(owner:string,input:Parameters<typeof workspaceAccess.save>[1]) {
  let source=await workspaceAccess.save(owner,input);
  for(const member of source.participants)if(member.state==='pending'){
    await workspaceAccess.respond(member.projectPath,source.id,source.revision,'accepted');
    source=workspaceAccess.owned(owner).find(item=>item.id===source.id)!;
  }
  return source;
}
