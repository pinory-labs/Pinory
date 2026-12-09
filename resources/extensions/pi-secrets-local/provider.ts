import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scrypt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { extensionDataSearchScopes, type ExtensionDataDirectories, type ExtensionDataScope } from "../../extension-runtime/extension-data.ts";
import { clearTemporaryCredentials, consumeTemporaryField, temporaryCredentialLabel } from "./temporary.ts";

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
type SecretRef = { source: "provider"; provider: string; id: string };
type SecretField = "secret" | "username";
type ResolveOptions = { field?: SecretField };

type ProviderOptions = {
  data?: ExtensionDataDirectories;
  dataDir?: string;
  onInvalidate?: () => void;
  config?: Record<string, JsonValue>;
};

type VaultEntry = {
  id: string;
  label: string;
  username?: string;
  secret: string;
  createdAt: string;
  updatedAt: string;
};

type VaultData = {
  version: 1;
  entries: VaultEntry[];
};

type VaultEnvelope = {
  version: 1;
  kdf: { name: "scrypt"; salt: string };
  cipher: { name: "aes-256-gcm"; iv: string; tag: string };
  ciphertext: string;
};

const vaultFileName = "secrets.vault";
const vaultBackupFileName = "secrets.vault.backup";
const vaultAad = Buffer.from("PiAgentUI local secret vault v1", "utf8");
const keyBytes = 32;
const ivBytes = 12;
const saltBytes = 16;
const maxVaultBytes = 8 * 1024 * 1024;
const maxEntries = 500;
const maxSecretBytes = 128 * 1024;
const maxDockerSecretBytes = 128 * 1024;
const dockerSecretNamePattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const vaultIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// The provider and native Pi entry can be loaded by different module loaders.
// Keep the plugin's process state shared without putting keys in the host SDK.
const state = globalThis as typeof globalThis & { __pinoryLocalVaultKeys?: Map<string, Buffer> };
const unlockedKeys = state.__pinoryLocalVaultKeys ??= new Map<string, Buffer>();

