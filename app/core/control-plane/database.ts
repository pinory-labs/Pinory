import { DatabaseSync } from "node:sqlite";
import { mkdirSync, openSync, closeSync, chmodSync } from "node:fs";
import { dirname } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { currentRequestIdentity } from "../request-identity.ts";
import { botSchema, hostedBotSchema, botReceiptSchema, botFilesSchema, botReferenceSchema,
  botConversationSchema, botConversationAttachmentsSchema, botPresentationSchema, botProfileSchema, botPresentationProfilesSchema,
  botDataLifecycleSchema, botOutputRetentionSchema, botFileMaintenanceSchema, botPromptContextSchema, botHostStorageSchema,
  botWorkspaceSchema, botConversationPlanSchema, botDataAccessSchema, botRetiredRecordSchema, botRetainedStorageSchema,
  botReferenceRetirementSchema, botDirectoryStorageSchema, botRunFileGroupsSchema, botSettlementSchema,
  botConversationLifecycleSchema, botHostMeteringSchema, botRuntimeRetentionSchema, botCommittedDataAccessSchema,
  botPoolRetirementSchema, botPoolRetirementPathSchema } from "../bots/schema.ts";
import { BotDiskFiles, botFilesRoot } from "../bots/disk-files.ts";
import { storageObservationSchema } from "./project-storage-reports.ts";
import { migrateBotPayloads } from "../bots/disk-migration.ts";

