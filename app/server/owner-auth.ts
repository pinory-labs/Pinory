import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { externalAccountDisplayName, type AuthStatus, type SessionClient } from "../shared/identity.ts";
import { IdentityInputError, LocalIdentityService, type OwnerSession } from "../core/control-plane/identity.ts";
import { clearAuthCookie, createAuthCookie, isManagedSignOut, managedSignOutCookie, platformLoginCookie, readAuthCookie } from "./auth-cookie.ts";
import { HttpError, readJsonBody, readString, sendJson } from "./http.ts";
import { assertSameOrigin } from "./web-host-policy.ts";
import { rmSync } from "node:fs";
import { accountFeatures } from '../core/platform/installation.ts';
import { LoginAttempts } from './login-attempts.ts';

const noStore = { "Cache-Control": "no-store" };

/** The HTTP and WebSocket transports share the same revocable owner sessions. */
export class OwnerAuthentication {
  externalLogin?: () => AuthStatus['externalLogin'];
  onlineLogin?: () => AuthStatus['onlineLogin'];
  validateSession?: (session: OwnerSession) => Promise<void>;
  private readonly attempts = new LoginAttempts();
  private readonly connections = new Map<string, Set<{ close: () => void; projectId?: string }>>();
  readonly identity: LocalIdentityService;
  private readonly setupFile: string;
  private readonly onInitialized: () => void;
  private readonly capabilitySession?: (request: IncomingMessage) => string | undefined;
  private readonly unsubscribe: () => void;
  private readonly unsubscribeProjects: () => void;
  constructor(identity: LocalIdentityService, setupFile: string, onInitialized: () => void,
    capabilitySession?: (request: IncomingMessage) => string | undefined) {
    this.identity = identity; this.setupFile = setupFile; this.onInitialized = onInitialized; this.capabilitySession = capabilitySession;
    identity.ensureSetupCode(setupFile);
    this.unsubscribe = identity.onRevoked(id => {
      const groups = id ? [this.connections.get(id)] : [...this.connections.values()];
      for (const group of groups) for (const entry of [...group ?? []]) entry.close();
    });
    this.unsubscribeProjects = identity.onProjectsRemoved((id, projects) => {
      for (const entry of this.connections.get(id) ?? []) if (entry.projectId && projects.has(entry.projectId)) entry.close();
    });
  }

  dispose(): void {
    this.unsubscribe();
    this.unsubscribeProjects();
    for (const group of this.connections.values()) for (const entry of [...group]) entry.close();
    this.connections.clear();
  }

  authenticate(request: IncomingMessage): OwnerSession | undefined {
    const session = this.identity.authenticate(readAuthCookie(request.headers.cookie ?? ""));
    if (session) { this.identity.recordActivity(session, sessionClient(request)); return session; }
    const id = this.capabilitySession?.(request);
    return id ? this.identity.authenticateSession(id) : undefined;
  }

  async authenticateRequest(request: IncomingMessage): Promise<OwnerSession | undefined> {
    const session = this.authenticate(request);
    if (session?.provider !== "oidc" || !this.validateSession) return session;
    try {
      await this.validateSession(session);
    } catch {
      // A revoked cookie is the same as no cookie. A failed check never grants access.
      if (!this.identity.authenticateSession(session.sessionId)) return undefined;
      throw new HttpError(503, "Account service temporarily unavailable");
    }
    return this.identity.authenticateSession(session.sessionId);
  }

  status(request: IncomingMessage): AuthStatus {
    const session = this.authenticate(request);
    return { required: true, initialized: this.identity.initialized, authenticated: Boolean(session),
      loginMode:this.identity.managed?'managed':'personal',
      ...(session && { accountServices: accountFeatures(this.identity.managed) }),
      ...(!session && this.identity.managed && isManagedSignOut(request.headers.cookie ?? "") ? { signedOut: true } : {}),
      ...(this.onlineLogin?.() ? { onlineLogin:this.onlineLogin() } : {}),
      ...(this.externalLogin?.() ? { externalLogin: this.externalLogin() } : {}),
      setupCodeRequired: !directLoopback(request), ...(session ? {
        ...(session.access && {managedAccess:{restricted:!!session.access.delivery,
          validUntil:session.access.validUntil,brandRevision:session.access.brandRevision}}),
        user: { instanceId: session.instanceId, userId: session.userId, provider: session.provider,
          username: session.provider === "oidc" ? externalAccountDisplayName(session.username, session.subject) : session.username },
        session: { id: session.sessionId, expiresAt: session.expiresAt }
      } : {}) };
  }