export function createLocalSecretProvider(options: ProviderOptions) {
  const data: ExtensionDataDirectories = options.data ?? (options.dataDir ? { project: resolve(options.dataDir), default: resolve(options.dataDir) } : {});
  const temporaryOwner = resolve(data.project ?? data.default ?? options.dataDir ?? ".");
  const temporaryLabel = (id: string) => {
    if (options.config?.temporaryCredentialsEnabled !== true) throw new LocalVaultError("TEMPORARY_CREDENTIALS_DISABLED");
    return temporaryCredentialLabel(temporaryOwner, id);
  };
  const dockerSecretsDir = resolve(process.env.PINORY_DOCKER_SECRETS_DIR ?? "/run/secrets");
  // Vaults are business databases, not inherited settings. Only explicitly
  // allocated vault layers participate; read-only defaults are never repaired,
  // merged or used as an implicit credential store.
  const scopes = (selector?: ExtensionDataScope | "default") => extensionDataSearchScopes(data, selector).filter(scope => Boolean(data[scope]));
  const directoryFor = (scope: ExtensionDataScope) => data[scope];
  const vaultFor = (scope: ExtensionDataScope) => {
    const directory = directoryFor(scope);
    return directory ? { scope, dataDir: directory, vaultPath: join(directory, vaultFileName) } : undefined;
  };
  const revisions = new Map<string, { stat: string; digest: string }>();
  const revisionFor = (scope: ExtensionDataScope) => {
    const layer = vaultFor(scope);
    if (!layer) throw new LocalVaultError("DATA_UNAVAILABLE");
    const stat = statSync(layer.vaultPath, { bigint: true });
    if (!stat.isFile() || stat.size <= 0n || stat.size > BigInt(maxVaultBytes)) throw new LocalVaultError("INVALID_VAULT");
    const identity = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    const previous = revisions.get(scope);
    if (previous?.stat === identity) return previous.digest;
    const digest = createHash("sha256").update(layer.vaultPath).update("\0").update(readFileSync(layer.vaultPath)).digest("hex");
    revisions.set(scope, { stat: identity, digest });
    return digest;
  };
  const selectorFor = (payload: Record<string, JsonValue>) => {
    if (payload.scope === undefined) return undefined;
    if (!["project", "global", "system", "default"].includes(String(payload.scope))) throw new LocalVaultError("INVALID_SCOPE");
    const selector = payload.scope as ExtensionDataScope | "default";
    if (!scopes(selector).length) throw new LocalVaultError("DATA_UNAVAILABLE");
    return selector;
  };
  const writableScope = (selector?: ExtensionDataScope | "default") => {
    const scope = scopes(selector ?? "default")[0];
    if (!scope || scope === "system" || !data[scope]) throw new LocalVaultError("DATA_UNAVAILABLE");
    return scope;
  };
  const status = (selector?: ExtensionDataScope | "default") => {
    const layers = scopes(selector).map((scope) => {
      const layer = vaultFor(scope)!;
      return { scope, ...readVaultStatus(layer.dataDir, layer.vaultPath, dockerSecretsDir) };
    });
    return { ...aggregateStatus(layers, dockerSecretsDir), layers };
  };
  const locateEntry = (id: string, selector?: ExtensionDataScope | "default") => {
    let locked = false;
    let failure: unknown;
    for (const scope of scopes(selector)) {
      const layer = vaultFor(scope)!;
      try {
        if (!recoverVaultPath(layer.vaultPath)) continue;
        const key = unlockedKeys.get(layer.dataDir);
        if (!key) { readEnvelope(layer.vaultPath); locked = true; continue; }
        const data = readVault(layer.vaultPath, key, "VAULT_ERROR");
        const entry = data.entries.find((item) => item.id === id);
        if (entry) return { ...layer, key, data, entry };
      } catch (error) { failure = error; }
    }
    if (locked) throw new LocalVaultError("LOCKED");
    if (failure) throw failure;
    throw new LocalVaultError("ENTRY_NOT_FOUND");
  };
  const unlockStatus = async (target: { scope?: string; secretRef?: SecretRef }) => {
    if (target.scope !== undefined) {
      const selector = selectorFor({ scope: target.scope });
      const layer = status(selector).layers[0];
      if (!layer?.initialized) throw new LocalVaultError("NOT_INITIALIZED");
      return { requiresUnlock: !layer.unlocked, scope: layer.scope, label: layer.scope === "project" ? "项目凭据保险库" : "全局凭据保险库" };
    }
    if (!target.secretRef) throw new LocalVaultError("INVALID_INPUT");
    const ref = parseLocalRef(target.secretRef);
    if (ref.kind === "docker") return { requiresUnlock: false };
    if (ref.kind === "temporary") return { requiresUnlock: false, label: temporaryLabel(ref.id) };
    try {
      const result = locateEntry(ref.id);
      return { requiresUnlock: false, label: result.entry.label };
    } catch (error) {
      if (!(error instanceof LocalVaultError) || error.code !== "LOCKED") throw error;
      const layer = status().layers.find(item => item.initialized && !item.unlocked);
      if (!layer) throw error;
      return { requiresUnlock: true, scope: layer.scope, label: layer.scope === "project" ? "项目凭据保险库" : "全局凭据保险库" };
    }
  };

  return {
    unlockStatus,
    async unlock(target: { scope?: string; secretRef?: SecretRef }, password: string) {
      const state = await unlockStatus(target);
      if (!state.requiresUnlock) return;
      const result = await this.manage("unlock", { password, scope: state.scope! });
      if (!result || typeof result !== "object" || Array.isArray(result) || result.ok !== true) throw new LocalVaultError("INVALID_PASSWORD");
    },
    async approvalStatus(secretRef: SecretRef) {
      const target = parseLocalRef(secretRef);
      if (target.kind === "docker") return { requiresUnlock: false };
      if (target.kind === "temporary") return { requiresUnlock: false, label: temporaryLabel(target.id) };
      try {
        const result = locateEntry(target.id);
        return { requiresUnlock: false, label: result.entry.label };
      } catch (error) {
        if (error instanceof LocalVaultError && error.code === "LOCKED") return { requiresUnlock: true };
        throw error;
      }
    },
    async status() {
      const state = status();
      return {
        available: state.unlocked || state.dockerSecretsAvailable || options.config?.temporaryCredentialsEnabled === true,
        checkedAt: new Date().toISOString(),
        message: state.unlocked
          ? "Ready"
          : state.dockerSecretsAvailable
            ? "Docker secrets ready"
            : options.config?.temporaryCredentialsEnabled === true ? "Temporary credentials ready" : state.initialized
              ? "Locked"
              : "Not configured"
      };
    },

    automation: {
      supports(ref: SecretRef) { return ref.provider === "local" && ref.id.startsWith("local://vault/") && vaultIdPattern.test(ref.id.slice("local://vault/".length)); },
      async export(ref: SecretRef, field: SecretField) {
        const target = parseLocalRef(ref);
        if (target.kind !== "vault") throw new LocalVaultError("INVALID_REFERENCE");
        const { entry, scope } = locateEntry(target.id);
        const value = field === "username" ? entry.username : entry.secret;
        if (!value) throw new LocalVaultError("FIELD_NOT_FOUND");
        return { value, revision: `${scope}:${revisionFor(scope)}` };
      },
      async isCurrent(revision: string) {
        const match = /^(project|global|system):([a-f0-9]{64})$/.exec(revision);
        if (!match) return false;
        try { return revisionFor(match[1] as ExtensionDataScope) === match[2]; }
        catch { return false; }
      },
    },

    async resolve(secretRef: SecretRef, options: ResolveOptions = {}) {
      const target = parseLocalRef(secretRef);
      const field = options.field ?? "secret";
      if (field !== "secret" && field !== "username") throw new LocalVaultError("INVALID_FIELD");
      if (target.kind === "temporary") { temporaryLabel(target.id); return consumeTemporaryField(temporaryOwner, target.id, field); }
      if (target.kind === "docker") {
        if (field !== "secret") throw new LocalVaultError("FIELD_NOT_SUPPORTED");
        return readDockerSecret(dockerSecretsDir, target.name);
      }
      const { entry } = locateEntry(target.id);
      if (field === "username") {
        if (!entry.username) throw new LocalVaultError("FIELD_NOT_FOUND");
        return entry.username;
      }
      return entry.secret;
    },

    async manage(method: string, payload: Record<string, JsonValue>): Promise<JsonValue> {
      try {
        const selector = selectorFor(payload);
        if (method === "status") return { ok: true, ...status(selector) };
        if (method === "create") {
          const scope = writableScope(selector);
          const layer = vaultFor(scope)!;
          if (recoverVaultPath(layer.vaultPath)) throw new LocalVaultError("ALREADY_INITIALIZED");
          const password = readPassword(payload.password);
          const salt = randomBytes(saltBytes);
          const key = await deriveKey(password, salt);
          try {
            writeVault(layer.dataDir, layer.vaultPath, key, salt, { version: 1, entries: [] });
            setUnlockedKey(layer.dataDir, key);
          } catch (error) {
            key.fill(0);
            throw error;
          }
          return { ok: true, ...status(selector) };
        }
        if (method === "unlock") {
          const password = readPassword(payload.password);
          let initialized = false;
          let unlocked = false;
          let lastError: unknown;
          for (const scope of scopes(selector)) {
            const layer = vaultFor(scope)!;
            let key: Buffer | undefined;
            try {
              if (!recoverVaultPath(layer.vaultPath)) continue;
              initialized = true;
              const envelope = readEnvelope(layer.vaultPath);
              key = await deriveKey(password, decodeBase64(envelope.kdf.salt, saltBytes));
              readVault(layer.vaultPath, key, "INVALID_PASSWORD");
              setUnlockedKey(layer.dataDir, key);
              unlocked = true;
            } catch (error) {
              key?.fill(0);
              lastError = error;
            }
          }
          if (!initialized) throw new LocalVaultError("NOT_INITIALIZED");
          if (!unlocked) throw (lastError instanceof LocalVaultError ? lastError : new LocalVaultError("INVALID_PASSWORD"));
          return { ok: true, ...status(selector) };
        }
        if (method === "lock") {
          for (const scope of scopes(selector)) lockVault(vaultFor(scope)!.dataDir);
          options.onInvalidate?.();
          return { ok: true, ...status(selector) };
        }
        if (method === "change-password") {
          const layer = vaultFor(writableScope(selector))!;
          if (!recoverVaultPath(layer.vaultPath)) throw new LocalVaultError("NOT_INITIALIZED");
          const envelope = readEnvelope(layer.vaultPath);
          const currentKey = await deriveKey(readPassword(payload.currentPassword), decodeBase64(envelope.kdf.salt, saltBytes));
          let data: VaultData;
          try {
            data = readVault(layer.vaultPath, currentKey, "INVALID_PASSWORD");
          } finally {
            currentKey.fill(0);
          }
          const nextSalt = randomBytes(saltBytes);
          const nextKey = await deriveKey(readPassword(payload.newPassword), nextSalt);
          try {
            writeVault(layer.dataDir, layer.vaultPath, nextKey, nextSalt, data);
            setUnlockedKey(layer.dataDir, nextKey);
          } catch (error) {
            nextKey.fill(0);
            throw error;
          }
          options.onInvalidate?.();
          return { ok: true, ...status(selector) };
        }
        if (method === "get") {
          const labelQuery = readCredentialLabel(payload.label);
          const lockedScopes: string[] = [];
          const unavailableScopes: string[] = [];
          let initialized = false;
          for (const scope of scopes(selector)) {
            const layer = vaultFor(scope)!;
            try {
              if (!recoverVaultPath(layer.vaultPath)) continue;
              initialized = true;
              if (!unlockedKeys.has(layer.dataDir)) {
                readEnvelope(layer.vaultPath);
                lockedScopes.push(scope);
                // An earlier locked layer may contain the same label. Do not
                // silently fall through to a lower-precedence credential.
                if (lockedScopes.length === 1) return { ok: false, error: "LOCKED", lockedScopes };
                continue;
              }
              const matches = readUnlockedVault(layer.dataDir, layer.vaultPath).entries
                .filter((entry) => entry.label.normalize("NFKC").trim().toLowerCase() === labelQuery);
              if (matches.length > 1) return { ok: false, error: "AMBIGUOUS", scope };
              if (matches.length === 1) return { ok: true, entry: { label: matches[0]!.label, secretRef: createSecretRef(`local://vault/${matches[0]!.id}`), scope } };
            } catch { unavailableScopes.push(scope); }
          }
          if (!initialized) return { ok: false, error: "NOT_INITIALIZED" };
          if (unavailableScopes.length > 0) return { ok: false, error: "DATA_UNAVAILABLE", unavailableScopes };
          return { ok: false, error: "ENTRY_NOT_FOUND" };
        }
        if (method === "list" || method === "find") {
          const entries: Record<string, JsonValue>[] = [];
          const lockedScopes: string[] = [];
          const unavailableScopes: string[] = [];
          const seen = new Set<string>();
          const query = typeof payload.query === "string" ? payload.query.normalize("NFKC").trim().toLowerCase() : "";
          let initialized = false;
          for (const scope of scopes(selector)) {
            const layer = vaultFor(scope)!;
            try {
              if (!recoverVaultPath(layer.vaultPath)) continue;
              initialized = true;
              if (!unlockedKeys.has(layer.dataDir)) { readEnvelope(layer.vaultPath); lockedScopes.push(scope); continue; }
              for (const entry of readUnlockedVault(layer.dataDir, layer.vaultPath).entries) {
                const label = entry.label.normalize("NFKC").toLowerCase();
                if (method === "find" && (seen.has(label) || !label.includes(query))) continue;
                seen.add(label);
                entries.push(method === "find"
                  ? { label: entry.label, secretRef: createSecretRef(`local://vault/${entry.id}`), scope }
                  : { ...publicEntry(entry), scope });
              }
            } catch { unavailableScopes.push(scope); }
          }
          if (!initialized && method === "list") throw new LocalVaultError("NOT_INITIALIZED");
          return { ok: true, entries: method === "find" ? entries.slice(0, 20) : entries, lockedScopes, unavailableScopes,
            truncated: method === "find" && entries.length > 20,
            complete: lockedScopes.length === 0 && unavailableScopes.length === 0 && (method !== "find" || entries.length <= 20) };
        }
        if (method === "add") {
          const scope = writableScope(selector);
          const layer = vaultFor(scope)!;
          const key = requireUnlockedKey(layer.dataDir);
          const data = readVault(layer.vaultPath, key, "VAULT_ERROR");
          if (data.entries.length >= maxEntries) throw new LocalVaultError("VAULT_LIMIT");
          const now = new Date().toISOString();
          const entry: VaultEntry = {
            id: randomUUID(),
            label: readLabel(payload.label),
            secret: readSecret(payload.secret),
            createdAt: now,
            updatedAt: now
          };
          const username = readOptionalUsername(payload.username);
          if (username) entry.username = username;
          data.entries.push(entry);
          writeVault(layer.dataDir, layer.vaultPath, key, readEnvelopeSalt(layer.vaultPath), data);
          return { ok: true, entry: { ...publicEntry(entry), scope } };
        }
        if (method === "replace") {
          const id = readVaultEntryId(payload.id);
          const located = locateEntry(id, selector);
          if (located.scope === "system") throw new LocalVaultError("DATA_UNAVAILABLE");
          const { dataDir, vaultPath, key, data, entry } = located;
          if (payload.label !== undefined) entry.label = readLabel(payload.label);
          if (payload.username !== undefined) {
            const username = readOptionalUsername(payload.username);
            if (username) entry.username = username;
            else delete entry.username;
          }
          if (payload.secret !== undefined) entry.secret = readSecret(payload.secret);
          entry.updatedAt = new Date().toISOString();
          writeVault(dataDir, vaultPath, key, readEnvelopeSalt(vaultPath), data);
          options.onInvalidate?.();
          return { ok: true, entry: { ...publicEntry(entry), scope: located.scope } };
        }
        if (method === "remove") {
          const id = readVaultEntryId(payload.id);
          const located = locateEntry(id, selector);
          if (located.scope === "system") throw new LocalVaultError("DATA_UNAVAILABLE");
          const { dataDir, vaultPath, key, data } = located;
          const index = data.entries.findIndex((item) => item.id === id);
          data.entries.splice(index, 1);
          writeVault(dataDir, vaultPath, key, readEnvelopeSalt(vaultPath), data);
          options.onInvalidate?.();
          return { ok: true };
        }
        if (method === "check-docker-secret") {
          const name = readDockerSecretName(payload.name);
          assertDockerSecretFile(dockerSecretsDir, name);
          return { ok: true, secretRef: createSecretRef(`local://docker/${name}`) };
        }
        if (method === "reset") {
          if (payload.confirmation !== "DELETE") throw new LocalVaultError("CONFIRMATION_REQUIRED");
          const scope = writableScope(selector);
          const layer = vaultFor(scope)!;
          lockVault(layer.dataDir);
          rmSync(layer.vaultPath, { force: true });
          rmSync(join(layer.dataDir, vaultBackupFileName), { force: true });
          options.onInvalidate?.();
          return { ok: true, ...status(selector) };
        }
        throw new LocalVaultError("INVALID_OPERATION");
      } catch (error) {
        return { ok: false, error: error instanceof LocalVaultError ? error.code : "VAULT_ERROR" };
      }
    },

    dispose() {
      clearTemporaryCredentials(temporaryOwner);
      for (const scope of scopes()) lockVault(vaultFor(scope)!.dataDir);
    }
  };
}

