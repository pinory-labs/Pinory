import { pathKey } from "./path-utils.ts";
import type { SecurityExecutionContext } from "./security/context.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { authorizeExecutionAsync } from "./execution-policy.ts";
import { builtinChain, isBundledInstallation, markBuiltin } from "./builtin-trust.ts";
import { getRunnerCapabilities, resolveBackend, RunnerUnavailableError, type AuthorizedExecution, type RunnerBackend } from "./security/runner.ts";
import { findExtensionResource } from "./extension-index.ts";
import { agentDir } from "./paths.ts";
import { readProjectRuntimeSettings } from "./project-settings.ts";
import { getSecurityRuntime } from "./security/runtime.ts";

type ManagedExtensionWorker = {
  projectDir: string;
  packagePath: string;
  extensionId: string;
  extensionKind: ExtensionKind;
  context: SecurityExecutionContext;
  boundary?: { dataScopes?: Array<"project" | "global" | "system"> };
};

/** Authorize a package Worker before any extension code is imported. */
export async function authorizeManagedExtensionWorker(operation: ManagedExtensionWorker): Promise<AuthorizedExecution> {
  const settings = readProjectRuntimeSettings(operation.projectDir);
  const policyRunner = getSecurityRuntime(operation.projectDir).broker.getPolicy().runner?.defaultBackend;
  const strictRequired = settings.executionMode === "project-isolated" || policyRunner === "isolated-strict";
  const requestedRunner = strictRequired
    ? "isolated-strict"
    : operation.context.constraints?.runner ?? policyRunner;
  if (requestedRunner) {
    const constraints = {
      ...(operation.context.constraints ?? {}),
      cwd: operation.context.constraints?.cwd ?? operation.projectDir,
      ...(strictRequired ? { runner: "isolated-strict" as const } : {})
    };
    let backend: RunnerBackend;
    try { backend = resolveBackend(requestedRunner, constraints, constraints.cwd); }
    catch (error) {
      if (error instanceof RunnerUnavailableError) throw new Error("Extension isolation policy is unavailable: " + error.message, { cause: error });
      throw error;
    }
    const capability = getRunnerCapabilities().find(item => item.backend === backend);
    if (!capability?.available) throw new Error("Extension isolation policy is unavailable: " + (capability?.reason ?? backend));
  }
  const resource = findExtensionResource({ cwd: operation.projectDir, agentDir, kind: operation.extensionKind, id: operation.extensionId });
  if (!resource || resource.error || pathKey(resource.path) !== pathKey(operation.packagePath)) throw new Error("Extension is unavailable for managed execution");
  const chain = [...(operation.context.chain ?? [
    { kind: "project" as const, id: operation.projectDir },
    { kind: "runtime" as const, id: "pinory-runtime", label: "Pinory / Agent" }
  ])];
  if (chain.at(-1)?.kind !== operation.extensionKind || chain.at(-1)?.id !== operation.extensionId) {
    chain.push({ kind: operation.extensionKind, id: operation.extensionId, label: resource.manifest.name });
  }
  const request: Parameters<typeof authorizeExecutionAsync>[0] = {
    projectDir: operation.projectDir,
    capability: operation.extensionKind === "app" ? "app-run" : "plugin-run",
    source: "system",
    operation: "service.start",
    resourceKind: operation.extensionKind,
    resource: operation.extensionId + ":package-handlers",
    summary: "运行已启用" + (operation.extensionKind === "app" ? "应用" : "插件") + "的处理器",
    background: true,
    enabledPluginServiceStart: true,
    chain,
    sessionId: operation.context.sessionId,
    taskId: operation.context.taskId,
    parentRequestId: operation.context.parentRequestId,
    extensionId: operation.extensionId,
    extensionKind: operation.extensionKind,
    extensionDataScopes: operation.boundary?.dataScopes ?? resource.manifest.dataScopes,
    extensionInstallationScope: resource.scope,
    extensionAgentDir: agentDir,
    constraints: { ...(operation.context.constraints ?? {}), cwd: operation.context.constraints?.cwd ?? operation.projectDir }
  };
  const trusted = resource.scope === "system" && isBundledInstallation(resource.kind, resource.manifest.id, resource.path)
    && builtinChain(chain, (kind, id) => findExtensionResource({ cwd: operation.projectDir, agentDir, kind, id })?.path);
  return await authorizeExecutionAsync(trusted ? markBuiltin(request) : request);
}
