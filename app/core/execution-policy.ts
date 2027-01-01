import { extensionDataPath, resolveExtensionDataDirectories } from "../../resources/extension-runtime/extension-data.ts";
import { resolve } from "node:path";
import { isSameOrInsideDirectory } from "./path-utils.ts";
import { recordExecutionAudit } from "./execution-audit.ts";
import { readProjectRuntimeSettings, type ProjectRuntimeSettings } from "./project-settings.ts";
import { createProjectPrincipal } from "./security/project-principal.ts";
import { evaluateCapabilityRequest, findDangerousCommandReason as findSecurityDangerousCommandReason } from "./security/policy.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { agentDir, resourcesDir, runtimeDir } from "./paths.ts";
import { projectRelativeDisplayPath, scopedDisplayPath } from "./project-display-path.ts";
import { redactSecurityText } from "./security/audit.ts";
import type { Capability, CapabilityRequest, ResourceSelector, ExecutionConstraints } from "./security/types.ts";
import type { AuthorizedExecution } from "./security/runner.ts";
import { type ExtensionDataScope, type ExtensionInstallationScope } from "../shared/extension-scope.ts";
import { canAccessExecutionDirectory, canUseExecutionCwd, extensionStorageAccess, storageRootWithoutLinks } from "./security/directory-access.ts";
import { isBuiltin, markBuiltin } from "./builtin-trust.ts";
import { isScopedServiceRead, markScopedServiceRead } from "./security/scoped-service-read.ts";
import { projectBusinessRoots, workspaceAccess } from "./workspace-access.ts";
import { nativeCanonicalPath, pathInside } from "./security/resources.ts";
import { checkCollaborationContext } from "./collaboration-context.ts";
import { agentResourceReadPath, copyAgentResourceRead } from "./agent-resources.ts";
import { markInstalledPackageRead, installedPackageReadPath, installedExtensionPackagePath, copyInstalledPackageRead, verifiedExtensionPackage } from "./extension-code.ts";
import { isStrictSandbox } from "./security/sandbox/registry.ts";
import { isManagedRuntimeCatalogInstallation, isManagedRuntimeInstallation, markManagedRuntimeCatalogInstallation,
  markManagedRuntimeInstallation } from "./security/managed-resources.ts";
import { isProjectConfigPath, projectConfigAllowed, projectConfigWriteIssue } from "./security/project-config.ts";
import { readSourcePermissions } from "./security/source-permissions.ts";
import { copyExecutionFile, executionFileBinding } from "./security/execution-file-resource.ts";
import { isHostPrivatePath } from "./security/host-private-files.ts";
import { currentRequestIdentity } from './request-identity.ts';

export type { ApprovalMode } from "../shared/permission-categories.ts";
export { EXECUTION_CAPABILITIES, isExecutionCapability } from "../shared/execution-capabilities.ts";
export type { ExecutionCapability } from "../shared/execution-capabilities.ts";
import type { ExecutionCapability } from "../shared/execution-capabilities.ts";
export type ExecutionSource = "pi" | "rpc" | "mcp" | "plugin" | "app" | "codemode" | "task" | "system";

export type ExecutionRequest = {
  projectDir: string;
  capability: ExecutionCapability | "resource-uninstall";
  source: ExecutionSource;
  operation?: string;
  resource?: string;
  resourceKind?: import("./security/types.ts").ResourceSelector["kind"];
  command?: string;
  networkHost?: string;
  background?: boolean;
  /** Set only by the supervisor after checking that this extension service is enabled.
   * This exempts its lifecycle start, never its subsequent background operations. */
  enabledPluginServiceStart?: boolean;
  usesSecret?: boolean;
  sessionId?: string;
  taskId?: string;
  parentRequestId?: string;
  /** Human-readable context shown when a host capability needs confirmation. */
  summary?: string;
  chain?: import("./security/types.ts").PrincipalRef[];
  signal?: AbortSignal;
  /** Human response deadline, independent of operation execution time. null waits until cancelled. */
  waitTimeoutMs?: number | null;
  constraints?: ExecutionConstraints;
  /** Stable package/App/Skill identity used to derive its private data root. */
  extensionId?: string;
  extensionKind?: "app" | "plugin" | "skill";
  extensionDataScopes?: ExtensionDataScope[];
  extensionInstallationScope?: ExtensionInstallationScope;
  /** Host-resolved owner of global extension data. */
  extensionAgentDir?: string;
  /** Host-resolved private data root. */
  directoryRoot?: string;
};

export type ExecutionDecision = { effect: "allow" | "deny" | "ask"; reason?: string };