function readVaultStatus(dataDir: string, vaultPath: string, dockerSecretsDir: string) {
  let initialized = false;
  let error: string | undefined;
  try {
    initialized = recoverVaultPath(vaultPath);
    if (initialized) readEnvelope(vaultPath);
  }
  catch { initialized = true; error = "VAULT_ERROR"; }
  return {
    initialized,
    unlocked: initialized && !error && unlockedKeys.has(dataDir),
    dockerSecretsAvailable: isDirectory(dockerSecretsDir),
    ...(error ? { error } : {})
  };
}

function aggregateStatus(layers: ReturnType<typeof readVaultStatus>[], dockerSecretsDir: string) {
  const initialized = layers.some((layer) => layer.initialized);
  const unlocked = layers.some((layer) => layer.unlocked);
  const dockerSecretsAvailable = isDirectory(dockerSecretsDir);
  return { initialized, unlocked, dockerSecretsAvailable };
}

function parseLocalRef(secretRef: SecretRef): { kind: "vault" | "temporary"; id: string } | { kind: "docker"; name: string } {
  if (secretRef?.source !== "provider" || secretRef.provider !== "local" || typeof secretRef.id !== "string") {
    throw new LocalVaultError("INVALID_REFERENCE");
  }
  const vaultMatch = /^local:\/\/vault\/([^/?#]+)$/.exec(secretRef.id);
  if (vaultMatch && vaultIdPattern.test(vaultMatch[1]!)) return { kind: "vault", id: vaultMatch[1]! };
  const temporaryMatch = /^local:\/\/temporary\/([^/?#]+)$/.exec(secretRef.id);
  if (temporaryMatch && vaultIdPattern.test(temporaryMatch[1]!)) return { kind: "temporary", id: temporaryMatch[1]! };
  const dockerMatch = /^local:\/\/docker\/([^/?#]+)$/.exec(secretRef.id);
  if (dockerMatch && dockerSecretNamePattern.test(dockerMatch[1]!)) return { kind: "docker", name: dockerMatch[1]! };
  throw new LocalVaultError("INVALID_REFERENCE");
}

function publicEntry(entry: VaultEntry): Record<string, JsonValue> {
  const value: Record<string, JsonValue> = {
    id: entry.id,
    label: entry.label,
    secretRef: createSecretRef(`local://vault/${entry.id}`),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt
  };
  if (entry.username) value.username = entry.username;
  return value;
}

function createSecretRef(id: string): Record<string, JsonValue> {
  return { source: "provider", provider: "local", id };
}

function readCredentialLabel(value: JsonValue): string {
  if (typeof value !== "string") throw new LocalVaultError("INVALID_INPUT");
  const label = value.normalize("NFKC").trim().toLowerCase();
  if (!label || label.length > 120) throw new LocalVaultError("INVALID_INPUT");
  return label;
}

function readUnlockedVault(dataDir: string, vaultPath: string): VaultData {
  return readVault(vaultPath, requireUnlockedKey(dataDir), "VAULT_ERROR");
}

function requireUnlockedKey(dataDir: string): Buffer {
  const key = unlockedKeys.get(dataDir);
  if (!key) throw new LocalVaultError("LOCKED");
  return key;
}

function setUnlockedKey(dataDir: string, key: Buffer): void {
  const previous = unlockedKeys.get(dataDir);
  if (previous && previous !== key) previous.fill(0);
  unlockedKeys.set(dataDir, key);
}

function lockVault(dataDir: string): void {
  const key = unlockedKeys.get(dataDir);
  if (key) key.fill(0);
  unlockedKeys.delete(dataDir);
}

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolvePromise, rejectPromise) => {
    scrypt(password, salt, keyBytes, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) rejectPromise(error);
      else resolvePromise(Buffer.from(key));
    });
  });
}

function readVault(vaultPath: string, key: Buffer, failureCode: string): VaultData {
  const envelope = readEnvelope(vaultPath);
  const iv = decodeBase64(envelope.cipher.iv, ivBytes);
  const tag = decodeBase64(envelope.cipher.tag, 16);
  const ciphertext = decodeBase64(envelope.ciphertext);
  let plaintext: Buffer | undefined;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(vaultAad);
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return parseVaultData(JSON.parse(plaintext.toString("utf8")) as unknown);
  } catch {
    throw new LocalVaultError(failureCode);
  } finally {
    plaintext?.fill(0);
  }
}

