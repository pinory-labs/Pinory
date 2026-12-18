import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readAppManifest } from "./apps/manifest.ts";
import { readPluginManifest } from "./plugin-manifest.ts";
import { readSkillScriptEnvironments } from "./skill-runtime.ts";
import { markExtensionPackage } from "./extension-code.ts";
import { authorizeExecutionAsync } from "./execution-policy.ts";
import { currentSecurityContext } from "./security/context.ts";
import { projectExecutionTarget, resolveProjectExecutionTarget } from "./platform/execution.ts";
import { nodeExtensionEnvironment, prepareExtensionCommand } from "./extension-environment.ts";
import type { ResourceImportPreview } from "./resource-import.ts";
import type { RuntimeEnvironmentDeclaration } from "../../resources/extension-runtime/runtime-manager.mjs";
import { packagePath } from "../../resources/extension-runtime/runtime-manager.mjs";

/** Import and first use share the same project Runner, storage, and readiness checks. */
export async function prepareInstalledPackageDependencies(projectDir: string,
  { id, kind, scope, targetPath: packageRoot }: Pick<ResourceImportPreview, "id" | "kind" | "scope" | "targetPath">,
  offline = false) {
  const parent = currentSecurityContext();
  const { platform } = projectExecutionTarget(projectDir);
  const manifest = kind === "app" ? readAppManifest(packageRoot) : kind === "plugin" ? readPluginManifest(packageRoot) : undefined;
  const nodeLock = existsSync(join(packageRoot, "package-lock.json"));
  let architecture = nodeLock ? (await resolveProjectExecutionTarget(projectDir, undefined, true)).architecture : undefined;
  if (nodeLock && !architecture) throw new Error("Cannot identify the project runner. Check the container service and retry.");
  const declarations = [
    ...(nodeLock ? [nodeExtensionEnvironment(packageRoot, platform, architecture)] : []),
    ...Object.values(manifest?.mcp?.servers ?? {}).map(server => server.environment),
    ...Object.values(manifest?.serverApis ?? {}).map(api => api.process?.environment),
    ...readSkillScriptEnvironments(packageRoot).values(),
  ];
  const plans = new Map<string, RuntimeEnvironmentDeclaration>();
  for (const env of declarations.flatMap(item => item ? [item, ...Object.values(item.subprocesses ?? {})] : [])) {
    // A custom interpreter, probe or distribution is extension code. Installing
    // a package never runs it. Its declared entry may prepare on authorized use.
    if (!env.dependencies || env.executable || env.distribution || env.probeArgs
      || !["node", "python"].includes(env.language)) continue;
    architecture ??= (await resolveProjectExecutionTarget(projectDir, undefined, true)).architecture;
    if (!architecture) throw new Error("Cannot identify the project runner. Check the container service and retry.");
    const lock = env.dependencies.lockFiles[`${platform}-${architecture}`] ?? env.dependencies.lockFiles.default;
    if (!lock) throw new Error(`Missing ${env.language} lock for ${platform}-${architecture}`);
    // Source workspaces and custom registries are developer installations. Their
    // configurations belong to the explicitly launched Runner, not to import.
    if (env.language === "node" && (existsSync(join(packageRoot, ".npmrc")) ||
      Object.values(JSON.parse(readFileSync(packagePath(packageRoot, lock), "utf8")).packages ?? {})
        .some(item => { const record = item as { link?: boolean; resolved?: string };
          return record?.link || record?.resolved?.startsWith("file:"); }))) continue;
    const previous = plans.get(env.language);
    if (previous && (previous.dependencies?.lockFiles.default !== lock || previous.version && env.version && previous.version !== env.version))
      throw new Error(`${platform}-${architecture}: ${env.language} services must share a compatible runtime and production lock`);
    plans.set(env.language, { language: env.language, version: env.version ?? previous?.version,
      dependencies: { lockFiles: { default: lock } } });
  }
  for (const environment of plans.values()) {
    parent?.signal?.throwIfAborted();
    const authorization = await authorizeExecutionAsync(markExtensionPackage({ projectDir, extensionId: id, extensionKind: kind,
      extensionInstallationScope: scope, extensionDataScopes: ["project"], source: kind === "skill" ? "pi" : kind,
      capability: "command-execute", operation: "extension.dependencies.prepare-package", command: environment.language,
      chain: [...(parent?.chain ?? [{ kind: "project" as const, id: projectDir }]), { kind, id }],
      signal: parent?.signal, summary: `为当前项目准备 ${id} 锁定的 ${environment.language} 依赖`
    }, packageRoot));
    await prepareExtensionCommand({ projectDir, extensionId: id, extensionKind: kind, packageRoot, authorization,
      command: environment.language, environment, offline, signal: parent?.signal });
  }
}