type ExecutionContextRequest = Pick<ExecutionRequest,
  "projectDir" | "constraints" | "chain" | "background" | "parentRequestId" | "signal" |
  "extensionId" | "extensionKind" | "extensionDataScopes" | "extensionInstallationScope" | "extensionAgentDir" | "directoryRoot"> &
  { source?: ExecutionSource };

export class ExecutionPolicyError extends Error {
  readonly code = "PINORY_EXECUTION_POLICY_DENIED";
  readonly decision: ExecutionDecision;
  readonly request: ExecutionRequest;
  readonly details: { operation: string; capability: string; target?: string; cwd?: string; allowedRoots?: string[] };

  constructor(decision: ExecutionDecision, request: ExecutionRequest) {
    const details = executionDenialDetails(request);
    const context = [`操作：${details.operation}`, ...(details.target ? [`目标：${details.target}`] : []),
      ...(details.cwd ? [`工作目录：${details.cwd}`] : []),
      ...(details.allowedRoots ? [`文件范围：${details.allowedRoots.join("、") || "无"}`] : [])].join("；");
    super((decision.effect === "ask"
      ? `此操作需要权限确认：${decision.reason ?? request.capability}`
      : `此操作被 Pinory 安全策略阻止：${decision.reason ?? request.capability}`) + `\n${context}`);
    this.name = "ExecutionPolicyError";
    this.decision = decision;
    this.request = request;
    this.details = details;
  }
}

/** Failure-only, bounded context. Never echo commands, credentials or host-private paths. */
function executionDenialDetails(request: ExecutionRequest) {
  const location = (value: string) => {
    const path = resolve(request.projectDir, value);
    if (isHostPrivatePath(path)) return "宿主受保护数据";
    const runtime = projectRelativeDisplayPath(path, runtimeDir);
    const label = runtime !== undefined ? `Pinory 运行组件/${runtime}`
      : scopedDisplayPath(path, request.projectDir, request.constraints?.unrestrictedLocalAgent !== true);
    return redactSecurityText(label).replace(/[\r\n\x00-\x1f]/g, " ").slice(0, 300);
  };
  return { operation: String(request.operation ?? request.capability).slice(0, 100), capability: request.capability,
    ...(request.resource && (!request.resourceKind || request.resourceKind === "path") ? { target: location(request.resource) } : {}),
    ...(request.constraints?.cwd ? { cwd: location(request.constraints.cwd) } : {}),
    ...(request.constraints?.roots ? { allowedRoots: request.constraints.roots.slice(0, 8).map(location) } : {}) };
}

export function evaluateExecutionRequest(
  request: ExecutionRequest,
  settings: ProjectRuntimeSettings = readProjectRuntimeSettings(request.projectDir)
): ExecutionDecision {
  return evaluateRequest(request, settings);
}

/** Advisory file capabilities for one synchronous response. Actual operations
 * always resolve and authorize again; no filesystem or policy result survives the batch. */
export function inspectExecutionFiles(
  requests: readonly (ExecutionRequest | undefined)[], settings: ProjectRuntimeSettings
) {
  const denied = { canRead: false, canWrite: false, canDelete: false };
  const project = requests.find(request => request)?.projectDir;
  if (!project) return requests.map(() => denied);
  const paths = new Map<string, string>(), unlinked = new Map<string, boolean>();
  const readPath = (path: string, base?: string) => {
    const absolute = resolve(base ?? process.cwd(), path);
    let result = paths.get(absolute);
    if (result === undefined) paths.set(absolute, result = nativeCanonicalPath(absolute));
    return result;
  };
  const withoutLinks = (path: string) => {
    let result = unlinked.get(path);
    if (result === undefined) unlinked.set(path, result = storageRootWithoutLinks(path));
    return result;
  };
  let permissions: ReturnType<typeof readSourcePermissions> | undefined;
  let roots: string[] | undefined;
  const scope = {
    readPath, withoutLinks,
    permissions: () => permissions ??= readSourcePermissions(project),
    roots: () => roots ??= projectBusinessRoots(project)
  };
  const allowed = (request: ExecutionRequest) =>
    evaluateRequest(bindExecutionContext(request), settings, scope).effect !== "deny";
  return requests.map(request => {
    if (!request?.resource || request.projectDir !== project || request.resourceKind !== "path") return denied;
    try {
      const canRead = allowed({ ...request, capability: "file-read" });
      const canWrite = canRead && allowed({ ...request, capability: "file-write" });
      const canDelete = canWrite && resolve(request.resource) !== resolve(project)
        && resolve(request.resource, "..") !== resolve(request.resource)
        && allowed({ ...request, capability: "file-write", operation: "workspace.delete" });
      return { canRead, canWrite, canDelete };
    } catch { return denied; }
  });
}

type FileInspectionScope = {
  readPath: typeof nativeCanonicalPath;
  withoutLinks: typeof storageRootWithoutLinks;
  permissions(): ReturnType<typeof readSourcePermissions>;
  roots(): string[];
};

