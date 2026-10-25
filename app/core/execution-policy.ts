import { extensionDataPath, resolveExtensionDataDirectories } from "../../resources/extension-runtime/extension-data.ts";
import { resolve } from "node:path";
import { isSameOrInsideDirectory } from "./path-utils.ts";
import { recordExecutionAudit } from "./execution-audit.ts";
import { readProjectRuntimeSettings, type ProjectRuntimeSettings } from "./project-settings.ts";
import { createSystemPrincipal } from "./security/broker.ts";
import { evaluateCapabilityRequest, findDangerousCommandReason as findSecurityDangerousCommandReason } from "./security/policy.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { agentDir, resourcesDir } from "./paths.ts";
import type { Capability, CapabilityRequest, ResourceSelector, ExecutionConstraints } from "./security/types.ts";
import type { AuthorizedExecution } from "./security/runner.ts";
import { type ExtensionDataScope, type ExtensionInstallationScope } from "../shared/extension-scope.ts";
import { canAccessExecutionDirectory, extensionStorageAccess } from "./security/directory-access.ts";
import { isBuiltin, markBuiltin } from "./builtin-trust.ts";
import { projectBusinessRoots, workspaceAccess } from "./workspace-access.ts";
import { pathInside } from "./security/resources.ts";
import { checkCollaborationContext } from "./collaboration-context.ts";
import { agentResourceReadPath, copyAgentResourceRead } from "./agent-resources.ts";

export type ExecutionProfile = "trusted-local" | "isolated-strict";
export type { ApprovalMode } from "../shared/permission-categories.ts";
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
  "extensionId" | "extensionKind" | "extensionDataScopes" | "extensionInstallationScope" | "extensionAgentDir" | "directoryRoot">;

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
  checkCollaborationContext(currentSecurityContext());
  request = applyExtensionStorageBoundary(request, settings);
  if (request.constraints?.readOnly && !["file-read"].includes(request.capability)) {
    return { effect: "deny", reason: "本次协作只允许读取资料，不能修改、执行代码或调用未经验证的工具" };
  }
  if (request.resourceKind === "command" || request.command) {
    const cwd = request.constraints?.cwd ?? request.projectDir;
    if (!canAccessExecutionDirectory(request.constraints ?? {}, cwd, request.projectDir)) {
      return { effect: "deny", reason: "命令工作目录超出扩展获得的目录范围" };
    }
  }
  if (!isBuiltin(request) && settings.approvalMode !== "trusted" && request.capability === "command-execute" && request.command) {
    const dangerousReason = findDangerousCommandReason(request.command);
    if (dangerousReason) return { effect: "deny", reason: dangerousReason };
  }

  if (request.resource && isPathResource(request)) {
    const resolved = resolve(request.projectDir, request.resource);
    const systemRoot = extensionDataRoot(resourcesDir, request.extensionId ?? principalExtensionId(request), request.extensionKind);
    if (request.capability === "file-write" && systemRoot && isSameOrInsideDirectory(systemRoot, resolved)) {
      return { effect: "deny", reason: "System extension data is read-only" };
    }
    if (isOwnDataOperation(request)) return { effect: "allow" };
    if (!agentResourceReadPath(request) && (pathInside(agentDir, resolved) || isPrivateProjectPath(request.projectDir, resolved))) return { effect: "deny", reason: "宿主状态、授权、凭据及扩展私有数据不能作为普通业务文件访问" };
    if (!canAccessExecutionDirectory(request.constraints ?? {}, resolved)) {
      return { effect: "deny", reason: "资源路径超出当前项目及已加入共享的范围" };
    }
    if (settings.directoryRestriction === "project" && request.capability === "file-write" && !pathInside(request.projectDir, resolved)
      && workspaceAccess.sharedAccess(request.projectDir, resolved) !== "write") return { effect: "deny", reason: "这个共享只允许查看，不能修改原件" };
  }

  if (isBuiltin(request) || settings.approvalMode === "trusted") return { effect: "allow" };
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
  }, () => runtime.approvals.request(capabilityRequest, request.waitTimeoutMs, request.signal, settings.approvalMode !== "off" && !request.background));
  const decision: ExecutionDecision = { effect: result.effect, reason: result.reason };
  recordExecutionAudit({ request, decision });
  if (result.effect !== "allow") throw new ExecutionPolicyError(decision, request);
  return { request: capabilityRequest, result };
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

