import type { IncomingMessage, ServerResponse } from "node:http";
import { AuthorizationResponseError } from "openid-client";
import { HostLoginError, hostConnection } from "../core/platform/hosts.ts";
import type { ManagedLoginResult } from "../shared/identity.ts";
import { createAuthCookie, isManagedSignOut, managedSignOutCookie, parseCookies, platformLoginCookie, platformLoginCookieName } from "./auth-cookie.ts";
import { HttpError } from "./http.ts";
import { sessionClient } from "./owner-auth.ts";
import { safeWorkspacePath } from "../shared/workspace-routes.ts";
import { exportExpiredWorkspace } from "../core/platform/hosting-export.ts";

const loginPath = "/platform/login", callbackPath = "/platform/callback";

function finish(response: ServerResponse, result: ManagedLoginResult, projectId?: string, recovery = false, bot?: string) {
  const params = new URLSearchParams({ managed: result });
  if (recovery) params.set("confirm", "1");
  if (projectId) params.set("projectId", projectId);
  if (bot && !recovery) params.set("bot", bot);
  response.writeHead(303, { Location: `${recovery ? safeWorkspacePath : "/"}?${params}` });
  response.end();
}

export async function handlePlatformLogin(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
  const starting = url.pathname === loginPath;
  if (!starting && url.pathname !== callbackPath) return false;
  if (request.method !== "GET") throw new HttpError(405, "请通过登录页面进入");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Referrer-Policy", "no-referrer");
  const host = hostConnection();
  const summary = host.summary();
  const secure = summary?.baseUrl.startsWith("https:") ?? false;
  let recovery = starting && url.searchParams.get("recovery") === "1";
  try {
    if (!summary) throw new Error("尚未连接用户系统");
    if (url.searchParams.has("issuer") && url.searchParams.get("issuer") !== summary.issuer)
      throw new Error("此用户系统未受信任");
    if (starting) {
      const bot = url.searchParams.get("bot");
      const flow = await host.beginLogin(url.searchParams.get("system") ?? undefined, recovery,
        bot && /^[a-z0-9][a-z0-9:._/-]{2,159}$/.test(bot) ? bot : undefined, isManagedSignOut(request.headers.cookie ?? ""),url.searchParams.get("export")==="1");
      response.setHeader("Set-Cookie", platformLoginCookie(flow.id, secure));
      response.writeHead(302, { Location: flow.url });
      response.end();
      return true;
    }
    const cookies = parseCookies(request.headers.cookie ?? "");
    const result = await host.completeLogin(new URL(callbackPath + url.search, summary.baseUrl), cookies[platformLoginCookieName],
      sessionClient(request), value => { recovery = value; });
    if(result.exportProject!==undefined) {
      response.setHeader("Set-Cookie",platformLoginCookie("",secure));
      await exportExpiredWorkspace(result.exportProject,response);
      return true;
    }
    response.setHeader("Set-Cookie", [
      createAuthCookie(result.token, Date.now(), { expiresAt: result.session.expiresAt, secure }),
      platformLoginCookie("", secure), managedSignOutCookie(false, secure),
    ]);
    // If the browser does not keep the new session cookie, show a retry instead of starting SSO again.
    finish(response, "returned", result.projectId, recovery, result.bot);
  } catch (error) {
    if(response.headersSent || response.destroyed){response.destroy();return true;}
    // An expired or mismatched return might belong to a different browser tab.
    if (!starting && !(error instanceof HostLoginError && error.result === "expired"))
      response.setHeader("Set-Cookie", platformLoginCookie("", secure));
    finish(response, error instanceof HostLoginError ? error.result :
      error instanceof AuthorizationResponseError && error.error === "access_denied" ? "denied" : "failed", undefined, recovery);
  }
  return true;
}
