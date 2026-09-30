import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scrypt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
type SecretRef = { source: "provider"; provider: string; id: string };
type SecretField = "secret" | "username";
type ResolveOptions = { field?: SecretField };

type ProviderOptions = {
  dataDir: string;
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
const unlockedKeys = new Map<string, Buffer>();

export function createLocalSecretProvider(options: ProviderOptions) {
  const dataDir = resolve(options.dataDir);
  const vaultPath = join(dataDir, vaultFileName);
  const dockerSecretsDir = resolve(process.env.PIAGENTUI_DOCKER_SECRETS_DIR ?? "/run/secrets");

  return {
    async approvalStatus(secretRef: SecretRef) {
      const target = parseLocalRef(secretRef);
      if (target.kind === "docker") return { requiresUnlock: false };
      const key = unlockedKeys.get(dataDir);
      if (!key) return { requiresUnlock: true };
      const entry = readVault(vaultPath, key, "VAULT_ERROR").entries.find((item) => item.id === target.id);
      if (!entry) throw new LocalVaultError("ENTRY_NOT_FOUND");
      return { requiresUnlock: false, label: entry.label };
    },
    async status() {
      const state = readStatus(dataDir, vaultPath, dockerSecretsDir);
      return {
        available: state.unlocked || state.dockerSecretsAvailable,
        checkedAt: new Date().toISOString(),
        message: state.unlocked
          ? "Ready"
          : state.dockerSecretsAvailable
            ? "Docker secrets ready"
            : state.initialized
              ? "Locked"
              : "Not configured"
      };
    },

    async resolve(secretRef: SecretRef, options: ResolveOptions = {}) {
      const target = parseLocalRef(secretRef);
      const field = options.field ?? "secret";
      if (field !== "secret" && field !== "username") throw new LocalVaultError("INVALID_FIELD");
      if (target.kind === "docker") {
        if (field !== "secret") throw new LocalVaultError("FIELD_NOT_SUPPORTED");
        return readDockerSecret(dockerSecretsDir, target.name);
      }
      const key = unlockedKeys.get(dataDir);
      if (!key) throw new LocalVaultError("LOCKED");
      const data = readVault(vaultPath, key, "VAULT_ERROR");
      const entry = data.entries.find((item) => item.id === target.id);
      if (!entry) throw new LocalVaultError("ENTRY_NOT_FOUND");
      if (field === "username") {
        if (!entry.username) throw new LocalVaultError("FIELD_NOT_FOUND");
        return entry.username;
      }
      return entry.secret;
    },

    async manage(method: string, payload: Record<string, JsonValue>): Promise<JsonValue> {
      try {
        if (method === "status") return { ok: true, ...readStatus(dataDir, vaultPath, dockerSecretsDir) };
        if (method === "create") {
          if (recoverVaultPath(vaultPath)) throw new LocalVaultError("ALREADY_INITIALIZED");
          const password = readPassword(payload.password);
          const salt = randomBytes(saltBytes);
          const key = await deriveKey(password, salt);
          try {
            writeVault(dataDir, vaultPath, key, salt, { version: 1, entries: [] });
            setUnlockedKey(dataDir, key);
          } catch (error) {
            key.fill(0);
            throw error;
          }
          return { ok: true, ...readStatus(dataDir, vaultPath, dockerSecretsDir) };
        }
        if (method === "unlock") {
          if (!recoverVaultPath(vaultPath)) throw new LocalVaultError("NOT_INITIALIZED");
          const envelope = readEnvelope(vaultPath);
          const key = await deriveKey(readPassword(payload.password), decodeBase64(envelope.kdf.salt, saltBytes));
          try {
            readVault(vaultPath, key, "INVALID_PASSWORD");
            setUnlockedKey(dataDir, key);
          } catch (error) {
            key.fill(0);
            throw error;
          }
          return { ok: true, ...readStatus(dataDir, vaultPath, dockerSecretsDir) };
        }
        if (method === "lock") {
          lockVault(dataDir);
          return { ok: true, ...readStatus(dataDir, vaultPath, dockerSecretsDir) };
        }
        if (method === "change-password") {
          if (!recoverVaultPath(vaultPath)) throw new LocalVaultError("NOT_INITIALIZED");
          const envelope = readEnvelope(vaultPath);
          const currentKey = await deriveKey(readPassword(payload.currentPassword), decodeBase64(envelope.kdf.salt, saltBytes));
          let data: VaultData;
          try {
            data = readVault(vaultPath, currentKey, "INVALID_PASSWORD");
          } finally {
            currentKey.fill(0);
          }
          const nextSalt = randomBytes(saltBytes);
          const nextKey = await deriveKey(readPassword(payload.newPassword), nextSalt);
          try {
            writeVault(dataDir, vaultPath, nextKey, nextSalt, data);
            setUnlockedKey(dataDir, nextKey);
          } catch (error) {
            nextKey.fill(0);
            throw error;
          }
          return { ok: true, ...readStatus(dataDir, vaultPath, dockerSecretsDir) };
        }
        if (method === "list") {
          const data = readUnlockedVault(dataDir, vaultPath);
          return { ok: true, entries: data.entries.map(publicEntry) };
        }
        if (method === "add") {
          const key = requireUnlockedKey(dataDir);
          const data = readVault(vaultPath, key, "VAULT_ERROR");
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
          writeVault(dataDir, vaultPath, key, readEnvelopeSalt(vaultPath), data);
          return { ok: true, entry: publicEntry(entry) };
        }
        if (method === "replace") {
          const key = requireUnlockedKey(dataDir);
          const data = readVault(vaultPath, key, "VAULT_ERROR");
          const id = readVaultEntryId(payload.id);
          const entry = data.entries.find((item) => item.id === id);
          if (!entry) throw new LocalVaultError("ENTRY_NOT_FOUND");
          if (payload.label !== undefined) entry.label = readLabel(payload.label);
          if (payload.username !== undefined) {
            const username = readOptionalUsername(payload.username);
            if (username) entry.username = username;
            else delete entry.username;
          }
          if (payload.secret !== undefined) entry.secret = readSecret(payload.secret);
          entry.updatedAt = new Date().toISOString();
          writeVault(dataDir, vaultPath, key, readEnvelopeSalt(vaultPath), data);
          return { ok: true, entry: publicEntry(entry) };
        }
        if (method === "remove") {
          const key = requireUnlockedKey(dataDir);
          const data = readVault(vaultPath, key, "VAULT_ERROR");
          const id = readVaultEntryId(payload.id);
          const index = data.entries.findIndex((item) => item.id === id);
          if (index < 0) throw new LocalVaultError("ENTRY_NOT_FOUND");
          data.entries.splice(index, 1);
          writeVault(dataDir, vaultPath, key, readEnvelopeSalt(vaultPath), data);
          return { ok: true };
        }
        if (method === "check-docker-secret") {
          const name = readDockerSecretName(payload.name);
          assertDockerSecretFile(dockerSecretsDir, name);
          return { ok: true, secretRef: createSecretRef(`local://docker/${name}`) };
        }
        if (method === "reset") {
          if (payload.confirmation !== "DELETE") throw new LocalVaultError("CONFIRMATION_REQUIRED");
          lockVault(dataDir);
          rmSync(vaultPath, { force: true });
          rmSync(join(dataDir, vaultBackupFileName), { force: true });
          return { ok: true, ...readStatus(dataDir, vaultPath, dockerSecretsDir) };
        }
        throw new LocalVaultError("INVALID_OPERATION");
      } catch (error) {
        return { ok: false, error: error instanceof LocalVaultError ? error.code : "VAULT_ERROR" };
      }
    },

    dispose() {
      lockVault(dataDir);
    }
  };
}

function readStatus(dataDir: string, vaultPath: string, dockerSecretsDir: string) {
  const initialized = recoverVaultPath(vaultPath);
  return {
    initialized,
    unlocked: initialized && unlockedKeys.has(dataDir),
    dockerSecretsAvailable: isDirectory(dockerSecretsDir)
  };
}

function parseLocalRef(secretRef: SecretRef): { kind: "vault"; id: string } | { kind: "docker"; name: string } {
  if (secretRef?.source !== "provider" || secretRef.provider !== "local" || typeof secretRef.id !== "string") {
    throw new LocalVaultError("INVALID_REFERENCE");
  }
  const vaultMatch = /^local:\/\/vault\/([^/?#]+)$/.exec(secretRef.id);
  if (vaultMatch && vaultIdPattern.test(vaultMatch[1]!)) return { kind: "vault", id: vaultMatch[1]! };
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