function evaluateRequest(request: ExecutionRequest, settings: ProjectRuntimeSettings, scope?: FileInspectionScope): ExecutionDecision {
  checkCollaborationContext(currentSecurityContext());
  request = applyStorageBoundary(request, settings, scope);
  if (request.resourceKind === "execution-path" && (settings.executionMode !== "project-isolated"
    || !["file-read", "file-write"].includes(request.capability) || !executionFileBinding(request)))
    return { effect: "deny", reason: "执行环境文件引用无效或超出调用方权限" };
  if (request.constraints?.readOnly && !["file-read"].includes(request.capability)) {
    return { effect: "deny", reason: "本次协作只允许读取资料，不能修改、执行代码或调用未经验证的工具" };
  }
  if (request.resourceKind === "command" || request.command) {
    const cwd = request.constraints?.cwd ?? request.projectDir;
    if (!canUseExecutionCwd(request.constraints ?? {}, cwd, request.projectDir)) {
      return { effect: "deny", reason: "命令工作目录超出扩展获得的目录范围" };
    }
  }
  if (request.command && request.constraints?.unrestrictedLocalAgent !== true && isSystemResourceWriteCommand(request.command)) {
    return { effect: "deny", reason: "System resources are read-only" };
  }
  if (settings.approvalMode !== "trusted" && request.capability === "command-execute" && request.command) {
    const dangerousReason = findDangerousCommandReason(request.command);
    if (dangerousReason) return { effect: "deny", reason: dangerousReason };
  }

  if (request.resource && isPathResource(request)) {
    const resolved = resolve(request.projectDir, request.resource);
    const inside = (root: string) => pathInside(root, resolved, undefined, scope?.readPath);
    if (request.capability === "file-write") {
      const reason = projectConfigWriteIssue(request.projectDir, resolved, request.operation, scope?.readPath);
      if (reason) return { effect: "deny", reason };
    }
    if (isHostPrivatePath(resolved, undefined, scope?.readPath)) return { effect: "deny", reason: "宿主认证和授权数据只能通过受控接口使用" };
    const managedRuntimeInstallation = isManagedRuntimeInstallation({ ...request, resource: resolved });
    const systemRoot = extensionDataRoot(resourcesDir, request.extensionId ?? principalExtensionId(request), request.extensionKind);
    if (request.capability === "file-write" && request.constraints?.unrestrictedLocalAgent !== true
      && !inside(request.projectDir) && installedExtensionPackagePath(request.projectDir, resolved, scope?.readPath)) {
      return { effect: "deny", reason: "已安装 App 和插件代码属于私有安装资源，请通过资源管理操作更新" };
    }
    if (request.capability === "file-write" && request.constraints?.unrestrictedLocalAgent !== true
      && systemRoot && isSameOrInsideDirectory(systemRoot, resolved)) {
      return { effect: "deny", reason: "System extension data is read-only" };
    }
    // Ordinary project and extension access cannot write the shipped resource
    // tree. Unrestricted local Agent access is derived by the host above.
    if (request.capability === "file-write" && request.constraints?.unrestrictedLocalAgent !== true && inside(resourcesDir)) {
      return { effect: "deny", reason: "System resources are read-only" };
    }
    if (isOwnDataOperation(request, scope)) return { effect: "allow" };
    if (request.constraints?.projectConfig === false && isProjectConfigPath(request.projectDir, resolved, scope?.readPath)
      && !installedPackageReadPath(request) && !agentResourceReadPath(request)) {
      return { effect: "deny", reason: "请先开启此扩展的“修改项目配置”权限" };
    }
    const globalPath = inside(agentDir) || inside(resourcesDir);
    const globalDenied = globalPath && request.constraints?.globalAccess === "deny";
    const globalWriteDenied = globalPath && request.capability === "file-write" && request.constraints?.globalAccess !== "write";
    if (!agentResourceReadPath(request) && !installedPackageReadPath(request)
      && (globalDenied || globalWriteDenied))
      return { effect: "deny", reason: "资源路径超出当前文件范围" };
    if (!managedRuntimeInstallation && !canAccessExecutionDirectory(request.constraints ?? {}, resolved, request.projectDir, scope?.readPath, scope?.withoutLinks)) {
      return { effect: "deny", reason: "资源路径超出当前项目及已加入共享的范围" };
    }
    if (!managedRuntimeInstallation && settings.executionMode === "project-isolated" && !inside(request.projectDir) && !globalPath
      && !agentResourceReadPath(request) && !installedPackageReadPath(request)) {
      const sharedAccess = workspaceAccess.sharedAccess(request.projectDir, resolved);
      if (!sharedAccess || request.capability === "file-write" && sharedAccess !== "write") {
        return { effect: "deny", reason: "资源路径超出当前项目及已加入共享的范围" };
      }
    }
    if (!managedRuntimeInstallation && settings.executionMode === "project-isolated" && request.capability === "file-write" && !inside(request.projectDir)
      && workspaceAccess.sharedAccess(request.projectDir, resolved) !== "write") return { effect: "deny", reason: "这个共享只允许查看，不能修改原件" };
  }

  if (request.capability === "resource-uninstall" && request.constraints?.projectConfig === false)
    return { effect: "deny", reason: "此调用不能修改项目配置" };
  if (settings.approvalMode === "trusted") return { effect: "allow" };
  if (settings.approvalMode === "manual" && requiresApproval(request)) {
    return { effect: "ask", reason: "手动审批模式要求用户确认此操作" };
  }
  if (requiresBackgroundApproval(request)) {
    return { effect: "ask", reason: "后台任务不能自动获得写入或执行权限" };
  }
  return { effect: "allow" };
}

