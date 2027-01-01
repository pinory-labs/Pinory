import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { pathInside, permissionOwner, principalFingerprint, resourceFingerprint } from "./resources.ts";
import { permissionCategory, permissionSourceKey, permissionSourcesFromChain } from "../../shared/permission-categories.ts";
import { redactSecurityResource, redactSecurityText } from "./audit.ts";
import { extensionStorageAccess } from "./directory-access.ts";
import { isBuiltin } from "../builtin-trust.ts";
import { isScopedServiceRead } from "./scoped-service-read.ts";
import { agentResourceReadPath } from "../agent-resources.ts";
import { installedPackageReadPath } from "../extension-code.ts";
import { resourcesDir } from "../paths.ts";
import { isManagedRuntimeCatalogInstallation, isManagedRuntimeInstallation } from "./managed-resources.ts";
import { isProjectConfigPath, projectConfigAllowed, projectConfigWriteIssue } from "./project-config.ts";
import { executionFileBinding } from "./execution-file-resource.ts";
import { isHostPrivatePath } from "./host-private-files.ts";
import type {
  AuthorizationResult,
  Capability,
  CapabilityRequest,
  ExecutionConstraints,
  PermissionEffect,
  PolicySnapshot,
  SecurityGrant,
  SecurityPolicy,
  SecurityRule
} from "./types.ts";

const defaultEffects: Record<Capability, PermissionEffect> = {
  "fs.read": "allow",
  "fs.write": "ask",
  "project.config": "deny",
  "process.exec": "ask",
  "process.shell": "deny",
  "process.spawn": "ask",
  "process.signal": "ask",
  "net.connect": "ask",
  "net.listen": "deny",
  "secret.use": "ask",
  "agent.collaborate": "ask",
  "browser.control": "ask",
  "mcp.connect": "ask",
  "mcp.invoke": "ask",
  "plugin.load": "ask",
  "app.load": "ask",
  "codemode.run": "ask",
  "agent.invoke": "ask",
  "fs.share": "ask",
  "resource.uninstall": "ask",
  "system.modify": "deny"
};

export function createDefaultSecurityPolicy(projectRoots: string[] = []): SecurityPolicy {
  return {
    version: 1,
    defaults: { ...defaultEffects },
    hardDeny: ["system.modify"],
    rules: [],
    projectRoots: projectRoots.map((root) => resolve(root)),
    runner: {
      defaultBackend: "restricted-local",
      requireIsolationFor: ["process.shell", "system.modify", "net.listen"]
    }
  };
}

export type EvaluatePolicyOptions = {
  policy: SecurityPolicy;
  grants?: SecurityGrant[];
  now?: Date;
};

