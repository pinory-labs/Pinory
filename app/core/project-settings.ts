import { isExecutionMode, type ExecutionMode } from "../shared/execution-mode.ts";
import type { ApprovalMode } from "../shared/permission-categories.ts";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomic } from "./json-file.ts";
import { readSettingsRecord } from "./extension-settings.ts";
import { DEFAULT_USER_WAIT_MS } from "./user-wait.ts";
import { readProjectSecuritySettings, writeProjectSecuritySettings } from "./project-store.ts";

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
  return {
    executionMode: securitySettings.executionMode,
    disabledCapabilityTools: readDisabledCapabilityTools(appSettings),
    codemodeEnabled: appSettings.codemodeEnabled === true,
    approvalMode: readApprovalMode(appSettings.approvalMode),
    approvalTimeoutMs: readApprovalTimeoutMs(appSettings.approvalTimeoutMs)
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
  if (patch.approvalMode !== undefined) appSettings.approvalMode = readApprovalMode(patch.approvalMode);
  if (patch.approvalTimeoutMs !== undefined) appSettings.approvalTimeoutMs = readApprovalTimeoutMs(patch.approvalTimeoutMs);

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

  mkdirSync(join(projectDir, ".pi"), { recursive: true });
  writeJsonAtomic(filePath, settings);
  return readProjectRuntimeSettings(projectDir);
}

export function buildExecutionBoundaryPrompt(projectDir: string): string | undefined {
  const settings = readProjectRuntimeSettings(projectDir);
  if (settings.executionMode !== "project-isolated") return undefined;
  return [
    "文件访问范围：当前项目和已加入的共享文件。",
    `项目目录：${projectDir}`,
    "Pinory 使用文档、规则文件和已启用 Skill 的说明与程序资源可读取；这不扩大业务文件的访问范围。",
    "使用宿主 workspace 工具查询已加入的共享位置。共享不开放其他项目的相邻目录或私有数据。",
    "文件操作必须遵守宿主实时校验的范围和只读用途。范围以外的访问需要用户在权限与文件中调整，模型不能自行授权。"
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