export function enforceExecution(request: ExecutionRequest): void {
  const settings = readProjectRuntimeSettings(request.projectDir);
  request = resolveExecutionContext(request, settings);
  const projectDecision = evaluateExecutionRequest(request, settings);
  if (projectDecision.effect === "deny") {
    recordExecutionAudit({ request, decision: projectDecision });
    throw new ExecutionPolicyError(projectDecision, request);
  }

  const broker = getSecurityRuntime(request.projectDir, settings).broker;

  const capabilityRequest = toCapabilityRequest(request, settings, projectDecision.reason);
  const result = broker.authorize(capabilityRequest);
  const decision: ExecutionDecision = { effect: result.effect, reason: result.reason };
  recordExecutionAudit({ request, decision });
  if (decision.effect !== "allow") throw new ExecutionPolicyError(decision, request);
}

/** Filter recursive search results without prompting, consuming grants or writing per-line audit events. */
export function previewExecution(request: ExecutionRequest): ExecutionDecision {
  const settings = readProjectRuntimeSettings(request.projectDir);
  request = resolveExecutionContext(request, settings);
  const decision = evaluateExecutionRequest(request, settings);
  if (decision.effect === "deny") return decision;
  const broker = getSecurityRuntime(request.projectDir, settings).broker;
  const result = evaluateCapabilityRequest(toCapabilityRequest(request, settings, decision.reason), {
    policy: broker.getPolicy(), grants: broker.listGrants()
  });
  return { effect: result.effect, reason: result.reason };
}

export async function enforceExecutionAsync(request: ExecutionRequest): Promise<void> {
  await authorizeExecutionAsync(request);
}

/**
 * Authorize an operation owned by a background or detached execution.
 * Interactive approvals are never opened from these runtimes: a saved grant
 * may authorize the operation, while a decision that still needs a person is
 * returned as a denial and the caller must fail closed.
 */
export async function authorizeNonInteractiveExecution(request: ExecutionRequest,
  options?: { deferWhenUnapproved?: boolean }): Promise<AuthorizedExecution> {
  return await authorizeExecutionAsync({ ...request, background: true, waitTimeoutMs: 0 }, options);
}

/**
 * Authorize an operation and return the exact broker request/snapshot that must
 * be handed to the execution backend. This prevents an approval from being
 * consumed once and then accidentally re-authorizing a different request.
 */
export async function authorizeExecutionAsync(request: ExecutionRequest,
  options?: { deferWhenUnapproved?: boolean }): Promise<AuthorizedExecution> {
  const identity = currentRequestIdentity();
  if (identity?.provider === 'oidc' && identity.ownerSessionId) {
    const session = (await import('./control-plane/index.ts')).controlPlane().identity.authenticateSession(identity.ownerSessionId);
    if (!session) throw new Error('登录授权已失效');
    await (await import('./platform/hosts.ts')).hostConnection().validate(session);
  }
  const settings = readProjectRuntimeSettings(request.projectDir);
  request = resolveExecutionContext(request, settings);
  const projectDecision = evaluateExecutionRequest(request, settings);
  if (projectDecision.effect === "deny") {
    recordExecutionAudit({ request, decision: projectDecision });
    throw new ExecutionPolicyError(projectDecision, request);
  }
  const runtime = getSecurityRuntime(request.projectDir, settings);

  const capabilityRequest = toCapabilityRequest(request, settings, projectDecision.reason);
  const result = await withSecurityContext({
    ...currentSecurityContext(),
    projectDir: request.projectDir,
    sessionId: request.sessionId,
    taskId: request.taskId,
    background: request.background,
    parentRequestId: request.parentRequestId,
    chain: request.chain,
    signal: request.signal,
    constraints: request.constraints
  }, () => runtime.approvals.request(capabilityRequest, request.waitTimeoutMs, request.signal,
    settings.approvalMode !== "off" && !request.background, options?.deferWhenUnapproved));
  const decision: ExecutionDecision = { effect: result.effect, reason: result.reason };
  recordExecutionAudit({ request, decision });
  if (result.effect !== "allow") throw new ExecutionPolicyError(decision, request);
  const authorized = { request: capabilityRequest, result };
  return applyApprovedNetworkAccess(request, settings, runtime.broker, authorized);
}

