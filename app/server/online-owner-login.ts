import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ResponseBodyError } from "openid-client";
import { controlPlane } from "../core/control-plane/index.ts";
import { serviceAccounts } from "../core/platform/index.ts";
import { createAuthCookie, parseCookies } from "./auth-cookie.ts";
import { sessionClient } from "./owner-auth.ts";
import { HttpError, sendJson } from "./http.ts";
import { safeWorkspacePath } from "../shared/workspace-routes.ts";
import { activePersonalIssuer } from '../core/platform/installation.ts';

const prefix = "/api/auth/online/";
const cookieName = "pinory_online";
type Authorization = Awaited<ReturnType<ReturnType<typeof serviceAccounts>["ownerLoginFlow"]>>;
type Flow = Authorization & {
  issuer: string;
  subject: string;
  state: string;
  secure: boolean;
  expiresAt: number;
  controller: AbortController;
  finishing?: boolean;
  recovery: boolean;
};

function flowCookie(value: string, age: number, secure: boolean) {
  return `${cookieName}=${value}; Path=${prefix}; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? "; Secure" : ""}`;
}

function go(response: ServerResponse, result?: string, recovery = false) {
  const params = new URLSearchParams();
  if (recovery) params.set("confirm", "1");
  if (result) params.set("online", result);
  response.writeHead(303, { Location: (recovery ? safeWorkspacePath : "/") + (params.size ? "?" + params : "") });
  response.end();
}

/** The grant secret stays on the host. Redeeming it requires both the initiating
 *  browser's cookie and the matching one-time state. */
export class OnlineOwnerLogin {
  private readonly flows = new Map<string, Flow>();
  private starting = 0;

  async handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
    if (!url.pathname.startsWith(prefix)) return false;
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    for (const [id, flow] of this.flows)
      if (flow.expiresAt <= Date.now()) this.remove(id);

    const identity = controlPlane().identity;
    const candidate = identity.managed ? undefined : identity.binding();
    const binding = activePersonalIssuer(candidate) ? candidate : undefined;
    const id = parseCookies(request.headers.cookie ?? "")[cookieName];

    if (url.pathname === prefix + "start" && request.method === "POST") {
      if (!binding) throw new HttpError(403, "此 Pinory 未提供个人在线账号登录");
      const origin = request.headers.origin;
      if (
        !origin || origin !== requestOrigin(origin, request.headers.host) ||
        (request.headers["sec-fetch-site"] && request.headers["sec-fetch-site"] !== "same-origin")
      ) throw new HttpError(403, "请从 Pinory 登录页发起登录");

      if (id) this.remove(id);
      if (this.flows.size + this.starting >= 16)
        throw new HttpError(429, "登录请求过多，请稍后重试");
      this.starting++;
      let authorization: Authorization;
      try {
        authorization = await serviceAccounts().ownerLoginFlow();
      } catch {
        throw new HttpError(502, "暂时无法向账号系统发起登录，请稍后重试");
      } finally {
        this.starting--;
      }
      const current = identity.binding();
      if (identity.managed || current?.issuer !== binding.issuer || current.subject !== binding.subject)
        throw new HttpError(409, "账号绑定已改变，请重新发起登录");

      const age = Math.min(authorization.grant.expires_in, 600);
      const newId = randomBytes(32).toString("base64url");
      const state = randomBytes(32).toString("base64url");
      const secure = origin.startsWith("https:");
      this.flows.set(newId, {
        ...authorization, state, secure,
        recovery: url.searchParams.get("recovery") === "1",
        issuer: binding.issuer, subject: binding.subject,
        expiresAt: Date.now() + age * 1000,
        controller: new AbortController(),
      });
      response.setHeader("Set-Cookie", flowCookie(newId, age, secure));
      sendJson(response, 200, {
        action: new URL("/api/auth/pinory-login", binding.issuer).href,
        userCode: authorization.grant.user_code,
        state,
      });
      return true;
    }

    if (url.pathname === prefix + "complete" && request.method === "GET") {
      const flow = id && this.flows.get(id);
      // A mismatched return must not consume the browser's real request.
      if (!id || !flow || flow.finishing || flow.state !== url.searchParams.get("state")) {
        go(response, "expired");
        return true;
      }
      flow.finishing = true;
      response.setHeader("Set-Cookie", flowCookie("", 0, flow.secure));
      try {
        if (binding?.issuer !== flow.issuer || binding.subject !== flow.subject) {
          go(response, "changed", flow.recovery);
        } else if (url.searchParams.get("result") === "expired") {
          go(response, "expired", flow.recovery);
        } else if (url.searchParams.get("result") === "denied") {
          go(response, "denied", flow.recovery);
        } else {
          const result = await serviceAccounts().completeOwnerLogin(
            flow.config, flow.grant, flow.controller.signal, sessionClient(request),
          );
          response.setHeader("Set-Cookie", [
            createAuthCookie(result.token, Date.now(), { expiresAt: result.session.expiresAt, secure: flow.secure }),
            flowCookie("", 0, flow.secure),
          ]);
          go(response, undefined, flow.recovery);
        }
      } catch (error) {
        const reason = error instanceof ResponseBodyError ? error.error : undefined;
        go(response, reason === "access_denied" ? "denied" : reason === "expired_token" ? "expired" : "failed", flow.recovery);
      } finally {
        this.remove(id);
      }
      return true;
    }
    throw new HttpError(404, "登录接口不存在");
  }

  private remove(id: string) {
    this.flows.get(id)?.controller.abort();
    this.flows.delete(id);
  }

  close() {
    for (const id of this.flows.keys()) this.remove(id);
  }
}

function requestOrigin(raw: string, host?: string): string | undefined {
  try {
    const url = new URL(raw);
    if (["http:", "https:"].includes(url.protocol) && url.host === host) return url.origin;
  } catch { /* invalid browser origin */ }
}