function writeVault(dataDir: string, vaultPath: string, key: Buffer, salt: Buffer, data: VaultData): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const iv = randomBytes(ivBytes);
  const plaintext = Buffer.from(JSON.stringify(data), "utf8");
  let ciphertext: Buffer;
  let tag: Buffer;
  try {
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(vaultAad);
    ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    tag = cipher.getAuthTag();
  } finally {
    plaintext.fill(0);
  }
  const envelope: VaultEnvelope = {
    version: 1,
    kdf: { name: "scrypt", salt: salt.toString("base64") },
    cipher: { name: "aes-256-gcm", iv: iv.toString("base64"), tag: tag.toString("base64") },
    ciphertext: ciphertext.toString("base64")
  };
  writeEnvelopeTransaction(dataDir, vaultPath, `${JSON.stringify(envelope)}\n`);
}

function writeEnvelopeTransaction(dataDir: string, vaultPath: string, content: string): void {
  const temporaryPath = join(dataDir, `.secrets.vault.${process.pid}.${randomUUID()}.tmp`);
  const backupPath = join(dataDir, vaultBackupFileName);
  writeFileSync(temporaryPath, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
  try {
    rmSync(backupPath, { force: true });
    if (existsSync(vaultPath)) renameSync(vaultPath, backupPath);
    try {
      renameSync(temporaryPath, vaultPath);
      try {
        rmSync(backupPath, { force: true });
      } catch {
        // The active vault is already durable; stale encrypted backup cleanup can wait.
      }
    } catch (error) {
      if (!existsSync(vaultPath) && existsSync(backupPath)) renameSync(backupPath, vaultPath);
      throw error;
    }
  } finally {
    rmSync(temporaryPath, { force: true });
  }
}

function recoverVaultPath(vaultPath: string): boolean {
  const backupPath = join(dirname(vaultPath), vaultBackupFileName);
  if (existsSync(vaultPath)) {
    try {
      rmSync(backupPath, { force: true });
    } catch {
      // A stale encrypted backup does not invalidate the active vault.
    }
    return true;
  }
  if (!existsSync(backupPath)) return false;
  renameSync(backupPath, vaultPath);
  return true;
}

function readEnvelopeSalt(vaultPath: string): Buffer {
  return decodeBase64(readEnvelope(vaultPath).kdf.salt, saltBytes);
}

function readEnvelope(vaultPath: string): VaultEnvelope {
  if (!recoverVaultPath(vaultPath)) throw new LocalVaultError("NOT_INITIALIZED");
  const stats = statSync(vaultPath);
  if (!stats.isFile() || stats.size <= 0 || stats.size > maxVaultBytes) throw new LocalVaultError("INVALID_VAULT");
  try {
    const value = JSON.parse(readFileSync(vaultPath, "utf8")) as Partial<VaultEnvelope>;
    if (
      value.version !== 1
      || value.kdf?.name !== "scrypt"
      || typeof value.kdf.salt !== "string"
      || value.cipher?.name !== "aes-256-gcm"
      || typeof value.cipher.iv !== "string"
      || typeof value.cipher.tag !== "string"
      || typeof value.ciphertext !== "string"
    ) throw new Error("invalid");
    return value as VaultEnvelope;
  } catch {
    throw new LocalVaultError("INVALID_VAULT");
  }
}

function parseVaultData(value: unknown): VaultData {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.entries) || value.entries.length > maxEntries) {
    throw new LocalVaultError("INVALID_VAULT");
  }
  const entries: VaultEntry[] = [];
  const ids = new Set<string>();
  for (const item of value.entries) {
    if (!isRecord(item)) throw new LocalVaultError("INVALID_VAULT");
    const id = typeof item.id === "string" ? item.id : "";
    const label = typeof item.label === "string" ? item.label : "";
    const secret = typeof item.secret === "string" ? item.secret : "";
    const createdAt = typeof item.createdAt === "string" ? item.createdAt : "";
    const updatedAt = typeof item.updatedAt === "string" ? item.updatedAt : "";
    if (!vaultIdPattern.test(id) || ids.has(id) || !label || !secret || Buffer.byteLength(secret) > maxSecretBytes || !createdAt || !updatedAt) {
      throw new LocalVaultError("INVALID_VAULT");
    }
    const entry: VaultEntry = { id, label, secret, createdAt, updatedAt };
    if (typeof item.username === "string" && item.username) entry.username = item.username;
    ids.add(id);
    entries.push(entry);
  }
  return { version: 1, entries };
}

