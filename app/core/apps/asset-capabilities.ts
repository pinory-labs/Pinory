import { createHash, randomBytes } from "node:crypto";
import type { ControlDatabase } from "../control-plane/database.ts";
import { pathKey } from "../path-utils.ts";
import type { AppAssetVersion } from "./asset-version.ts";

type AssetIdentity = {
  projectDir: string; projectId: string; key: string; packageId: string; installedPath: string;
  entry: string; definitionHash: string; ownerSessionId?: string; version: AppAssetVersion;
};
type Capability = AssetIdentity & { token: string; identity: string; revision: string };
type Scope = { packageId?: string; projectDir?: string; appKey?: string };

const limit = 512;
const manifestBudget = 24 * 1024 * 1024;

/** Persist only cache names. Authorization and the verified file list are
 * rebuilt by an authorized open; a URL from disk alone cannot serve bytes. */
export class AppAssetCapabilities {
  private readonly active = new Map<string, Capability>();
  private readonly byIdentity = new Map<string, Capability>();
  private weight = 0;

  private readonly database: () => ControlDatabase;
  constructor(database: () => ControlDatabase) { this.database = database; }

  admit(input: AssetIdentity): Capability {
    const projectDir = pathKey(input.projectDir), installedPath = pathKey(input.installedPath), revision = input.version.revision;
    const identity = createHash("sha256").update(JSON.stringify([
      projectDir, input.projectId, input.key, installedPath, input.definitionHash, revision, input.ownerSessionId,
    ])).digest("hex");
    const active = this.byIdentity.get(identity);
    if (active) return this.get(active.token)!;
    const db = this.database();
    const token = db.transaction(() => {
      const existing = db.sql.prepare("SELECT token FROM app_asset_namespaces WHERE identity=?").get(identity);
      const now = Date.now();
      if (existing) {
        db.sql.prepare("UPDATE app_asset_namespaces SET last_opened=? WHERE identity=?").run(now, identity);
        return String(existing.token);
      }
      const token = randomBytes(32).toString("base64url");
      db.sql.prepare(`INSERT INTO app_asset_namespaces VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(identity, token, input.projectId, projectDir, input.packageId, input.key, installedPath, revision, input.ownerSessionId ?? null, now);
      db.sql.prepare(`DELETE FROM app_asset_namespaces WHERE identity IN (
        SELECT identity FROM app_asset_namespaces ORDER BY last_opened DESC, rowid DESC LIMIT -1 OFFSET ?
      )`).run(limit);
      return token;
    });
    while (this.active.size && (this.active.size >= limit || this.weight + input.version.weight > manifestBudget)) {
      this.forget(this.active.values().next().value!);
    }
    const capability = { ...input, token, identity, revision };
    this.active.set(token, capability);
    this.byIdentity.set(identity, capability);
    this.weight += input.version.weight;
    return capability;
  }

  get(token: string): Capability | undefined {
    const value = this.active.get(token);
    if (value) { this.active.delete(token); this.active.set(token, value); }
    return value;
  }

  invalidate({ packageId, projectDir, appKey }: Scope): void {
    const path = projectDir ? pathKey(projectDir) : null;
    this.database().sql.prepare(`DELETE FROM app_asset_namespaces WHERE (? IS NULL OR package_id=?)
      AND (? IS NULL OR project_dir=?) AND (? IS NULL OR app_key=?)`).run(packageId ?? null, packageId ?? null, path, path, appKey ?? null, appKey ?? null);
    for (const value of this.active.values()) if ((!packageId || value.packageId === packageId) && (!path || pathKey(value.projectDir) === path)
      && (!appKey || value.key === appKey)) this.forget(value);
  }

  retireRevisions(path: string, revision: string): void {
    const installed = pathKey(path);
    this.database().sql.prepare("DELETE FROM app_asset_namespaces WHERE installed_path=? AND revision!=?").run(installed, revision);
    for (const value of this.active.values()) if (pathKey(value.installedPath) === installed && value.revision !== revision) this.forget(value);
  }

  revokeSessions(sessionId?: string, projects?: ReadonlySet<string>): void {
    const db = this.database();
    const session = sessionId ?? null;
    db.sql.prepare(`DELETE FROM app_asset_namespaces WHERE session_id IS NOT NULL AND (? IS NULL OR session_id=?)
      AND (? IS NULL OR project_id IN (SELECT value FROM json_each(?)))`)
      .run(session, session, projects ? 1 : null, projects ? JSON.stringify([...projects]) : null);
    for (const value of this.active.values()) if (value.ownerSessionId && (!sessionId || value.ownerSessionId === sessionId)
      && (!projects || projects.has(value.projectId))) this.forget(value);
  }

  private forget(value: Capability) {
    this.active.delete(value.token);
    this.byIdentity.delete(value.identity);
    this.weight -= value.version.weight;
  }
}
