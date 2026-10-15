import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

type Entry = { owner: string; label: string; fields: Map<string, Buffer>; timer: NodeJS.Timeout };
// Native Pi and Provider loaders share this plugin-owned state in the host process.
const state = globalThis as typeof globalThis & { __pinoryTemporaryCredentials?: Map<string, Entry> };
const entries = state.__pinoryTemporaryCredentials ??= new Map<string, Entry>();
const lifetimeMs = 5 * 60_000;
const ownerKey = (owner: string) => process.platform === "win32" ? resolve(owner).toLowerCase() : resolve(owner);

function discard(id: string) {
  const entry = entries.get(id);
  if (!entry) return;
  clearTimeout(entry.timer);
  for (const value of entry.fields.values()) value.fill(0);
  entry.fields.clear(); entries.delete(id);
}

export function createTemporaryCredential(owner: string, label: string, values: { username?: string; secret: string }) {
  if (!owner || !label || label.length > 120 || !values.secret || values.secret.length > 131072 || values.username && values.username.length > 320) throw new Error("INVALID_INPUT");
  if (entries.size >= 128) throw new Error("TOO_MANY_TEMPORARY_CREDENTIALS");
  const id = randomUUID(), fields = new Map<string, Buffer>([["secret", Buffer.from(values.secret)]]);
  if (values.username) fields.set("username", Buffer.from(values.username));
  const timer = setTimeout(() => discard(id), lifetimeMs); timer.unref();
  entries.set(id, { owner: ownerKey(owner), label, fields, timer });
  return { label, secretRef: { source: "provider", provider: "local", id: `local://temporary/${id}` }, fields: [...fields.keys()], expiresAt: new Date(Date.now() + lifetimeMs).toISOString() };
}

export function temporaryCredentialLabel(owner: string, id: string): string {
  const entry = entries.get(id);
  if (!entry || entry.owner !== ownerKey(owner)) throw new Error("TEMPORARY_CREDENTIAL_EXPIRED");
  return entry.label;
}

/** Each supplied field can be resolved once; the final field removes the entry. */
export function consumeTemporaryField(owner: string, id: string, field: string): string {
  temporaryCredentialLabel(owner, id);
  const entry = entries.get(id)!, buffer = entry.fields.get(field);
  if (!buffer) throw new Error("TEMPORARY_FIELD_ALREADY_USED_OR_MISSING");
  const value = buffer.toString("utf8");
  buffer.fill(0); entry.fields.delete(field);
  if (!entry.fields.size) discard(id);
  return value;
}

export function clearTemporaryCredentials(owner: string): void { for (const [id, entry] of entries) if (entry.owner === ownerKey(owner)) discard(id); }

export function discardTemporaryCredential(owner: string, reference: string): void {
  const id = reference.replace(/^local:\/\/temporary\//, "");
  if (entries.get(id)?.owner === ownerKey(owner)) discard(id);
}
