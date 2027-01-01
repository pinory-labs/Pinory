import {
  createBashToolDefinition,
  type BashOperations
} from "@earendil-works/pi-coding-agent";
import { join, isAbsolute } from "node:path";
import { authorizeExecutionAsync } from "../execution-policy.ts";
import { getSecurityRuntime } from "./runtime.ts";
import { ExecutionRunner } from "./runner.ts";
import { createPinoryEnvironment } from "../runtime-env.ts";
import { agentResourceMount, agentResources, findAgentResource } from "../agent-resources.ts";
import { agentCommandResourcePaths } from "../command-paths.ts";
import { isDirectoryRestrictionEnabled } from "../directory-guard.ts";
import { prepareSkillShellCommand, type LoadedSkillPackage } from "../skill-runtime.ts";
import { prepareExtensionCommand } from "../extension-environment.ts";
export function createPinoryBashOperations(options: {
  projectDir: string;
  sessionId?: string;
  source: "pi" | "rpc";
  agentDir?: string;
  skillFiles?: () => readonly string[];
  skillPackages?: () => readonly LoadedSkillPackage[];
}): BashOperations {
  return {
    exec: async (command, cwd, execution) => {
      if (execution.timeout !== undefined && (!Number.isFinite(execution.timeout) || execution.timeout <= 0))
        throw new Error("Command timeout must be a positive number of seconds");
      const timeoutMs = execution.timeout === undefined ? undefined : Math.max(1, Math.ceil(execution.timeout * 1000));
      const resources = agentResources(options.skillFiles?.() ?? [], { agentDir: options.agentDir, projectDir: options.projectDir });
      const mappedProject = isDirectoryRestrictionEnabled(options.projectDir) ? options.projectDir : undefined;
      const mounts = [...new Map(agentCommandResourcePaths(command, cwd, resources, mappedProject).map(({ path }) => {
        const resource = findAgentResource(resources, path, cwd)!;
        return [resource.path, agentResourceMount(resource, options.projectDir)] as const;
      })).values()];
      const authorization = await authorizeExecutionAsync({
        projectDir: options.projectDir,
        capability: "command-execute",
        source: options.source,
        operation: "bash",
        command,
        constraints: { cwd, timeoutMs },
        sessionId: options.sessionId,
        signal: execution.signal
      });
      const allowedTimeout = authorization.result.snapshot.effectiveConstraints.timeoutMs;
      if (timeoutMs !== undefined && allowedTimeout !== undefined && timeoutMs > allowedTimeout)
        throw new Error(`Requested command timeout exceeds the allowed limit (${allowedTimeout / 1000} seconds).`);
      let launchAuthorization = authorization;
      const runtimeEnvironment: Record<string, string> = {};
      const runtimeMounts: Array<{ source: string; target: string }> = [];
      const dependencyUses: Array<import("../extension-dependency-lifecycle.ts").DependencyUse> = [];
      const dataMounts: Array<{ source: string; target: string }> = [];
      let plannedBackend: string | undefined;
      const executedCommand = await prepareSkillShellCommand(command, cwd, options.skillPackages?.() ?? [], async invocation => {
        const prepared = await prepareExtensionCommand({
          projectDir: options.projectDir,
          extensionId: invocation.skillId,
          extensionKind: "skill",
          packageRoot: invocation.skillRoot,
          command: invocation.interpreter.value,
          args: [invocation.scriptRelativePath],
          cwd,
          environment: invocation.environment,
          authorization,
          signal: execution.signal
        });
        const preparedScript = prepared.args?.[0];
        if (!preparedScript) throw new Error(`No script path returned for Skill ${invocation.skillId}`);
        if (plannedBackend && plannedBackend !== prepared.backend)
          throw new Error("Skill runtimes resolved to different execution environments; rerun the command so one backend handles it consistently");
        plannedBackend = prepared.backend;
        const scriptPath = invocation.environment.language === "node" && invocation.environment.dependencies
          ? preparedScript
          : isAbsolute(preparedScript) || preparedScript.startsWith("/") ? preparedScript : join(invocation.skillRoot, preparedScript);
        runtimeMounts.push(...prepared.readOnlyMounts);
        dependencyUses.push(...(prepared.dependencyUses ?? []));
        dataMounts.push(...prepared.writableMounts);
        Object.assign(runtimeEnvironment, prepared.env);
        const allowedEnvironment = [...new Set([...(prepared.constraints.allowedEnvironment ?? []), ...Object.keys(prepared.env)])];
        launchAuthorization = { ...prepared.authorization, result: { ...prepared.authorization.result,
          snapshot: { ...prepared.authorization.result.snapshot, effectiveConstraints: { ...prepared.constraints, allowedEnvironment } } } };
        return { executable: prepared.executable, script: scriptPath };
      }, mappedProject);
      const runner = new ExecutionRunner(getSecurityRuntime(options.projectDir).broker);
      const result = await runner.run({
          executable: executedCommand, cwd, shell: true,
          readOnlyMounts: [...mounts, ...runtimeMounts],
          writableMounts: dataMounts,
          dependencyUses,
          mapReadOnlyPaths: true,
          principal: launchAuthorization.request.principal,
          authorization: launchAuthorization,
          env: Object.fromEntries(Object.entries({ ...createPinoryEnvironment(execution.env), ...runtimeEnvironment })
            .filter((entry): entry is [string, string] => entry[1] !== undefined)),
          signal: execution.signal,
          onData: execution.onData
      });
      if (execution.signal?.aborted) throw new Error("aborted");
      if (result.timedOut) throw new Error(`timeout:${result.timeoutMs / 1000}`);
      return { exitCode: result.code };
    }
  };
}

export function createPinoryBashToolDefinition(cwd: string, options: Omit<Parameters<typeof createPinoryBashOperations>[0], "projectDir"> & { projectDir: string }) {
  return createBashToolDefinition(cwd, { operations: createPinoryBashOperations(options) });
}
