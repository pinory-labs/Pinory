import { createGrepToolDefinition, createFindToolDefinition } from "@earendil-works/pi-coding-agent";
import { resolveSearchRuntime, RuntimeInstallationRequiredError } from "../../resources/extension-runtime/runtime-manager.mjs";
import { authorizeRuntimeInstallation } from "./runtime-installation.ts";
import { resolveRuntimeLayout } from "../../resources/extension-runtime/runtime-environment.mjs";
import { applyPinoryEnvironment, createPinoryEnvironment } from "./runtime-env.ts";
import { projectRoot } from "./paths.ts";
import { agentResources, markAgentResourceRead } from "./agent-resources.ts";
import { previewExecution } from "./execution-policy.ts";

export function createManagedSearchTools(cwd: string, options: { agentDir?: string; skillFiles?: () => readonly string[] } = {}) {
  return ([ ["rg", createGrepToolDefinition(cwd)], ["fd", createFindToolDefinition(cwd)] ] as const).map(([tool, definition]) => {
    const execute = definition.execute;
    return { ...definition, executionMode: "parallel" as const, async execute(...args: Parameters<typeof execute>) {
      const preparation = { tool, layout: resolveRuntimeLayout(projectRoot), env: createPinoryEnvironment() };
      try { await resolveSearchRuntime(preparation); }
      catch (error) {
        if (!(error instanceof RuntimeInstallationRequiredError)) throw error;
        await authorizeRuntimeInstallation(cwd, ["tools"]);
        await resolveSearchRuntime({ ...preparation, allowInstall: true });
      }
      applyPinoryEnvironment();
      if (tool === "rg") {
        const resources = agentResources(options.skillFiles?.() ?? [], { agentDir: options.agentDir, projectDir: cwd });
        const checked = new Map<string, boolean>();
        const filtered = createGrepToolDefinition(cwd, { filterPath(path) {
          if (!checked.has(path)) checked.set(path, previewExecution(markAgentResourceRead({
            projectDir: cwd, capability: "file-read", source: "pi", operation: "read", resource: path
          }, resources)).effect === "allow");
          return checked.get(path)!;
        } });
        return (filtered.execute as (...values: Parameters<typeof execute>) => ReturnType<typeof execute>)(...args);
      }
      return (execute as (...values: Parameters<typeof execute>) => ReturnType<typeof execute>)(...args);
    } };
  });
}
