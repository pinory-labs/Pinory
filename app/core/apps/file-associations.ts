import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { isSettingsRecord } from "../extension-settings.ts";
import { readJsonFile, writeJsonAtomic } from "../json-file.ts";
import { fileAssociationsFileName, validFileType, type FileAssociations } from "../../shared/file-associations.ts";

function associationFile(projectDir: string, create = false): string | undefined {
  const directory = join(realpathSync(projectDir), ".pi");
  if (create) mkdirSync(directory, { recursive: true });
  try {
    if (!lstatSync(directory).isDirectory()) throw new Error("项目设置目录必须是真实目录");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && !create) return;
    throw error;
  }
  const file = join(directory, fileAssociationsFileName);
  try {
    if (!lstatSync(file).isFile()) throw new Error("打开方式设置必须是普通文件");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return file;
}

export function readFileAssociations(projectDir: string): FileAssociations {
  const file = associationFile(projectDir);
  return validateFileAssociations((file && readJsonFile(file)) ?? {});
}
export function validateFileAssociations(value: unknown): FileAssociations {
  if (!isSettingsRecord(value) || Object.keys(value).length > 500) throw new Error("默认打开方式无效");
  const entries = Object.entries(value);
  if (entries.some(([type, key]) => !validFileType(type) || typeof key !== "string" || !/^[a-z0-9][a-z0-9._-]*:[a-z0-9][a-z0-9._-]*$/i.test(key))) throw new Error("默认打开方式无效");
  return Object.fromEntries(entries) as FileAssociations;
}
export function updateFileAssociations(projectDir: string, patch: unknown) {
  if (!isSettingsRecord(patch)) throw new Error("默认打开方式无效");
  const next = { ...readFileAssociations(projectDir) };
  for (const [type, key] of Object.entries(patch)) { if (!validFileType(type)) throw new Error("文件类型无效"); if (key === null) delete next[type]; else next[type] = key as string; }
  validateFileAssociations(next);
  writeJsonAtomic(associationFile(projectDir, true)!, next);
  return next;
}
