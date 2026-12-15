import { createHash } from "node:crypto";
import { readFileSync,statSync } from "node:fs";
import { discoverApps,findAppPackage,resolveApp,type AppResource } from "./registry.ts";
import { renderAppLaunchIcon } from "./launch-icon.ts";
import { resolveExtensionPanelAsset } from "../extension-assets.ts";
import { readResourceOrigin } from "../installation-identity.ts";
import { resourceOriginKey } from "../resource-origin.ts";
import type { AppDefinition } from "../../shared/apps.ts";
import type { AssignedApp } from "../../shared/identity.ts";
import { currentRequestIdentity } from "../request-identity.ts";

export function deliverySource(resource:AppResource) {
  const key=resourceOriginKey(readResourceOrigin(resource.path));
  return key?`${resource.scope}:market:${createHash("sha256").update(key).digest("hex")}`:resource.scope;
}
async function iconOf(resource:AppResource,app:AppDefinition) {
  try {
    const file=app.iconAsset?resolveExtensionPanelAsset(resource.path,app.entry,app.iconAsset):undefined;
    const asset=file && statSync(file.filePath).size<=2*1024*1024?{data:readFileSync(file.filePath),contentType:file.contentType}:undefined;
    const png=await renderAppLaunchIcon(app.icon,asset,128);
    if(png.length<=6000)return `data:image/png;base64,${png.toString("base64")}`;
  } catch { /* An optional icon never prevents delivery. */ }
}
export async function deliveryCatalog(path:string) {
  const items=[];
  let bytes=0;
  for(const app of discoverApps(path).slice(0,500)){
    const resource=findAppPackage(path,app.packageId);
    const icon=bytes<1200000?await iconOf(resource,app):undefined;
    bytes+=icon?.length??0;
    items.push({key:app.key,label:app.label.slice(0,200),source:deliverySource(resource),available:app.enabled&&app.available,icon});
  }
  return items;
}
export function currentGrant(projectId:string,key:string,resource:AppResource) {
  const caller=currentRequestIdentity();
  if(!caller?.access?.delivery)return;
  const grant=caller.access.delivery.apps.find(item=>item.projectId===projectId && item.key===key);
  if(!grant || !caller.projectIds?.includes(projectId) || grant.source!==deliverySource(resource) ||
      (grant.until!==undefined && grant.until<=Date.now()) || (caller.access.validUntil!==undefined && caller.access.validUntil<=Date.now()))
    throw new Error("应用未获授权、来源已变更或授权已到期");
  return grant;
}
export async function deliveredItem(item:AssignedApp,path?:string) {
  const {projectId,key,label,agent,until}=item;
  const base={projectId,key,label,agent,until};
  if(until!==undefined && until<=Date.now())return {...base,error:"expired"};
  if(!path)return {...base,error:"project"};
  try {
    const {resource,definition}=resolveApp(path,key);
    if(deliverySource(resource)!==item.source)return {...base,error:"source"};
    return {...base,label:definition.label,icon:await iconOf(resource,definition)};
  } catch {
    const app=discoverApps(path).find(x=>x.key===key);
    return {...base,error:!app?"missing":!app.enabled?"disabled":"incompatible"};
  }
}
