import { isExecutionMode, type ExecutionMode } from "../shared/execution-mode.ts";
import type { ApprovalMode } from "../shared/permission-categories.ts";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomic } from "./json-file.ts";
import { readSettingsRecord } from "./extension-settings.ts";
import { DEFAULT_USER_WAIT_MS } from "./user-wait.ts";
import { readProjectSecuritySettings, writeProjectSecuritySettings } from "./project-store.ts";
import { readHostApprovalPolicy, writeHostApprovalPolicy } from "./control-plane/security.ts";

export type ProjectRuntimeSettings = {
  executionMode: ExecutionMode;
  disabledCapabilityTools: string[];
  codemodeEnabled: boolean;
  approvalMode: ApprovalMode;
  approvalTimeoutMs: number;
};

export const MIN_APPROVAL_TIMEOUT_MS = 10_000;
export const MAX_APPROVAL_TIMEOUT_MS = 5 * 60_000;

export function isApprovalMode(value: unknown): value is ProjectRuntimeSettings["approvalMode"] {
  return value === "smart" || value === "manual" || value === "off" || value === "trusted";
}

type SettingsRecord = Record<string, unknown>;

const namespaceKey = "pinory";
const defaultDisabledCapabilityTools = ["imageGeneration", "videoGeneration", "textToSpeech", "speechToText"];

export function readProjectRuntimeSettings(projectDir: string): ProjectRuntimeSettings {
  const settings = readSettingsRecord(projectSettingsPath(projectDir));
  const appSettings = readRecord(settings[namespaceKey]);
  const securitySettings = readProjectSecuritySettings(projectDir);
  const approval = readHostApprovalPolicy(projectDir);
  return {
    executionMode: securitySettings.executionMode,
    disabledCapabilityTools: readDisabledCapabilityTools(appSettings),
    codemodeEnabled: appSettings.codemodeEnabled === true,
    approvalMode: readApprovalMode(approval?.approvalMode),
    approvalTimeoutMs: readApprovalTimeoutMs(approval?.approvalTimeoutMs)
  };
}

export function writeProjectRuntimeSettings(
  projectDir: string,
  patch: Partial<ProjectRuntimeSettings>
): ProjectRuntimeSettings {
  const filePath = projectSettingsPath(projectDir);
  const settings = readSettingsRecord(filePath);
  const appSettings = { ...readRecord(settings[namespaceKey]) };
  if (patch.codemodeEnabled !== undefined) appSettings.codemodeEnabled = patch.codemodeEnabled === true;
  if (patch.approvalMode !== undefined && !isApprovalMode(patch.approvalMode)) throw new Error("审批模式无效");
  if (patch.approvalTimeoutMs !== undefined && !isApprovalTimeoutMs(patch.approvalTimeoutMs)) throw new Error("审批等待时间无效");
  if (patch.approvalMode !== undefined || patch.approvalTimeoutMs !== undefined) {
    const current = readProjectRuntimeSettings(projectDir);
    writeHostApprovalPolicy(projectDir, {
      approvalMode: patch.approvalMode ?? current.approvalMode,
      approvalTimeoutMs: patch.approvalTimeoutMs ?? current.approvalTimeoutMs
    });
  }
  // Project configuration never carries authority, including stale/user-written keys.
  delete appSettings.approvalMode;
  delete appSettings.approvalTimeoutMs;

  if (patch.executionMode !== undefined) {
    if (!isExecutionMode(patch.executionMode)) throw new Error("执行模式无效");
    writeProjectSecuritySettings(projectDir, { executionMode: patch.executionMode });
  }

  if (patch.disabledCapabilityTools !== undefined) {
    const disabledCapabilityTools = dedupeStrings(patch.disabledCapabilityTools);
    appSettings.disabledCapabilityTools = disabledCapabilityTools;
  }

  if (Object.keys(appSettings).length > 0) {
    settings[namespaceKey] = appSettings;
  } else {
    delete settings[namespaceKey];
  }

  if (patch.codemodeEnabled !== undefined || patch.disabledCapabilityTools !== undefined) {
    mkdirSync(join(projectDir, ".pi"), { recursive: true });
    writeJsonAtomic(filePath, settings);
  }
  return readProjectRuntimeSettings(projectDir);
}

export function buildExecutionBoundaryPrompt(projectDir: string): string | undefined {
  const settings = readProjectRuntimeSettings(projectDir);
  if (settings.executionMode !== "project-isolated") return undefined;
  return [
    "File access is limited to the current project and its authorized shares.",
    "Use paths relative to the project root (.), such as reports/result.csv or .pi/AGENTS.md. Omit the ./ prefix.",
    "For enabled Skills and Pinory documentation, use the supplied execution paths. Resolve a Skill's relative references against its SKILL.md directory. These read grants do not extend access to project data.",
    "Pi file tools, Bash, Apps, plugins, and Skills use the same project files and start at the project root by default. Each new command starts with a fresh working directory. Access shared files through the file API using the stable references supplied by the host.",
    "Paths outside the project and its authorized shares are rejected. Do not use Windows drive letters or other host paths."
  ].join("\n");
}

function readApprovalMode(value: unknown): ProjectRuntimeSettings["approvalMode"] {
  return isApprovalMode(value) ? value : "smart";
}

export function isApprovalTimeoutMs(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= MIN_APPROVAL_TIMEOUT_MS && value <= MAX_APPROVAL_TIMEOUT_MS;
}

function readApprovalTimeoutMs(value: unknown): number {
  return isApprovalTimeoutMs(value) ? value : DEFAULT_USER_WAIT_MS;
}

export function isCapabilityToolEnabledInProject(settings: ProjectRuntimeSettings, kind: string): boolean {
  return !settings.disabledCapabilityTools.includes(kind);
}

function projectSettingsPath(projectDir: string): string {
  return join(projectDir, ".pi", "settings.json");
}

function readRecord(value: unknown): SettingsRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as SettingsRecord : {};
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? dedupeStrings(value.filter((item): item is string => typeof item === "string")) : [];
}

function readDisabledCapabilityTools(appSettings: SettingsRecord): string[] {
  if (Object.prototype.hasOwnProperty.call(appSettings, "disabledCapabilityTools")) {
    return readStringArray(appSettings.disabledCapabilityTools);
  }
  return [...defaultDisabledCapabilityTools];
}

function dedupeStrings(values: string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}
