import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentDir, buildDir, docsDir, resourcesDir, runtimeDir } from "../../paths.ts";
import { discoverExtensionResources } from "../../extension-discovery.ts";
import { prepareExtensionDataDirectories } from "../../../../resources/extension-runtime/extension-data.ts";
import { planExtensionDataAccess } from "../directory-access.ts";
import { packageMountTarget } from "./mount-identity.ts";
import { planAgentConfigMounts } from "./agent-config-mounts.ts";
import { extensionSdkMounts } from "./sdk-mounts.ts";
import type { SandboxMount } from "./types.ts";
import type { ExecutionConstraints } from "../types.ts";

/** One trusted project view. Ownership folders organize data; they are not inner sandboxes. */
export function projectEnvironmentMounts(project: string, constraints: ExecutionConstraints = {}, projectTarget = "/workspace") {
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
