import { existsSync } from "node:fs";
import { join } from "node:path";
import { agentDir } from "./paths.ts";
import { readPluginManifest } from "./plugin-manifest.ts";
import { replacePathTransaction, type PluginTransactionResult } from "./plugin-transaction.ts";

export type ManagedResourceKind = "plugin" | "skill";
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

export type PluginLifecycleCoordinator = {
  stop: (options: { projectDir: string; scope: ManagedResourceScope; pluginId: string; pluginPath: string }) => Promise<void>;
  refresh: (options: { projectDir: string; scope: ManagedResourceScope; pluginId: string; pluginPath: string }) => Promise<void>;
  restore: (options: { projectDir: string; scope: ManagedResourceScope; pluginId: string; pluginPath: string }) => Promise<void>;
};

let coordinator: PluginLifecycleCoordinator | undefined;

export function setPluginLifecycleCoordinator(value: PluginLifecycleCoordinator): void {
  coordinator = value;
}

export async function replaceManagedResource(options: ManagedResourceReplaceOptions): Promise<ManagedResourceReplaceResult> {
  const folder = options.kind === "plugin" ? "extensions" : "skills";
  const root = options.scope === "global" ? join(agentDir, folder) : join(options.projectDir, ".pi", folder);
  const targetPath = join(root, safeResourceId(options.resourceId));
  const lifecycleOptions = {
    projectDir: options.projectDir,
    scope: options.scope,
    pluginId: options.resourceId,
    pluginPath: targetPath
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
      const manifest = readPluginManifest(stagePath);
      if (manifest.format === "none") throw new Error("Staged plugin is missing plugin.json");
      if (manifest.id !== options.resourceId) {
        throw new Error(`Plugin manifest id ${manifest.id} does not match target ${options.resourceId}`);
      }
    },
    stopResources: options.kind === "plugin" ? () => requireCoordinator().stop(lifecycleOptions) : undefined,
    refresh: options.kind === "plugin" ? () => requireCoordinator().refresh(lifecycleOptions) : undefined,
    restoreAfterRollback: options.kind === "plugin" ? () => requireCoordinator().restore(lifecycleOptions) : undefined
  });
  return { targetPath, transaction };
}

function requireCoordinator(): PluginLifecycleCoordinator {
  if (!coordinator) throw new Error("Plugin lifecycle coordinator is not available");
  return coordinator;
}

function safeResourceId(value: string): string {
  const normalized = value.trim();
  if (!normalized || normalized === "." || normalized === ".." || /[<>:"/\\|?*\u0000-\u001f]/.test(normalized)) {
    throw new Error("Invalid managed resource id");
  }
  return normalized;
}
