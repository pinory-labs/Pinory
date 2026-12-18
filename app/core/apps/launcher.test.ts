import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const root = mkdtempSync(join(tmpdir(), "pinory-launcher-"));
process.env.PINORY_HOME = join(root, "home");
mkdirSync(process.env.PINORY_HOME);
const { readAppLauncherPreferences, updateAppLauncherPreferences } = await import("./launcher.ts");
const { handleAppApi } = await import("../../server/app-api.ts");
const { closeControlPlane } = await import("../control-plane/index.ts");
after(() => { closeControlPlane(); rmSync(root, { recursive: true, force: true }); });
function project(name: string) { const path = join(root, name); mkdirSync(path); return path; }

test("launcher preferences persist in the project and do not change Agent or extension settings", () => {
  const a = project("a"), b = project("b");mkdirSync(join(a,".pi"));
  const settings = join(a,".pi","settings.json"), original = '{"defaultModel":"unchanged","apps":{"entries":{"files":{"enabled":true}}}}';writeFileSync(settings,original);
  updateAppLauncherPreferences(a,[{type:"pin",key:"files:main",pinned:true},{type:"order",keys:["notes:main","files:main"]},{type:"view",view:"icons"}]);
  assert.deepEqual(readAppLauncherPreferences(a),{pinnedKeys:["files:main"],orderKeys:["notes:main","files:main"],view:"icons"});
  assert.deepEqual(JSON.parse(readFileSync(join(a,".pi","app-launcher.json"),"utf8")),readAppLauncherPreferences(a));
  assert.deepEqual(readAppLauncherPreferences(b),{pinnedKeys:[],orderKeys:[],view:"list"});assert.equal(readFileSync(settings,"utf8"),original);
  // A second client updates only its intended pin, retaining the first client's pin.
  updateAppLauncherPreferences(a,[{type:"pin",key:"notes:main",pinned:true}]);
  assert.deepEqual(readAppLauncherPreferences(a).pinnedKeys,["files:main","notes:main"]);
});

test("invalid or corrupted launcher settings cannot be partially overwritten", () => {
  const path=project("invalid");updateAppLauncherPreferences(path,[{type:"pin",key:"files:main",pinned:true}]);
  const file=join(path,".pi","app-launcher.json"),before=readFileSync(file,"utf8");
  assert.throws(()=>updateAppLauncherPreferences(path,[{type:"pin",key:"notes:main",pinned:true},{type:"order",keys:["../escape"]}]));
  assert.equal(readFileSync(file,"utf8"),before);
  writeFileSync(file,"{broken");assert.throws(()=>updateAppLauncherPreferences(path,[{type:"view",view:"icons"}]));assert.equal(readFileSync(file,"utf8"),"{broken");
});

test("launcher HTTP reads survive new clients and parallel saves remain project scoped", async () => {
  const a=project("http-a"),b=project("http-b"),projects:Record<string,string>={a,b};
  const server=createServer((request,response)=>{void handleAppApi({request,response,url:new URL(request.url!,"http://localhost"),findProject:id=>projects[id]?{id,path:projects[id]!}:undefined,readBody:async req=>{const chunks=[];for await(const chunk of req)chunks.push(chunk);return JSON.parse(Buffer.concat(chunks).toString()||"{}");}});});
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const pin=(projectId:string,key:string)=>fetch(origin+"/api/apps/launcher",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({projectId,changes:[{type:"pin",key,pinned:true}]})});
  try{
    const responses=await Promise.all([pin("a","files:main"),pin("a","notes:main"),pin("b","tasks:main")]);assert.ok(responses.every(response=>response.status===200));
    const fresh=await fetch(origin+"/api/apps/catalog?projectId=a");assert.equal(fresh.status,200);
    assert.deepEqual((await fresh.json()).launcher.pinnedKeys.sort(),["files:main","notes:main"]);
    assert.deepEqual((await (await fetch(origin+"/api/apps/catalog?projectId=b")).json()).launcher.pinnedKeys,["tasks:main"]);
    assert.equal((await pin("missing","files:main")).status,404);
    const dir = join(a, ".pi/apps/art");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.html"), "<title>Art</title>");
    writeFileSync(join(dir, "app.json"), JSON.stringify({ id: "art", apps: [{ id: "main", label: "Art", entry: "index.html",
      iconAsset: "art.svg", connection: "page", instanceScope: "project" }] }));
    const artwork = (color: string) => writeFileSync(join(dir, "art.svg"),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="${color}"/></svg>`);
    const current = async () => {
      const { apps } = await (await fetch(origin + "/api/apps/catalog?projectId=a")).json();
      const revision = apps.find((app: {key: string}) => app.key === "art:main").iconRevision;
      return `${origin}/api/apps/icon?projectId=a&key=art:main&v=${revision}`;
    };
    artwork("red");
    const first = await current(), icon = await fetch(first);
    assert.equal(icon.headers.get("content-type"), "image/png");
    assert.match(icon.headers.get("cache-control")!, /private/);
    assert.equal((await fetch(first.replace("projectId=a", "projectId=b"))).status, 404);
    artwork("blue");
    const next = await current();
    assert.notEqual(next, first);
    assert.equal((await fetch(first)).status, 404);
    assert.notDeepEqual(await icon.arrayBuffer(), await (await fetch(next)).arrayBuffer());
    const file=join(a,".pi","app-launcher.json");writeFileSync(file,"{broken");
    const damaged=await fetch(origin+"/api/apps/catalog?projectId=a"),data=await damaged.json();assert.equal(damaged.status,200);assert.ok(Array.isArray(data.apps));assert.ok(data.launcherError);assert.equal(data.launcher,undefined);
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
