import { controlPlane } from "../control-plane/index.ts";
import { downloadPolicy, resetSourceRankings } from "../../../resources/extension-runtime/download-sources.mjs";

const localKey = "download_sources_local";
const hostKey = "download_sources_host";
type Binding = { issuer: string; hostId: string; clientId: string; releasing?: boolean };
const identity = (b: Binding) => JSON.stringify([b.issuer, b.hostId, b.clientId]);
function binding(): Binding | undefined {
  const row = controlPlane().database.sql.prepare("SELECT summary FROM platform_host_connection WHERE id='host'").get();
  return row && JSON.parse(String(row.summary));
}
function read(key: string) {
  const row = controlPlane().database.sql.prepare("SELECT value FROM metadata WHERE key=?").get(key);
  return row && JSON.parse(String(row.value));
}
function put(key: string, value: unknown) {
  const result = controlPlane().database.sql.prepare(`INSERT INTO metadata(key,value) VALUES(?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value<>excluded.value`).run(key, JSON.stringify(value));
  if (result.changes) resetSourceRankings();
}
export function forgetHostSources() {
  controlPlane().database.sql.prepare("DELETE FROM metadata WHERE key=?").run(hostKey);
  resetSourceRankings();
}
export function receiveHostSources(sender: Binding, configured: unknown) {
  const current = binding();
  if (!current || current.releasing || identity(sender) !== identity(current) || configured === undefined) return;
  if (configured !== null) downloadPolicy(configured);
  put(hostKey, { binding: identity(sender), configured });
}
export function saveLocalSources(configured: unknown) {
  if (controlPlane().identity.managed || binding()) throw new Error("Managed download settings are read-only");
  if (configured === undefined) throw new Error("Expected download source configuration");
  if (configured !== null) downloadPolicy(configured);
  put(localKey, configured);
}
export function sourceSettings() {
  const current = binding();
  const managed = Boolean(current) || controlPlane().identity.managed;
  const stored = managed ? read(hostKey) : undefined;
  const pending = managed && (!current || current.releasing || stored?.binding !== identity(current));
  const configured = managed ? (pending ? null : stored.configured) : read(localKey) ?? null;
  // The binding scopes overrides, not the ability to install. An unsynced host
  // must never inherit local overrides or another host's confirmed policy.
  return { managed, pending: !!pending, configured, effective: downloadPolicy(configured ?? {}) };
}