/** A strict process receives egress only when its owner has an explicit network grant. */
function applyApprovedNetworkAccess(request: ExecutionRequest, settings: ProjectRuntimeSettings,
  broker: ReturnType<typeof getSecurityRuntime>["broker"], execution: AuthorizedExecution): AuthorizedExecution {
  if (!["command-execute", "app-run", "plugin-run", "mcp-start", "process-management", "codemode"].includes(request.capability)
    || execution.result.snapshot.effectiveConstraints.network !== undefined) return execution;
  const runner = execution.result.snapshot.effectiveConstraints.runner;
  if (!(settings.executionMode === "project-isolated" || runner && isStrictSandbox(runner))) return execution;

  const networkRequest = toCapabilityRequest({ ...request, capability: "network-access", operation: "execution.network",
    command: undefined, resource: undefined, resourceKind: undefined, networkHost: undefined,
    constraints: { ...execution.result.snapshot.effectiveConstraints, network: "allow" } }, settings);
  const policy = broker.getPolicy();
  const preview = evaluateCapabilityRequest(networkRequest, { policy, grants: broker.listGrants() });
  if (preview.effect !== "allow") return execution;
  const networkAuthorization = broker.authorize(networkRequest);
  if (networkAuthorization.effect !== "allow") return execution;

  const constraints = { ...execution.result.snapshot.effectiveConstraints, network: "allow" as const };
  return { ...execution, result: { ...execution.result,
    matchedRuleIds: [...new Set([...execution.result.matchedRuleIds, ...networkAuthorization.matchedRuleIds])],
    snapshot: { ...execution.result.snapshot, effectiveConstraints: constraints }
  } };
}

/** Bind identity and constraints without requesting approval or granting a capability. */
export function resolveExecutionContext<T extends ExecutionContextRequest>(request: T, settings = readProjectRuntimeSettings(request.projectDir)): T & ExecutionContextRequest {
  return applyExtensionStorageBoundary(bindExecutionContext(request), settings);
}

function bindExecutionContext<T extends ExecutionContextRequest>(request: T): T & ExecutionContextRequest {
  const parent = currentSecurityContext();
  if (!parent) return request;
  if (resolve(parent.projectDir) !== resolve(request.projectDir)) throw new Error("执行请求不能跨越当前授权项目");
  const inherited = parent.constraints;
  let constraints = request.constraints;
  if (inherited) {
    const desired = constraints ?? {};
    const minimum = (a?: number, b?: number) => a === undefined ? b : b === undefined ? a : Math.min(a, b);
    const roots = desired.roots ?? inherited.roots;
    if (inherited.roots && roots?.some(root => !inherited.roots!.some(parentRoot => isSameOrInsideDirectory(parentRoot, root)))) throw new Error("子请求不能扩大授权根目录");
    constraints = { ...inherited, ...desired, cwd: desired.cwd,
      runner: inherited.runner ?? desired.runner,
      readOnly: inherited.readOnly || desired.readOnly,
      projectConfig: inherited.projectConfig === false || desired.projectConfig === false
        ? false : desired.projectConfig ?? inherited.projectConfig,
      roots,
      network: inherited.network === "deny" ? "deny" : inherited.network === "proxy" ? "proxy" : desired.network ?? inherited.network,
      timeoutMs: minimum(inherited.timeoutMs, desired.timeoutMs), maxOutputBytes: minimum(inherited.maxOutputBytes, desired.maxOutputBytes),
      maxMemoryBytes: minimum(inherited.maxMemoryBytes, desired.maxMemoryBytes), maxProcesses: minimum(inherited.maxProcesses, desired.maxProcesses),
      containerImage: inherited.containerImage ?? desired.containerImage, containerUser: inherited.containerUser ?? desired.containerUser,
      allowedEnvironment: inherited.allowedEnvironment ? desired.allowedEnvironment?.filter(key => inherited.allowedEnvironment!.includes(key)) ?? inherited.allowedEnvironment : desired.allowedEnvironment
    };
    constraints = { ...constraints,
      globalAccess: inherited.globalAccess === "deny" || desired.globalAccess === "deny" ? "deny"
        : inherited.globalAccess === "read" || desired.globalAccess === "read" ? "read" : constraints.globalAccess
    };
  }
  return { ...request, constraints, chain: parent.chain ?? request.chain,
    parentRequestId: parent.parentRequestId ?? request.parentRequestId, background: parent.background || request.background,
    signal: parent.signal && request.signal ? AbortSignal.any([parent.signal, request.signal]) : parent.signal ?? request.signal };
}