const migrations = [String.raw`
  CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE local_owner (
    id TEXT PRIMARY KEY, username TEXT UNIQUE, credential TEXT, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL,
    user_id TEXT NOT NULL REFERENCES local_owner(id), created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL, revoked_at INTEGER
  ) STRICT;
  CREATE INDEX sessions_expiry ON sessions(expires_at);
  CREATE TABLE projects (
    id TEXT PRIMARY KEY, path TEXT NOT NULL, path_key TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL, summary TEXT NOT NULL, execution_mode TEXT NOT NULL
      CHECK(execution_mode IN ('host-unrestricted','project-isolated')),
    owner_id TEXT NOT NULL REFERENCES local_owner(id), assistant_id TEXT UNIQUE NOT NULL,
    storage_type TEXT NOT NULL CHECK(storage_type='local-path'),
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, position INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE source_permissions (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    source TEXT NOT NULL, category TEXT NOT NULL, choice TEXT NOT NULL
      CHECK(choice IN ('allow','ask','deny')),
    PRIMARY KEY(project_id,source,category)
  ) STRICT;
  CREATE TABLE shares (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL, path TEXT NOT NULL, type TEXT NOT NULL CHECK(type IN ('file','folder')),
    root_identity TEXT NOT NULL, revision INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    collaboration_task_id TEXT
  ) STRICT;
  CREATE INDEX shares_owner ON shares(owner_id);
  CREATE TABLE share_participants (
    share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    access TEXT NOT NULL CHECK(access IN ('read','edit')), PRIMARY KEY(share_id,project_id)
  ) STRICT;
  CREATE INDEX shares_recipient ON share_participants(project_id,share_id);
  CREATE TABLE control_audit (
    sequence INTEGER PRIMARY KEY, at INTEGER NOT NULL, user_id TEXT,
    operation TEXT NOT NULL, resource_id TEXT, outcome TEXT NOT NULL
  ) STRICT;
`, String.raw`
  CREATE TABLE capability_grants (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    id TEXT NOT NULL, value TEXT NOT NULL CHECK(json_valid(value)),
    PRIMARY KEY(project_id,id)
  ) STRICT;
`, String.raw`
  CREATE TABLE project_agents (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    archived INTEGER NOT NULL CHECK(archived IN (0,1)), position INTEGER NOT NULL, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX project_agents_project ON project_agents(project_id,archived,position);
`, String.raw`
  ALTER TABLE share_participants ADD COLUMN state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','accepted','declined'));
  ALTER TABLE share_participants ADD COLUMN recipient_id TEXT;
  ALTER TABLE share_participants ADD COLUMN recipient_name TEXT;
  UPDATE share_participants SET state='accepted' WHERE project_id IN (SELECT owner_id FROM shares WHERE shares.id=share_id);
  CREATE INDEX shares_accepted ON share_participants(project_id,state,share_id);
`, String.raw`
  CREATE TABLE file_connections (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL, url TEXT NOT NULL, access TEXT NOT NULL CHECK(access IN ('read','edit')),
    credential_ref TEXT CHECK(credential_ref IS NULL OR json_valid(credential_ref)),
    revision INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(project_id,url)
  ) STRICT;
  CREATE INDEX file_connections_project ON file_connections(project_id,id);
`, String.raw`
  CREATE TABLE project_approval_policy (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK(mode IN ('smart','manual','off','trusted')),
    timeout_ms INTEGER NOT NULL CHECK(timeout_ms BETWEEN 10000 AND 300000)
  ) STRICT;
  CREATE TABLE deferred_approvals (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    id TEXT NOT NULL, value TEXT NOT NULL CHECK(json_valid(value)),
    PRIMARY KEY(project_id,id)
  ) STRICT;
`, String.raw`
  CREATE TABLE platform_accounts (
    id TEXT PRIMARY KEY, issuer TEXT NOT NULL, summary TEXT NOT NULL CHECK(json_valid(summary)),
    credentials TEXT NOT NULL, directory TEXT CHECK(directory IS NULL OR json_valid(directory))
  ) STRICT;
  CREATE INDEX platform_account_owner ON platform_accounts(coalesce(json_extract(summary,'$.ownerId'),'local'));
`, String.raw`
  CREATE TABLE platform_host_connection (id TEXT PRIMARY KEY, summary TEXT NOT NULL, credentials TEXT NOT NULL) STRICT;
  CREATE TABLE external_sessions (
    id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, identity TEXT NOT NULL CHECK(json_valid(identity)),
    credentials TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, checked_at INTEGER NOT NULL,
    revoked_at INTEGER
  ) STRICT;
  CREATE INDEX external_session_expiry ON external_sessions(expires_at);
`, String.raw`
  ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT '';
  ALTER TABLE sessions ADD COLUMN ip_address TEXT NOT NULL DEFAULT '';
  ALTER TABLE sessions ADD COLUMN last_active_at INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE external_sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT '';
  ALTER TABLE external_sessions ADD COLUMN ip_address TEXT NOT NULL DEFAULT '';
  ALTER TABLE external_sessions ADD COLUMN last_active_at INTEGER NOT NULL DEFAULT 0;
`, String.raw`
  CREATE TABLE platform_openings(id TEXT PRIMARY KEY,project_id TEXT UNIQUE NOT NULL REFERENCES projects(id) ON DELETE CASCADE) STRICT;
`, String.raw`
  CREATE TABLE platform_device_identity(id INTEGER PRIMARY KEY CHECK(id=1), secret TEXT NOT NULL) STRICT;
  CREATE TABLE platform_local_licenses(
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    product_id TEXT NOT NULL,
    certificate TEXT NOT NULL,
    keys TEXT NOT NULL CHECK(json_valid(keys))
  ) STRICT;
  CREATE INDEX platform_local_license_account ON platform_local_licenses(account_id,subject,product_id);
`, botSchema, hostedBotSchema, botReceiptSchema, botFilesSchema, botReferenceSchema,
  botConversationSchema, botConversationAttachmentsSchema, botPresentationSchema, botProfileSchema, botPresentationProfilesSchema,
  botDataLifecycleSchema, botOutputRetentionSchema, botFileMaintenanceSchema, botPromptContextSchema, botHostStorageSchema,
  botWorkspaceSchema, botConversationPlanSchema, botDataAccessSchema, botRetiredRecordSchema, botRetainedStorageSchema,
  botReferenceRetirementSchema, botDirectoryStorageSchema, botRunFileGroupsSchema, botSettlementSchema,
  botConversationLifecycleSchema, botHostMeteringSchema, botRuntimeRetentionSchema, botCommittedDataAccessSchema,
  'ALTER TABLE file_connections ADD COLUMN host_key TEXT', String.raw`
  CREATE TABLE project_compute_limits (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    cpu_cores REAL CHECK(cpu_cores>0),
    memory_bytes INTEGER CHECK(memory_bytes>=67108864),
    CHECK(cpu_cores IS NOT NULL OR memory_bytes IS NOT NULL)
  ) STRICT;`, String.raw`
  CREATE TABLE project_retirements(project_id TEXT PRIMARY KEY, revision TEXT NOT NULL, volume TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0) STRICT;`, storageObservationSchema, String.raw`
  CREATE TABLE project_browser_providers (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    package_id TEXT NOT NULL, binding TEXT NOT NULL, package_path TEXT NOT NULL
  ) STRICT;`, String.raw`
  CREATE TABLE project_hosting (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    deadline INTEGER NOT NULL
  ) STRICT;`, botPoolRetirementSchema, botPoolRetirementPathSchema, String.raw`
  CREATE TABLE interface_global_preferences (
    user_id TEXT PRIMARY KEY,
    language TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE interface_project_preferences (
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    language TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(user_id, project_id)
  ) STRICT;
  CREATE INDEX interface_project_preferences_project
    ON interface_project_preferences(project_id);
`, String.raw`
  CREATE TABLE interface_extension_preferences (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    extension TEXT NOT NULL,
    language TEXT NOT NULL,
    PRIMARY KEY(project_id, user_id, extension)
  ) STRICT;
`, String.raw`
  CREATE TABLE app_asset_namespaces (
    identity TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    project_dir TEXT NOT NULL,
    package_id TEXT NOT NULL,
    app_key TEXT NOT NULL,
    installed_path TEXT NOT NULL,
    revision TEXT NOT NULL,
    session_id TEXT,
    last_opened INTEGER NOT NULL
  ) STRICT;
`];

