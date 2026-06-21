import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type DirectoryRestrictionMode = "unrestricted" | "project";

export type ProjectRuntimeSettings = {
  directoryRestriction: DirectoryRestrictionMode;
};

type SettingsRecord = Record<string, unknown>;

const namespaceKey = "piagentui";

export function readProjectRuntimeSettings(projectDir: string): ProjectRuntimeSettings {
  const settings = readSettingsRecord(projectSettingsPath(projectDir));
  const appSettings = readRecord(settings[namespaceKey]);
  return {
    directoryRestriction: readDirectoryRestrictionMode(appSettings.directoryRestriction)
  };
}

export function writeProjectRuntimeSettings(
  projectDir: string,
  patch: Partial<ProjectRuntimeSettings>
): ProjectRuntimeSettings {
  const filePath = projectSettingsPath(projectDir);
  const settings = readSettingsRecord(filePath);
  const appSettings = { ...readRecord(settings[namespaceKey]) };

  if (patch.directoryRestriction !== undefined) {
    const mode = readDirectoryRestrictionMode(patch.directoryRestriction);
    if (mode === "unrestricted") {
      delete appSettings.directoryRestriction;
    } else {
      appSettings.directoryRestriction = mode;
    }
  }

  if (Object.keys(appSettings).length > 0) {
    settings[namespaceKey] = appSettings;
  } else {
    delete settings[namespaceKey];
  }

  mkdirSync(join(projectDir, ".pi"), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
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

function projectSettingsPath(projectDir: string): string {
  return join(projectDir, ".pi", "settings.json");
}

function readSettingsRecord(filePath: string): SettingsRecord {
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    return readRecord(parsed);
  } catch {
    return {};
  }
}

function readRecord(value: unknown): SettingsRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as SettingsRecord : {};
}