/** Business roots are intersected; private storage is separately assigned by identity. */
export function applyExtensionStorageBoundary<T extends ExecutionContextRequest>(request: T, settings: ProjectRuntimeSettings): T & ExecutionContextRequest {
  const isolationRoots = intersectDirectoryRoots(request.constraints?.roots,
    settings.executionProfile === "isolated-strict" || settings.directoryRestriction === "project" ? projectBusinessRoots(request.projectDir) : undefined);
  const extensionId = request.extensionId ?? principalExtensionId(request);
  const principal = [...(request.chain ?? [])].reverse().find(item => ["app", "plugin", "skill"].includes(item.kind));
  const kind = request.extensionKind ?? (principal?.kind as ExecutionRequest["extensionKind"]) ?? "plugin";
  const data = extensionId ? resolveExtensionDataDirectories({ id: extensionId, kind, projectDir: request.projectDir,
    agentDir: request.extensionAgentDir ?? agentDir, resourcesDir, dataScopes: request.extensionDataScopes,
    installationScope: request.extensionInstallationScope }) : {};
  const dataRoots = [data.project, data.global, data.system].filter((root): root is string => Boolean(root));
  const suppliedRoot = request.directoryRoot ? resolve(request.directoryRoot) : undefined;
  // directoryRoot is host-owned. A caller may narrow its own data root (for
  // example an App instance directory), but can never point the request at a
  // sibling extension or an arbitrary filesystem location.
  if (suppliedRoot && !dataRoots.some(root => isSameOrInsideDirectory(root, suppliedRoot))) {
    return { ...request, constraints: { ...request.constraints, roots: [], extensionStorage: undefined } };
  }
  const ownOnly = (request.chain ?? []).some(p => (p.kind === "app" || p.kind === "plugin") && workspaceAccess.fileMode(request.projectDir, { kind: p.kind, id: p.id }) === "own")
    || (kind === "app" || kind === "plugin") && Boolean(extensionId) && workspaceAccess.fileMode(request.projectDir, { kind, id: extensionId! }) === "own";
  const resourceReadPath = agentResourceReadPath(request);
  const roots = resourceReadPath ? [resourceReadPath] : ownOnly ? [] : isolationRoots;
  const storageData = { ...data };
  if (suppliedRoot) {
    for (const layer of ["project", "global", "system", "default", "globalDefaults", "systemDefaults"] as const) {
      if (data[layer] && isSameOrInsideDirectory(data[layer], suppliedRoot)) storageData[layer] = suppliedRoot;
      else delete storageData[layer];
    }
  }
  if(ownOnly&&(request.chain??[]).some(p=>(p.kind==='app'||p.kind==='plugin')&&workspaceAccess.fileMode(request.projectDir,{kind:p.kind,id:p.id})==='own'&&(p.id!==extensionId||p.kind!==kind)))for(const layer of Object.keys(storageData))delete storageData[layer as keyof typeof storageData];
  // Always replace caller/parent storage, including on non-extension requests.
  return { ...request, constraints: { ...request.constraints, roots, ...(resourceReadPath ? { readOnly: true } : {}),
    extensionStorage: extensionId ? { id: extensionId, kind, data: storageData } : undefined } };
}

function isPrivateProjectPath(projectDir: string, path: string): boolean {
  const privateRoot = resolve(projectDir, ".pi");
  if (!pathInside(privateRoot, path)) return path.split(/[\\/]/).some(part=>part.toLowerCase()===".pi");
  const relative = path.slice(privateRoot.length).replaceAll("\\", "/").replace(/^\//, "").toLowerCase();
  return !["agents.md", "skills", "prompts"].some(allowed => relative === allowed || relative.startsWith(allowed + "/"));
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
  const capability = mapCapability(request.capability);
  const principal = createSystemPrincipal({
    projectId: request.projectDir,
    projectPath: request.projectDir,
    sessionId: request.sessionId,
    taskId: request.taskId,
    chain: request.chain ?? [{ kind: "project", id: request.projectDir },
      ...(request.extensionId ? [{ kind: request.extensionKind ?? "plugin" as const, id: request.extensionId }] : [{ kind: "runtime" as const, id: "pinory-runtime" }])]
  });
  let resource: ResourceSelector | undefined;
  // An explicit logical target (for example a task) keeps its identity even
  // when the operation uses a command as its execution transport.
  if (request.command && (!request.resource || !request.resourceKind || request.resourceKind === "command")) {
    const shell = request.operation === "bash" || request.operation === "powershell";
    resource = { kind: "command", executable: request.command, cwd: request.constraints?.cwd ?? request.projectDir, shell: shell ? "shell" : undefined };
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
  const withResourceRead = copyAgentResourceRead(request, capabilityRequest);
  return isBuiltin(request) ? markBuiltin(withResourceRead) : withResourceRead;
}

function isPathResource(request: ExecutionRequest): boolean {
  return !request.resourceKind || request.resourceKind === "path";
}

function approvalRequiredForSettings(request: ExecutionRequest, settings: ProjectRuntimeSettings): boolean {
  if (isOwnDataOperation(request)) return false;
  if (settings.approvalMode === "trusted") return false;
  if (settings.approvalMode === "manual") return requiresApproval(request);
  return requiresBackgroundApproval(request);
}

function isOwnDataOperation(request: ExecutionRequest): boolean {
  if (request.usesSecret || !request.resource || !isPathResource(request) || !["file-read", "file-write"].includes(request.capability)) return false;
  const access = extensionStorageAccess(request.constraints, request.resource, request.projectDir);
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
    case "agent-invoke": return "agent.invoke";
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
    || request.capability === "agent-invoke";
}
