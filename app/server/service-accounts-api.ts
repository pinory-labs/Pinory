import type { IncomingMessage, ServerResponse } from "node:http";
import { currentRequestIdentity } from "../core/request-identity.ts";
import { controlPlane } from "../core/control-plane/index.ts";
import { serviceAccounts } from "../core/platform/index.ts";
import { HttpError, readJsonBody, readString, sendJson } from "./http.ts";
import { accountSystemConnection } from "../core/platform/account-system.ts";
import { assertSameOrigin } from "./web-host-policy.ts";
import { accountFeatures } from '../core/platform/installation.ts';
import { downloadAuthority } from '../core/platform/download-authority.ts';
import { findProject } from "../core/project-store.ts";
import { currentSecurityContext } from "../core/security/context.ts";
import { saveLocalSources, sourceSettings } from "../core/platform/download-sources.ts";

export async function handleServiceAccountsApi(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
): Promise<boolean> {
  if (!/^\/api\/platform\/(?:accounts|connection)(?:\/|$)/.test(url.pathname))
    return false;
  const identity = currentRequestIdentity();
  if (!identity) throw new HttpError(401, "请先登录");
  const hostIdentity = controlPlane().identity;
  const features = accountFeatures(hostIdentity.managed);
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "GET") assertSameOrigin(request);
  const path = url.pathname.slice("/api/platform/".length);
  const refresh = path.match(/^accounts\/([\w.-]+)\/refresh$/);
  const projectIds = url.searchParams.getAll("projectId");
  const requestProject = () => projectIds.length === 1 ? findProject(projectIds[0]!) : undefined;
  // A managed user's own service directory is used by models and the marketplace.
  // Refreshing it never binds an account or returns host settings.
  if (refresh && request.method === "POST" && identity.provider === "oidc") {
    hostIdentity.assertAuthority(identity);
    if (!requestProject()) throw new HttpError(403, "需要有访问权的项目");
    const accounts = serviceAccounts();
    if (!accounts.list().some(account => account.id === refresh[1])) throw new HttpError(404, "服务账号不存在");
    sendJson(response, 200, await accounts.refresh(refresh[1]!));
    return true;
  }
  const checkAccess = () => {
    hostIdentity.assertAuthority(identity);
    if (identity.provider !== "local-owner" || hostIdentity.managed)
      throw new HttpError(403, "只有本机所有者可以配置账号系统");
    const project = requestProject();
    const execution = currentSecurityContext();
    if (!project || project.executionMode !== "host-unrestricted" || (execution && execution.projectDir !== project.path))
      throw new HttpError(403, "只有本机模式项目可以配置账号系统");
  };
  if (path === "connection/download-sources") {
    hostIdentity.assertAuthority(identity);
    if (!requestProject()) throw new HttpError(403, "需要有访问权的项目");
    if (request.method === "PUT") {
      checkAccess();
      const body = await readJsonBody(request);
      checkAccess();
      try { saveLocalSources(body.configured); }
      catch (error) { throw new HttpError(400, error instanceof Error ? error.message : "Invalid source policy"); }
    } else if (request.method !== "GET") throw new HttpError(405, "Method not allowed");
    if (!hostIdentity.managed) checkAccess();
    const settings = sourceSettings();
    sendJson(response, 200, settings.managed ? { managed: true, pending: settings.pending, custom: !!settings.configured } : settings);
    return true;
  }
  checkAccess();
  const scope = downloadAuthority();
  const canManageDownloads = Boolean(scope);
  const accounts = serviceAccounts();
  try {
    if(path==='connection/download-cache'){
      if(!scope)throw new HttpError(403,'A linked online account and local administrator are required');
      const {marketHost,applyCachePolicy,cachePolicy}=await import('../core/platform/market-delivery.ts');
      const check=()=>{checkAccess();if(downloadAuthority()!==scope)throw new HttpError(403,'Account connection changed');};check();
      if(request.method==='GET')sendJson(response,200,marketHost().cache.settings());
      else if(request.method==='PUT'){const b=cachePolicy.safeParse(await readJsonBody(request));check();if(!b.success)throw new HttpError(400,'Invalid download cache settings');sendJson(response,200,await applyCachePolicy(b.data,scope));}
      else if(request.method==='DELETE'){await marketHost().cache.prune(0,'',true,scope);check();sendJson(response,200,marketHost().cache.settings());}else throw new HttpError(405,'Method not allowed');return true;
    }
    if (path === "connection" && request.method === "GET") {
      sendJson(response, 200, { ...accountSystemConnection.summary(), canManageBinding: true, canManageDownloads });
      return true;
    }
    if (path === "accounts" && request.method === "GET") {
      sendJson(response, 200, {
        items: accounts.list(),
        managed: identity.provider === "oidc",
      });
      return true;
    }
    if (path === "accounts/delegations" && request.method === "GET") {
      await Promise.allSettled(accounts.list().filter(account => !account.delegated)
        .map(account => accounts.refreshDelegations(account.id)));
      sendJson(response, 200, { ...accountSystemConnection.summary(), canManageBinding: true });
      return true;
    }
    if (refresh && request.method === "POST") {
      sendJson(response, 200, await accounts.refresh(refresh[1]!));
      return true;
    }
    if(path==='connection/previous-issuer' && request.method==='DELETE') {
      const body=await readJsonBody(request);checkAccess();
      accounts.forgetPreviousIssuer(readString(body,'issuer'));sendJson(response,200,{ok:true});return true;
    }
    if (path === "connection" && request.method === "POST") {
      const body = await readJsonBody(request),
        mode = readString(body, "mode");
      checkAccess();
      if (mode !== "personal" && mode !== "managed")
        throw new HttpError(400, "请选择账号连接用途");
      const customAddress = body.address !== undefined;
      if ((mode === "managed" || customAddress) ? !features.systemSettings : !features.personalBinding)
        throw new HttpError(403, "This connection mode is not enabled on this Pinory");
      sendJson(
        response,
        200,
        await accountSystemConnection.begin({
          mode,
          checkAccess,
          address: customAddress ? readString(body, "address") : undefined,
          baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : url.origin,
          name: typeof body.name === "string" ? body.name : "我的 Pinory",
        }),
      );
      return true;
    }
    const connection = path.match(/^connection\/([\w.-]+)$/);
    if (connection && request.method === "GET") {
      sendJson(response, 200, accountSystemConnection.state(connection[1]!));
      return true;
    }
    if (connection && request.method === "DELETE") {
      accountSystemConnection.cancel(connection[1]!);
      sendJson(response, 200, { ok: true });
      return true;
    }
    const account = path.match(/^accounts\/([\w-]+)$/);
    if (account && request.method === "DELETE") {
      await accounts.disconnect(account[1]!);
      sendJson(response, 200, { ok: true });
      return true;
    }
    throw new HttpError(404, "接口不存在");
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(
      400,
      e instanceof Error ? e.message : "账号服务暂不可用",
    );
  }
}