export function evaluateCapabilityRequest(
  request: CapabilityRequest,
  options: EvaluatePolicyOptions
): AuthorizationResult {
  const now = options.now ?? new Date();
  const storage = request.constraints?.extensionStorage;
  const owner = [...request.principal.chain].reverse().find(item => ["app", "plugin", "skill"].includes(item.kind));
  if (storage && (owner?.id !== storage.id || owner.kind !== storage.kind)) {
    request = { ...request, constraints: { ...request.constraints, extensionStorage: undefined } };
  }
  const policy = options.policy;
  const grants = (options.grants ?? []).filter((grant) => !isExpired(grant, now) && !grant.revokedAt);
  const matchedRuleIds: string[] = [];

  let effect: PermissionEffect = "deny";
  let reason = "Pinory 安全策略默认拒绝此能力";
  const rules = policy.rules.filter((rule) => matchesRule(rule, request, now));
  const applicableGrants = grants.filter((grant) => matchesGrant(grant, request, now));
  const category=permissionCategory(request.capability);
  const preference=category?policy.sourcePermissions?.[permissionSourceKey(permissionOwner(request))]?.[category]:undefined;
  const deniedSource = category && permissionSourcesFromChain(request.principal.chain)
    .find(source => policy.sourcePermissions?.[permissionSourceKey(source)]?.[category] === "deny");
  const pathResource = request.resource?.kind === "path" ? request.resource : undefined;
  const managedRuntimeInstallation = isManagedRuntimeInstallation(request);
  const managedRuntimeCatalogInstallation = isManagedRuntimeCatalogInstallation(request);
  const unrestrictedLocalAgent = request.constraints?.unrestrictedLocalAgent === true;
  const storageAccess = pathResource && ["fs.read", "fs.write"].includes(request.capability)
    ? extensionStorageAccess(request.constraints, pathResource.path, request.principal.projectPath) : undefined;
  const projectConfig = request.constraints?.projectConfig !== false
    && projectConfigAllowed(request.principal.chain, policy.sourcePermissions);
  for (const rule of rules) matchedRuleIds.push(rule.id);
  for (const grant of applicableGrants) matchedRuleIds.push(grant.id);

  const layoutIssue = request.capability === "fs.write" && pathResource && projectConfigWriteIssue(request.principal.projectPath,pathResource.path,request.operation);
  if (layoutIssue) {
    reason = layoutIssue;
  } else if (request.constraints?.readOnly && request.capability !== "fs.read") {
    reason = "本次任务仅允许读取资料";
  } else if (request.resource?.kind === "execution-path" && (!executionFileBinding(request) || !["fs.read", "fs.write"].includes(request.capability))) {
    reason = "执行环境文件引用无效或超出调用方权限";
  } else if (matchesAnyCapability(policy.hardDeny, request.capability)) {
    reason = "此能力属于安装级硬性禁止项";
  } else if (pathResource && isHostPrivatePath(pathResource.path, request.principal.projectPath)) {
    reason = "宿主认证和授权数据只能通过受控接口使用";
  } else if (deniedSource && !storageAccess) {
    reason = "调用来源已被禁止使用这项能力，后续工具不能扩大权限";
  } else if (policy.approvalMode !== "trusted" && (rules.some(rule => rule.effect === "deny") || applicableGrants.some(grant => grant.effect === "deny"))) {
    reason = resolveDecision(policy, rules, applicableGrants, request).reason;
  } else if (request.capability === "resource.uninstall" && policy.approvalMode !== "trusted") {
    // Only an explicit grant for this installation scope and data mode can allow removal.
    const decision = resolveDecision(policy, rules.filter(rule => rule.effect === "deny"),
      applicableGrants.filter(grant => grant.effect === "deny" || grant.capability === request.capability && grant.operation === request.operation),
      { ...request, approvalRequired: true }, preference === "deny" ? "deny" : undefined);
    effect = decision.effect; reason = decision.reason;
  } else if (request.capability === "secret.use") {
    // An enabled credential category permits requesting a binding, not every account.
    // Neither trusted mode nor a bundled helper can manufacture the user's binding.
    const decision = resolveDecision(policy, rules.filter(rule => rule.effect !== "allow"),
      applicableGrants.filter(grant => grant.effect === "deny" || Boolean(grant.resourceFingerprint)),
      { ...request, approvalRequired: true }, preference === "deny" ? "deny" : undefined);
    effect = decision.effect; reason = decision.reason;
  } else if (request.capability === "project.config") {
    effect = projectConfig ? "allow" : "deny";
    reason = projectConfig ? "已允许访问本项目配置" : "请先开启此扩展的“修改项目配置”权限";
  } else if (pathResource && isProjectConfigPath(request.principal.projectPath, pathResource.path)
    && !projectConfig && !storageAccess && !installedPackageReadPath(request) && !agentResourceReadPath(request)) {
    reason = "请先开启此扩展的“修改项目配置”权限";
  } else if (!unrestrictedLocalAgent && pathResource && request.capability === "fs.write"
    && pathInside(resourcesDir, pathResource.path, request.principal.projectPath)) {
    // This boundary precedes permission rules, grants, trusted mode and roots.
    reason = "System resources are read-only";
  } else if (!unrestrictedLocalAgent && request.resource?.kind === "command" && request.resource.cwd
    && pathInside(resourcesDir, request.resource.cwd, request.principal.projectPath)) {
    reason = "System resources cannot be used as a writable command directory";
  } else if (pathResource && request.constraints?.roots && !storageAccess && !managedRuntimeCatalogInstallation
    && !request.constraints.roots.some(root => pathInside(root, pathResource.path, request.principal.projectPath))) {
    reason = "资源路径超出本次调用的文件范围";
  } else if (!unrestrictedLocalAgent && storageAccess === "read" && request.capability === "fs.write") {
    reason = "System extension data is read-only";
  } else if (storageAccess) {
    effect = "allow";
    reason = "扩展自有数据目录";
  } else if (!managedRuntimeInstallation && pathResource && !agentResourceReadPath(request) && !installedPackageReadPath(request) && policy.projectRoots?.length
    && !policy.projectRoots.some((root) => pathInside(root, pathResource.path, request.principal.projectPath))) {
    reason = "资源路径超出项目授权根目录";
  } else if (preference) {
    const dangerous=request.resource?.kind==="command"?findDangerousCommandReason([request.resource.executable,...(request.resource.arguments??[])].join(" ")):undefined;
    const decision=dangerous?{effect:"deny" as const,reason:dangerous}:resolveDecision(policy,rules,applicableGrants,request,preference);
    effect=decision.effect;reason=decision.reason;
  } else if (isBuiltin(request) && request.operation === "service.start" && request.source === "system"
    && (request.capability === "app.load" && request.resource?.kind === "app"
      || request.capability === "plugin.load" && request.resource?.kind === "plugin")) {
    effect = "allow";
    reason = "宿主启动已启用且已验证来源的随附服务";
  } else if (isScopedServiceRead(request) && request.capability === "net.connect" && request.resource?.kind === "generic"
    && !request.approvalRequired && !rules.some(rule => rule.effect === "ask")) {
    effect = "allow";
    reason = "通过宿主接口读取账号或商城";
  } else if (policy.approvalMode === "trusted") {
    effect = "allow";
    reason = "完全信任模式";
  } else if (request.resource?.kind === "command") {
    const command = [request.resource.executable, ...(request.resource.arguments ?? [])].join(" ");
    const dangerousReason = findDangerousCommandReason(command);
    if (dangerousReason) reason = dangerousReason;
    else {
      const decision = resolveDecision(policy, rules, applicableGrants, request);
      effect = decision.effect;
      reason = decision.reason;
    }
  } else {
    const decision = resolveDecision(policy, rules, applicableGrants, request);
    effect = decision.effect;
    reason = decision.reason;
  }

  const snapshot: PolicySnapshot = {
    id: randomUUID(),
    createdAt: now.toISOString(),
    policyVersion: policy.version,
    request: structuredClone({
      ...request,
      resource: redactSecurityResource(request.resource, request.sensitiveValues),
      reason: request.reason ? redactSecurityText(request.reason, request.sensitiveValues) : request.reason,
      summary: request.summary ? redactSecurityText(request.summary, request.sensitiveValues) : request.summary,
      sensitiveValues: undefined
    }),
    grants: structuredClone(applicableGrants),
    effectiveConstraints: mergeConstraints(policy, request)
  };

  return { effect, reason, snapshot, matchedRuleIds };
}

