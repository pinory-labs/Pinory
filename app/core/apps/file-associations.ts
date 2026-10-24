import { join } from "node:path";
import { agentDir } from "../paths.ts";
import { readSettingsRecord, isSettingsRecord } from "../extension-settings.ts";
import { writeJsonAtomic } from "../json-file.ts";
import { validFileType, type FileAssociations } from "../../shared/file-associations.ts";
export function readFileAssociations(settingsFile = join(agentDir, "settings.json")): FileAssociations {
  const value = readSettingsRecord(settingsFile).fileAssociations;
  return validateFileAssociations(value ?? {});
}
export function validateFileAssociations(value: unknown): FileAssociations {
  if (!isSettingsRecord(value) || Object.keys(value).length > 500) throw new Error("默认打开方式无效");
  const entries = Object.entries(value);
  if (entries.some(([type, key]) => !validFileType(type) || typeof key !== "string" || !/^[a-z0-9][a-z0-9._-]*:[a-z0-9][a-z0-9._-]*$/i.test(key))) throw new Error("默认打开方式无效");
  return Object.fromEntries(entries) as FileAssociations;
}
export function updateFileAssociations(patch: unknown, settingsFile = join(agentDir, "settings.json")) {
  if (!isSettingsRecord(patch)) throw new Error("默认打开方式无效");
  const next = { ...readFileAssociations(settingsFile) };
  for (const [type, key] of Object.entries(patch)) { if (!validFileType(type)) throw new Error("文件类型无效"); if (key === null) delete next[type]; else next[type] = key as string; }
  validateFileAssociations(next);
  const settings = readSettingsRecord(settingsFile);
  settings.fileAssociations = next;
  writeJsonAtomic(settingsFile, settings);
  return next;
}
