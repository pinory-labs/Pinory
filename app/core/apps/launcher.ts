import { join } from "node:path";
import { readJsonFile, writeJsonAtomic } from "../json-file.ts";
import { isSettingsRecord } from "../extension-settings.ts";
import { applyAppLauncherChanges, defaultAppLauncherPreferences, type AppLauncherPreferences, type AppLauncherChange } from "../../shared/app-launcher.ts";

const file = (projectDir: string) => join(projectDir, ".pi", "app-launcher.json");
const validKey = (key: unknown): key is string => typeof key === "string" && key.length <= 256 && /^[a-z0-9][a-z0-9._-]*:[a-z0-9][a-z0-9._-]*$/i.test(key);
function keys(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 1024 || !value.every(validKey)) throw new Error("常用应用列表无效");
  return [...new Set(value)];
}
function view(value: unknown): AppLauncherPreferences["view"] {
  if (value !== "list" && value !== "icons") throw new Error("应用显示方式无效");
  return value;
}
function validate(value: unknown): AppLauncherPreferences {
  if (!isSettingsRecord(value)) throw new Error("常用应用设置无效");
  return { pinnedKeys: keys(value.pinnedKeys), orderKeys: keys(value.orderKeys), view: view(value.view) };
}
export function readAppLauncherPreferences(projectDir: string): AppLauncherPreferences {
  const saved = readJsonFile(file(projectDir));
  return saved === undefined ? defaultAppLauncherPreferences() : validate(saved);
}
export function updateAppLauncherPreferences(projectDir: string, changes: unknown): AppLauncherPreferences {
  if (!Array.isArray(changes) || !changes.length || changes.length > 64) throw new Error("常用应用设置修改无效");
  const operations: AppLauncherChange[] = changes.map(change => {
    if (!isSettingsRecord(change)) throw new Error("常用应用设置修改无效");
    if (change.type === "pin" && validKey(change.key) && typeof change.pinned === "boolean") return { type: "pin", key: change.key, pinned: change.pinned };
    if (change.type === "order") return { type: "order", keys: keys(change.keys) };
    if (change.type === "view") return { type: "view", view: view(change.view) };
    throw new Error("常用应用设置修改无效");
  });
  // Synchronous read/merge/atomic write prevents parallel clients from losing
  // unrelated pins. These UI settings never restart extensions or Agent sessions.
  const next = validate(applyAppLauncherChanges(readAppLauncherPreferences(projectDir), operations));
  writeJsonAtomic(file(projectDir), next);
  return next;
}
