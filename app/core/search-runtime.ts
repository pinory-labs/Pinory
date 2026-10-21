import { createGrepToolDefinition, createFindToolDefinition } from "@earendil-works/pi-coding-agent";
import { resolveSearchRuntime } from "../../resources/extension-runtime/runtime-manager.mjs";
import { resolveRuntimeLayout } from "../../resources/extension-runtime/runtime-environment.mjs";
import { applyPinoryEnvironment, createPinoryEnvironment } from "./runtime-env.ts";
import { projectRoot } from "./paths.ts";

export function createManagedSearchTools(cwd: string) {
  return ([ ["rg", createGrepToolDefinition(cwd)], ["fd", createFindToolDefinition(cwd)] ] as const).map(([tool, definition]) => {
    const execute = definition.execute;
    return { ...definition, executionMode: "parallel" as const, async execute(...args: Parameters<typeof execute>) {
      await resolveSearchRuntime({ tool, layout: resolveRuntimeLayout(projectRoot), env: createPinoryEnvironment() });
      applyPinoryEnvironment();
      return (execute as (...values: Parameters<typeof execute>) => ReturnType<typeof execute>)(...args);
    } };
  });
}
