import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { defaultBotHostStorage, maxBotHostStorage, type BotHostStorageSettings } from "../../shared/bots.ts";

export const mebibyte = 1024 * 1024;
// Bound the persisted backlog independently of the number of execution slots.
export const botWaitingLimits = { perCaller: 32, perBot: 256, host: 1024 } as const;
const integer = (min: number, max: number) => z.number().int().min(min).max(max);
export const botHostStorageSettings = z.strictObject({
  retentionDays: integer(1, maxBotHostStorage.retentionDays),
  totalMiB: integer(1, maxBotHostStorage.totalMiB),
});

const managedSettings = botHostStorageSettings.extend({
  // Older account servers include a separate history limit alongside fileStorageMiB.
  totalMiB: integer(1, 1024).optional(),
  fileStorageMiB: integer(16, maxBotHostStorage.totalMiB), maxConcurrentRuns: z.number().int().positive().optional(),
});
const connectionScope = z.object({ issuer: z.string(), hostId: z.string(), clientId: z.string(), releasing: z.boolean().optional() });
type ConnectionScope = z.infer<typeof connectionScope>;
const cachedPolicy = z.object({ connection: connectionScope, settings: managedSettings });
const managedKey = "bot_managed_host_storage";
const sameConnection = (a: ConnectionScope, b: ConnectionScope) =>
  !a.releasing && !b.releasing && a.issuer === b.issuer && a.hostId === b.hostId && a.clientId === b.clientId;

/** The local settings and the account system's last confirmed settings have distinct lifetimes. */
export class BotHostPolicy {
  private readonly sql: DatabaseSync;
  constructor(sql: DatabaseSync) { this.sql = sql; }

  private connection() {
    const row = this.sql.prepare("SELECT summary FROM platform_host_connection WHERE id='host'").get();
    if (!row) return;
    try {
      const result = connectionScope.safeParse(JSON.parse(String(row.summary)));
      if (result.success && !result.data.releasing) return result.data;
    } catch { /* An incomplete binding does not carry managed settings. */ }
  }

  private managed(connection: ConnectionScope | undefined) {
    if (!connection) return;
    const row = this.sql.prepare("SELECT value FROM metadata WHERE key=?").get(managedKey);
    if (!row) return;
    try {
      const result = cachedPolicy.safeParse(JSON.parse(String(row.value)));
      if (result.success && sameConnection(connection, result.data.connection)) return result.data.settings;
    } catch { /* The local defaults still apply to an unreadable cached policy. */ }
  }

  /** Store a valid update and report whether the dispatcher needs to reconsider its capacity. */
  receive(connection: ConnectionScope, input: unknown): boolean {
    const current = this.connection();
    if (!current || !sameConnection(current, connection)) return false;
    const result = managedSettings.nullable().safeParse(input);
    if (!result.success) return false;
    const previousConcurrency = this.managed(current)?.maxConcurrentRuns ?? 1;
    if (result.data === null) {
      this.sql.prepare("DELETE FROM metadata WHERE key=?").run(managedKey);
    } else {
      const value = JSON.stringify({ connection: current, settings: result.data });
      this.sql.prepare(`INSERT INTO metadata(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value
        WHERE metadata.value<>excluded.value`).run(managedKey, value);
    }
    return previousConcurrency !== (result.data?.maxConcurrentRuns ?? 1);
  }

  read(): BotHostStorageSettings {
    const connection = this.connection();
    const managed = this.managed(connection);
    if (managed) return { retentionDays: managed.retentionDays, totalMiB: managed.fileStorageMiB };
    const row = this.sql.prepare(`SELECT retention_days AS retentionDays, total_mib AS totalMiB FROM bot_host_storage WHERE singleton=1`).get();
    const policy = row ? botHostStorageSettings.parse(row) : defaultBotHostStorage;
    // Managed deployments have no local-owner web session. Their operator can set
    // deployment defaults without granting a project member host permissions.
    if (process.env.PINORY_BOT_CONTEXT_DAYS &&
        this.sql.prepare("SELECT 1 FROM platform_host_connection WHERE id='host'").get()) {
      const configured = botHostStorageSettings.safeParse({
        retentionDays: Number(process.env.PINORY_BOT_CONTEXT_DAYS || policy.retentionDays),
        totalMiB: policy.totalMiB,
      });
      if (configured.success) return configured.data;
    }
    return { ...policy };
  }

  fileLimitBytes(policy = this.read()) {
    const configured = Number(process.env.PINORY_BOT_FILE_STORAGE_BYTES);
    const localLimit = Number.isSafeInteger(configured) && configured > 0 ? configured : undefined;
    return Math.min(policy.totalMiB * mebibyte, localLimit ?? Infinity);
  }

  concurrentRuns() {
    return this.managed(this.connection())?.maxConcurrentRuns ?? 1;
  }

  save(input: unknown): BotHostStorageSettings {
    const value = botHostStorageSettings.parse(input);
    this.sql.prepare(`INSERT INTO bot_host_storage VALUES(1,?,?)
      ON CONFLICT(singleton) DO UPDATE SET retention_days=excluded.retention_days,
        total_mib=excluded.total_mib`)
      .run(value.retentionDays, value.totalMiB);
    return value;
  }
}