/** Business roots are intersected; private storage is separately assigned by identity. */
export function applyExtensionStorageBoundary<T extends ExecutionContextRequest>(request: T, settings: ProjectRuntimeSettings): T & ExecutionContextRequest {
  return applyStorageBoundary(request, settings);
}

function applyStorageBoundary<T extends ExecutionContextRequest>(request: T, settings: ProjectRuntimeSettings, scope?: FileInspectionScope): T & ExecutionContextRequest {
  const extensionPrincipals = (request.chain ?? []).filter(item => item.kind === "app" || item.kind === "plugin");
  if (request.extensionId && (request.extensionKind === "app" || request.extensionKind === "plugin")
    && !extensionPrincipals.some(item => item.kind === request.extensionKind && item.id === request.extensionId)) {
    extensionPrincipals.push({ kind: request.extensionKind, id: request.extensionId });
  }
  // Recompute this host-only marker here so callers cannot supply it in constraints.
  const isProjectAgentRequest = request.source === "pi" && !request.extensionId
    && !(request.chain ?? []).some(item => ["app", "plugin", "skill"].includes(item.kind));
  const unrestrictedLocalAgent = isProjectAgentRequest
    && settings.executionMode === "host-unrestricted";
  const projectConfig = request.constraints?.projectConfig !== false
    && projectConfigAllowed(extensionPrincipals, extensionPrincipals.length ? scope?.permissions() ?? readSourcePermissions(request.projectDir) : undefined);
  // All project code shares the project execution boundary.
  const globalAccess = request.constraints?.globalAccess === "deny" ? "deny"
    : request.constraints?.globalAccess === "read" ? "read"
    : settings.executionMode === "host-unrestricted" ? "write" : "read";
  const agentRoots = settings.executionMode === "project-isolated"
    ? scope?.roots() ?? projectBusinessRoots(request.projectDir) : undefined;
  const scopedRoots = agentRoots ? [...agentRoots, ...(globalAccess === "deny" ? [] : [agentDir, resourcesDir])] : undefined;
  const isolationRoots = intersectDirectoryRoots(request.constraints?.roots, scopedRoots);
  const extensionId = request.extensionId ?? principalExtensionId(request);
  const principal = [...(request.chain ?? [])].reverse().find(item => ["app", "plugin", "skill"].includes(item.kind));
  const principalKind = principal?.kind;
  const kind = request.extensionKind ?? (principalKind === "app" || principalKind === "plugin" || principalKind === "skill" ? principalKind : undefined) ?? "plugin";
  const data = extensionId ? resolveExtensionDataDirectories({ id: extensionId, kind, projectDir: request.projectDir,
    agentDir: request.extensionAgentDir ?? agentDir, resourcesDir, dataScopes: request.extensionDataScopes,
    installationScope: request.extensionInstallationScope }) : {};
  const dataRoots = [data.project, data.global, data.system].filter((root): root is string => Boolean(root));
  const suppliedRoot = request.directoryRoot ? resolve(request.directoryRoot) : undefined;
  const parentExtension = [...extensionPrincipals].reverse()[1];
  if (suppliedRoot && parentExtension) {
    const parentKind = parentExtension.kind === "app" || parentExtension.kind === "plugin" || parentExtension.kind === "skill" ? parentExtension.kind : undefined;
    if (!parentKind) return { ...request, constraints: { ...request.constraints, roots: [], extensionStorage: undefined } };
    const parentData = resolveExtensionDataDirectories({ id: parentExtension.id, kind: parentKind,
      projectDir: request.projectDir, agentDir: request.extensionAgentDir ?? agentDir, resourcesDir });
    const parentRoots = [parentData.project, parentData.global, parentData.system].filter((root): root is string => Boolean(root));
    if (!parentRoots.some(root => isSameOrInsideDirectory(root, suppliedRoot))) {
      return { ...request, constraints: { ...request.constraints, roots: [], extensionStorage: undefined } };
    }
  }
  // directoryRoot is host-owned. A caller may narrow its own data root (for
  // example an App instance directory), but can never point the request at a
  // sibling extension or an arbitrary filesystem location.
  if (suppliedRoot && !dataRoots.some(root => isSameOrInsideDirectory(root, suppliedRoot))) {
    return { ...request, constraints: { ...request.constraints, roots: [], extensionStorage: undefined } };
  }
  request = markInstalledPackageRead(request, scope?.readPath);
  const resourceReadPath = agentResourceReadPath(request) ?? installedPackageReadPath(request);
  const roots = resourceReadPath ? [resourceReadPath] : isolationRoots;
  const storageData = { ...data };
  if (suppliedRoot) {
    for (const layer of ["project", "global", "system", "default", "globalDefaults", "systemDefaults"] as const) {
      if (data[layer] && isSameOrInsideDirectory(data[layer], suppliedRoot)) storageData[layer] = suppliedRoot;
      else delete storageData[layer];
    }
  }
  // Always replace caller/parent storage, including on non-extension requests.
  return { ...request, constraints: { ...request.constraints, roots, globalAccess, unrestrictedLocalAgent, projectConfig,
    ...(resourceReadPath ? { readOnly: true } : {}),
    extensionStorage: extensionId ? { id: extensionId, kind, data: storageData, packagePath: verifiedExtensionPackage(request) } : undefined } };
}

