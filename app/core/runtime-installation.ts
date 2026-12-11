import { accessSync, constants, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { authorizeExecutionAsync, previewExecution, resolveExecutionContext } from "./execution-policy.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { runtimeDir } from "./paths.ts";
import type { AuthorizedExecution } from "./security/runner.ts";
import { markManagedRuntimeCatalogInstallation, markManagedRuntimeInstallation } from "./security/managed-resources.ts";
import { readProjectRuntimeSettings } from "./project-settings.ts";
import { runtimeComponent, runtimeComponentDirectory } from "../../resources/extension-runtime/runtime-catalog.mjs";

/** Called only when choosing an install destination, not when reusing a program.
 * A missing directory inherits its nearest existing parent's ability to create it. */
export function installationDirectoryWritable(path: string): boolean {
  let current = resolve(path);
  for (;;) {
    try {
      if (!statSync(current).isDirectory()) throw new Error(`Installation path is not a directory: ${current}`);
      accessSync(current, constants.W_OK | constants.X_OK);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EACCES" || code === "EPERM" || code === "EROFS") return false;
      const parent = dirname(current);
      if (code !== "ENOENT" || parent === current) throw error;
      current = parent;
    }
  }
}

function validRuntimeScope(directory: string) {
  return /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(directory)
    && directory.split("/").every(part => part !== "." && part !== "..");
}

/** Destination selection is a non-consuming policy preview, only on a miss.
 * An ask still goes through the normal approval; an explicit refusal is never
 * caught and retried as a different installation after the user responds. */
export function sharedRuntimeInstallationAvailable(projectDir: string, directories: readonly string[], execution: AuthorizedExecution): boolean {
  const constraints = execution.result.snapshot.effectiveConstraints;
  if (readProjectRuntimeSettings(projectDir).executionMode !== "host-unrestricted"
    || constraints.runner === "container" || constraints.runner === "isolated-strict") return false;
  const principal = execution.request.principal;
  return withSecurityContext({ ...currentSecurityContext(), projectDir, chain: principal.chain,
    constraints: { ...currentSecurityContext()?.constraints,
      readOnly: currentSecurityContext()?.constraints?.readOnly || constraints.readOnly } }, () => directories.every(directory => validRuntimeScope(directory) &&
    previewExecution(markManagedRuntimeInstallation({ projectDir, source: "system", capability: "file-write", operation: "runtime.install",
      resourceKind: "path", resource: join(runtimeDir, directory), chain: principal.chain,
      sessionId: principal.sessionId, taskId: principal.taskId })).effect !== "deny"
      && installationDirectoryWritable(join(runtimeDir, directory))));
}

/** Host maintenance gets a target-specific receipt; it never widens script file access. */
export async function authorizeRuntimeInstallation(projectDir: string, directories: readonly string[],
  execution?: AuthorizedExecution, signal?: AbortSignal): Promise<AuthorizedExecution> {
  if (!directories.length || !directories.every(validRuntimeScope))
    throw new Error("Invalid runtime installation directories");
  const backend = execution?.result.snapshot.effectiveConstraints.runner ?? currentSecurityContext()?.constraints?.runner;
  if (readProjectRuntimeSettings(projectDir).executionMode === "project-isolated" || backend === "isolated-strict" || backend === "container") {
    throw Object.assign(new Error(`隔离项目不能修改宿主共享 runtime（${directories.join("、")}）；运行环境可准备到扩展自己的依赖目录。业务脚本尚未启动。`),
      { code: "RUNTIME_INSTALLATION_REQUIRED", stage: "runtime-install", runtimeDirectories: [...directories] });
  }
  const principal = execution?.request.principal ?? { ...currentSecurityContext(), chain: currentSecurityContext()?.chain ?? [{ kind: "project" as const, id: projectDir }] };
  const callerConstraints = currentSecurityContext()?.constraints;
  const operationNetwork = execution?.result.snapshot.effectiveConstraints.network;
  const network = callerConstraints?.network === "deny" || operationNetwork === "deny" ? "deny"
    : callerConstraints?.network === "proxy" || operationNetwork === "proxy" ? "proxy"
      : operationNetwork ?? callerConstraints?.network;
  // The initiating process's roots describe its execution backend (often a
  // project-only container mount). Shared runtime installation is a separate
  // host operation. Parent roots, read-only ceilings, source denials and
  // network restrictions still apply; host provenance is not an entitlement.
  const context = resolveExecutionContext({ projectDir, chain: principal.chain,
    constraints: { ...callerConstraints,
      readOnly: callerConstraints?.readOnly || execution?.result.snapshot.effectiveConstraints.readOnly,
      ...(network ? { network } : {}) } });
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
  }).catch(error => {
    if (error instanceof Error) {
      // Preserve the original policy error/code while identifying the host
      // preparation stage, including failures in the separate download grant.
      Object.assign(error, { stage: "runtime-install", runtimeDirectories: [...directories] });
      error.message = `运行组件准备失败（${directories.join("、")}）：${error.message}`;
    }
    throw error;
  });
}

