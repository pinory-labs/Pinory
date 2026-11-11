import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { AuthStatus } from "../shared/identity.ts";
import { LocalIdentityService, type OwnerSession } from "../core/control-plane/identity.ts";
import { clearAuthCookie, createAuthCookie, readAuthCookie } from "./auth-cookie.ts";
import { HttpError, readJsonBody, readString, sendJson } from "./http.ts";
import { rmSync } from "node:fs";

const noStore = { "Cache-Control": "no-store" };

/** The HTTP and WebSocket transports share the same revocable owner sessions. */
export class OwnerAuthentication {
  private readonly attempts = new Map<string, { start: number; count: number }>();
  private readonly connections = new Map<string, Set<() => void>>();
  readonly identity: LocalIdentityService;
  private readonly setupFile: string;
  private readonly onInitialized: () => void;
  private readonly capabilitySession?: (request: IncomingMessage) => string | undefined;
  private readonly unsubscribe: () => void;
  constructor(identity: LocalIdentityService, setupFile: string, onInitialized: () => void,
    capabilitySession?: (request: IncomingMessage) => string | undefined) {
    this.identity = identity; this.setupFile = setupFile; this.onInitialized = onInitialized; this.capabilitySession = capabilitySession;
    identity.ensureSetupCode(setupFile);
    this.unsubscribe = identity.onRevoked(id => {
      const groups = id ? [this.connections.get(id)] : [...this.connections.values()];
      for (const group of groups) for (const close of [...group ?? []]) close();
    });
  }

  dispose(): void {
    this.unsubscribe();
    for (const group of this.connections.values()) for (const close of [...group]) close();
    this.connections.clear();
  }

  authenticate(request: IncomingMessage): OwnerSession | undefined {
    const session = this.identity.authenticate(readAuthCookie(request.headers.cookie ?? ""));
    if (session) return session;
    const id = this.capabilitySession?.(request);
    return id ? this.identity.authenticateSession(id) : undefined;
  }

  status(request: IncomingMessage): AuthStatus {
    const session = this.authenticate(request);
    return { required: true, initialized: this.identity.initialized, authenticated: Boolean(session),
      setupCodeRequired: !directLoopback(request), ...(session ? {
        user: { instanceId: session.instanceId, userId: session.userId, provider: session.provider, username: session.username },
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
      this.throttle(request);
      const body = await readJsonBody(request), username = readString(body, "username"), password = readString(body, "password");
      let result;
      if (pathname.endsWith("/setup")) {
        if (this.identity.initialized) throw new HttpError(409, "本机所有者已设置，请登录");
        if (!directLoopback(request) && !this.identity.verifySetupCode(typeof body.setupCode === "string" ? body.setupCode : "")) {
          throw new HttpError(403, "请使用 Pinory 所在机器上的初始化码");
        }
        try { result = await this.identity.initialize(username, password); }
        catch (error) { throw new HttpError(this.identity.initialized ? 409 : 400, error instanceof Error ? error.message : String(error)); }
        rmSync(this.setupFile, { force: true });
        this.onInitialized();
      } else {
        result = await this.identity.login(username, password);
        if (!result) throw new HttpError(401, "账号或密码不正确");
      }
      sendJson(response, 200, { success: true }, { ...noStore, "Set-Cookie": createAuthCookie(result.token, Date.now(), {
        expiresAt: result.session.expiresAt, secure: secureRequest(request)
      }) });
      return true;
    }
    const session = this.authenticate(request);
    if (!session) throw new HttpError(401, this.identity.initialized ? "请先登录" : "请先设置本机所有者");
    if (pathname === "/api/auth/logout" && request.method === "POST") {
      this.identity.revoke(session.sessionId);
      sendJson(response, 200, { success: true }, { "Set-Cookie": clearAuthCookie() }); return true;
    }
    if (pathname === "/api/auth/sessions" && request.method === "GET") {
      sendJson(response, 200, { currentSessionId: session.sessionId, sessions: this.identity.listSessions() }); return true;
    }
    if (pathname === "/api/auth/sessions/revoke" && request.method === "POST") {
      const body = await readJsonBody(request);
      this.identity.revoke(readString(body, "sessionId"));
      sendJson(response, 200, { success: true }); return true;
    }
    if (pathname === "/api/auth/password" && request.method === "POST") {
      this.throttle(request);
      const body = await readJsonBody(request);
      let changed: boolean;
      try { changed = await this.identity.changePassword(readString(body, "currentPassword"), readString(body, "password")); }
      catch (error) { throw new HttpError(400, error instanceof Error ? error.message : String(error)); }
      if (!changed) throw new HttpError(401, "当前密码不正确");
      sendJson(response, 200, { success: true }, { "Set-Cookie": clearAuthCookie() }); return true;
    }
    return false;
  }

  track(session: OwnerSession, connection: Duplex | ServerResponse): void {
    const group = this.connections.get(session.sessionId) ?? new Set<() => void>();
    const close = () => connection.destroy();
    group.add(close); this.connections.set(session.sessionId, group);
    let timer: ReturnType<typeof setTimeout>;
    const expire = () => {
      const remaining = session.expiresAt - Date.now();
      if (remaining <= 0 || !this.identity.authenticateSession(session.sessionId)) { close(); return; }
      // Local account recovery can revoke sessions from a separate CLI process.
      timer = setTimeout(expire, Math.min(30_000, remaining)); timer.unref();
    };
    expire();
    const cleanup = () => {
      clearTimeout(timer); group.delete(close);
      if (!group.size) this.connections.delete(session.sessionId);
    };
    connection.once("close", cleanup);
    if ("writeHead" in connection) connection.once("finish", cleanup);
  }

  private throttle(request: IncomingMessage): void {
    const key = request.socket.remoteAddress ?? "unknown", now = Date.now();
    let entry = this.attempts.get(key);
    if (!entry || now - entry.start > 300_000) {
      entry = { start: now, count: 0 }; this.attempts.delete(key); this.attempts.set(key, entry);
    }
    while (this.attempts.size > 1024) this.attempts.delete(this.attempts.keys().next().value!);
    if (++entry.count > 10) throw new HttpError(429, "尝试次数过多，请五分钟后再试");
  }
}

export function directLoopback(request: IncomingMessage): boolean {
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress ?? "")
    && !Object.keys(request.headers).some(name => name === "forwarded" || name.startsWith("x-forwarded-"));
}
function assertSameOrigin(request: IncomingMessage): void {
  if (!request.headers.origin) return; // Local CLI clients do not send browser origins.
  try { if (new URL(request.headers.origin).host === request.headers.host) return; } catch { /* reject */ }
  throw new HttpError(403, "认证请求来源无效");
}
function secureRequest(request: IncomingMessage): boolean {
  return Boolean((request.socket as Socket & { encrypted?: boolean }).encrypted)
    || request.headers.origin?.startsWith("https://") === true;
}
