import { extensionDataPath } from "../../resources/plugin-runtime/extension-data.ts";
import { dirname, resolve } from "node:path";
import { isSameOrInsideDirectory } from "./path-utils.ts";
import { recordExecutionAudit } from "./execution-audit.ts";
import { readProjectRuntimeSettings, type ProjectRuntimeSettings } from "./project-settings.ts";
import { createSystemPrincipal } from "./security/broker.ts";
import { createDefaultSecurityPolicy, findDangerousCommandReason as findSecurityDangerousCommandReason } from "./security/policy.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { agentDir, resourcesDir } from "./paths.ts";
import type { Capability, CapabilityRequest, ResourceSelector, ExecutionConstraints } from "./security/types.ts";
import type { AuthorizedExecution } from "./security/runner.ts";
import { effectiveExtensionDataScopes, type DirectoryAccessScope, type ExtensionDataScope, type ExtensionInstallationScope } from "../shared/extension-scope.ts";

export type ExecutionProfile = "trusted-local" | "isolated-strict";
export type ApprovalMode = "smart" | "manual" | "off";
export { EXECUTION_CAPABILITIES, isExecutionCapability } from "../shared/execution-capabilities.ts";
export type { ExecutionCapability } from "../shared/execution-capabilities.ts";
import type { ExecutionCapability } from "../shared/execution-capabilities.ts";
export type ExecutionSource = "pi" | "rpc" | "mcp" | "plugin" | "app" | "codemode" | "task" | "system";

export type ExecutionRequest = {
  projectDir: string;
  capability: ExecutionCapability;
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
  chain?: import("./security/types.ts").PrincipalRef[];
  signal?: AbortSignal;
  constraints?: ExecutionConstraints;
  /** Declared boundary of the calling App/plugin/Skill. Omitted means unrestricted. */
  directoryAccess?: DirectoryAccessScope;
  /** Stable package/App/Skill identity used to derive its private data root. */
  extensionId?: string;
  extensionKind?: "app" | "plugin" | "skill";
  extensionDataScopes?: ExtensionDataScope[];
  extensionInstallationScope?: ExtensionInstallationScope;
  /** Host-resolved private data root. */
  directoryRoot?: string;
};

export type ExecutionDecision = { effect: "allow" | "deny" | "ask"; reason?: string };

type ExecutionContextRequest = Pick<ExecutionRequest,
  "projectDir" | "constraints" | "chain" | "background" | "parentRequestId" | "signal" |
  "directoryAccess" | "extensionId" | "extensionKind" | "extensionDataScopes" | "extensionInstallationScope" | "directoryRoot">;

export class ExecutionPolicyError extends Error {
  readonly decision: ExecutionDecision;
  readonly request: ExecutionRequest;

  constructor(decision: ExecutionDecision, request: ExecutionRequest) {
    super(decision.effect === "ask"
      ? `此操作需要权限确认：${decision.reason ?? request.capability}`
      : `此操作被 Pinory 安全策略阻止：${decision.reason ?? request.capability}`);
    this.name = "ExecutionPolicyError";
    this.decision = decision;
    this.request = request;
  }
}

