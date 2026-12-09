import type { ExecutionMode } from "./execution-mode.ts";

export function botSourceProjectIssue(mode: ExecutionMode | undefined): string | undefined {
  return mode === "project-isolated" ? undefined : "Bot 的来源项目必须启用隔离运行。请联系管理员在账号系统切换项目的执行模式。";
}

export const botAvailabilityReasons = ["retired", "access-expired", "author-paused", "host-offline", "source-unavailable", "withdrawing"] as const;

export type BotCard = {
  id: string;
  name: string;
  description: string;
  nameOverride?: string;
  dutyOverride?: string;
  contextBudget?: number;
  outputRetentionDays?: number;
  retainedMiB?: number | null;
  retainHistory?: boolean;
  draftProfile?: { name: string; description: string; contextBudget?: number };
  agentId?: string;
  kind: "own" | "external";
  product?: string;
  invitationPending?: boolean;
  optionalInvitation?: boolean;
  freeInvitation?: boolean;
  shortcut: boolean;
  hosted?: boolean;
  unavailableReason?: typeof botAvailabilityReasons[number];
  sourceDetached?: boolean;
  state: "private" | "live" | "paused" | "retired";
};

export type BotRunView = {
  id: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  conversationId?: string;
  message?: string;
  attachments?: string[];
  text?: string;
  files?: { index: number; name: string; size: number; sha256?: string; savedPath?: string }[];
  outputsExpireAt?: number;
  error?: string;
  chargedUnits?: string;
  usageGrant?: "owner" | "purchase" | "invitation";
  settling?: boolean;
  createdAt: number;
  dueAt?: number;
  finishedAt?: number;
};

export type BotRunProgress = "queued" | "running" | "settling";
export type BotRunStatusResponse = {
  run: BotRunView;
  /** The host handled the wait hint; omitted when it only returns a snapshot. */
  watching?: true;
  /** On execution completion, null means the conversation has no retained work. */
  workExpiresAt?: number | null;
};
export function botRunProgress(run: Pick<BotRunView, "status" | "settling">): BotRunProgress | undefined {
  if (run.status === "queued" || run.status === "running") return run.status;
  return run.settling ? "settling" : undefined;
}
export function parseBotRunProgress(value: unknown): BotRunProgress | undefined {
  return value === "queued" || value === "running" || value === "settling" ? value : undefined;
}

export type BotSessionSummary = {
  id: string;
  title: string;
  updatedAt: number;
};
export type BotSessionPage = { sessions: BotSessionSummary[]; before?: string };
export type BotAllowance = { maximum: number; free: boolean; plan?: "monthly" | "flow"; resetAt?: string };
export type BotConversationPage = {
  runs: BotRunView[];
  before?: string;
  workExpiresAt?: number;
};
export type BotPushMessage = {
  id: string;
  dueAt: string;
  publishedAt: string;
  text: string;
  conversationId: string;
  hasFiles: boolean;
};
export type BotPushInbox = {
  items: BotPushMessage[];
  before?: string;
};
export type BotDeliveryFiles = {
  files: NonNullable<BotRunView["files"]>;
  expiresAt?: number;
};

export type BotInvitationPage = {
  state: BotCard["state"];
  items: { email: string; accepted: boolean }[];
  after?: string;
  localVaultEnabled?: boolean;
  sourceProjectIssue?: string;
};
export type BotConfiguration = {
  state: BotCard["state"];
  activeDigest: string | null;
  pendingDigest: string | null;
};
export type BotCapabilityIssue = { name: string; reason: string };
export type BotConfigurationView = BotConfiguration & {
  capabilityIssues: BotCapabilityIssue[];
  sourceProjectIssue?: string;
  sourceModelIssue?: string;
  planManagementUrl?: string;
  marketManagementUrl?: string;
  localVaultEnabled?: boolean;
};
export const botSourceModelRequired = "BOT_SOURCE_MODEL_REQUIRED";
export type BotDataAccessPolicy = {
  directories: string[];
  extensionData: string[];
};
export const botLocalVaultExtension = "plugin:pi-secrets-local";
export function botInheritsLocalVault(policy: BotDataAccessPolicy): boolean {
  return policy.extensionData.includes(botLocalVaultExtension);
}
export type BotDataAccessCatalog = {
  policy: BotDataAccessPolicy;
  directory: string;
  folders: { name: string; path: string }[];
  hasMoreFolders: boolean;
  extensions: { id: string; name: string; kind: "app" | "plugin" | "skill"; access?: "core-vault" | "browser-workflows"; unavailable?: true }[];
};

export const maxBotDescriptionLength = 200;
export const maxBotNameLength = 100;
export type BotPresentationPatch = { name?: string; description?: string };
export type BotProfilePatch = BotPresentationPatch & {
  contextBudget?: number | null;
  outputRetentionDays?: number;
  retainedMiB?: number | null;
  retainHistory?: boolean;
};
export type BotHostStorageSettings = {
  retentionDays: number;
  totalMiB: number;
};
export const defaultBotHostStorage: BotHostStorageSettings = {
  retentionDays: 7,
  totalMiB: 512,
};
export const maxBotHostStorage: BotHostStorageSettings = {
  retentionDays: 30,
  totalMiB: 4096,
};
export const minBotContextBudget = 1024;
export const maxBotContextBudget = 2_000_000;
export { defaultBotTaskMaximum } from "../../resources/extension-runtime/bot-task-contract.ts";
export const defaultBotOutputRetentionDays = 7;
export const maxBotOutputRetentionDays = 30;
export const defaultBotRetainedMiB = 128;
export const maxBotRetainedMiB = 1024;
export const maxBotInputBytes = 8 * 1024 * 1024;
export const maxBotFileCount = 16;
export const maxBotOutputBytes = 64 * 1024 * 1024;
export const maxBotOutputFiles = 32;
export const maxBotWorkBytes = 64 * 1024 * 1024;
export const maxBotWorkEntries = 2048;

export const isOrdinaryBotFileName = (name: string) =>
  Boolean(
    name &&
    !name.startsWith(".") &&
    !name.startsWith(" ") &&
    !/[\\/:*?"<>|\p{Cc}\p{Cs}]|[. ]$/u.test(name) &&
    !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(name),
  );
export const isBotAttachmentName = (name: string) =>
  isOrdinaryBotFileName(name) && new TextEncoder().encode(name).length <= 240;

export type BotProjectFile = { path: string; name: string; size: number };
