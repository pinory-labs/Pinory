import type { ApprovalMode } from "../shared/permission-categories.ts";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomic } from "./json-file.ts";
import { readSettingsRecord } from "./extension-settings.ts";
import { DEFAULT_USER_WAIT_MS } from "./user-wait.ts";

export type DirectoryRestrictionMode = "unrestricted" | "project";

export type ProjectRuntimeSettings = {
  directoryRestriction: DirectoryRestrictionMode;
  disabledCapabilityTools: string[];
  codemodeEnabled: boolean;
  executionProfile: "trusted-local" | "isolated-strict";
  approvalMode: ApprovalMode;
  approvalTimeoutMs: number;
  compressOldToolResults: boolean;
};

export const MIN_APPROVAL_TIMEOUT_MS = 10_000;
export const MAX_APPROVAL_TIMEOUT_MS = 5 * 60_000;

export function isExecutionProfile(value: unknown): value is ProjectRuntimeSettings["executionProfile"] {
  return value === "trusted-local" || value === "isolated-strict";
}

export function isApprovalMode(value: unknown): value is ProjectRuntimeSettings["approvalMode"] {
  return value === "smart" || value === "manual" || value === "off" || value === "trusted";
}

type SettingsRecord = Record<string, unknown>;

const namespaceKey = "pinory";
const defaultDisabledCapabilityTools = ["imageGeneration", "videoGeneration", "textToSpeech", "speechToText"];

export function readProjectRuntimeSettings(projectDir: string): ProjectRuntimeSettings {
  const settings = readSettingsRecord(projectSettingsPath(projectDir));
  const appSettings = readRecord(settings[namespaceKey]);
  return {
    directoryRestriction: readDirectoryRestrictionMode(appSettings.directoryRestriction),
    disabledCapabilityTools: readDisabledCapabilityTools(appSettings),
    codemodeEnabled: appSettings.codemodeEnabled === true,
    executionProfile: readExecutionProfile(appSettings.executionProfile),
    approvalMode: readApprovalMode(appSettings.approvalMode),
    approvalTimeoutMs: readApprovalTimeoutMs(appSettings.approvalTimeoutMs),
    compressOldToolResults: appSettings.compressOldToolResults === true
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
  if (patch.executionProfile !== undefined) appSettings.executionProfile = readExecutionProfile(patch.executionProfile);
  if (patch.approvalMode !== undefined) appSettings.approvalMode = readApprovalMode(patch.approvalMode);
  if (patch.approvalTimeoutMs !== undefined) appSettings.approvalTimeoutMs = readApprovalTimeoutMs(patch.approvalTimeoutMs);
  if (patch.compressOldToolResults !== undefined) {
    if (patch.compressOldToolResults) appSettings.compressOldToolResults = true;
    else delete appSettings.compressOldToolResults;
  }

  if (patch.directoryRestriction !== undefined) {
    const mode = readDirectoryRestrictionMode(patch.directoryRestriction);
    if (mode === "unrestricted") {
      delete appSettings.directoryRestriction;
    } else {
      appSettings.directoryRestriction = mode;
    }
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

  mkdirSync(join(projectDir, ".pi"), { recursive: true });
  writeJsonAtomic(filePath, settings);
  return readProjectRuntimeSettings(projectDir);
}

export function buildDirectoryRestrictionPrompt(projectDir: string): string | undefined {
  const settings = readProjectRuntimeSettings(projectDir);
  if (settings.directoryRestriction !== "project") return undefined;
  return [
    "目录操作边界：本项目启用了“本 agent 的项目目录”限制。",
    `项目目录：${projectDir}`,
    "除非用户明确调整目录限制，否则文件读取、写入、删除、移动、编辑、脚本和命令执行都只应作用于这个项目目录及其子目录。",
    "如果任务需要访问项目目录外的路径，先说明被目录限制阻止，并请用户调整目录限制。"
  ].join("\n");
}

export function isDirectoryRestrictionMode(value: unknown): value is DirectoryRestrictionMode {
  return value === "unrestricted" || value === "project";
}

function readDirectoryRestrictionMode(value: unknown): DirectoryRestrictionMode {
  return isDirectoryRestrictionMode(value) ? value : "unrestricted";
}

function readExecutionProfile(value: unknown): ProjectRuntimeSettings["executionProfile"] {
  return isExecutionProfile(value) ? value : "trusted-local";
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