  async handle(request: IncomingMessage, response: ServerResponse, pathname: string): Promise<boolean> {
    if (!pathname.startsWith("/api/auth/")) return false;
    response.setHeader("Cache-Control", "no-store");
    if (pathname === "/api/auth/status" && request.method === "GET") {
      sendJson(response, 200, this.status(request)); return true;
    }
    if (request.method !== "GET") assertSameOrigin(request);
    if (["/api/auth/login", "/api/auth/setup"].includes(pathname) && request.method === "POST") {
      if(this.identity.managed) throw new HttpError(403,'本地登录已停用，请通过所属账号系统登录');
      const body = await readJsonBody(request,8192), username = readString(body, "username"), password = readString(body, "password");
      const finish=this.checkAttempt(request,response);let failed:boolean|undefined;
      try {
      let result;
      if (pathname.endsWith("/setup")) {
        if (this.identity.initialized) throw new HttpError(409, "本机所有者已设置，请登录");
        if (!directLoopback(request) && !this.identity.verifySetupCode(typeof body.setupCode === "string" ? body.setupCode : "")) {
          failed=true;throw new HttpError(403, "请使用 Pinory 所在机器上的初始化码");
        }
        try { result = await this.identity.initialize(username, password, sessionClient(request)); }
        catch (error) {
          if (error instanceof IdentityInputError) throw new HttpError(error.statusCode, error.message);
          throw error;
        }
        rmSync(this.setupFile, { force: true });
        this.onInitialized();
      } else {
        result = await this.identity.login(username, password, sessionClient(request));
        if (!result) {failed=true;throw new HttpError(401, "账号或密码不正确");}
      }
      failed=false;
      sendJson(response, 200, { success: true }, { ...noStore, "Set-Cookie": createAuthCookie(result.token, Date.now(), {
        expiresAt: result.session.expiresAt, secure: secureRequest(request)
      }) });
      return true;
      } finally {finish(failed);}
    }
    const session = this.authenticate(request);
    if (!session) throw new HttpError(401, this.identity.initialized ? "请先登录" : "请先设置本机所有者");
    if (pathname === "/api/auth/logout" && request.method === "POST") {
      this.identity.revoke(session.sessionId);
      const cookies = [clearAuthCookie()];
      if (session.provider === "oidc") {
        const secure = secureRequest(request);
        cookies.push(managedSignOutCookie(true, secure), platformLoginCookie("", secure));
      }
      response.setHeader("Set-Cookie", cookies);
      sendJson(response, 200, { success: true }); return true;
    }
    if (session.provider !== 'local-owner') {
      if (pathname === '/api/auth/sessions' && request.method === 'GET') { const info = this.identity.sessionInfo(session); sendJson(response, 200, { currentSessionId: session.sessionId, sessions: info ? [info] : [], managed: true }); return true; }
      throw new HttpError(403, '账号安全和登录设备请在所属用户系统管理');
    }
    if (pathname === "/api/auth/sessions" && request.method === "GET") {
      sendJson(response, 200, { currentSessionId: session.sessionId, sessions: this.identity.listSessions() }); return true;
    }
    if (pathname === "/api/auth/sessions/revoke" && request.method === "POST") {
      const body = await readJsonBody(request);
      this.identity.revoke(readString(body, "sessionId"));
      sendJson(response, 200, { success: true }); return true;
    }
    if (["/api/auth/password","/api/auth/username"].includes(pathname) && request.method === "POST") {
      const body = await readJsonBody(request,8192);
      const rename=pathname.endsWith('/username'),finish=this.checkAttempt(request,response);let failed:boolean|undefined;
      try {
      let changed: boolean;
      try { changed = rename ? await this.identity.rename(readString(body,'username'),readString(body,'currentPassword')) : await this.identity.changePassword(readString(body, "currentPassword"), readString(body, "password")); }
      catch (error) {
        if (error instanceof IdentityInputError) throw new HttpError(error.statusCode, error.message);
        throw error;
      }
      if (!changed) {failed=true;throw new HttpError(401, "当前密码不正确");}
      failed=false;sendJson(response, 200, { success: true }, rename?{}:{ "Set-Cookie": clearAuthCookie() }); return true;
      } finally {finish(failed);}
    }
    return false;
  }

  track(session: OwnerSession, connection: Duplex | ServerResponse, projectId?: string): void {
    const group = this.connections.get(session.sessionId) ?? new Set();
    const close = () => connection.destroy();
    // Disallowed requests still go through route authorization and get a normal HTTP error.
    const project = projectId && session.projectIds?.includes(projectId) ? projectId : undefined;
    const tracked = { close, projectId: project };
    group.add(tracked); this.connections.set(session.sessionId, group);
    let timer: ReturnType<typeof setTimeout>;
    const expire = async () => {
      const remaining = session.expiresAt - Date.now();
      const live = this.identity.authenticateSession(session.sessionId);
      if (remaining <= 0 || !live || project && !live.projectIds?.includes(project)) { close(); return; }
      try { await this.validateSession?.(session); } catch { close(); return; }
      if (connection.destroyed || 'writableEnded' in connection && connection.writableEnded) return;
      // Local account recovery can revoke sessions from a separate CLI process.
      timer = setTimeout(() => void expire(), Math.min(30_000, remaining)); timer.unref();
    };
    void expire();
    const cleanup = () => {
      clearTimeout(timer); group.delete(tracked);
      if (!group.size) this.connections.delete(session.sessionId);
    };
    connection.once("close", cleanup);
    if ("writeHead" in connection) connection.once("finish", cleanup);
  }

  private checkAttempt(request: IncomingMessage,response:ServerResponse) {
    const attempt=this.attempts.begin(sessionClient(request).ipAddress || 'unknown',this.identity.recoveryRevision);
    if(typeof attempt==='number'){response.setHeader('Retry-After',String(attempt));throw new HttpError(429,`Too many attempts. Try again in ${attempt}s.`);}
    return attempt;
  }
}

export function sessionClient(request: IncomingMessage): SessionClient {
  // Forwarded headers are untrusted without an explicit trusted-proxy policy.
  return { userAgent: (request.headers['user-agent'] ?? '').slice(0, 512), ipAddress: (request.socket.remoteAddress ?? '').replace(/^::ffff:/, '').slice(0, 80) };
}

export function directLoopback(request: IncomingMessage): boolean {
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress ?? "")
    && !Object.keys(request.headers).some(name => name === "forwarded" || name.startsWith("x-forwarded-"));
}
export function secureRequest(request: IncomingMessage): boolean {
  return Boolean((request.socket as Socket & { encrypted?: boolean }).encrypted)
    || request.headers.origin?.startsWith("https://") === true;
}