export function evaluateExecutionRequest(
  request: ExecutionRequest,
  settings: ProjectRuntimeSettings = readProjectRuntimeSettings(request.projectDir)
): ExecutionDecision {
  request = applyDirectoryAccessBoundary(request, settings);
  if (request.constraints?.roots && request.constraints.roots.length === 0
    && (isPathResource(request) || request.resourceKind === "command" || request.command)) {
    return { effect: "deny", reason: "扩展没有可用的授权目录" };
  }
  if ((request.resourceKind === "command" || request.command) && request.constraints?.roots?.length) {
    const cwd = request.constraints.cwd ?? request.projectDir;
    if (!request.constraints.roots.some(root => isSameOrInsideDirectory(root, resolve(cwd)))) {
      return { effect: "deny", reason: "命令工作目录超出扩展获得的目录范围" };
    }
  }
  if (request.capability === "command-execute" && request.command) {
    const dangerousReason = findDangerousCommandReason(request.command);
    if (dangerousReason) return { effect: "deny", reason: dangerousReason };
  }

  if (request.resource && isPathResource(request)) {
    const resolved = resolve(request.projectDir, request.resource);
    const systemRoot = extensionDataRoot(resourcesDir, request.extensionId ?? principalExtensionId(request), request.extensionKind);
    if (request.capability === "file-write" && systemRoot && isSameOrInsideDirectory(systemRoot, resolved)) {
      return { effect: "deny", reason: "System extension data is read-only" };
    }
    if (request.constraints?.roots?.length && !request.constraints.roots.some(root => isSameOrInsideDirectory(root, resolved))) {
      return { effect: "deny", reason: "资源路径超出当前项目目录" };
    }
  }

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
  if (projectDecision.effect !== "allow") {
    recordExecutionAudit({ request, decision: projectDecision });
    throw new ExecutionPolicyError(projectDecision, request);
  }
  const policy = createExecutionSecurityPolicy(request.projectDir, settings);
  const broker = getSecurityRuntime(request.projectDir, settings).broker;
  broker.setPolicy(policy);
  const capabilityRequest = toCapabilityRequest(request, settings, projectDecision.reason);
  const result = broker.authorize(capabilityRequest);
  const decision: ExecutionDecision = { effect: result.effect, reason: result.reason };
  recordExecutionAudit({ request, decision });
  if (decision.effect !== "allow") throw new ExecutionPolicyError(decision, request);
}

export async function enforceExecutionAsync(request: ExecutionRequest): Promise<void> {
  await authorizeExecutionAsync(request);
}

/**
 * Authorize an operation and return the exact broker request/snapshot that must
 * be handed to the execution backend. This prevents an approval from being
 * consumed once and then accidentally re-authorizing a different request.
 */
export async function authorizeExecutionAsync(request: ExecutionRequest): Promise<AuthorizedExecution> {
  const settings = readProjectRuntimeSettings(request.projectDir);
  request = resolveExecutionContext(request, settings);
  const projectDecision = evaluateExecutionRequest(request, settings);
  if (projectDecision.effect === "deny") {
    recordExecutionAudit({ request, decision: projectDecision });
    throw new ExecutionPolicyError(projectDecision, request);
  }
  const policy = createExecutionSecurityPolicy(request.projectDir, settings);
  const runtime = getSecurityRuntime(request.projectDir, settings);
  runtime.broker.setPolicy(policy);
  const capabilityRequest = toCapabilityRequest(request, settings, projectDecision.reason);
  const result = await withSecurityContext({
    projectDir: request.projectDir,
    sessionId: request.sessionId,
    taskId: request.taskId,
    background: request.background,
    parentRequestId: request.parentRequestId,
    chain: request.chain,
    signal: request.signal,
    constraints: request.constraints
  }, () => runtime.approvals.request(capabilityRequest, undefined, request.signal, settings.approvalMode !== "off"));
  const decision: ExecutionDecision = { effect: result.effect, reason: result.reason };
  recordExecutionAudit({ request, decision });
  if (result.effect !== "allow") throw new ExecutionPolicyError(decision, request);
  return { request: capabilityRequest, result };
}

/** Bind identity and constraints without requesting approval or granting a capability. */
export function resolveExecutionContext<T extends ExecutionContextRequest>(request: T, settings = readProjectRuntimeSettings(request.projectDir)): T & ExecutionContextRequest {
  return applyDirectoryAccessBoundary(bindExecutionContext(request), settings);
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
    constraints = { ...inherited, ...desired,
      runner: inherited.runner ?? desired.runner,
      roots,
      network: inherited.network === "deny" ? "deny" : inherited.network === "proxy" ? "proxy" : desired.network ?? inherited.network,
      timeoutMs: minimum(inherited.timeoutMs, desired.timeoutMs), maxOutputBytes: minimum(inherited.maxOutputBytes, desired.maxOutputBytes),
      maxMemoryBytes: minimum(inherited.maxMemoryBytes, desired.maxMemoryBytes), maxProcesses: minimum(inherited.maxProcesses, desired.maxProcesses),
      containerImage: inherited.containerImage ?? desired.containerImage, containerUser: inherited.containerUser ?? desired.containerUser,
      allowedEnvironment: inherited.allowedEnvironment ? desired.allowedEnvironment?.filter(key => inherited.allowedEnvironment!.includes(key)) ?? inherited.allowedEnvironment : desired.allowedEnvironment
    };
  }
  return { ...request, constraints, chain: parent.chain ?? request.chain,
    parentRequestId: parent.parentRequestId ?? request.parentRequestId, background: parent.background || request.background,
    signal: parent.signal && request.signal ? AbortSignal.any([parent.signal, request.signal]) : parent.signal ?? request.signal };
}

