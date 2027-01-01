import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";
import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { readJsonFile, writeJsonAtomic } from "./json-file.ts";
import { agentDir } from "./paths.ts";
import { assertModelDeclarationPath, isLiteralProjectModelValue, modelConnectionOwner } from "./model-connection-secrets.ts";

export function modelAuthPath(projectDir?: string) {
  if (!projectDir) return join(agentDir, "auth.json");
  return join(modelConnectionOwner(join(projectDir, ".pi", "models.json")), "auth.json");
}

export function migrateProjectModelAuth(projectDir: string, initialize = false) {
  const legacy = join(projectDir, ".pi", "auth.json");
  const legacyExists = existsSync(legacy);
  if (!initialize && !legacyExists) return;
  assertModelDeclarationPath(legacy);
  const target = modelAuthPath(projectDir);
  const marker = join(dirname(target), "auth-migrated.json");
  const migrated = existsSync(marker);
  if (!legacyExists) {
    if (initialize && !migrated) writeJsonAtomic(marker, true);
    return;
  }
  if (!migrated && !existsSync(target)) {
    const value = readJsonFile(legacy);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid legacy project credential file");
    const safe = Object.fromEntries(Object.entries(value).filter(([, item]) => item?.type === "oauth"
      || item?.type === "api_key" && typeof item.key === "string" && isLiteralProjectModelValue(item.key))
      .map(([name, item]) => [name, item.type === "api_key" ? { type: item.type, key: item.key } : item]));
    writeJsonAtomic(target, safe);
  }
  if (!migrated) writeJsonAtomic(marker, true);
  rmSync(legacy);
}

/** Enumerate only metadata. In particular, listing a provider must not run a command or refresh OAuth. */
export function modelCredentialTypes(path: string) {
  const file = readJsonFile(path);
  const types = new Map<string, Credential["type"]>();
  if (file === undefined) return types;
  if (!file || typeof file !== "object" || Array.isArray(file)) throw new Error("Invalid Pi credential file");
  for (const [name, entry] of Object.entries(file)) {
    if (entry?.type === "oauth" || entry?.type === "api_key") types.set(name, entry.type);
  }
  return types;
}

/** Request-side projection only. Login and logout use the owner's native Pi runtime, never this view. */
export class ProjectModelCredentials implements CredentialStore {
  private readonly projectPath: string;
  private readonly globalPath = modelAuthPath();
  private readonly inherited: () => ReadonlySet<string>;
  private known: Set<string>;

  constructor(projectDir: string, inherited: () => ReadonlySet<string>) {
    this.projectPath = modelAuthPath(projectDir);
    this.inherited = inherited;
    this.known = new Set([...modelCredentialTypes(this.projectPath).keys(), ...modelCredentialTypes(this.globalPath).keys()]);
  }

  private owner(name: string) {
    if (modelCredentialTypes(this.projectPath).has(name)) return this.projectPath;
    return this.inherited().has(name) ? this.globalPath : this.projectPath;
  }

  async list(options?: AuthOperationOptions) {
    options?.signal?.throwIfAborted();
    const inherited = this.inherited();
    const entries: CredentialInfo[] = [];
    for (const [providerId, type] of modelCredentialTypes(this.projectPath))
      entries.push({ providerId, type });
    if (inherited.size) for (const [providerId, type] of modelCredentialTypes(this.globalPath))
      if (inherited.has(providerId) && !entries.some(item => item.providerId === providerId))
        entries.push({ providerId, type });
    this.known = new Set(entries.map(item => item.providerId));
    return entries;
  }

  async read(name: string, options?: AuthOperationOptions) {
    options?.signal?.throwIfAborted();
    if (!this.known.has(name)) return undefined;
    const { readStoredCredential } = await import("@earendil-works/pi-coding-agent");
    const credential = readStoredCredential(name, this.owner(name));
    return credential;
  }

  async modify(name: string, _update: Parameters<CredentialStore["modify"]>[1], options?: AuthOperationOptions) {
    // The only request-side mutation is OAuth refresh. Let Pi re-check expiry under the
    // owner's cross-process lock and persist the rotated token before releasing it.
    const { ModelRuntime, readStoredCredential } = await import("@earendil-works/pi-coding-agent");
    const authPath = this.owner(name);
    if (readStoredCredential(name, authPath)?.type !== "oauth") throw new Error("Login requires the connection owner");
    const owner = await ModelRuntime.create({ authPath, modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
    await owner.getAuth(name, options);
    return readStoredCredential(name, authPath);
  }

  async delete(): Promise<void> {
    throw new Error("Logout requires the connection owner");
  }
}