function resolveDecision(
  policy: SecurityPolicy,
  rules: SecurityRule[],
  grants: SecurityGrant[],
  request: CapabilityRequest,
  preference?: PermissionEffect,
): { effect: PermissionEffect; reason: string } {
  const denyRule = rules.find((rule) => rule.effect === "deny");
  if (denyRule) return { effect: "deny", reason: denyRule.reason ?? `策略规则：${denyRule.id}` };
  const denyGrant = grants.find((grant) => grant.effect === "deny");
  if (denyGrant) return { effect: "deny", reason: denyGrant.reason ?? `授权拒绝：${denyGrant.id}` };
  if (preference === "deny") return {effect:"deny",reason:"此来源已被禁止使用这项能力"};
  const allowGrant = grants.find((grant) => grant.effect === "allow");
  if (allowGrant) return { effect: "allow", reason: allowGrant.reason ?? `授权：${allowGrant.id}` };
  if (preference) return {effect:preference,reason:"此来源的操作权限设置"};
  const askRule = rules.find((rule) => rule.effect === "ask");
  if (askRule) return { effect: "ask", reason: askRule.reason ?? `策略规则：${askRule.id}` };
  if (request.approvalRequired) return { effect: "ask", reason: request.reason ?? "此操作需要用户审批" };
  const allowRule = rules.find((rule) => rule.effect === "allow");
  if (allowRule) return { effect: "allow", reason: allowRule.reason ?? `策略规则：${allowRule.id}` };
  const effect = policy.defaults[request.capability] ?? "deny";
  return { effect, reason: `默认策略：${effect}` };
}