/** Approve network access only for origins registered to a built-in component. */
export async function authorizeRuntimeCatalogDownload(projectDir: string, componentId: string,
  execution?: AuthorizedExecution, signal?: AbortSignal): Promise<AuthorizedExecution> {
  const component = runtimeComponent(componentId);
  if (!component) throw new Error("Unknown managed runtime component");
  const parent = currentSecurityContext();
  const principal = execution?.request.principal ?? { ...parent,
    chain: parent?.chain ?? [{ kind: "project" as const, id: projectDir }] };
  const constraints = execution?.result.snapshot.effectiveConstraints ?? parent?.constraints;
  if (constraints?.network === "deny" || constraints?.network === "proxy")
    throw new Error("当前运行环境禁止直接联网下载 runtime 组件");
  const context = resolveExecutionContext({ projectDir, chain: principal.chain, constraints });
  return withSecurityContext({ ...parent, ...context, chain: principal.chain,
    sessionId: principal.sessionId, taskId: principal.taskId, signal: signal ?? parent?.signal }, async () => {
    let authorized: AuthorizedExecution | undefined;
    const matchedRuleIds = new Set(execution?.result.matchedRuleIds ?? []);
    for (const origin of component.origins) {
      authorized = await authorizeExecutionAsync({ projectDir, source: "system", capability: "network-access",
        operation: "runtime.download", resourceKind: "network", resource: origin, networkHost: origin,
        constraints: { network: "allow" }, chain: principal.chain, sessionId: principal.sessionId, taskId: principal.taskId,
        signal, summary: `从 Pinory 登记的官方来源下载运行组件：${origin}` });
      for (const id of authorized.result.matchedRuleIds) matchedRuleIds.add(id);
      if (authorized.result.snapshot.effectiveConstraints.network !== "allow")
        throw new Error(`运行组件下载未获得联网权限：${origin}`);
    }
    if (!authorized) throw new Error("Runtime component has no registered download origin");
    return { ...authorized, result: { ...authorized.result, matchedRuleIds: [...matchedRuleIds] } };
  }).catch(error => {
    if (error instanceof Error) Object.assign(error, { stage: "runtime-install", runtimeComponent: componentId });
    throw error;
  });
}

