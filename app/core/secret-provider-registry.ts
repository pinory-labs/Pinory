import { requireExtensionDataDirectory, type ExtensionDataDirectories } from "../../resources/extension-runtime/extension-data.ts";
import { createExtensionDataDirectories } from "./extension-data-context.ts";
import { existsSync, realpathSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { agentDir } from "./paths.ts";
import { discoverExtensionResources, extensionConfigState, type ExtensionResource } from "./extension-discovery.ts";
import { isSameOrInsideDirectory } from "./path-utils.ts";
import type { JsonValue, UiPluginSecretProvider } from "./types.ts";
import { readSecretField, type SecretRef, type SecretResolveOptions } from "./secret-ref.ts";
import type { SecretUnlockStatus, SecretUnlockTarget } from "./secret-unlock.ts";

export type SecretProviderStatus = {
  provider: string;
  pluginId: string;
  enabled: boolean;
  available: boolean;
  checkedAt?: string;
  message?: string;
};

export type SecretProvider = {
  resolve: (secretRef: SecretRef, options?: SecretResolveOptions) => Promise<string>;
  status: () => Promise<{ available: boolean; checkedAt?: string; message?: string }>;
  manage?: (method: string, payload: Record<string, JsonValue>) => Promise<JsonValue>;
  dispose?: () => void | Promise<void>;
  approvalStatus?: (secretRef: SecretRef) => Promise<{ requiresUnlock: boolean; label?: string }>;
  unlockStatus?: (target: SecretUnlockTarget) => Promise<SecretUnlockStatus>;
  unlock?: (target: SecretUnlockTarget, password: string) => Promise<void>;
  automation?: {
    export(ref: SecretRef, field: "username" | "secret"): Promise<{ value: string; revision: string }>;
    isCurrent(revision: string): Promise<boolean>;
    supports(ref: SecretRef): boolean;
  };
};

export type SecretProviderFactory = (options: {
  projectDir: string;
  pluginId: string;
  dataDir: string;
  data: ExtensionDataDirectories;
  config: Record<string, JsonValue>;
  onInvalidate: () => void;
}) => SecretProvider | Promise<SecretProvider>;

type ProviderBinding = {
  extensionKind: "app" | "plugin";
  projectDir: string;
  pluginId: string;
  pluginPath: string;
  provider: UiPluginSecretProvider;
  config: Record<string, JsonValue>;
};

type ProviderModule = Record<string, unknown>;

/**
 * Resolves secret providers from enabled, trusted system-scope Apps/plugins. Values never
 * enter plugin configuration, session data, tool traces, or this registry cache.
 */
export class SecretProviderRegistry {
  private readonly moduleCache = new Map<string, Promise<ProviderModule>>();
  private readonly providerCache = new Map<string, { projectDir: string; pluginId: string; extensionKind: "app" | "plugin"; providerName: string; provider: Promise<SecretProvider> }>();
  private readonly onInvalidate?: (providerName: string) => void;
  constructor(onInvalidate?: (providerName: string) => void) { this.onInvalidate = onInvalidate; }

  async resolve(projectDir: string, secretRef: SecretRef, options: SecretResolveOptions = {}): Promise<string> {
    const field = options.field ?? "secret";
    if (!readSecretField(field)) throw new Error("Invalid secret field");
    const binding = this.findBinding(projectDir, secretRef.provider);
    const provider = await this.createProvider(binding);
    try {
      const value = await provider.resolve(secretRef, { field });
      if (typeof value !== "string" || value.length === 0) throw new Error("empty secret");
      return value;
    } catch {
      throw new Error("Secret provider could not resolve the approved reference");
    }
  }

  async statuses(projectDir: string): Promise<SecretProviderStatus[]> {
    const resources = discoverExtensionResources({ cwd: projectDir, agentDir, includeDisabled: true });
    const results: SecretProviderStatus[] = [];
    for (const resource of resources) {
      if (resource.scope !== "system") continue;
      const manifest = resource.manifest;
      if (!manifest.secretProvider) continue;
      const provider = manifest.secretProvider;
      if (!resource.enabled) {
        results.push({ provider: provider.provider, pluginId: manifest.id, enabled: false, available: false, message: "Disabled" });
        continue;
      }
      try {
        const binding = this.bindingFromResource(projectDir, resource, provider);
        const status = await (await this.createProvider(binding)).status();
        results.push({
          provider: provider.provider,
          pluginId: manifest.id,
          enabled: true,
          available: status.available === true,
          checkedAt: status.checkedAt,
          message: safeStatusMessage(status.message)
        });
      } catch {
        results.push({ provider: provider.provider, pluginId: manifest.id, enabled: true, available: false, message: "Unavailable" });
      }
    }
    return results.sort((left, right) => left.provider.localeCompare(right.provider));
  }

  async manage(
    projectDir: string,
    providerName: string,
    method: string,
    payload: Record<string, JsonValue>
  ): Promise<JsonValue> {
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(method)) throw new Error("Invalid secret provider operation");
    const binding = this.findBinding(projectDir, providerName);
    const provider = await this.createProvider(binding);
    if (typeof provider.manage !== "function") throw new Error("Secret provider does not support management");
    try {
      return await provider.manage(method, payload);
    } catch {
      throw new Error("Secret provider request failed");
    }
  }

  async approvalStatus(projectDir: string, secretRef: SecretRef): Promise<{ requiresUnlock: boolean; label?: string }> {
    const provider = await this.createProvider(this.findBinding(projectDir, secretRef.provider));
    if (!provider.unlockStatus && !provider.approvalStatus) return { requiresUnlock: false };
    try {
      const status = provider.unlockStatus ? await provider.unlockStatus({ secretRef }) : await provider.approvalStatus!(secretRef);
      return { requiresUnlock: status.requiresUnlock === true, ...(status.label ? { label: status.label } : {}) };
    } catch {
      throw new Error("Secret provider approval status is unavailable");
    }
  }

  async unlockStatus(projectDir: string, providerName: string, target: SecretUnlockTarget): Promise<SecretUnlockStatus> {
    const provider = await this.createProvider(this.findBinding(projectDir, providerName));
    if (!provider.unlockStatus) {
      if (target.secretRef && provider.approvalStatus) return this.approvalStatus(projectDir, target.secretRef);
      return { requiresUnlock: false };
    }
    const status = await provider.unlockStatus(target);
    if (status.scope && !/^[a-z][a-z0-9-]{0,63}$/.test(status.scope)) throw new Error("Invalid Provider unlock scope");
    return { requiresUnlock: status.requiresUnlock === true, scope: status.scope, label: safeStatusMessage(status.label) };
  }

  async unlock(projectDir: string, providerName: string, target: SecretUnlockTarget, password: string): Promise<void> {
    const provider = await this.createProvider(this.findBinding(projectDir, providerName));
    if (!provider.unlock) throw new Error("Provider does not support interactive unlocking");
    try { await provider.unlock(target, password); }
    catch { throw new Error("保险库解锁失败，请检查主密码。"); }
    if ((await this.unlockStatus(projectDir, providerName, target)).requiresUnlock) throw new Error("保险库仍处于锁定状态。");
  }

  async unlockForApproval(projectDir: string, secretRef: SecretRef, password: string): Promise<void> {
    const status = await this.unlockStatus(projectDir, secretRef.provider, { secretRef });
    await this.unlock(projectDir, secretRef.provider, status.scope ? { scope: status.scope } : { secretRef }, password);
  }

  async supportsAutomation(projectDir: string, ref: SecretRef): Promise<boolean> {
    return (await this.createProvider(this.findBinding(projectDir, ref.provider))).automation?.supports(ref) === true;
  }

  async exportForAutomation(projectDir: string, ref: SecretRef, field: "username" | "secret") {
    const automation = (await this.createProvider(this.findBinding(projectDir, ref.provider))).automation;
    if (!automation?.supports(ref)) throw new Error("该凭据不支持自动使用");
    return automation.export(ref, field);
  }

  async automationIsCurrent(projectDir: string, ref: SecretRef, revision: string): Promise<boolean> {
    const automation = (await this.createProvider(this.findBinding(projectDir, ref.provider))).automation;
    return automation?.supports(ref) === true && await automation.isCurrent(revision);
  }

  async invalidate(pluginId?: string, extensionKind?: "app" | "plugin", projectDir?: string): Promise<void> {
    const providers: Promise<SecretProvider>[] = [];
    const names = new Set<string>();
    for (const [key, cached] of this.providerCache) {
      if (pluginId && cached.pluginId !== pluginId) continue;
      if (extensionKind && cached.extensionKind !== extensionKind) continue;
      if (projectDir && cached.projectDir !== projectDir) continue;
      this.providerCache.delete(key);
      names.add(cached.providerName);
      providers.push(cached.provider);
    }
    for (const name of names) this.onInvalidate?.(name);
    const settled = await Promise.allSettled(providers);
    await Promise.allSettled(settled
      .filter((result): result is PromiseFulfilledResult<SecretProvider> => result.status === "fulfilled")
      .map((result) => Promise.resolve(result.value.dispose?.())));
    if (!pluginId) this.moduleCache.clear();
  }

  private findBinding(projectDir: string, providerName: string): ProviderBinding {
    const matches = discoverExtensionResources({ cwd: projectDir, agentDir })
      .filter((resource) => resource.scope === "system")
      .map((resource) => {
        const manifest = resource.manifest;
        return manifest.secretProvider?.provider === providerName
          ? this.bindingFromResource(projectDir, resource, manifest.secretProvider)
          : undefined;
      })
      .filter((binding): binding is ProviderBinding => binding !== undefined);
    if (matches.length !== 1) throw new Error("Secret provider is unavailable or ambiguous");
    return matches[0]!;
  }

  private bindingFromResource(projectDir: string, resource: ExtensionResource, provider: UiPluginSecretProvider): ProviderBinding {
    const config = extensionConfigState(projectDir, agentDir, resource).effective;
    return { projectDir, extensionKind: resource.kind, pluginId: resource.manifest.id, pluginPath: resource.path, provider, config };
  }

  private async createProvider(binding: ProviderBinding): Promise<SecretProvider> {
    const entryPath = resolveProviderEntry(binding.pluginPath, binding.provider.entry);
    if (!entryPath || !existsSync(entryPath)) throw new Error("Secret provider entry is unavailable");
    // Recheck the current boundary before reusing a provider created under an earlier policy.
    const data = createExtensionDataDirectories({ projectDir: binding.projectDir, extensionId: binding.pluginId, extensionKind: binding.extensionKind });
    requireExtensionDataDirectory(data);
    const cacheKey = providerCacheKey(binding, entryPath, data);
    const cached = this.providerCache.get(cacheKey);
    if (cached) return cached.provider;
    const provider = this.instantiateProvider(binding, entryPath, data);
    this.providerCache.set(cacheKey, { projectDir: binding.projectDir, pluginId: binding.pluginId, extensionKind: binding.extensionKind, providerName: binding.provider.provider, provider });
    try {
      return await provider;
    } catch (error) {
      this.providerCache.delete(cacheKey);
      throw error;
    }
  }

  private async instantiateProvider(binding: ProviderBinding, entryPath: string, data: ExtensionDataDirectories): Promise<SecretProvider> {
    const moduleValue = await this.loadModule(entryPath);
    const factory = moduleValue[binding.provider.factory];
    if (typeof factory !== "function") throw new Error("Secret provider factory is unavailable");
    const provider = await (factory as SecretProviderFactory)({
      projectDir: binding.projectDir,
      pluginId: binding.pluginId,
      dataDir: requireExtensionDataDirectory(data),
      data,
      config: binding.config,
      onInvalidate: () => this.onInvalidate?.(binding.provider.provider)
    });
    if (!provider || typeof provider.resolve !== "function" || typeof provider.status !== "function") {
      throw new Error("Secret provider has an invalid contract");
    }
    return provider;
  }

  private loadModule(entryPath: string): Promise<ProviderModule> {
    const cacheKey = `${entryPath}:${statSync(entryPath).mtimeMs}`;
    const cached = this.moduleCache.get(cacheKey);
    if (cached) return cached;
    const moduleUrl = new URL(pathToFileURL(entryPath).href);
    moduleUrl.searchParams.set("v", String(statSync(entryPath).mtimeMs));
    const loaded = import(moduleUrl.href).then((value) => value as ProviderModule);
    this.moduleCache.set(cacheKey, loaded);
    return loaded;
  }
}

function providerCacheKey(binding: ProviderBinding, entryPath: string, data: ExtensionDataDirectories): string {
  const configHash = createHash("sha256").update(JSON.stringify({ config: binding.config, data })).digest("hex").slice(0, 24);
  return `${binding.projectDir}:${binding.extensionKind}:${binding.pluginId}:${entryPath}:${statSync(entryPath).mtimeMs}:${configHash}`;
}

function resolveProviderEntry(pluginPath: string, entry: string): string | undefined {
  if (!entry || /^[A-Za-z]:[\\/]/.test(entry) || entry.startsWith("/") || entry.startsWith("\\\\")) return undefined;
  const baseDir = existsSync(pluginPath) && statSync(pluginPath).isDirectory() ? pluginPath : dirname(pluginPath);
  const entryPath = resolve(baseDir, entry);
  if (!isSameOrInsideDirectory(baseDir, entryPath) || !existsSync(entryPath)) return undefined;
  try {
    return isSameOrInsideDirectory(realpathSync(baseDir), realpathSync(entryPath)) ? entryPath : undefined;
  } catch {
    return undefined;
  }
}

function safeStatusMessage(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const message = value.trim();
  if (!message || message.length > 160) return undefined;
  return message;
}