export function mergeConstraints(policy: SecurityPolicy, request: CapabilityRequest): ExecutionConstraints {
  const constraints = { ...(request.constraints ?? {}) };
  constraints.projectConfig = constraints.projectConfig !== false && projectConfigAllowed(request.principal.chain, policy.sourcePermissions);
  const policyBackend = policy.runner?.defaultBackend;
  if (policyBackend && !constraints.runner) constraints.runner = policyBackend;
  if (policyBackend === "isolated-strict") {
    // Projects use one cross-platform isolation backend; callers cannot select
    // a different sandbox implementation for individual tasks.
    constraints.runner = "isolated-strict";
  }
  if (policy.projectRoots?.length && !agentResourceReadPath(request) && !installedPackageReadPath(request)) {
    const projectRoots = policy.projectRoots;
    constraints.roots = constraints.roots === undefined ? [...projectRoots]
      : [...new Set(constraints.roots.flatMap(root => projectRoots.flatMap(projectRoot => {
        if (pathInside(projectRoot, root, request.principal.projectPath)) return [resolve(request.principal.projectPath ?? ".", root)];
        if (pathInside(root, projectRoot, request.principal.projectPath)) return [projectRoot];
        return [];
      })))];
  }
  if (request.capability === "process.shell" && !constraints.runner) constraints.runner = "restricted-local";
  constraints.timeoutMs = clamp(constraints.timeoutMs ?? 300_000, 1, request.capability === "browser.control" ? 3660000 : 10 * 60 * 1000);
  constraints.maxOutputBytes = clamp(constraints.maxOutputBytes ?? 4 * 1024 * 1024, 1024, 64 * 1024 * 1024);
  return constraints;
}

function clamp(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
}

export function matchesRule(rule: SecurityRule, request: CapabilityRequest, now: Date): boolean {
  if (!matchesCapability(rule.capability, request.capability)) return false;
  if (rule.expiresAt && new Date(rule.expiresAt).getTime() <= now.getTime()) return false;
  if (rule.principal && !matchesPrincipal(rule.principal, request)) return false;
  if (rule.resourceKind && rule.resourceKind !== request.resource?.kind) return false;
  if (rule.resourcePattern && !matchesResourcePattern(rule.resourcePattern, request)) return false;
  return true;
}

export function matchesGrant(grant: SecurityGrant, request: CapabilityRequest, now: Date): boolean {
  if (grant.expiresAt && new Date(grant.expiresAt).getTime() <= now.getTime()) return false;
  if (grant.category ? grant.category !== permissionCategory(request.capability) : !matchesCapability(grant.capability, request.capability)) return false;
  if (grant.principalId !== "*" && !request.principal.chain.some((principal) => principal.id === grant.principalId)) return false;
  if (grant.scope === "once" && grant.requestId !== request.principal.requestId) return false;
  if (grant.scope === "session" && (!grant.sessionId || grant.sessionId !== request.principal.sessionId)) return false;
  if (grant.scope === "task" && (!grant.taskId || grant.taskId !== request.principal.taskId)) return false;
  if (grant.scope === "project" && (!grant.projectId || grant.projectId !== request.principal.projectId)) return false;
  if (grant.automaticSecretAgentId && grant.automaticSecretAgentId !== request.principal.agentId) return false;
  if (grant.projectId && grant.projectId !== request.principal.projectId) return false;
  if (grant.sessionId && grant.sessionId !== request.principal.sessionId) return false;
  if (grant.taskId && grant.taskId !== request.principal.taskId) return false;
  if (grant.owner) {
    const owner = permissionOwner(request);
    if (grant.owner.kind !== owner.kind || grant.owner.id !== owner.id) return false;
  }
  if (grant.operation && grant.operation !== request.operation) return false;
  if (grant.resourceFingerprint && grant.resourceFingerprint !== resourceFingerprint(request)) return false;
  if (grant.principalFingerprint && grant.principalFingerprint !== principalFingerprint(request)) return false;
  if (grant.resourceKind && grant.resourceKind !== request.resource?.kind) return false;
  if (grant.resourcePattern && !matchesResourcePattern(grant.resourcePattern, request)) return false;
  return true;
}