export function extensionDataRoot(projectDir: string, extensionId?: string, kind: ExecutionRequest["extensionKind"] = "plugin"): string | undefined {
  if (!extensionId) return undefined;
  try { return extensionDataPath(projectDir, extensionId, kind); } catch { return undefined; }
}

function principalExtensionId(request: Pick<ExecutionRequest, "chain">): string | undefined {
  const principal = [...(request.chain ?? [])].reverse().find(item => item.kind === "app" || item.kind === "plugin" || item.kind === "skill");
  return principal?.id;
}

function intersectDirectoryRoots(declared?: string[], isolation?: string[]): string[] | undefined {
  if (declared === undefined) return isolation;
  if (isolation === undefined) return declared;
  const result: string[] = [];
  for (const left of declared) for (const right of isolation) {
    if (isSameOrInsideDirectory(left, right)) result.push(resolve(right));
    else if (isSameOrInsideDirectory(right, left)) result.push(resolve(left));
  }
  return [...new Set(result)];
}

export function findDangerousCommandReason(command: string): string | undefined {
  return findSecurityDangerousCommandReason(command);
}

function toCapabilityRequest(request: ExecutionRequest, settings: ProjectRuntimeSettings, reason?: string): CapabilityRequest {
  const capability = request.capability === "process-management" && request.operation === "process.stop"
    ? "process.signal" : mapCapability(request.capability);
  const principal = createProjectPrincipal(request.projectDir, {
    sessionId: request.sessionId,
    taskId: request.taskId,
    chain: request.chain ?? [
      ...(request.extensionId ? [{ kind: request.extensionKind ?? "plugin" as const, id: request.extensionId }] : [{ kind: "runtime" as const, id: "pinory-runtime" }])]
  });
  let resource: ResourceSelector | undefined;
  // An explicit logical target (for example a task) keeps its identity even
  // when the operation uses a command as its execution transport.
  if (request.command && (!request.resource || !request.resourceKind || request.resourceKind === "command")) {
    const shell = request.operation === "bash";
    resource = { kind: "command", executable: request.command, cwd: request.constraints?.cwd ?? request.projectDir, shell: shell ? "bash" : undefined };
  } else if (request.networkHost) {
    resource = { kind: "network", host: request.networkHost, direction: "outbound" };
  } else if (request.resource) {
    switch (request.resourceKind) {
      case "execution-path":
        resource = { kind: "execution-path", path: request.resource, access: capability === "fs.read" ? "read" : "write" };
        break;
      case "mcp":
        resource = { kind: "mcp", server: request.resource };
        break;
      case "plugin":
        resource = { kind: "plugin", plugin: request.resource };
        break;
      case "app":
        resource = { kind: "app", app: request.resource };
        break;
      case "task":
        resource = { kind: "task", task: request.resource };
        break;
      case "browser":
        resource = { kind: "browser", instance: request.resource };
        break;
      case "network":
        resource = { kind: "network", host: request.resource, direction: "outbound" };
        break;
      case "secret":
        resource = { kind: "secret", provider: request.resource };
        break;
      case "generic":
        resource = { kind: "generic", value: request.resource };
        break;
      case "command":
        resource = { kind: "command", executable: request.resource, cwd: request.constraints?.cwd ?? request.projectDir };
        break;
      case "path":
      default:
        resource = { kind: "path", path: request.resource, access: capability === "fs.read" ? "read" : "write" };
        break;
    }
  }
  const capabilityRequest: CapabilityRequest = {
    capability,
    operation: request.operation ?? request.capability,
    principal,
    resource,
    reason,
    interactive: !request.background,
    parentRequestId: request.parentRequestId,
    source: request.source,
    approvalRequired: approvalRequiredForSettings(request, settings),
    constraints: request.constraints,
    summary: request.summary
  };
  const markedCapabilityRequest = isManagedRuntimeCatalogInstallation(request)
    ? markManagedRuntimeCatalogInstallation(capabilityRequest) as CapabilityRequest
    : isManagedRuntimeInstallation(request) ? markManagedRuntimeInstallation(capabilityRequest) as CapabilityRequest
      : capabilityRequest;
  const withResourceRead = copyExecutionFile(request, copyInstalledPackageRead(request, copyAgentResourceRead(request, markedCapabilityRequest)));
  if (isBuiltin(request)) return markBuiltin(withResourceRead);
  return isScopedServiceRead(request) ? markScopedServiceRead(withResourceRead) : withResourceRead;
}

