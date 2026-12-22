import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { assignedAccess } from "../core/platform/delivery.ts";
import { deliveryRoute } from "./delivery-policy.ts";

const origin="https://example.test";
const apps=[{key:"orders:main",source:"project",projectId:"one",label:"Orders",agent:false,position:1,until:null}];
const access={origin,validUntil:null,brandId:null,brandRevision:null,projects:[{id:"one",role:"member"}],
  mode:"apps",revision:randomUUID(),apps};
const parse=(value:unknown)=>assignedAccess(value,origin,id=>id==="one");
test("only an explicit workspace policy may load the full workspace",()=>{
  assert.equal(parse(access).access.delivery?.apps[0]?.key,"orders:main");
  assert.deepEqual(parse({...access,apps:[]}).access.delivery?.apps,[]);
  assert.deepEqual(parse({...access,projects:[]}).access.delivery?.apps,[]);
  assert.deepEqual(parse({...access,apps:[...apps,{...apps[0],projectId:"revoked"}]}).access.delivery?.apps.map(a=>a.projectId),["one"]);
  assert.equal(parse({...access,mode:"workspace",revision:null,apps:[]}).access.delivery,undefined);
  for(const invalid of [{items:[]},{...access,mode:undefined},{...access,apps:null},{...access,revision:null},
    {...access,validUntil:undefined},{...access,origin:"https://elsewhere.test"},
    {...access,validUntil:new Date(Date.now()-1000).toISOString()}]) assert.throws(()=>parse(invalid));
});
test("restricted navigation cannot enter general APIs or unrestricted sockets",()=>{
  for(const path of ["/api/bootstrap","/api/sessions","/api/apps/launcher","/api/apps/catalog",
    "/api/apps/settings","/api/apps/launch-resolve","/api/agent/prompt","/api/workspace","/launch/abc/",
    "/api/extensions/http/app/one/orders/private"]){
    for(const method of ["GET","POST","PUT","DELETE"])assert.equal(deliveryRoute(method,path),false,path);
    assert.equal(deliveryRoute("GET",path,true),false);
  }
  assert.equal(deliveryRoute("POST","/api/apps/agent"),true);
  assert.equal(deliveryRoute("GET","/api/apps/events/ws",true),true);
  assert.equal(deliveryRoute("GET","/api/delivery/apps"),true);
  assert.equal(deliveryRoute("GET","/api/interface-preference"),true);
  for (const method of ["PUT","PATCH","DELETE"]) assert.equal(deliveryRoute(method,"/api/interface-preference"),false);
  assert.equal(deliveryRoute("POST","/api/apps/open"),true);
  assert.equal(deliveryRoute("GET","/api/apps/open"),false);
});
