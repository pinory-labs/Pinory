import { posix, win32 } from "node:path";
import { ExecutionPathMapper } from "../../resources/extension-runtime/execution-paths.mjs";

/** Child requests cross through logical installation/data identities. Prepared
 * Linux backing paths are internal mount sources, never host file identities. */
export function extensionCommandPathMapper(filesystem: "host" | "mapped", mounts: readonly { source: string; target: string }[], options: {
  packageRoot: string; preparedPackageRoot?: string; preparedDependencyModulesRoot?: string;
  dataRoot?: string; dependencyStorageRoot?: string;
}) {
  const identities = new Map<string, string>();
  if (options.dataRoot && options.dependencyStorageRoot)
    identities.set(options.dependencyStorageRoot, (/^[a-z]:[\\/]|^\\\\/i.test(options.dataRoot) ? win32 : posix).join(options.dataRoot, "dependencies"));
  const storage = new ExecutionPathMapper(filesystem, [...identities].map(([target, source]) => ({ source, target })));
  if (options.preparedDependencyModulesRoot)
    identities.set(options.preparedDependencyModulesRoot, options.dependencyStorageRoot
      ? storage.requirePath(options.preparedDependencyModulesRoot, "either", "host") : options.preparedDependencyModulesRoot);
  if (options.preparedPackageRoot) identities.set(options.preparedPackageRoot, options.packageRoot);
  return new ExecutionPathMapper(filesystem, mounts.map(mount => ({ ...mount,
    source: identities.get(mount.source) ?? mount.source })));
}
