import type { IncomingMessage,ServerResponse } from "node:http";
import { currentRequestIdentity } from "../core/request-identity.ts";
import { HttpError,readJsonBody,sendJson } from "./http.ts";
import { currentGrant,deliveredItem } from "../core/apps/delivery.ts";
import { getAppConnection,notifyApp } from "../core/apps/service.ts";
import { startExtensionWork } from "../core/extension-ai.ts";
import { readServiceJson } from "../core/platform/http.ts";

export async function handleDelivery(req:IncomingMessage,res:ServerResponse,url:URL,find:(id:string)=>{path:string}|undefined){
  const caller=currentRequestIdentity();
  if(!caller?.access||caller.provider!=="oidc")throw new HttpError(403,"需要托管账号");
  const {delivery,brandId}=caller.access;
  res.setHeader("Cache-Control","no-store");
  if(req.method==="GET" && url.pathname==="/api/delivery/brand" && caller.issuer && brandId){
    const r=await fetch(new URL(`/api/v1/brand/${brandId}/profile`,caller.issuer),{redirect:"error",signal:AbortSignal.timeout(5000)});
    if(!r.ok)throw new HttpError(404,"品牌不可用");
    sendJson(res,200,await readServiceJson(r));return;
  }
  if(!delivery)throw new HttpError(403,"未配置指定应用");
  if(req.method==="GET"&&url.pathname==="/api/delivery/apps"){
    const apps=[];
    for(const grant of delivery.apps)apps.push(await deliveredItem(grant,find(grant.projectId)?.path));
    sendJson(res,200,{apps});return;
  }
  if(req.method==="POST"&&url.pathname==="/api/delivery/chat"){
    const body=await readJsonBody(req);
    const c=getAppConnection(String(req.headers["x-pinory-app-connection"]??""));
    if(!currentGrant(c.projectId,c.key,c.view.resource)?.agent)throw new HttpError(403,"未开启对话");
    if(typeof body.text!=="string"||!body.text.trim()||body.text.length>32000)throw new HttpError(400,"消息无效");
    const work=startExtensionWork({projectDir:c.projectDir,extensionKind:"app",extensionId:c.packageId,instanceId:c.id,
      installation:c.installedPath,session:{mode:"app",key:`sidebar:${caller.userId}:${c.view.definition.id}`},
      tools:false,output:"text",text:body.text},event=>notifyApp(c,{type:"agent-work",work:event}));
    sendJson(res,202,{id:work.id});return;
  }
  throw new HttpError(404,"入口不存在");
}
