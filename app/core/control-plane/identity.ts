import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { ControlDatabase } from "./database.ts";

import { ownerPasswordMinLength, type UserIdentity } from "../../shared/identity.ts";
import type { RequestIdentity } from "../request-identity.ts";
export type { UserIdentity } from "../../shared/identity.ts";
export type OwnerSession = UserIdentity & { sessionId: string; expiresAt: number };
export const ownerSessionLifetimeMs = 30 * 24 * 60 * 60 * 1000;
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

/** Authentication state is independent of projects and extension credential providers. */
export class LocalIdentityService {
  private readonly revokedListeners = new Set<(sessionId?: string) => void>();
  private readonly db: ControlDatabase;
  private readonly now: () => number;
  constructor(db: ControlDatabase, now = Date.now) { this.db = db; this.now = now; }

  get initialized(): boolean { return Boolean(this.owner().credential); }
  get instanceId(): string { return this.db.metadata("instance_id"); }
  get ownerId(): string { return this.db.metadata("owner_id"); }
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

  async initialize(username: string, password: string): Promise<{ token: string; session: OwnerSession }> {
    validateOwnerInput(username, password);
    const credential = await encodePassword(password);
    return this.db.transaction(() => {
      if (this.initialized) throw new Error("本机所有者已设置，请登录");
      this.db.sql.prepare("UPDATE local_owner SET username=?,credential=? WHERE id=?").run(username.trim(), credential, this.ownerId);
      this.db.sql.exec("DELETE FROM metadata WHERE key='setup_hash'");
      this.db.audit("owner.initialize", this.ownerId, "succeeded", this.ownerId);
      return this.createSession();
    });
  }

  async login(username: string, password: string): Promise<{ token: string; session: OwnerSession } | undefined> {
    const owner = this.owner(), oldCredential = String(owner.credential ?? "");
    if (!this.initialized || typeof password !== "string" || password.length > 1024) return undefined;
    // Verify a KDF even for an unknown name, keeping account existence out of timing.
    const valid = await verifyPassword(password, oldCredential);
    return this.db.transaction(() => {
      const current = this.owner();
      if (!valid || owner.username !== username || current.credential !== oldCredential) {
        this.db.audit("owner.login", undefined, "denied");
        return undefined;
      }
      this.db.audit("owner.login", this.ownerId, "succeeded", this.ownerId);
      return this.createSession();
    });
  }

  private createSession(): { token: string; session: OwnerSession } {
    const token = randomBytes(32).toString("base64url"), id = randomBytes(18).toString("base64url");
    const now = this.now(), expiresAt = now + ownerSessionLifetimeMs;
    this.db.sql.prepare("DELETE FROM sessions WHERE expires_at<=? OR revoked_at IS NOT NULL").run(now);
    this.db.sql.prepare("INSERT INTO sessions VALUES (?,?,?,?,?,NULL)").run(id, tokenHash(token), this.ownerId, now, expiresAt);
    return { token, session: { instanceId: this.instanceId, userId: this.ownerId, provider: "local-owner",
      username: String(this.owner().username), sessionId: id, expiresAt } };
  }

  authenticate(token: string | undefined): OwnerSession | undefined {
    if (!token || !/^[\w-]{43}$/.test(token)) return undefined;
    return this.session("token_hash", tokenHash(token));
  }

  /** Host-issued App capabilities can resume only their issuing, still-live session. */
  authenticateSession(id: string): OwnerSession | undefined { return this.session("id", id); }

  /** Worker callbacks must not keep an expired or revoked transport's authority. */
  assertAuthority(identity: RequestIdentity): void {
    if (!this.initialized || identity.instanceId !== this.instanceId || identity.userId !== this.ownerId
      || identity.provider !== "local-owner" || identity.ownerSessionId && !this.authenticateSession(identity.ownerSessionId)) {
      throw new Error("登录会话已失效，请重新登录");
    }
  }
  private session(column: "id" | "token_hash", value: string): OwnerSession | undefined {
    const row = this.db.sql.prepare(`SELECT s.id,s.user_id,s.expires_at,o.username FROM sessions s
      JOIN local_owner o ON o.id=s.user_id WHERE s.${column}=? AND revoked_at IS NULL AND expires_at>?`).get(value, this.now());
    return row ? { instanceId: this.instanceId, userId: String(row.user_id), provider: "local-owner", username: String(row.username),
      sessionId: String(row.id), expiresAt: Number(row.expires_at) } : undefined;
  }

  revoke(sessionId: string): void {
    this.db.sql.prepare("UPDATE sessions SET revoked_at=? WHERE id=? AND revoked_at IS NULL").run(this.now(), sessionId);
    this.db.audit("session.revoke", sessionId, "succeeded", this.ownerId);
    for (const listener of this.revokedListeners) listener(sessionId);
  }

  listSessions(): Array<{ id: string; createdAt: number; expiresAt: number }> {
    return this.db.sql.prepare("SELECT id,created_at,expires_at FROM sessions WHERE revoked_at IS NULL AND expires_at>? ORDER BY created_at DESC")
      .all(this.now()).map(row => ({ id: String(row.id), createdAt: Number(row.created_at), expiresAt: Number(row.expires_at) }));
  }

  async changePassword(currentPassword: string, nextPassword: string): Promise<boolean> {
    const credential = String(this.owner().credential);
    validateOwnerInput(String(this.owner().username), nextPassword);
    if (!await verifyPassword(currentPassword, credential)) return false;
    const next = await encodePassword(nextPassword);
    return this.db.transaction(() => {
      if (this.owner().credential !== credential) return false;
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
      this.db.sql.prepare("UPDATE local_owner SET username=?,credential=? WHERE id=?").run(username.trim(), credential, this.ownerId);
      this.db.sql.exec("DELETE FROM metadata WHERE key='setup_hash'");
      this.revokeAll("owner.recover");
    });
  }

  onRevoked(listener: (sessionId?: string) => void): () => void {
    this.revokedListeners.add(listener);
    return () => this.revokedListeners.delete(listener);
  }
  private revokeAll(operation: string): void {
    this.db.sql.prepare("UPDATE sessions SET revoked_at=? WHERE revoked_at IS NULL").run(this.now());
    this.db.audit(operation, this.ownerId, "succeeded", this.ownerId);
    for (const listener of this.revokedListeners) listener();
  }
}

function validateOwnerInput(username: string, password: string): void {
  if (typeof username !== "string" || !/^[\p{L}\p{N}_.@-]{1,80}$/u.test(username.trim())) throw new Error("账号需为 1–80 个字母、数字或 _ . @ -");
  if (typeof password !== "string" || password.length < ownerPasswordMinLength || password.length > 1024) throw new Error(`密码需为 ${ownerPasswordMinLength}–1024 个字符`);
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
  if (!/^scrypt-v1:[a-f0-9]{48}:[a-f0-9]{64}$/.test(credential)) return false;
  const [, salt, hash] = credential.split(":"), actual = await derive(password, salt!);
  return safeEqual(hash!, actual.toString("hex"));
}
function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
