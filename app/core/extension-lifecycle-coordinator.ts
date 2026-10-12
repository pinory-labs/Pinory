import { existsSync } from "node:fs";
import { join } from "node:path";
import { agentDir } from "./paths.ts";
import { readPluginManifest } from "./plugin-manifest.ts";
import { readAppManifest } from "./apps/manifest.ts";
import { extensionDataScopeError } from "./extension-installations.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { removePathTransaction, replacePathTransaction, type PluginTransactionResult } from "./plugin-transaction.ts";

export type ManagedResourceKind = ExtensionKind | "skill";
export type ManagedResourceScope = "global" | "project";

export type ManagedResourceReplaceOptions = {
  projectDir: string;
  kind: ManagedResourceKind;
  scope: ManagedResourceScope;
  resourceId: string;
  overwrite: boolean;
  writeStage: (stagePath: string) => void | Promise<void>;
};

export type ManagedResourceReplaceResult = {
  targetPath: string;
  transaction: PluginTransactionResult;
};

export type ExtensionMutation = { projectDir: string; scope: ManagedResourceScope; extensionId: string; extensionKind: ExtensionKind; extensionPath: string };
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
    await lifecycle.assertReloadable(options);
    await lifecycle.stop(options);
    await lifecycle.refresh(options);
  });
}

export async function replaceManagedResource(options: ManagedResourceReplaceOptions): Promise<ManagedResourceReplaceResult> {
  const folder = options.kind === "plugin" ? "extensions" : options.kind === "app" ? "apps" : "skills";
  const root = options.scope === "global" ? join(agentDir, folder) : join(options.projectDir, ".pi", folder);
  const targetPath = join(root, safeResourceId(options.resourceId));
  const lifecycleOptions: ExtensionMutation = {
    projectDir: options.projectDir,
    scope: options.scope,
    extensionId: options.resourceId,
    extensionKind: options.kind === "app" ? "app" : "plugin",
    extensionPath: targetPath
  };
  const transaction = await replacePathTransaction({
    targetPath,
    overwrite: options.overwrite,
    stage: options.writeStage,
    validate(stagePath) {
      if (options.kind === "skill") {
        if (!existsSync(join(stagePath, "SKILL.md"))) throw new Error("Staged Skill is missing SKILL.md");
        return;
      }
      const appManifest = options.kind === "app" ? readAppManifest(stagePath) : undefined;
      const manifest = appManifest ?? readPluginManifest(stagePath);
      if (appManifest && options.scope === "project" && appManifest.apps.some(app => app.instanceScope === "global")) {
        throw new Error("项目安装的应用不能使用全局实例数据");
      }
      if (manifest.format === "none") throw new Error("Staged plugin is missing plugin.json");
      const dataError = extensionDataScopeError(manifest.dataScopes, options.scope);
      if (dataError) throw new Error(dataError);
      if (manifest.id !== options.resourceId) {
        throw new Error(`Extension manifest id ${manifest.id} does not match target ${options.resourceId}`);
      }
    },
    stopResources: options.kind !== "skill" ? () => requireCoordinator().stop(lifecycleOptions) : undefined,
    refresh: options.kind !== "skill" ? () => requireCoordinator().refresh(lifecycleOptions) : undefined,
    restoreAfterRollback: options.kind !== "skill" ? () => requireCoordinator().restore(lifecycleOptions) : undefined
  });
  return { targetPath, transaction };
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

function safeResourceId(value: string): string {
  const normalized = value.trim();
  if (!normalized || normalized === "." || normalized === ".." || /[<>:"/\\|?*\u0000-\u001f]/.test(normalized)) {
    throw new Error("Invalid managed resource id");
  }
  return normalized;
}
