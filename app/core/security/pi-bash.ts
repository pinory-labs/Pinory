import {
  createBashToolDefinition,
  createPowerShellToolDefinition,
  type BashOperations
} from "@earendil-works/pi-coding-agent";
import { authorizeExecutionAsync } from "../execution-policy.ts";
import { getSecurityRuntime } from "./runtime.ts";
import { ExecutionRunner } from "./runner.ts";
import { createPinoryEnvironment } from "../runtime-env.ts";
import { agentResourceMount, agentResources, findAgentResource } from "../agent-resources.ts";
import { agentCommandResourcePaths } from "../command-paths.ts";
import { assertCommandInsideProjectDirectory, isDirectoryRestrictionEnabled } from "../directory-guard.ts";

export type PinoryShellKind = "bash" | "powershell";

export function createPinoryBashOperations(options: {
  projectDir: string;
  sessionId?: string;
  source: "pi" | "rpc";
  shell?: PinoryShellKind;
  agentDir?: string;
  skillFiles?: () => readonly string[];
}): BashOperations {
  const shell = options.shell ?? "bash";
  return {
    exec: async (command, cwd, execution) => {
      const resources = agentResources(options.skillFiles?.() ?? [], { agentDir: options.agentDir, projectDir: options.projectDir });
      if (isDirectoryRestrictionEnabled(options.projectDir)) assertCommandInsideProjectDirectory(options.projectDir, command, resources);
      const mounts = [...new Map(agentCommandResourcePaths(command, cwd, resources).map(({ path }) => {
        const resource = findAgentResource(resources, path, cwd)!;
        return [resource.path, agentResourceMount(resource)] as const;
      })).values()];
      const authorization = await authorizeExecutionAsync({
        projectDir: options.projectDir,
        capability: "command-execute",
        source: options.source,
        operation: shell,
        command,
        sessionId: options.sessionId,
        signal: execution.signal
      });
      const runner = new ExecutionRunner(getSecurityRuntime(options.projectDir).broker);
      const controller = new AbortController();
      let timedOut = false;
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      const abortFromCaller = () => controller.abort();
      if (execution.signal) {
        if (execution.signal.aborted) controller.abort();
        else execution.signal.addEventListener("abort", abortFromCaller, { once: true });
      }
      if (execution.timeout !== undefined && execution.timeout > 0) {
        timeoutHandle = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, execution.timeout * 1000);
      }
      try {
        const request = shell === "powershell"
          ? powershellRequest(command, cwd)
          : { executable: command, cwd, shell: true as const };
        const result = await runner.run({
          ...request,
          readOnlyMounts: mounts,
          mapReadOnlyPaths: true,
          principal: authorization.request.principal,
          authorization,
          env: Object.fromEntries(Object.entries(createPinoryEnvironment(execution.env)).filter((entry): entry is [string, string] => entry[1] !== undefined)),
          signal: controller.signal,
          onData: execution.onData
        });
        if (execution.signal?.aborted) throw new Error("aborted");
        if (timedOut) throw new Error(`timeout:${execution.timeout}`);
        return { exitCode: result.code };
      } finally {
        if (timeoutHandle) clearTimeout(timeoutHandle);
        execution.signal?.removeEventListener("abort", abortFromCaller);
      }
    }
  };
}

export function createPinoryBashToolDefinition(cwd: string, options: Omit<Parameters<typeof createPinoryBashOperations>[0], "projectDir"> & { projectDir: string }) {
  return createBashToolDefinition(cwd, { operations: createPinoryBashOperations({ ...options, shell: "bash" }) });
}

export function createPinoryPowerShellToolDefinition(cwd: string, options: Omit<Parameters<typeof createPinoryBashOperations>[0], "projectDir"> & { projectDir: string }) {
  return createPowerShellToolDefinition(cwd, { operations: createPinoryBashOperations({ ...options, shell: "powershell" }) });
}

function powershellRequest(command: string, cwd: string) {
  if (process.platform === "win32") {
    return {
      executable: "powershell.exe",
      arguments: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command],
      cwd,
      shell: false as const
    };
  }
  return { executable: "sh", arguments: ["-c", command], cwd, shell: false as const };
}
