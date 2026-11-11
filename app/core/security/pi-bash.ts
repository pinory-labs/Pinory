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
import { findSkillScriptInvocations, type LoadedSkillPackage } from "../skill-runtime.ts";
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
        constraints: { cwd },
        sessionId: options.sessionId,
        signal: execution.signal
      });
      let executedCommand = command;
      let launchAuthorization = authorization;
      const runtimeEnvironment: Record<string, string> = {};
      const runtimeMounts: Array<{ source: string; target: string }> = [];
      const dataMounts: Array<{ source: string; target: string }> = [];
      const replacements: Array<{ start: number; end: number; value: string }> = [];
      let plannedBackend: string | undefined;
      for (const invocation of findSkillScriptInvocations(command, cwd, options.skillPackages?.() ?? [], mappedProject)) {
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
        replacements.push({ start: invocation.interpreter.start, end: invocation.interpreter.end, value: quoteShellExecutable(prepared.executable) });
        replacements.push({ start: invocation.script.start, end: invocation.script.end, value: quoteShellArgument(scriptPath) });
        runtimeMounts.push(...prepared.readOnlyMounts);
        dataMounts.push(...prepared.writableMounts);
        Object.assign(runtimeEnvironment, prepared.env);
        const allowedEnvironment = [...new Set([...(prepared.constraints.allowedEnvironment ?? []), ...Object.keys(prepared.env)])];
        launchAuthorization = { ...prepared.authorization, result: { ...prepared.authorization.result,
          snapshot: { ...prepared.authorization.result.snapshot, effectiveConstraints: { ...prepared.constraints, allowedEnvironment } } } };
      }
      for (const replacement of replacements.sort((a, b) => b.start - a.start))
        executedCommand = executedCommand.slice(0, replacement.start) + replacement.value + executedCommand.slice(replacement.end);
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
        const request = { executable: executedCommand, cwd, shell: true as const };
        const result = await runner.run({
          ...request,
          readOnlyMounts: [...mounts, ...runtimeMounts],
          writableMounts: dataMounts,
          mapReadOnlyPaths: true,
          principal: launchAuthorization.request.principal,
          authorization: launchAuthorization,
          env: Object.fromEntries(Object.entries({ ...createPinoryEnvironment(execution.env), ...runtimeEnvironment })
            .filter((entry): entry is [string, string] => entry[1] !== undefined)),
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

function quoteShellArgument(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function quoteShellExecutable(value: string): string {
  return quoteShellArgument(value);
}

export function createPinoryBashToolDefinition(cwd: string, options: Omit<Parameters<typeof createPinoryBashOperations>[0], "projectDir"> & { projectDir: string }) {
  return createBashToolDefinition(cwd, { operations: createPinoryBashOperations(options) });
}
