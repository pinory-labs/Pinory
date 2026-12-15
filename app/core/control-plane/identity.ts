import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { ControlDatabase } from "./database.ts";

import { ownerPasswordMinLength, type UserIdentity, type SessionClient, type LoginSessionInfo } from "../../shared/identity.ts";
import type { RequestIdentity } from "../request-identity.ts";
export type { UserIdentity } from "../../shared/identity.ts";
export type OwnerSession = UserIdentity & { sessionId: string; expiresAt: number; lastActiveAt?: number };
export const ownerSessionLifetimeMs = 30 * 24 * 60 * 60 * 1000;
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export class IdentityInputError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "IdentityInputError";
    this.statusCode = statusCode;
  }
}

/** Authentication state is independent of projects and extension credential providers. */
export class LocalIdentityService {
  private readonly revokedListeners = new Set<(sessionId?: string) => void>();
  private readonly projectRemovalListeners = new Set<(sessionId: string, projects: ReadonlySet<string>) => void>();
  private readonly db: ControlDatabase;
  private readonly now: () => number;
  constructor(db: ControlDatabase, now = Date.now) { this.db = db; this.now = now; }

  get initialized(): boolean { return Boolean(this.owner().credential); }
  get instanceId(): string { return this.db.metadata("instance_id"); }
  get ownerId(): string { return this.db.metadata("owner_id"); }
  get recoveryRevision(): string {return String(this.db.sql.prepare("SELECT value FROM metadata WHERE key='owner_recovery_revision'").get()?.value ?? '');}
  get managed(): boolean { return Boolean(this.db.sql.prepare("SELECT 1 FROM platform_host_connection WHERE id='host'").get()); }
  binding(): {issuer:string;subject:string;name:string;customAddress?:boolean} | undefined {
    const row=this.db.sql.prepare("SELECT value FROM metadata WHERE key='owner_online_identity'").get();
    return row ? JSON.parse(String(row.value)) : undefined;
  }
  bindOnlineIdentity(identity: {issuer:string;subject:string;name:string;customAddress?:boolean}): void {
    if(this.managed) throw new Error('托管宿主不允许绑定个人账号');
    const old=this.binding();
    if(old && (old.issuer!==identity.issuer || old.subject!==identity.subject)) throw new Error('请先解除原账号绑定');
    this.db.sql.prepare("INSERT INTO metadata VALUES('owner_online_identity',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(identity));
  }
  unbindOnlineIdentity(): void { this.db.sql.exec("DELETE FROM metadata WHERE key='owner_online_identity'"); }
  onlineLogin(issuer:string,subject:string,client?:SessionClient) {
    const binding=this.binding();
    if(this.managed || !binding || binding.issuer!==issuer || binding.subject!==subject) throw new Error('此在线账号未绑定本机所有者');
    return this.createSession(client);
  }
  revokeSessions(operation='identity.mode-change'): void { this.revokeAll(operation); }
  ownerIdentity(): UserIdentity {
    if (!this.initialized) throw new Error("本机所有者尚未设置");
    return { instanceId: this.instanceId, userId: this.ownerId, provider: "local-owner", username: String(this.owner().username) };
  }
  private owner() {
    const row = this.db.sql.prepare("SELECT * FROM local_owner WHERE id=?").get(this.ownerId);
    if (!row) throw new Error("Local owner record is missing");
    return row;
  }

  ensureSetupCode(file: string): void {
    this.db.transaction(() => {
      if (this.initialized) { rmSync(file, { force: true }); return; }
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      let code: string;
      try { code = readFileSync(file, "utf8").trim(); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        code = randomBytes(24).toString("base64url");
        writeFileSync(file, code + "\n", { mode: 0o600, flag: "wx" });
      }
      if (!/^[\w-]{32}$/.test(code)) throw new Error("初始化码文件损坏，请使用本机账号恢复命令");
      // Reconcile a crash between writing the file and committing its digest.
      this.db.sql.prepare("INSERT INTO metadata VALUES ('setup_hash',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(tokenHash(code));
    });
  }

  verifySetupCode(value: string): boolean {
    const row = this.db.sql.prepare("SELECT value FROM metadata WHERE key='setup_hash'").get();
    return Boolean(row && safeEqual(String(row.value), tokenHash(value.trim())));
  }

  async initialize(username: string, password: string, client?: SessionClient): Promise<{ token: string; session: OwnerSession }> {
    if(this.managed) throw new IdentityInputError('请通过所属账号系统登录', 403);
    validateOwnerInput(username, password);
    const credential = await encodePassword(password);
    return this.db.transaction(() => {
      if(this.managed) throw new IdentityInputError('请通过所属账号系统登录', 403);
      if (this.initialized) throw new IdentityInputError("本机所有者已设置，请登录", 409);
      this.db.sql.prepare("UPDATE local_owner SET username=?,credential=? WHERE id=?").run(username.trim(), credential, this.ownerId);
      this.db.sql.exec("DELETE FROM metadata WHERE key='setup_hash'");
      this.db.audit("owner.initialize", this.ownerId, "succeeded", this.ownerId);
      return this.createSession(client);
    });
  }

  async login(username: string, password: string, client?: SessionClient): Promise<{ token: string; session: OwnerSession } | undefined> {
    if(this.managed) return undefined;
    const owner = this.owner(), oldCredential = String(owner.credential ?? "");
    if (!this.initialized || typeof password !== "string" || password.length > 1024) return undefined;
    // Verify a KDF even for an unknown name, keeping account existence out of timing.
    const valid = await verifyPassword(password, oldCredential);
    return this.db.transaction(() => {
      if(this.managed) return undefined;
      const current = this.owner();
      if (!valid || current.username !== username || current.credential !== oldCredential) {
        this.db.audit("owner.login", undefined, "denied");
        return undefined;
      }
      this.db.audit("owner.login", this.ownerId, "succeeded", this.ownerId);
      return this.createSession(client);
    });
  }

  private createSession(client?: SessionClient): { token: string; session: OwnerSession } {
    const token = randomBytes(32).toString("base64url"), id = randomBytes(18).toString("base64url");
    const now = this.now(), expiresAt = now + ownerSessionLifetimeMs;
    this.db.sql.prepare("DELETE FROM sessions WHERE expires_at<=? OR revoked_at IS NOT NULL").run(now);
    this.db.sql.prepare("INSERT INTO sessions(id,token_hash,user_id,created_at,expires_at,revoked_at,user_agent,ip_address,last_active_at) VALUES (?,?,?,?,?,NULL,?,?,?)")
      .run(id, tokenHash(token), this.ownerId, now, expiresAt, client?.userAgent.slice(0, 512) ?? '', client?.ipAddress.slice(0, 80) ?? '', now);
    return { token, session: { instanceId: this.instanceId, userId: this.ownerId, provider: "local-owner",
      username: String(this.owner().username), sessionId: id, expiresAt, lastActiveAt: now } };
  }

  authenticate(token: string | undefined): OwnerSession | undefined {
    if (!token || !/^[\w-]{43}$/.test(token)) return undefined;
    return this.session("token_hash", tokenHash(token)) ?? this.externalSession('token_hash', tokenHash(token));
  }

  /** Host-issued App capabilities can resume only their issuing, still-live session. */
  authenticateSession(id: string): OwnerSession | undefined { return this.session("id", id) ?? this.externalSession('id', id); }

  /** Worker callbacks must not keep an expired or revoked transport's authority. */
  assertAuthority(identity: RequestIdentity): void {
    if (identity.provider === 'oidc') {
      const session = identity.ownerSessionId && this.externalSession('id', identity.ownerSessionId);
      if (!session || session.userId !== identity.userId || identity.instanceId !== this.instanceId ||
          (session.access?.validUntil!==undefined && this.now()>=session.access.validUntil)) throw new Error('登录会话已失效，请重新登录');
      return;
    }
    if (!this.initialized || identity.instanceId !== this.instanceId || identity.userId !== this.ownerId
      || identity.provider !== "local-owner" || identity.ownerSessionId && (this.managed || !this.authenticateSession(identity.ownerSessionId))) {
      throw new Error("登录会话已失效，请重新登录");
    }
  }
  private session(column: "id" | "token_hash", value: string): OwnerSession | undefined {
    if(this.managed) return undefined;
    const row = this.db.sql.prepare(`SELECT s.id,s.user_id,s.expires_at,s.last_active_at,o.username FROM sessions s
      JOIN local_owner o ON o.id=s.user_id WHERE s.${column}=? AND revoked_at IS NULL AND expires_at>?`).get(value, this.now());
    return row ? { instanceId: this.instanceId, userId: String(row.user_id), provider: "local-owner", username: String(row.username),
      sessionId: String(row.id), expiresAt: Number(row.expires_at), lastActiveAt: Number(row.last_active_at) } : undefined;
  }

  private externalSession(column: 'id' | 'token_hash', value: string): OwnerSession | undefined {
    const row = this.db.sql.prepare(`SELECT * FROM external_sessions WHERE ${column}=? AND revoked_at IS NULL AND expires_at>?`).get(value, this.now());
    return row ? { ...JSON.parse(String(row.identity)), sessionId: String(row.id), expiresAt: Number(row.expires_at), lastActiveAt: Number(row.last_active_at) } : undefined;
  }
  createExternalSession(identity: Omit<UserIdentity, 'instanceId' | 'provider'>, encryptedTokens: (id: string) => string, client?: SessionClient) {
    const token = randomBytes(32).toString('base64url'), id = randomBytes(18).toString('base64url'), now = this.now(), expiresAt = now + ownerSessionLifetimeMs;
    const subject: UserIdentity = { ...identity, instanceId: this.instanceId, provider: 'oidc' };
    this.db.sql.prepare('DELETE FROM external_sessions WHERE expires_at<=? OR revoked_at IS NOT NULL').run(now);
    this.db.sql.prepare('INSERT INTO external_sessions(id,token_hash,identity,credentials,created_at,expires_at,checked_at,revoked_at,user_agent,ip_address,last_active_at) VALUES(?,?,?,?,?,?,?,NULL,?,?,?)')
      .run(id, tokenHash(token), JSON.stringify(subject), encryptedTokens(id), now, expiresAt, now, client?.userAgent.slice(0, 512) ?? '', client?.ipAddress.slice(0, 80) ?? '', now);
    return { token, session: { ...subject, sessionId: id, expiresAt, lastActiveAt: now } };
  }

  refreshExternalProjects(id: string, projectIds: readonly string[], username: string, ownedProjectIds: readonly string[] = []): void {
    const active = this.externalSession("id", id);
    if (!active) return;
    const { sessionId, expiresAt, lastActiveAt, ...identity } = active;
    const now = this.now();
    const result = this.db.sql.prepare("UPDATE external_sessions SET identity=?,checked_at=? WHERE id=? AND revoked_at IS NULL AND expires_at>?")
      .run(JSON.stringify({ ...identity, username, projectIds, ownedProjectIds }), now, id, now);
    if (!result.changes || !active.projectIds?.length) return;
    const allowed = new Set(projectIds);
    const removed = new Set(active.projectIds.filter(project => !allowed.has(project)));
    if (removed.size) for (const listener of this.projectRemovalListeners) listener(id, removed);
  }

  onProjectsRemoved(listener: (sessionId: string, projects: ReadonlySet<string>) => void): () => void {
    this.projectRemovalListeners.add(listener);
    return () => this.projectRemovalListeners.delete(listener);
  }

  /** Only authenticated transport activity counts. Workers and authority checks do not keep a device active. */
  recordActivity(session: OwnerSession, client: SessionClient): void {
    const now = this.now();
    if ((session.lastActiveAt ?? 0) > now - 60_000) return;
    const table = session.provider === 'oidc' ? 'external_sessions' : 'sessions';
    this.db.sql.prepare(`UPDATE ${table} SET last_active_at=?,ip_address=? WHERE id=? AND revoked_at IS NULL AND expires_at>? AND last_active_at<=?`)
      .run(now, client.ipAddress.slice(0, 80), session.sessionId, now, now - 60_000);
    session.lastActiveAt = now;
  }

  sessionInfo(session: OwnerSession): LoginSessionInfo | undefined {
    const table = session.provider === 'oidc' ? 'external_sessions' : 'sessions';
    const row = this.db.sql.prepare(`SELECT id,created_at,expires_at,user_agent,ip_address,last_active_at FROM ${table} WHERE id=? AND revoked_at IS NULL AND expires_at>?`).get(session.sessionId, this.now());
    return row && loginInfo(row);
  }

  revoke(sessionId: string): void {
    this.db.sql.prepare('UPDATE external_sessions SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(this.now(), sessionId);
    this.db.sql.prepare("UPDATE sessions SET revoked_at=? WHERE id=? AND revoked_at IS NULL").run(this.now(), sessionId);
    this.db.audit("session.revoke", sessionId, "succeeded", this.ownerId);
    for (const listener of this.revokedListeners) listener(sessionId);
  }

  listSessions(): LoginSessionInfo[] {
    return this.db.sql.prepare("SELECT id,created_at,expires_at,user_agent,ip_address,last_active_at FROM sessions WHERE revoked_at IS NULL AND expires_at>? ORDER BY created_at DESC")
      .all(this.now()).map(loginInfo);
  }

  async changePassword(currentPassword: string, nextPassword: string): Promise<boolean> {
    const credential = String(this.owner().credential);
    validateOwnerInput(String(this.owner().username), nextPassword);
    if (!await verifyPassword(currentPassword, credential)) return false;
    const next = await encodePassword(nextPassword);
    return this.db.transaction(() => {
      if (this.managed || this.owner().credential !== credential) return false;
      this.db.sql.prepare("UPDATE local_owner SET credential=? WHERE id=?").run(next, this.ownerId);
      this.revokeAll("owner.password-change");
      return true;
    });
  }

  /** Local CLI only; no HTTP endpoint can invoke account recovery. */
  async recover(username: string, password: string): Promise<void> {
    validateOwnerInput(username, password);
    const credential = await encodePassword(password);
    this.db.transaction(() => {
      if(this.managed) throw new Error('Managed sign-in: recover the account at its account system');
      this.db.sql.prepare("UPDATE local_owner SET username=?,credential=? WHERE id=?").run(username.trim(), credential, this.ownerId);
      this.db.sql.prepare("INSERT OR REPLACE INTO metadata VALUES('owner_recovery_revision',?)").run(randomBytes(12).toString('hex'));
      this.db.sql.exec("DELETE FROM metadata WHERE key='setup_hash'");
      this.revokeAll("owner.recover");
    });
  }

  onRevoked(listener: (sessionId?: string) => void): () => void {
    this.revokedListeners.add(listener);
    return () => this.revokedListeners.delete(listener);
  }

  async rename(username: string, currentPassword: string): Promise<boolean> {
    validateUsername(username);
    const owner=this.owner();
    if(!await verifyPassword(currentPassword,String(owner.credential)))return false;
    return this.db.transaction(()=>{
      const current=this.owner();
      if(this.managed || current.credential!==owner.credential || current.username!==owner.username)return false;
      this.db.sql.prepare('UPDATE local_owner SET username=? WHERE id=?').run(username.trim(),this.ownerId);
      this.db.audit('owner.rename',this.ownerId,'succeeded',this.ownerId);
      return true;
    });
  }
  private revokeAll(operation: string): void {
    this.db.sql.prepare("UPDATE sessions SET revoked_at=? WHERE revoked_at IS NULL").run(this.now());
    this.db.sql.prepare('UPDATE external_sessions SET revoked_at=? WHERE revoked_at IS NULL').run(this.now());
    this.db.audit(operation, this.ownerId, "succeeded", this.ownerId);
    for (const listener of this.revokedListeners) listener();
  }
}

function loginInfo(row: Record<string, unknown>): LoginSessionInfo {
  return { id: String(row.id), createdAt: Number(row.created_at), expiresAt: Number(row.expires_at),
    userAgent: String(row.user_agent), ipAddress: String(row.ip_address), lastActiveAt: Number(row.last_active_at) || Number(row.created_at) };
}

function validateUsername(username: string): void {
  if (typeof username !== "string" || !/^[\p{L}\p{N}_.@-]{1,80}$/u.test(username.trim())) throw new IdentityInputError("账号需为 1–80 个字母、数字或 _ . @ -");
}
function validateOwnerInput(username: string, password: string): void {
  validateUsername(username);
  if (typeof password !== "string" || password.length < ownerPasswordMinLength || password.length > 1024) throw new IdentityInputError(`密码需为 ${ownerPasswordMinLength}–1024 个字符`);
}
async function derive(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
    (error, key) => error ? reject(error) : resolve(key)));
}
async function encodePassword(password: string): Promise<string> {
  const salt = randomBytes(24).toString("hex"), hash = await derive(password, salt);
  return `scrypt-v1:${salt}:${hash.toString("hex")}`;
}
async function verifyPassword(password: string, credential: string): Promise<boolean> {
  if (typeof password !== 'string' || password.length > 1024) return false;
  if (!/^scrypt-v1:[a-f0-9]{48}:[a-f0-9]{64}$/.test(credential)) return false;
  const [, salt, hash] = credential.split(":"), actual = await derive(password, salt!);
  return safeEqual(hash!, actual.toString("hex"));
}
function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
