import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { removePathTransaction, type PluginTransactionResult } from "./plugin-transaction.ts";

export type ManagedResourceKind = ExtensionKind | "skill";
export type ManagedResourceScope = "global" | "project";

export type ExtensionMutation = { projectDir: string; scope: ManagedResourceScope; extensionId: string; extensionKind: ExtensionKind; extensionPath: string; reason?: "reload" };
export type ExtensionLifecycleCoordinator = {
  stop: (options: ExtensionMutation) => Promise<void>;
  refresh: (options: ExtensionMutation) => Promise<void>;
  restore: (options: ExtensionMutation) => Promise<void>;
  assertReloadable?: (options: ExtensionMutation) => Promise<void>;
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

/** Package and selected private data leave together and are restored together on failure. */
export function removeManagedResource(options: {
  projectDir: string; kind: ManagedResourceKind; scope: ManagedResourceScope;
  resourceId: string; targetPath: string; dataPaths: string[]; validate: () => void;
}): Promise<PluginTransactionResult> {
  const lifecycleOptions: ExtensionMutation = { projectDir: options.projectDir, scope: options.scope,
    extensionId: options.resourceId, extensionKind: options.kind === "app" ? "app" : "plugin", extensionPath: options.targetPath };
  const lifecycle = options.kind === "skill" ? undefined : requireCoordinator();
  return removePathTransaction({ targetPath: options.targetPath, additionalPaths: options.dataPaths, validate: options.validate,
    stopResources: lifecycle ? () => lifecycle.stop(lifecycleOptions) : undefined,
    refresh: lifecycle ? () => lifecycle.refresh(lifecycleOptions) : undefined,
    stopBeforeRollback: lifecycle ? () => lifecycle.stop(lifecycleOptions) : undefined,
    restoreAfterRollback: lifecycle ? () => lifecycle.restore(lifecycleOptions) : undefined });
}
