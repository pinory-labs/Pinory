import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ControlDatabase } from '../control-plane/database.ts';

/** Host authentication secrets stay outside project mounts and extension-readable configuration. */
export class PlatformCredentials {
  private readonly key: Buffer;
  private readonly database: ControlDatabase;
  constructor(database: ControlDatabase, directory: string) {
    this.database = database;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = join(directory, 'platform.key');
    try { this.key = readFileSync(file); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      try { writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 }); }
      catch (writeError) { if ((writeError as NodeJS.ErrnoException).code !== 'EEXIST') throw writeError; }
      this.key = readFileSync(file);
    }
    if (this.key.length !== 32) throw new Error('服务账号密钥文件损坏');
  }
  list(owner = 'local'): { id: string; summary: string; directory: string | null }[] {
    return this.database.sql.prepare("SELECT id,summary,directory FROM platform_accounts WHERE coalesce(json_extract(summary,'$.ownerId'),'local')=? ORDER BY id").all(owner) as ReturnType<PlatformCredentials['list']>;
  }
  removeManaged(): void {
    this.database.sql.prepare("DELETE FROM platform_accounts WHERE coalesce(json_extract(summary,'$.ownerId'),'local')<>'local'").run();
  }
  removeExpiredManaged(now: number): string[] {
    const rows = this.database.sql.prepare(`WITH active AS MATERIALIZED (
      SELECT DISTINCT json_extract(identity,'$.userId') AS owner FROM external_sessions
      WHERE revoked_at IS NULL AND expires_at>?
    )
    DELETE FROM platform_accounts
    WHERE coalesce(json_extract(summary,'$.ownerId'),'local')<>'local'
      AND NOT EXISTS(SELECT 1 FROM active WHERE owner=json_extract(platform_accounts.summary,'$.ownerId'))
    RETURNING id`).all(now);
    return rows.map(row => String(row.id));
  }
  updateSummary(id: string, summary: unknown): void {
    this.database.sql.prepare('UPDATE platform_accounts SET summary=? WHERE id=?').run(JSON.stringify(summary), id);
  }
  updateTokens(id: string, tokens: unknown): void {
    this.database.sql.prepare('UPDATE platform_accounts SET credentials=? WHERE id=?')
      .run(this.encrypt(JSON.stringify(tokens), id), id);
  }
  save(id: string, issuer: string, summary: unknown, tokens: unknown): void {
    this.database.sql.prepare(`INSERT INTO platform_accounts(id,issuer,summary,credentials) VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET summary=excluded.summary,credentials=excluded.credentials`).run(id, issuer, JSON.stringify(summary), this.encrypt(JSON.stringify(tokens), id));
  }
  directory(id: string, value: unknown): void { this.database.sql.prepare('UPDATE platform_accounts SET directory=? WHERE id=?').run(JSON.stringify(value), id); }
  remove(id: string): void { this.database.sql.prepare('DELETE FROM platform_accounts WHERE id=?').run(id); }
  tokens<T>(id: string): T {
    const row = this.database.sql.prepare('SELECT credentials FROM platform_accounts WHERE id=?').get(id);
    if (!row) throw new Error('服务账号已断开');
    return this.decode<T>(String(row.credentials), id);
  }
  decode<T>(value: string, id: string): T {
    const bytes = Buffer.from(value, 'base64url'), decipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(id)); decipher.setAuthTag(bytes.subarray(-16));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8')) as T;
  }
  encrypt(value: string, id: string): string {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(id));
    return Buffer.concat([iv, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64url');
  }
}
