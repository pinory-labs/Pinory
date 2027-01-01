import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, rmdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { readJsonFile, writeJsonAtomic } from "./json-file.ts";
import { globalModelsFile, hostStateDir } from "./paths.ts";
import { pathKey } from "./path-utils.ts";
import { nativeCanonicalPath } from "./security/resources.ts";

type RecordValue = Record<string, unknown>;
type SecretFields = { apiKey?: unknown; headers?: unknown };
type Entry = { binding: string; revision: string; fields: SecretFields };
type Document = { entries: Record<string, Entry> };
export type ModelDeclarations = RecordValue & { providers: RecordValue };
const record = (value: unknown): RecordValue | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : undefined;
const list = (value: unknown): RecordValue[] => Array.isArray(value) ? value.filter(item => record(item)) : [];
export const modelSecretsRoot = join(hostStateDir, "model-connections");

export function modelConnectionOwner(file: string): string {
  return join(modelSecretsRoot,
    createHash("sha256").update(pathKey(expectedDeclarationPath(file))).digest("hex"));
}

function expectedDeclarationPath(file: string) {
  return join(nativeCanonicalPath(dirname(dirname(file))), basename(dirname(file)), basename(file));
}

export function assertModelDeclarationPath(file: string) {
  if (pathKey(nativeCanonicalPath(file)) !== pathKey(expectedDeclarationPath(file))) throw new Error("Model configuration cannot use a linked path");
  if (existsSync(file) && lstatSync(file).nlink !== 1) throw new Error("Model configuration cannot use a hard link");
}

export function removeProjectModelSecrets(project: string) {
  const owner = modelConnectionOwner(join(project, ".pi", "models.json"));
  for (const name of ["connections.json", "auth.json", "auth-migrated.json"]) rmSync(join(owner, name), { force: true });
  if (existsSync(owner)) {
    // Pi may still own a lock file while a credential refresh finishes.
    try { rmdirSync(owner); }
    catch (error) {
      if (!["EISDIR", "EPERM", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }
}

/** Only these slots carry request credentials. The source file never selects a vault path or slot. */
export class ModelConnectionSecrets {
  private readonly file: string;
  private readonly trustedTemplates: boolean;

  constructor(declarationsFile: string) {
    this.file = join(modelConnectionOwner(declarationsFile), "connections.json");
    this.trustedTemplates = pathKey(declarationsFile) === pathKey(globalModelsFile);
  }

  private slots(config: ModelDeclarations, visit: (id: string, binding: string, target: RecordValue) => void) {
    const slot = (names: unknown[], target: RecordValue, parent?: RecordValue, extra?: unknown) =>
      visit(JSON.stringify(names), JSON.stringify([
        parent?.baseUrl, parent?.api, parent?.authHeader === true, parent?.connectionId,
        target.baseUrl, target.api, target.authHeader === true, target.connectionId, target.credentialSource, extra
      ]), target);
    for (const [name, value] of Object.entries(config.providers)) {
      const provider = record(value);
      if (!provider) continue;
      slot(["provider", name], provider);
      for (const model of list(provider.models)) slot(["model", name, model.id], model, provider);
      for (const [id, value] of Object.entries(record(provider.modelOverrides) ?? {})) {
        const override = record(value);
        if (override) slot(["override", name, id], override, provider);
      }
    }
    const groups = record(record(config.pinory)?.capabilityModels) ?? {};
    for (const [kind, group] of Object.entries(groups)) for (const model of list(record(group)?.models)) {
      const provider = typeof model.provider === "string" && Object.hasOwn(config.providers, model.provider)
        ? record(config.providers[model.provider]) : undefined;
      // An explicit capability endpoint owns its credential independently of its UI group.
      slot(["capability", kind, model.provider ?? "", model.id], model, model.baseUrl ? undefined : provider,
        [model.protocolMode, model.transport]);
    }
  }

  assertPublic(config: ModelDeclarations) {
    this.slots(config, (_id, _binding, item) => {
      if (item.apiKey || item.headers) throw new Error("System model resources must not contain credentials");
    });
  }

  read(config: ModelDeclarations, publish: (publicConfig: ModelDeclarations) => void): ModelDeclarations {
    let saved = readJsonFile(this.file) as Document | undefined;
    const clean = structuredClone(config);
    let hadPlaintext = false;
    this.slots(clean, (_id, _binding, item) => {
      hadPlaintext ||= Object.hasOwn(item, "apiKey") || Object.hasOwn(item, "headers");
      delete item.apiKey;
      delete item.headers;
      delete item.credentialRevision;
    });
    if (hadPlaintext && (!saved || this.trustedTemplates)) {
      if (saved) this.slots(config, (id, binding, item) => {
        const previous = saved!.entries[id];
        if (previous?.binding !== binding) return;
        for (const [field, value] of Object.entries(previous.fields)) if (!Object.hasOwn(item, field)) item[field] = value;
      });
      this.write(config, publish, true);
      saved = readJsonFile(this.file) as Document;
    } else if (hadPlaintext) {
      // A previously migrated project is not a source of new host credentials.
      publish(clean);
    }
    if (!saved) return clean;
    this.slots(clean, (id, binding, item) => {
      const entry = saved.entries[id];
      if (entry?.binding === binding) Object.assign(item, entry.fields, { credentialRevision: entry.revision });
      else if (saved.entries[id]?.fields.apiKey) {
        if (id.startsWith('["capability",')) item.connectionUnavailable = true;
        if (id.startsWith('["provider",')) item.requiresAuth = true;
      }
    });
    return clean;
  }

  write(config: ModelDeclarations, publish: (publicConfig: ModelDeclarations) => void, legacy = false) {
    const previous = readJsonFile(this.file) as Document | undefined;
    const next: Document = { entries: {} };
    const clean = structuredClone(config);
    this.slots(clean, (id, binding, item) => {
      const { apiKey, headers } = item;
      delete item.apiKey;
      delete item.headers;
      delete item.credentialRevision;
      const fields: SecretFields = {};
      if (typeof apiKey === "string" && apiKey && (this.trustedTemplates && !apiKey.startsWith("!") || isLiteralProjectModelValue(apiKey)))
        fields.apiKey = apiKey;
      if (record(headers)) fields.headers = Object.fromEntries(Object.entries(headers as RecordValue)
        .filter(([, value]) => typeof value === "string" && (this.trustedTemplates && !value.startsWith("!") || isLiteralProjectModelValue(value))));
      if (apiKey && !fields.apiKey) item.requiresAuth = true;
      if (!fields.apiKey && (!fields.headers || !Object.keys(fields.headers).length)) return;
      const before = previous?.entries[id];
      const revision = before?.binding === binding && JSON.stringify(before.fields) === JSON.stringify(fields)
        ? before.revision : randomUUID();
      next.entries[id] = { binding, revision, fields };
    });
    // Publish the private copy first. An interrupted migration can only reuse a
    // credential at the same binding, even before the plaintext is removed.
    const changed = JSON.stringify(previous) !== JSON.stringify(next);
    if (changed && (previous || Object.keys(next.entries).length || legacy)) writeJsonAtomic(this.file, next);
    try { publish(clean); }
    catch (error) {
      if (changed && previous) writeJsonAtomic(this.file, previous);
      else if (changed && !legacy) rmSync(this.file, { force: true });
      throw error;
    }
  }
}

export function isLiteralProjectModelValue(value: string) {
  return !value.startsWith("!") && !/\$(?:\{|[A-Za-z_])/.test(value);
}