export function matchesCapability(pattern: string, capability: Capability): boolean {
  return pattern === "*" || pattern === capability || (pattern.endsWith(".*") && capability.startsWith(pattern.slice(0, -1)));
}

export function findDangerousCommandReason(command: string): string | undefined {
  const normalized = command.trim();
  if (!normalized) return "命令不能为空";
  if (/\$\([^\r\n]*\)|`[^`\r\n]+`/.test(normalized)) return "命令包含命令替换";
  if (/(^|[\s;&|])(?:sudo|runas)(?=\s|$)/i.test(normalized)) return "命令包含 sudo/runas，尝试提升权限";
  if (/\b(?:Start-Process\s+[^\r\n]*-Verb\s+RunAs|Set-ExecutionPolicy|Invoke-Expression|iex\s+)/i.test(normalized)) return "命令包含 PowerShell 提权或动态执行";
  if (/\b(?:diskpart|format(?:\.com)?|schtasks|bcdedit)\b/i.test(normalized)) return "命令涉及磁盘、计划任务或启动配置";
  if (/\b(?:curl|wget|Invoke-WebRequest)\b[^\r\n]*\|\s*(?:sh|bash|pwsh|powershell)\b/i.test(normalized)) return "命令把下载内容直接交给解释器";
  if (/(?:-EncodedCommand|\s-e\s+[A-Za-z0-9+/=]{32,})/i.test(normalized)) return "命令包含编码脚本";
  return undefined;
}

function matchesRuleCapability(pattern: string, capability: Capability): boolean {
  return matchesCapability(pattern, capability);
}

function matchesAnyCapability(patterns: Array<Capability | `${string}.*` | "*">, capability: Capability): boolean {
  return patterns.some((pattern) => matchesRuleCapability(pattern, capability));
}

function matchesPrincipal(pattern: string | string[], request: CapabilityRequest): boolean {
  const patterns = Array.isArray(pattern) ? pattern : [pattern];
  return patterns.some((item) => item === "*" || request.principal.chain.some((principal) => principal.id === item || principal.kind === item));
}

function matchesResourcePattern(pattern: string, request: CapabilityRequest): boolean {
  const resource = request.resource;
  if (!resource) return false;
  const value = resource.kind === "path" || resource.kind === "execution-path" ? resource.path
    : resource.kind === "command" ? resource.executable
      : resource.kind === "network" ? resource.host
        : resource.kind === "secret" ? `${resource.provider}:${resource.reference ?? ""}`
          : resource.kind === "mcp" ? `${resource.server}:${resource.tool ?? ""}`
            : resource.kind === "plugin" ? resource.plugin
              : resource.kind === "task" ? resource.task
                : resource.kind === "app" ? resource.app
                  : resource.kind === "browser" ? `${resource.instance ?? ""}:${resource.origin ?? ""}`
                    : resource.value;
  if (pattern === "*") return true;
  if (pattern.endsWith("*")) return value.startsWith(pattern.slice(0, -1));
  return value === pattern;
}

function isExpired(grant: SecurityGrant, now: Date): boolean {
  return Boolean(grant.expiresAt && new Date(grant.expiresAt).getTime() <= now.getTime());
}
