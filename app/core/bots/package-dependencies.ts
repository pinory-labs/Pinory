import { readNodeDependencyInputs } from "../../../resources/extension-runtime/package-fingerprint.mjs";
import { dependencyPlatformKey } from "../../../resources/extension-runtime/dependency-layout.mjs";
import type { ExtensionDataOptions } from "../../../resources/extension-runtime/extension-data.ts";
import { nodeDependencyLockHash, resolveDependencyLockFile,
  type RuntimeEnvironmentDeclaration } from "../../../resources/extension-runtime/runtime-manager.mjs";
import { containerNodeRuntime } from "../security/sandbox/docker.ts";
import { dependencyStorage } from "../security/sandbox/dependency-storage.ts";
import type { BotWorkspaceSourceMount } from "../security/sandbox/task-workspace.ts";
import { nodeExtensionEnvironment } from "../extension-environment.ts";
import { runnerArchitecture } from "../platform/execution.ts";

/** Plan only the selected extension's Linux artifacts. The Supervisor checks
 * the backing store and opens the actual read-only mounts. */
export async function botExtensionDependencyMounts(project: string, extension: Pick<ExtensionDataOptions, "id" | "kind">,
  packageRoot: string, packageTarget: string, environments: Iterable<RuntimeEnvironmentDeclaration>,
  implicitNode = false): Promise<BotWorkspaceSourceMount[]> {
  const { id, kind = "plugin" } = extension;
  const store = dependencyStorage(project, "container").extension(id, kind);
  const { source, target } = store.mount;
  const arch = await runnerArchitecture(true);
  const platform = dependencyPlatformKey("linux", arch);
  const mounts: BotWorkspaceSourceMount[] = [{ source, target, botDependencyStore: { packageRoot: packageTarget, platform } }];
  const declared = [...environments].flatMap(environment => [environment, ...Object.values(environment.subprocesses ?? {})]);
  if (implicitNode) {
    try { declared.unshift(nodeExtensionEnvironment(packageRoot, "linux", arch)); }
    catch { /* An unused package must not fail the turn. */ }
  }
  const lockFiles = new Set<string>();
  for (const { language, dependencies } of declared) {
    if (language !== "node" || !dependencies) continue;
    try { lockFiles.add(resolveDependencyLockFile(dependencies.lockFiles, "linux", arch)); }
    catch { /* Only this declaration is unavailable on the target. */ }
  }
  if (!lockFiles.size) return mounts;
  if (lockFiles.size > 16) throw new Error("扩展声明的 Node 依赖锁过多");
  const runtime = containerNodeRuntime();
  const locks = (await Promise.all([...lockFiles].map(async name => {
    try {
      const { fingerprint, lockBytes } = await readNodeDependencyInputs(packageRoot, name);
      return { name, hash: nodeDependencyLockHash(lockBytes, fingerprint,
        { executable: runtime.target, version: runtime.version }, "linux", arch) };
    } catch { return undefined; }
  }))).filter(item => item !== undefined);
  if (locks.length) mounts.push({ source: store.nodeModules(platform),
    target: `${packageTarget}/node_modules`, botNodeDependency: { locks, runtime: runtime.target, version: runtime.version } });
  return mounts;
}
