import { join } from "node:path";
import { authorizeExecutionAsync, resolveExecutionContext } from "./execution-policy.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { runtimeDir } from "./paths.ts";
import type { AuthorizedExecution } from "./security/runner.ts";
import { markManagedRuntimeInstallation } from "./security/managed-resources.ts";

/** Installation is an ordinary directory write, never an entitlement of execution. */
export async function authorizeRuntimeInstallation(projectDir: string, directories: readonly string[],
  execution?: AuthorizedExecution, signal?: AbortSignal): Promise<AuthorizedExecution> {
  if (!directories.length || directories.some(directory => !/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(directory)
    || directory.split("/").some(part => !part || part === "." || part === "..")))
    throw new Error("Invalid runtime installation directories");
  const principal = execution?.request.principal ?? { ...currentSecurityContext(), chain: currentSecurityContext()?.chain ?? [{ kind: "project" as const, id: projectDir }] };
  const callerConstraints = currentSecurityContext()?.constraints;
  const operationNetwork = execution?.result.snapshot.effectiveConstraints.network;
  const network = callerConstraints?.network === "deny" || operationNetwork === "deny" ? "deny"
    : callerConstraints?.network === "proxy" || operationNetwork === "proxy" ? "proxy"
      : operationNetwork ?? callerConstraints?.network;
  // The initiating process's roots describe its execution backend (often a
  // project-only container mount). Shared runtime installation is a separate
  // host operation, so only ambient caller bounds and network restrictions
  // carry across; the project's directory restriction is checked again below.
  const context = resolveExecutionContext({ projectDir, chain: principal.chain,
    constraints: { ...callerConstraints, ...(network ? { network } : {}) } });
  return withSecurityContext({ ...currentSecurityContext(), ...context,
    chain: principal.chain, sessionId: principal.sessionId, taskId: principal.taskId }, async () => {
    let installation: AuthorizedExecution | undefined;
    const matchedRuleIds = new Set(execution?.result.matchedRuleIds ?? []);
    for (const directory of directories) {
      installation = await authorizeExecutionAsync(markManagedRuntimeInstallation({
        projectDir, source: "system", capability: "file-write", operation: "runtime.install",
        resourceKind: "path", resource: join(runtimeDir, directory), chain: principal.chain,
        sessionId: principal.sessionId, taskId: principal.taskId, signal,
        summary: "安装或更新共享运行组件，需要目标目录的写入权限"
      }));
      for (const id of installation.result.matchedRuleIds) matchedRuleIds.add(id);
    }
    if (context.constraints?.network === "deny" || context.constraints?.network === "proxy")
      throw new Error("当前运行环境禁止直接联网下载 runtime 组件");
    // The download runs in the preparation Worker after this authorization is
    // returned. Carry the approved network mode into that short-lived
    // preparation authorization; otherwise the host may approve the download
    // while the isolated Worker still starts with its original network
    // restriction and fails before the runtime can be installed.
    const download = await authorizeExecutionAsync({ projectDir, source: "system", capability: "network-access",
      operation: "runtime.download", constraints: { network: "allow" },
      chain: principal.chain, sessionId: principal.sessionId, taskId: principal.taskId, signal });
    for (const id of download.result.matchedRuleIds) matchedRuleIds.add(id);
    const network = download.result.snapshot.effectiveConstraints.network;
    return { ...installation!, result: { ...installation!.result, matchedRuleIds: [...matchedRuleIds],
      snapshot: { ...installation!.result.snapshot,
        effectiveConstraints: { ...installation!.result.snapshot.effectiveConstraints, ...(network ? { network } : {}) } } } };
  });
}

/** Dependency downloads write only the extension's assigned data, but still need network authorization. */
export async function authorizeDependencyInstallation(projectDir: string, execution: AuthorizedExecution,
  owner: { kind: "app" | "plugin" | "skill"; id: string }, signal?: AbortSignal): Promise<AuthorizedExecution> {
  const principal = execution.request.principal;
  const constraints = execution.result.snapshot.effectiveConstraints;
  if (constraints.network === "deny" || constraints.network === "proxy")
    throw new Error("当前运行环境禁止直接联网下载扩展依赖");
  const context = resolveExecutionContext({ projectDir, chain: principal.chain, constraints });
  return withSecurityContext({ ...currentSecurityContext(), ...context,
    sessionId: principal.sessionId, taskId: principal.taskId }, async () => authorizeExecutionAsync({
    projectDir,
    source: "system",
    capability: "network-access",
    operation: "extension.dependencies.install",
    constraints: { ...constraints, network: "allow" },
    chain: principal.chain,
    sessionId: principal.sessionId,
    taskId: principal.taskId,
    signal,
    summary: `首次下载并安装 ${owner.kind}「${owner.id}」声明的锁定依赖`
  }).then(networkAuthorization => {
    const networkConstraints = networkAuthorization.result.snapshot.effectiveConstraints;
    if (networkConstraints.network !== "allow") throw new Error("扩展依赖安装未获得联网权限");
    return { ...execution, result: { ...execution.result,
      matchedRuleIds: [...new Set([...execution.result.matchedRuleIds, ...networkAuthorization.result.matchedRuleIds])],
      snapshot: { ...execution.result.snapshot,
        effectiveConstraints: { ...constraints, network: networkConstraints.network } }
    } };
  }));
}
