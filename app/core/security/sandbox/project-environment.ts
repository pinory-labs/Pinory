import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentDir, buildDir, docsDir, resourcesDir, runtimeDir } from "../../paths.ts";
import { discoverExtensionResources } from "../../extension-discovery.ts";
import { prepareExtensionDataDirectories } from "../../../../resources/extension-runtime/extension-data.ts";
import { planExtensionDataAccess } from "../directory-access.ts";
import { packageMountTarget } from "./mount-identity.ts";
import { planAgentConfigMounts } from "./agent-config-mounts.ts";
import { extensionSdkMounts } from "./sdk-mounts.ts";
import { pathInside } from "../resources.ts";
import type { SandboxMount } from "./types.ts";
import type { ExecutionConstraints } from "../types.ts";

/** Defaults fill missing targets; a host-planned task mount owns its source
 * and access together. Merging read/write lists separately can silently put
 * the writable host package back over a prepared read-only package. */
export function mergeProjectEnvironmentMounts(
  defaults: { readOnlyMounts: SandboxMount[]; writableMounts: SandboxMount[] },
  requested: { readOnlyMounts?: SandboxMount[]; writableMounts?: SandboxMount[] }
) {
  const readOnly = requested.readOnlyMounts ?? [], writable = requested.writableMounts ?? [];
  const targets = new Set([...readOnly, ...writable].map(mount => mount.target));
  const merge = (entries: SandboxMount[]) => [...new Map(entries.map(entry => [entry.target, entry])).values()];
  return {
    readOnlyMounts: merge([...defaults.readOnlyMounts.filter(mount => !targets.has(mount.target)
      && !writable.some(write => pathInside(write.target, mount.target))), ...readOnly]),
    writableMounts: merge([...defaults.writableMounts.filter(mount => !targets.has(mount.target)), ...writable]),
  };
}

/** Fixed runtime inputs plus the code/data assigned to this execution owner. */
export function projectEnvironmentMounts(project: string, constraints: ExecutionConstraints = {}, projectTarget = "/workspace", includeInstalledPackages = true) {
  const readOnlyMounts: SandboxMount[] = [], writableMounts: SandboxMount[] = [];
  const configs = planAgentConfigMounts("container", constraints, project, projectTarget);
  readOnlyMounts.push(...configs.readOnlyMounts);
  if (existsSync(resourcesDir)) readOnlyMounts.push({ source: resourcesDir, target: "/pinory/resources" });
  if (existsSync(docsDir)) readOnlyMounts.push({ source: docsDir, target: "/pinory/docs" });
  if (existsSync(join(agentDir, "skills"))) readOnlyMounts.push({ source: join(agentDir, "skills"), target: "/pinory/global-skills" });
  readOnlyMounts.push(...extensionSdkMounts("mapped"));
  const worker = join(buildDir, "server", "security-worker.mjs");
  if (existsSync(worker)) readOnlyMounts.push({ source: dirname(worker), target: "/pinory/worker" });
  if (existsSync(runtimeDir)) for (const target of ["/pinory/runtime", "/pinory/shared-runtime"]) readOnlyMounts.push({ source: runtimeDir, target });
  const storage = constraints.extensionStorage;
  if (storage) {
    // Identity and data scopes were verified by the host before reaching the
    // runner. Starting one extension must not discover or prepare its siblings.
    if (storage.packagePath) {
      const projectPackage = pathInside(project, storage.packagePath)
        && ![agentDir, resourcesDir].some(root => pathInside(root, storage.packagePath!));
      (projectPackage ? writableMounts : readOnlyMounts).push({ source: storage.packagePath, target: packageMountTarget(storage.packagePath) });
    }
    const access = planExtensionDataAccess(storage.data, "container", project, projectTarget);
    readOnlyMounts.push(...access.readOnlyMounts); writableMounts.push(...access.writableMounts);
    return { readOnlyMounts, writableMounts };
  }
  if (!includeInstalledPackages) return { readOnlyMounts, writableMounts };
  // Agent commands have no extension owner and may use installed packages.
  for (const kind of ["app", "plugin"] as const) {
    for (const resource of discoverExtensionResources({ cwd: project, agentDir, kind, tolerateInvalid: true })) {
      if (!resource.enabled || resource.error) continue;
      (resource.scope === "project" ? writableMounts : readOnlyMounts).push({ source: resource.path, target: packageMountTarget(resource.path) });
      const directories = prepareExtensionDataDirectories({ id: resource.manifest.id, kind, projectDir: project, agentDir, resourcesDir,
        dataScopes: resource.manifest.dataScopes, installationScope: resource.scope });
      const access = planExtensionDataAccess(directories, "container", project, projectTarget);
      readOnlyMounts.push(...access.readOnlyMounts); writableMounts.push(...access.writableMounts);
    }
  }
  return { readOnlyMounts, writableMounts };
}