function readPassword(value: JsonValue | undefined): string {
  if (typeof value !== "string" || value.length < 8 || value.length > 1024) throw new LocalVaultError("INVALID_PASSWORD_INPUT");
  return value;
}

function readLabel(value: JsonValue | undefined): string {
  if (typeof value !== "string") throw new LocalVaultError("INVALID_INPUT");
  const label = value.trim();
  if (!label || label.length > 120) throw new LocalVaultError("INVALID_INPUT");
  return label;
}

function readOptionalUsername(value: JsonValue | undefined): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new LocalVaultError("INVALID_INPUT");
  const username = value.trim();
  if (username.length > 320) throw new LocalVaultError("INVALID_INPUT");
  return username || undefined;
}

function readSecret(value: JsonValue | undefined): string {
  if (typeof value !== "string" || value.length === 0 || Buffer.byteLength(value) > maxSecretBytes) {
    throw new LocalVaultError("INVALID_INPUT");
  }
  return value;
}

function readVaultEntryId(value: JsonValue | undefined): string {
  if (typeof value !== "string") throw new LocalVaultError("INVALID_INPUT");
  const match = /^(?:local:\/\/vault\/)?([0-9a-f-]+)$/i.exec(value);
  if (!match || !vaultIdPattern.test(match[1]!)) throw new LocalVaultError("INVALID_INPUT");
  return match[1]!;
}

