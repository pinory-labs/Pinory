import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { removePathTransaction, type PluginTransactionResult } from "./plugin-transaction.ts";
import type { ResourceImportApplyOptions } from "./resource-import.ts";
import type { McpToolCacheRefreshResult } from "./mcp-cache.ts";
import { currentSecurityContext } from "./security/context.ts";
import { assertResourceScopeAllowed } from "./resource-scope.ts";
import { appCatalogChanges } from "./apps/catalog-changes.ts";

export type ManagedResourceKind = ExtensionKind | "skill";
export type ManagedResourceScope = "global" | "project";

export type ExtensionMutation = { projectDir: string; scope: ManagedResourceScope; extensionId: string; extensionKind: ExtensionKind; extensionPath: string; reason?: "reload";
  initiatingSessionId?: string; discardDraftForViewId?: string };
export type ExtensionLifecycleCoordinator = {
  stop: (options: ExtensionMutation) => Promise<void>;
  refresh: (options: ExtensionMutation) => Promise<void | McpToolCacheRefreshResult[]>;
  restore: (options: ExtensionMutation) => Promise<void>;
  assertReloadable?: (options: ExtensionMutation) => Promise<void>;
  refreshResourceCatalog?: (options: { projectDir: string; scope: ManagedResourceScope }) => Promise<void>;
};

let coordinator: ExtensionLifecycleCoordinator | undefined;

export function setExtensionLifecycleCoordinator(value: ExtensionLifecycleCoordinator): void {
  coordinator = value;
}

/** Reload is a lifecycle operation, not another installation or an App-specific loader. */
export async function reloadManagedExtension(options: ExtensionMutation): Promise<void> {
  const { withExtensionReloadLock } = await import("./extension-module-host.ts");
  await withExtensionReloadLock(options.extensionPath, async () => {
    const lifecycle = requireCoordinator();
    if (!lifecycle.assertReloadable) throw new Error("Extension reload is unavailable");
    const reload = { ...options, reason: "reload" as const };
    await lifecycle.assertReloadable(reload);
    await lifecycle.stop(reload);
    await lifecycle.refresh(reload);
  });
}

function requireCoordinator(): ExtensionLifecycleCoordinator {
  if (!coordinator) throw new Error("Extension lifecycle coordinator is not available");
  return coordinator;
}

/** UI imports and the Agent use the same package validation, stop, refresh and rollback. */
export async function importManagedResource(options: Pick<ResourceImportApplyOptions, "projectDir" | "kind" | "scope" | "sourcePath" | "overwrite" | "validateSource" | "validateSourceFile" | "expectedTargetPath" | "managedOrigin" | "offline">) {
  assertResourceScopeAllowed(options.projectDir, options.scope, "资源安装");
  const lifecycle = requireCoordinator();
  if (options.kind === "skill" && !lifecycle.refreshResourceCatalog) throw new Error("Skill resource refresh is unavailable");
  const { applyResourceImport, previewResourceImport } = await import("./resource-import.ts");
  await options.validateSource?.();
  let mcpToolCache: McpToolCacheRefreshResult[] = [];
  const mutation = (preview: { id: string; targetPath: string }): ExtensionMutation => ({ projectDir: options.projectDir, scope: options.scope,
    extensionId: preview.id, extensionKind: options.kind === "app" ? "app" : "plugin", extensionPath: preview.targetPath });
  const apply = () => applyResourceImport({ ...options,
    beforeStop: async preview => {
      currentSecurityContext()?.signal?.throwIfAborted();
      if (options.kind !== "skill" && preview.exists) await lifecycle.assertReloadable?.(mutation(preview));
      currentSecurityContext()?.signal?.throwIfAborted();
    },
    stopResources: async preview => {
      if (options.kind === "skill") return;
      await lifecycle.stop(mutation(preview));
    },
    stopBeforeRollback: async preview => {
      if (options.kind !== "skill") await lifecycle.stop(mutation(preview));
    },
    refresh: async preview => {
      if (preview.sourceType === "directory" || preview.kind === "skill") {
        const { prepareInstalledPackageDependencies } = await import("./installed-package-dependencies.ts");
        await prepareInstalledPackageDependencies(options.projectDir, preview, options.offline);
      }
      if (options.kind === "skill") await lifecycle.refreshResourceCatalog!(options);
      else mcpToolCache = await lifecycle.refresh(mutation(preview)) ?? [];
    },
    restoreAfterRollback: async preview => {
      if (options.kind === "skill") await lifecycle.refreshResourceCatalog!(options);
      else await lifecycle.restore(mutation(preview));
    }
  });
  const preview = previewResourceImport(options);
  if (options.offline) {
    const { offlineImportReport, requireLocalSpace } = await import("./offline-import.ts");
    const report = await offlineImportReport(options.projectDir, preview, currentSecurityContext()?.signal);
    if (!report.ready) throw new Error(`Offline import ${report.target}: ` + [
      report.missingRuntimes.length && `preinstall runtimes: ${report.missingRuntimes.join(", ")}`,
      report.missing.length && `bundle missing dependencies: ${report.missing.join(", ")}`
    ].filter(Boolean).join("; "));
    await requireLocalSpace(options.projectDir, preview.targetPath, report.bytes, preview.scope === "project");
  }
  const { withExtensionReloadLock } = options.kind === "skill" ? { withExtensionReloadLock: undefined } : await import("./extension-module-host.ts");
  const result = withExtensionReloadLock ? await withExtensionReloadLock(preview.targetPath, apply) : await apply();
  if (options.kind === "app") appCatalogChanges.committed(options.projectDir, options.scope);
  return { ...result, mcpToolCache };
}

/** Package and selected private data leave together and are restored together on failure. */
export async function removeManagedResource(options: {
  projectDir: string; kind: ManagedResourceKind; scope: ManagedResourceScope;
  resourceId: string; targetPath: string; dataPaths: string[]; validate: () => void;
  reserveRemoval?: () => () => void;
  beforeCommit?: () => void | Promise<void>;
}): Promise<PluginTransactionResult> {
  const lifecycleOptions: ExtensionMutation = { projectDir: options.projectDir, scope: options.scope,
    extensionId: options.resourceId, extensionKind: options.kind === "app" ? "app" : "plugin", extensionPath: options.targetPath };
  const lifecycle = requireCoordinator();
  if (options.kind === "skill") {
    const refresh = lifecycle.refreshResourceCatalog;
    if (!refresh) throw new Error("Skill resource refresh is unavailable");
    return removePathTransaction({ targetPath: options.targetPath, additionalPaths: options.dataPaths, validate: options.validate,
      reserveRemoval: options.reserveRemoval, beforeCommit: options.beforeCommit,
      refresh: () => refresh(options), restoreAfterRollback: () => refresh(options) });
  }
  const remove = () => removePathTransaction({ targetPath: options.targetPath, additionalPaths: options.dataPaths, validate: options.validate,
      reserveRemoval: options.reserveRemoval, beforeCommit: options.beforeCommit,
      stopResources: () => lifecycle.stop(lifecycleOptions),
      refresh: async () => { await lifecycle.refresh(lifecycleOptions); },
      stopBeforeRollback: () => lifecycle.stop(lifecycleOptions),
      restoreAfterRollback: () => lifecycle.restore(lifecycleOptions) });
  const { withExtensionReloadLock } = await import("./extension-module-host.ts");
  const result = await withExtensionReloadLock(options.targetPath, remove);
  if (options.kind === "app") appCatalogChanges.committed(options.projectDir, options.scope);
  return result;
}