/** Resolve the declared extension scope against the active isolation roots. */
export function applyDirectoryAccessBoundary<T extends ExecutionContextRequest>(request: T, settings: ProjectRuntimeSettings): T & ExecutionContextRequest {
  const isolationRoots = intersectDirectoryRoots(request.constraints?.roots,
    settings.executionProfile === "isolated-strict" || settings.directoryRestriction === "project" ? [request.projectDir] : undefined);
  const scope = request.directoryAccess ?? "unrestricted";
  const extensionId = request.extensionId ?? principalExtensionId(request);
  const dataRoots = scope === "data" ? extensionDataRoots(request.projectDir, extensionId, request.extensionKind,
    request.extensionDataScopes, request.extensionInstallationScope) : [];
  const suppliedRoot = request.directoryRoot ? resolve(request.directoryRoot) : undefined;
  // directoryRoot is host-owned. A caller may narrow its own data root (for
  // example an App instance directory), but can never point the request at a
  // sibling extension or an arbitrary filesystem location.
  if (scope === "data" && suppliedRoot && !dataRoots.some(root => isSameOrInsideDirectory(root, suppliedRoot))) {
    return { ...request, constraints: { ...request.constraints, roots: [] } };
  }
  const declaredRoots = scope === "data"
    ? suppliedRoot ? [suppliedRoot] : dataRoots
    : scope === "project" ? [request.projectDir] : undefined;
  if (scope === "data" && !declaredRoots?.length) return { ...request, constraints: { ...request.constraints, roots: [] } };
  const roots = intersectDirectoryRoots(declaredRoots, isolationRoots);
  return roots === undefined ? request : { ...request, constraints: { ...request.constraints, roots } };
}

export function extensionDataRoot(projectDir: string, extensionId?: string, kind: ExecutionRequest["extensionKind"] = "plugin"): string | undefined {
  if (!extensionId) return undefined;
  try { return extensionDataPath(projectDir, extensionId, kind); } catch { return undefined; }
}

