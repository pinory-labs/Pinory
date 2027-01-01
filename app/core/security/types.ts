import type { ApprovalMode, PermissionCategory } from "../../shared/permission-categories.ts";
export type SecurityPlatform = "windows" | "linux" | "darwin" | "other";

export type PermissionEffect = "deny" | "ask" | "allow";
export type GrantScope = "once" | "session" | "task" | "project" | "installation" | "permanent";

export type Capability =
  | "fs.read"
  | "fs.write"
  | "fs.share"
  | "resource.uninstall"
  | "project.config"
  | "process.exec"
  | "process.shell"
  | "process.spawn"
  | "process.signal"
  | "net.connect"
  | "net.listen"
  | "secret.use"
  | "agent.collaborate"
  | "browser.control"
  | "mcp.connect"
  | "mcp.invoke"
  | "plugin.load"
  | "app.load"
  | "codemode.run"
  | "agent.invoke"
  | "system.modify";

export type PrincipalKind =
  | "user"
  | "project"
  | "session"
  | "runtime"
  | "plugin"
  | "app"
  | "skill"
  | "mcp-server"
  | "codemode"
  | "task-run"
  | "channel-worker"
  | "child-process";

export type PrincipalRef = {
  kind: PrincipalKind;
  id: string;
  label?: string;
  version?: string;
  fingerprint?: string;
};

export type PrincipalContext = {
  requestId: string;
  instanceId?: string;
  userId?: string;
  ownerSessionId?: string;
  root: PrincipalRef;
  chain: PrincipalRef[];
  projectId?: string;
  projectPath?: string;
  agentId?: string;
  sessionId?: string;
  taskId?: string;
  pluginId?: string;
  appId?: string;
  appInstanceId?: string;
  mcpServerId?: string;
  createdAt: string;
};

export type ResourceSelector =
  | { kind: "path"; path: string; access?: "read" | "write" | "delete" }
  | { kind: "execution-path"; path: string; access: "read" | "write" }
  | { kind: "command"; executable: string; arguments?: string[]; cwd?: string; shell?: string }
  | { kind: "network"; protocol?: string; host: string; port?: number; direction?: "outbound" | "inbound" }
  | { kind: "secret"; provider: string; reference?: string; field?: string; origin?: string; operationBinding?: string }
  | { kind: "mcp"; server: string; tool?: string; configuration?: string; argumentsHash?: string }
  | { kind: "plugin"; plugin: string; version?: string; fingerprint?: string }
  | { kind: "app"; app: string; version?: string; fingerprint?: string }
  | { kind: "task"; task: string }
  | { kind: "browser"; instance?: string; origin?: string }
  | { kind: "generic"; value: string };

export type ExecutionConstraints = {
  cwd?: string;
  roots?: string[];
  /** Host-issued access to global Pinory files. */
  globalAccess?: "deny" | "read" | "write";
  /** Host-issued full filesystem access for the project Agent in unrestricted local mode. */
  unrestrictedLocalAgent?: boolean;
  /** Host-derived access to .pi; nested callers may only narrow it. */
  projectConfig?: boolean;
  /** Host-issued task ceiling. It cannot be widened by nested tools. */
  readOnly?: boolean;
  /** Host-assigned private storage; independent of business roots. Never accept from worker RPC. */
  extensionStorage?: {
    id: string;
    kind: "app" | "plugin" | "skill";
    data: import("../../../resources/extension-runtime/extension-data.ts").ExtensionDataDirectories;
    /** Host-verified installed code; valid as a read-only execution cwd only. */
    packagePath?: string;
  };
  network?: "allow" | "deny" | "proxy";
  timeoutMs?: number;
  maxOutputBytes?: number;
  maxMemoryBytes?: number;
  maxProcesses?: number;
  containerImage?: string;
  containerUser?: string;
  allowedEnvironment?: string[];
  runner?: import("./sandbox/types.ts").RunnerBackend;
};

export type CapabilityRequest = {
  capability: Capability;
  operation: string;
  resource?: ResourceSelector;
  principal: PrincipalContext;
  constraints?: ExecutionConstraints;
  reason?: string;
  interactive?: boolean;
  parentRequestId?: string;
  source?: string;
  summary?: string;
  sensitiveValues?: string[];
  approvalRequired?: boolean;
};

export type SecurityRule = {
  id: string;
  effect: PermissionEffect;
  capability: Capability | `${string}.*` | "*";
  principal?: string | string[];
  resourceKind?: ResourceSelector["kind"];
  resourcePattern?: string;
  scope?: GrantScope;
  expiresAt?: string;
  reason?: string;
};

export type SecurityPolicy = {
  approvalMode?: ApprovalMode;
  version: number;
  defaults: Partial<Record<Capability, PermissionEffect>>;
  hardDeny: Array<Capability | `${string}.*` | "*">;
  rules: SecurityRule[];
  sourcePermissions?: Record<string, Partial<Record<PermissionCategory, PermissionEffect>>>;
  projectRoots?: string[];
  runner?: {
    defaultBackend?: ExecutionConstraints["runner"];
    requireIsolationFor?: Capability[];
  };
};

export type SecurityGrant = {
  category?: PermissionCategory;
  owner?: PrincipalRef;
  id: string;
  effect: "allow" | "deny";
  scope: GrantScope;
  capability: Capability | `${string}.*` | "*";
  principalId: string;
  resourceKind?: ResourceSelector["kind"];
  resourcePattern?: string;
  createdAt: string;
  requestId?: string;
  expiresAt?: string;
  taskId?: string;
  sessionId?: string;
  projectId?: string;
  reason?: string;
  revokedAt?: string;
  operation?: string;
  resourceFingerprint?: string;
  principalFingerprint?: string;
  /** Host-approved, noninteractive credential use for one source Agent. */
  automaticSecretAgentId?: string;
  credentialAction?: { definition: import("../../shared/credential-actions.ts").CredentialActionDefinition; secretRef: import("../secret-ref.ts").SecretRef };
};

export type PolicySnapshot = {
  id: string;
  createdAt: string;
  policyVersion: number;
  request: CapabilityRequest;
  grants: SecurityGrant[];
  effectiveConstraints: ExecutionConstraints;
};

export type AuthorizationResult = {
  effect: PermissionEffect;
  reason: string;
  snapshot: PolicySnapshot;
  matchedRuleIds: string[];
};

export type SecurityAuditEvent = {
  id: string;
  at: string;
  type: "requested" | "evaluated" | "approved" | "denied" | "started" | "completed" | "failed" | "cancelled" | "revoked" | "secret-issued";
  requestId: string;
  parentRequestId?: string;
  principal: PrincipalContext;
  capability: Capability | `${string}.*` | "*";
  operation: string;
  resource?: ResourceSelector;
  effect?: PermissionEffect;
  reason?: string;
  policyVersion?: number;
  grantId?: string;
  runner?: string;
  pid?: number;
  durationMs?: number;
  errorCode?: string;
  metadata?: Record<string, string | number | boolean | null>;
};

export type SecurityAuditSink = (event: SecurityAuditEvent) => void;

export type SecurityGrantStore = {
  load(): SecurityGrant[];
  save(grants: SecurityGrant[]): void;
};

export function currentSecurityPlatform(): SecurityPlatform {
  if (process.platform === "win32") return "windows";
  if (process.platform === "linux") return "linux";
  if (process.platform === "darwin") return "darwin";
  return "other";
}
