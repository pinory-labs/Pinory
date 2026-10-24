import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { resolveExtensionDataDirectories, type ExtensionDataDirectories, type ExtensionDataOptions, type ExtensionKind } from "./extension-data.ts";

/** Native extensions use the host context; managed processes use host-injected paths. */
export function getExtensionDataDirectories(id: string, projectDir = process.env.PINORY_PROJECT_DIR || process.cwd(), kind: ExtensionKind = "plugin",
  standalone: Pick<ExtensionDataOptions, "agentDir" | "resourcesDir" | "dataScopes" | "installationScope"> = {}): ExtensionDataDirectories {
  const registry = globalThis.__pinoryExtensionHostApi;
  if (registry && kind !== "skill") return registry.get({ extensionId: id, cwd: projectDir, extensionKind: kind }).data;
  if (process.env.PINORY_EXTENSION_ID !== undefined) {
    // A host-managed config worker may have no mounted project root; its working directory is the only local context.
    const injectedProject = process.env.PINORY_PROJECT_DIR || process.cwd();
    if (process.env.PINORY_EXTENSION_ID !== id || process.env.PINORY_EXTENSION_KIND !== kind
      || resolve(projectDir) !== resolve(injectedProject)) {
      throw new Error("Extension data context belongs to another extension or project");
    }
    return Object.freeze(Object.fromEntries([
      ["default", process.env.PINORY_DATA_DIR], ["project", process.env.PINORY_PROJECT_DATA_DIR],
      ["global", process.env.PINORY_GLOBAL_DATA_DIR], ["system", process.env.PINORY_SYSTEM_DATA_DIR],
      ["globalDefaults", process.env.PINORY_GLOBAL_DEFAULTS_DIR], ["systemDefaults", process.env.PINORY_SYSTEM_DEFAULTS_DIR]
    ].filter(([, value]) => Boolean(value))));
  }
  // Standalone tools/tests can explicitly supply their owner and declaration.
  // Without a host, the safe default remains project data only.
  return resolveExtensionDataDirectories({ ...standalone, id, kind, projectDir,
    agentDir: standalone.agentDir ?? process.env.PINORY_AGENT_DIR ?? join(process.env.PINORY_HOME ?? homedir(), ".pi") });
}