function extensionDataRoots(projectDir: string, extensionId: string | undefined, kind: ExecutionRequest["extensionKind"] = "plugin",
  declaredScopes: ExtensionDataScope[] | undefined, installationScope: ExtensionInstallationScope | undefined): string[] {
  const scopes = effectiveExtensionDataScopes(declaredScopes, installationScope);
  const roots: Array<string | undefined> = [];
  if (scopes.includes("project")) roots.push(extensionDataRoot(projectDir, extensionId, kind));
  if (scopes.includes("global")) roots.push(extensionDataRoot(dirname(agentDir), extensionId, kind));
  if (scopes.includes("system")) roots.push(extensionDataRoot(resourcesDir, extensionId, kind));
  return roots.filter((root): root is string => Boolean(root));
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

function createExecutionSecurityPolicy(projectDir: string, settings: ProjectRuntimeSettings) {
  const policy = createDefaultSecurityPolicy(settings.directoryRestriction === "project" || settings.executionProfile === "isolated-strict" ? [projectDir] : []);
  const defaults = policy.defaults;
  const requiresInteractiveApproval = settings.approvalMode === "manual";
  defaults["process.exec"] = requiresInteractiveApproval ? "ask" : "allow";
  defaults["process.shell"] = "deny";
  defaults["fs.read"] = "allow";
  defaults["fs.write"] = requiresInteractiveApproval ? "ask" : "allow";
  defaults["mcp.connect"] = requiresInteractiveApproval ? "ask" : "allow";
  defaults["mcp.invoke"] = requiresInteractiveApproval ? "ask" : "allow";
  defaults["plugin.load"] = requiresInteractiveApproval ? "ask" : "allow";
  defaults["app.load"] = requiresInteractiveApproval ? "ask" : "allow";
  defaults["browser.control"] = requiresInteractiveApproval ? "ask" : "allow";
  defaults["codemode.run"] = requiresInteractiveApproval ? "ask" : "allow";
  if (settings.executionProfile === "isolated-strict") {
    // Strict mode must resolve to a platform sandbox (or fail closed). A
    // restricted local process does not provide a file or network boundary.
    policy.runner = { ...policy.runner, defaultBackend: "isolated-strict" };
  }
  return policy;
}

function toCapabilityRequest(request: ExecutionRequest, settings: ProjectRuntimeSettings, reason?: string): CapabilityRequest {
  const capability = mapCapability(request.capability);
  const principal = createSystemPrincipal({
    projectId: request.projectDir,
    projectPath: request.projectDir,
    sessionId: request.sessionId,
    taskId: request.taskId,
    chain: request.chain ?? [{ kind: "project", id: request.projectDir }, { kind: "runtime", id: "pinory-runtime" }]
  });
  let resource: ResourceSelector | undefined;
  // An explicit logical target (for example a task) keeps its identity even
  // when the operation uses a command as its execution transport.
  if (request.command && (!request.resource || !request.resourceKind || request.resourceKind === "command")) {
    const shell = request.operation === "bash" || request.operation === "powershell";
    resource = { kind: "command", executable: request.command, cwd: request.projectDir, shell: shell ? "shell" : undefined };
  } else if (request.networkHost) {
    resource = { kind: "network", host: request.networkHost, direction: "outbound" };
  } else if (request.resource) {
    switch (request.resourceKind) {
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
        resource = { kind: "command", executable: request.resource, cwd: request.projectDir };
        break;
      case "path":
      default:
        resource = { kind: "path", path: request.resource, access: capability === "fs.read" ? "read" : "write" };
        break;
    }
  }
  return {
    capability,
    operation: request.operation ?? request.capability,
    principal,
    resource,
    reason,
    interactive: !request.background,
    parentRequestId: request.parentRequestId,
    source: request.source,
    approvalRequired: approvalRequiredForSettings(request, settings),
    constraints: request.constraints
  };
}

function isPathResource(request: ExecutionRequest): boolean {
  return !request.resourceKind || request.resourceKind === "path";
}

function approvalRequiredForSettings(request: ExecutionRequest, settings: ProjectRuntimeSettings): boolean {
  if (settings.approvalMode === "manual") return requiresApproval(request);
  return requiresBackgroundApproval(request);
}

function requiresBackgroundApproval(request: ExecutionRequest): boolean {
  if (!request.background || !requiresApproval(request)) return false;
  const enabledServiceStart = request.enabledPluginServiceStart === true && !request.usesSecret
    && ((request.capability === "plugin-run" && request.source === "plugin" && request.resourceKind === "plugin")
      || (request.capability === "app-run" && request.source === "app" && request.resourceKind === "app"))
    && request.operation === "service.start";
  return !enabledServiceStart;
}

function mapCapability(capability: ExecutionCapability): Capability {
  switch (capability) {
    case "browser-control": return "browser.control";
    case "file-read": return "fs.read";
    case "file-write": return "fs.write";
    case "command-execute": return "process.exec";
    case "network-access": return "net.connect";
    case "mcp-start": return "mcp.connect";
    case "mcp-invoke": return "mcp.invoke";
    case "plugin-run": return "plugin.load";
    case "app-run": return "app.load";
    case "credential-use": return "secret.use";
    case "background-task": return "task.run";
    case "codemode": return "codemode.run";
    case "process-management": return "process.spawn";
  }
}

function requiresApproval(request: ExecutionRequest): boolean {
  return request.capability === "browser-control" || request.usesSecret === true
    || request.capability === "file-write" || request.capability === "command-execute"
    || request.capability === "network-access" || request.capability === "mcp-start" || request.capability === "mcp-invoke"
    || request.capability === "plugin-run" || request.capability === "app-run" || request.capability === "credential-use"
    || request.capability === "codemode" || request.capability === "process-management"
    || request.capability === "background-task";
}