function isPathResource(request: ExecutionRequest): boolean {
  return !request.resourceKind || request.resourceKind === "path";
}

function isSystemResourceWriteCommand(command: string): boolean {
  const absoluteResourcesPath = resourcesDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hasResourcePath = new RegExp("(?:^|[\\s\"'])" + absoluteResourcesPath + "(?:[\\\\/][^\\s\"'<>|;&)]*)?", "i").test(command)
    || /(?:^|[^A-Za-z0-9_.-])(?:\.\.?[\\/])?resources[\\/][^\s"'`<>|;&)]*/i.test(command);
  if (!hasResourcePath) return false;
  const hasWriteOperator = /(?<![=!<>])>{1,2}(?![=>])|\b(?:set-content|add-content|out-file|remove-item|copy-item|move-item|rename-item|del|erase|touch|mkdir|rmdir)\b/i.test(command);
  const hasWriteApi = /\b(?:writefile(?:sync)?|writealltext|appendfile(?:sync)?|appendalltext|createwritestream|unlink(?:sync)?|rm(?:sync)?|open(?:sync)?)\s*\(/i.test(command);
  return hasWriteOperator || hasWriteApi;
}

function approvalRequiredForSettings(request: ExecutionRequest, settings: ProjectRuntimeSettings): boolean {
  if (isOwnDataOperation(request)) return false;
  if (settings.approvalMode === "trusted") return false;
  if (request.capability === "resource-uninstall") return true;
  if (settings.approvalMode === "manual") return requiresApproval(request);
  return requiresBackgroundApproval(request);
}

function isOwnDataOperation(request: ExecutionRequest, scope?: FileInspectionScope): boolean {
  if (request.usesSecret || !request.resource || !isPathResource(request) || !["file-read", "file-write"].includes(request.capability)) return false;
  const access = extensionStorageAccess(request.constraints, request.resource, request.projectDir, scope?.readPath, scope?.withoutLinks);
  return access === "write" || access === "read" && request.capability === "file-read";
}

function requiresBackgroundApproval(request: ExecutionRequest): boolean {
  if (!request.background || !requiresApproval(request)) return false;
  const context=currentSecurityContext();
  // This identity has just passed the live task guard. Explicit edit purpose
  // prepares ordinary file writes; code execution and external sends remain separate.
  if(context?.collaborationTaskId && context.collaborationBranchId && !request.constraints?.readOnly && request.capability==="file-write")return false;
  const enabledServiceStart = request.enabledPluginServiceStart === true && !request.usesSecret
    && request.source === "system"
    && ((request.capability === "plugin-run" && request.resourceKind === "plugin")
      || (request.capability === "app-run" && request.resourceKind === "app"))
    && request.operation === "service.start";
  return !enabledServiceStart;
}

function mapCapability(capability: ExecutionRequest["capability"]): Capability {
  switch (capability) {
    case "browser-control": return "browser.control";
    case "file-read": return "fs.read";
    case "file-sharing": return "fs.share";
    case "resource-uninstall": return "resource.uninstall";
    case "file-write": return "fs.write";
    case "command-execute": return "process.exec";
    case "network-access": return "net.connect";
    case "mcp-start": return "mcp.connect";
    case "mcp-invoke": return "mcp.invoke";
    case "plugin-run": return "plugin.load";
    case "app-run": return "app.load";
    case "credential-use": return "secret.use";
    case "agent-invoke": return "agent.invoke";
    case "codemode": return "codemode.run";
    case "process-management": return "process.spawn";
  }
}

function requiresApproval(request: ExecutionRequest): boolean {
  if (request.capability === "file-sharing" || request.capability === "resource-uninstall") return true;
  return request.capability === "browser-control" || request.usesSecret === true
    || request.capability === "file-write" || request.capability === "command-execute"
    || request.capability === "network-access" || request.capability === "mcp-start" || request.capability === "mcp-invoke"
    || request.capability === "plugin-run" || request.capability === "app-run" || request.capability === "credential-use"
    || request.capability === "codemode" || request.capability === "process-management"
    || request.capability === "agent-invoke";
}