/** Host metadata only. Never mount this database into a project runner. */
export class ControlDatabase {
  readonly sql: DatabaseSync;
  private depth = 0;
  readonly file: string;
  readonly botFiles: BotDiskFiles;

  constructor(file: string) {
    this.file = file;
    this.botFiles = new BotDiskFiles(botFilesRoot(file));
    if (file !== ":memory:") {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      closeSync(openSync(file, "a", 0o600));
      if (process.platform !== "win32") chmodSync(file, 0o600);
    }
    this.sql = new DatabaseSync(file);
    try {
      this.sql.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
      this.migrate();
    } catch (error) { this.sql.close(); throw error; }
  }

  private migrate(): void {
    this.botFiles.transaction(() => this.transaction(() => {
      this.sql.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL) STRICT");
      const applied = this.sql.prepare("SELECT version,checksum FROM schema_migrations ORDER BY version").all();
      if (applied.length > migrations.length) throw new Error("Control database requires a newer Pinory version");
      for (const [index, source] of migrations.entries()) {
        const checksum = createHash("sha256").update(source).digest("hex"), row = applied[index];
        if (row) {
          if (Number(row.version) !== index + 1 || row.checksum !== checksum)
            throw new Error(`Control database schema checksum mismatch at migration ${index + 1}`);
        } else {
          this.sql.exec(source);
          if (source === botDirectoryStorageSchema) migrateBotPayloads(this.sql, this.botFiles);
          this.sql.prepare("INSERT INTO schema_migrations VALUES (?,?)").run(index + 1, checksum);
        }
      }
      this.sql.prepare("INSERT OR IGNORE INTO metadata VALUES ('instance_id',?)").run(randomUUID());
      this.sql.prepare("INSERT OR IGNORE INTO metadata VALUES ('owner_id',?)").run(randomUUID());
      this.sql.prepare("INSERT OR IGNORE INTO local_owner (id,created_at) VALUES (?,?)").run(this.metadata("owner_id"), Date.now());
    }));
  }

  metadata(key: string): string {
    const row = this.sql.prepare("SELECT value FROM metadata WHERE key=?").get(key);
    if (!row) throw new Error(`Missing control metadata: ${key}`);
    return String(row.value);
  }

  transaction<T>(run: () => T): T {
    const level = this.depth++, savepoint = `control_${level}`;
    try {
      this.sql.exec(level ? `SAVEPOINT ${savepoint}` : "BEGIN IMMEDIATE");
      try {
        const value = run();
        this.sql.exec(level ? `RELEASE ${savepoint}` : "COMMIT");
        return value;
      } catch (error) {
        this.sql.exec(level ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : "ROLLBACK");
        throw error;
      }
    } finally { this.depth--; }
  }

  audit(operation: string, resourceId?: string, outcome = "succeeded", userId?: string): void {
    try {
      this.sql.prepare("INSERT INTO control_audit(at,user_id,operation,resource_id,outcome) VALUES (?,?,?,?,?)")
        .run(Date.now(), userId ?? currentRequestIdentity()?.userId ?? null, operation, resourceId ?? null, outcome);
      this.sql.exec("DELETE FROM control_audit WHERE sequence <= (SELECT max(sequence)-10000 FROM control_audit)");
    } catch (error) {
      // Diagnostics must not roll back an otherwise valid authorization or update.
      console.error("[Pinory] Control audit write failed", error);
    }
  }

  checkIntegrity(): void {
    if (this.sql.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok"
      || this.sql.prepare("PRAGMA foreign_key_check").all().length) throw new Error("Control database integrity check failed");
  }

  close(): void {
    this.sql.close();
    if (this.file === ":memory:") this.botFiles.closeMemory();
  }
}