function readDockerSecretName(value: JsonValue | undefined): string {
  if (typeof value !== "string" || !dockerSecretNamePattern.test(value)) throw new LocalVaultError("INVALID_INPUT");
  return value;
}

function readDockerSecret(rootDir: string, name: string): string {
  const filePath = assertDockerSecretFile(rootDir, name);
  const value = readFileSync(filePath, "utf8").replace(/\r?\n$/, "");
  if (!value) throw new LocalVaultError("DOCKER_SECRET_EMPTY");
  return value;
}

function assertDockerSecretFile(rootDir: string, name: string): string {
  if (!dockerSecretNamePattern.test(name) || !isDirectory(rootDir)) throw new LocalVaultError("DOCKER_SECRET_NOT_FOUND");
  const root = realpathSync(rootDir);
  const filePath = resolve(root, name);
  if (!isSameOrInside(root, filePath) || !existsSync(filePath)) throw new LocalVaultError("DOCKER_SECRET_NOT_FOUND");
  const realFilePath = realpathSync(filePath);
  const stats = statSync(realFilePath);
  if (!isSameOrInside(root, realFilePath) || !stats.isFile() || stats.size <= 0 || stats.size > maxDockerSecretBytes) {
    throw new LocalVaultError("DOCKER_SECRET_NOT_FOUND");
  }
  return realFilePath;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isSameOrInside(parent: string, candidate: string): boolean {
  const child = relative(resolve(parent), resolve(candidate));
  return child === "" || (!child.startsWith("..") && !child.startsWith("/") && !child.startsWith("\\"));
}

function decodeBase64(value: string, expectedBytes?: number): Buffer {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) throw new LocalVaultError("INVALID_VAULT");
  const buffer = Buffer.from(value, "base64");
  if (expectedBytes !== undefined && buffer.length !== expectedBytes) throw new LocalVaultError("INVALID_VAULT");
  return buffer;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

class LocalVaultError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}
