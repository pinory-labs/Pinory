import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readAppManifest } from "./apps/manifest.ts";
import { readPluginManifest } from "./plugin-manifest.ts";
import { readSkillScriptEnvironments } from "./skill-runtime.ts";
import { markExtensionPackage } from "./extension-code.ts";
import { authorizeExecutionAsync, previewExecution, type ExecutionRequest } from "./execution-policy.ts";
import { currentSecurityContext } from "./security/context.ts";
import { readProjectRuntimeSettings } from "./project-settings.ts";
import { nativeWorkerDependencyEnvironment, prepareExtensionCommand } from "./extension-environment.ts";
import type { ResourceImportPreview } from "./resource-import.ts";
import type { RuntimeEnvironmentDeclaration } from "../../resources/extension-runtime/runtime-manager.mjs";
import { resolveRuntimeInstallation } from "../../resources/extension-runtime/runtime-environment.mjs";
import { runtimeDir } from "./paths.ts";
import { installationDirectoryWritable } from "./runtime-installation.ts";
import { packagePath, runtimeVersions, versionMatches } from "../../resources/extension-runtime/runtime-manager.mjs";
import { packageInstallDirectory } from "../../resources/extension-runtime/dependency-layout.mjs";

/** Called only after activation, under the replacement lock and before refresh.
 * The project Runner has no authority to maintain a read-only container package. */
export async function prepareInstalledPackageDependencies(projectDir: string,
  { id, kind, scope, targetPath: packageRoot }: Pick<ResourceImportPreview, "id" | "kind" | "scope" | "targetPath">) {
  const parent = currentSecurityContext();
  if (readProjectRuntimeSettings(projectDir).executionMode !== "host-unrestricted"
    || (parent?.constraints?.runner && !["local", "restricted-local"].includes(parent.constraints.runner))) return;
  const manifest = kind === "app" ? readAppManifest(packageRoot) : kind === "plugin" ? readPluginManifest(packageRoot) : undefined;
  const declarations = [
    ...(existsSync(join(packageRoot, "package-lock.json")) ? [nativeWorkerDependencyEnvironment(packageRoot)] : []),
    ...Object.values(manifest?.mcp?.servers ?? {}).map(server => server.environment),
    ...readSkillScriptEnvironments(packageRoot).values(),
  ];
  const prepared = new Set<string>();
  let writable = false;
  for (const env of declarations.flatMap(item => item ? [item, ...Object.values(item.subprocesses ?? {})] : [])) {
    // A custom interpreter, probe or distribution is extension code. Installing
    // a package never runs it. Its declared entry may prepare on authorized use.
    if (!env.dependencies || env.executable || env.distribution || env.probeArgs
      || !["node", "python"].includes(env.language)) continue;
    const lock = env.dependencies.lockFiles[`${process.platform}-${process.arch}`] ?? env.dependencies.lockFiles.default;
    if (!lock || !resolveRuntimeInstallation(runtimeDir, env.language, process.platform, process.arch, env.version)
      && !versionMatches(runtimeVersions[env.language as "node" | "python"], env.version)) continue;
    // Source workspaces and custom registries are developer installations. Their
    // configurations belong to the explicitly launched Runner, not to import.
    if (env.language === "node" && (existsSync(join(packageRoot, ".npmrc")) ||
      Object.values(JSON.parse(readFileSync(packagePath(packageRoot, lock), "utf8")).packages ?? {})
        .some(item => { const record = item as { link?: boolean; resolved?: string };
          return record?.link || record?.resolved?.startsWith("file:"); }))) continue;
    const key = JSON.stringify([env.language, env.version, lock]);
    if (prepared.has(key)) continue;
    prepared.add(key);
    parent?.signal?.throwIfAborted();
    if (!writable) {
      const request: ExecutionRequest = { projectDir, source: "pi", capability: "file-write", operation: "resource.manage",
        resource: join(packageRoot, packageInstallDirectory), signal: parent?.signal, chain: parent?.chain };
      // A directory outside the caller's writable scope stays read-only.
      // Never retry a rejected interactive request or a failed installer.
      if (previewExecution(request).effect === "deny" || !installationDirectoryWritable(packageRoot)) return;
      await authorizeExecutionAsync(request);
      writable = true;
    }
    const environment: RuntimeEnvironmentDeclaration = { language: env.language, version: env.version,
      dependencies: { lockFiles: { default: lock } } };
    const authorization = await authorizeExecutionAsync(markExtensionPackage({ projectDir, extensionId: id, extensionKind: kind,
      extensionInstallationScope: scope, extensionDataScopes: ["project"], source: kind === "skill" ? "pi" : kind,
      capability: "command-execute", operation: "extension.dependencies.prepare-package", command: env.language,
      chain: [...(parent?.chain ?? [{ kind: "project" as const, id: projectDir }]), { kind, id }],
      signal: parent?.signal, summary: `安装 ${id} 到${scope === "global" ? "全局" : "项目"}扩展目录，并准备锁定的 ${env.language} 依赖`
    }, packageRoot));
    await prepareExtensionCommand({ projectDir, extensionId: id, extensionKind: kind, packageRoot, authorization,
      command: env.language, environment, maintainPackage: true, signal: parent?.signal });
  }
}