/** Approve only a component/version/target directory derived by the host catalog. */
export async function authorizeRuntimeCatalogInstallation(projectDir: string, componentId: string, version: string,
  platform: string, arch: string, execution?: AuthorizedExecution, signal?: AbortSignal): Promise<AuthorizedExecution> {
  const directory = runtimeComponentDirectory(componentId, version, platform, arch);
  const parent = currentSecurityContext();
  const principal = execution?.request.principal ?? { ...parent,
    chain: parent?.chain ?? [{ kind: "project" as const, id: projectDir }] };
  const constraints = execution?.result.snapshot.effectiveConstraints ?? parent?.constraints;
  if (constraints?.readOnly) throw new Error("当前调用只允许读取，不能安装共享运行组件");
  const context = resolveExecutionContext({ projectDir, chain: principal.chain,
    constraints: { ...constraints, readOnly: constraints?.readOnly } });
  return withSecurityContext({ ...parent, ...context, chain: principal.chain,
    sessionId: principal.sessionId, taskId: principal.taskId, signal: signal ?? parent?.signal }, async () => {
    const authorization = await authorizeExecutionAsync(markManagedRuntimeCatalogInstallation({
      projectDir, source: "system", capability: "file-write", operation: "runtime.install",
      resourceKind: "path", resource: join(runtimeDir, directory), chain: principal.chain,
      sessionId: principal.sessionId, taskId: principal.taskId, signal,
      summary: `安装白名单运行组件 ${componentId} ${version} 到 ${platform}-${arch}`
    }));
    return { ...authorization, result: { ...authorization.result,
      matchedRuleIds: [...new Set([...(execution?.result.matchedRuleIds ?? []), ...authorization.result.matchedRuleIds])] } };
  }).catch(error => {
    if (error instanceof Error) Object.assign(error, { stage: "runtime-install", runtimeDirectories: [directory] });
    throw error;
  });
}

/** Only fixed host preparation Workers may consume runtime maintenance approval.
 * Keep their original operation/identity/business scope; a file receipt never
 * becomes authority to launch a program or read outside the project. */
export async function authorizeRuntimePreparation(projectDir: string, directories: readonly string[],
  execution: AuthorizedExecution, signal?: AbortSignal): Promise<AuthorizedExecution> {
  const installation = await authorizeRuntimeInstallation(projectDir, directories, execution, signal);
  return { ...execution, result: { ...execution.result,
    matchedRuleIds: [...new Set([...execution.result.matchedRuleIds, ...installation.result.matchedRuleIds])],
    snapshot: { ...execution.result.snapshot, effectiveConstraints: {
      ...execution.result.snapshot.effectiveConstraints,
      network: installation.result.snapshot.effectiveConstraints.network } } } };
}

/** The installer writes only its host-allocated dependency mount. Network access remains separately authorized. */
export async function authorizeDependencyInstallation(projectDir: string, execution: AuthorizedExecution,
  owner: { kind: "app" | "plugin" | "skill"; id: string; networkRequired?: boolean }, signal?: AbortSignal): Promise<AuthorizedExecution> {
  const principal = execution.request.principal;
  const constraints = execution.result.snapshot.effectiveConstraints;
  if (constraints.readOnly) throw new Error("当前调用只允许读取，不能安装扩展运行环境或依赖");
  if (owner.networkRequired !== false && (constraints.network === "deny" || constraints.network === "proxy"))
    throw new Error("当前运行环境禁止直接联网下载扩展依赖");
  const context = resolveExecutionContext({ projectDir, chain: principal.chain, constraints });
  return withSecurityContext({ ...currentSecurityContext(), ...context,
    sessionId: principal.sessionId, taskId: principal.taskId }, async () => {
    const networkAuthorization = owner.networkRequired === false ? undefined : await authorizeExecutionAsync({
      projectDir, source: "system", capability: "network-access", operation: "extension.dependencies.install",
      constraints: { ...constraints, network: "allow" }, chain: principal.chain,
      sessionId: principal.sessionId, taskId: principal.taskId, signal,
      summary: `为 ${owner.kind}「${owner.id}」下载运行环境或锁定依赖，保存到扩展自己的依赖目录`
    });
    const network = networkAuthorization?.result.snapshot.effectiveConstraints.network ?? constraints.network;
    if (networkAuthorization && network !== "allow") throw new Error("扩展依赖安装未获得联网权限");
    return { ...execution, result: { ...execution.result,
      matchedRuleIds: [...new Set([...execution.result.matchedRuleIds,
        ...(networkAuthorization?.result.matchedRuleIds ?? [])])],
      snapshot: { ...execution.result.snapshot,
        effectiveConstraints: { ...constraints, ...(network ? { network } : {}) } }
    } };
  });
}
