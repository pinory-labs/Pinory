import { isAppAssetPath,isAppViewPath } from "./api-auth-policy.ts";
import { appViewHttpRoute } from "./extension-http-routes.ts";
import { interfacePreferenceEndpoint } from "../shared/interface-locales.ts";
const post=new Set(["/api/apps/open","/api/apps/close","/api/apps/rpc","/api/apps/mcp","/api/apps/ui",
  "/api/apps/agent","/api/apps/platform","/api/auth/logout","/api/delivery/chat"]);
const get=new Set(["/api/auth/status","/api/delivery/apps","/api/delivery/brand","/api/apps/events",interfacePreferenceEndpoint]);
export function deliveryRoute(method:string,path:string,upgrade=false) {
  if(upgrade)return path==="/api/apps/events/ws" || appViewHttpRoute.test(path);
  if(!path.startsWith("/api/"))return !path.startsWith("/launch/");
  if(appViewHttpRoute.test(path))return true;
  if(method==="GET")return get.has(path)||isAppAssetPath(path)||isAppViewPath(path);
  return method==="POST" && post.has(path);
}
