import { existsSync } from "node:fs";
import { join } from "node:path";
import { agentDir } from "./paths.ts";
import { readPluginManifest } from "./plugin-manifest.ts";
import { readAppManifest } from "./apps/manifest.ts";
import { extensionDataScopeError } from "./extension-installations.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { replacePathTransaction, type PluginTransactionResult } from "./plugin-transaction.ts";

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

type ExtensionMutation = { projectDir: string; scope: ManagedResourceScope; extensionId: string; extensionKind: ExtensionKind; extensionPath: string };
export type ExtensionLifecycleCoordinator = {
  stop: (options: ExtensionMutation) => Promise<void>;
  refresh: (options: ExtensionMutation) => Promise<void>;
  restore: (options: ExtensionMutation) => Promise<void>;
};

let coordinator: ExtensionLifecycleCoordinator | undefined;

export function setExtensionLifecycleCoordinator(value: ExtensionLifecycleCoordinator): void {
  coordinator = value;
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

function safeResourceId(value: string): string {
  const normalized = value.trim();
  if (!normalized || normalized === "." || normalized === ".." || /[<>:"/\\|?*\u0000-\u001f]/.test(normalized)) {
    throw new Error("Invalid managed resource id");
  }
  return normalized;
}
