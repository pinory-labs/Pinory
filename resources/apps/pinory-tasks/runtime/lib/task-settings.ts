import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod/v4";
import { requireExtensionDataDirectory } from "../../../../extension-runtime/extension-data.ts";
import { getExtensionDataDirectories } from "../../../../extension-runtime/extension-context.ts";
import { notifyAppDataChanged } from "../../../../extension-runtime/app-data-changed.ts";

export const APP_ID = "pinory-tasks";
export const MIN_TICK_INTERVAL_MS = 5_000;
const MAX_INTERVAL_MS = 365 * 24 * 60 * 60_000;
const heartbeatInterval = 15 * 60_000;
const heartbeatPrompt = [
  "你是 Pi 项目心跳巡检器，不是后台任务执行器。",
  "只检查计划任务运行状态、连续失败、反复跳过，以及确实需要用户注意的后台事项。",
  "没有需要用户处理的事情时，只输出 HEARTBEAT_OK。需要提醒时，输出一段简短、可执行的提醒。",
  "不要从旧聊天里脑补任务，不要执行重活，不要进行破坏性修改。"
].join("\n");

const time = z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/);
const lines = z.array(z.string().trim().min(1));
export const taskConditionsSchema = z.object({
  onlyWhenIdle: z.boolean().optional(),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).optional(),
  timeWindows: z.array(z.object({ start: time, end: time }).strict()).optional(),
  requireFiles: lines.optional(), skipIfFilesExist: lines.optional(),
  requireEnv: lines.optional(), skipIfEnv: lines.optional(),
  retryAfterMs: z.number().int().min(MIN_TICK_INTERVAL_MS).max(30 * 24 * 60 * 60_000).optional()
}).strict();
const planFields = {
  enabled: z.boolean(), intervalMs: z.number().int().min(MIN_TICK_INTERVAL_MS).max(MAX_INTERVAL_MS),
  firstDelayMs: z.number().int().min(0).max(MAX_INTERVAL_MS), maxFailures: z.number().int().min(0).max(100),
  prompt: z.string().trim().min(1), conditions: taskConditionsSchema
};
export const heartbeatSettingsPatchSchema = z.object(planFields).partial().extend({ resetPrompt: z.boolean().optional() }).strict();
const defaults = (intervalMs: number, prompt: string) => ({
  enabled: planFields.enabled.default(false), intervalMs: planFields.intervalMs.default(intervalMs),
  firstDelayMs: planFields.firstDelayMs.default(intervalMs), maxFailures: planFields.maxFailures.default(3),
  prompt: planFields.prompt.default(prompt), conditions: taskConditionsSchema.prefault({})
});
const taskSettingsSchema = z.object({
  heartbeat: z.object(defaults(heartbeatInterval, heartbeatPrompt)).strict().prefault({})
}).strict();
const patchSchema = z.object({ heartbeat: heartbeatSettingsPatchSchema.optional() }).strict();
export type TaskConditions = z.infer<typeof taskConditionsSchema>;
export type TaskSettings = z.infer<typeof taskSettingsSchema>;
export type TaskSettingsPatch = z.infer<typeof patchSchema>;

export function dataDir(projectDir: string): string {
  return requireExtensionDataDirectory(getExtensionDataDirectories(APP_ID, resolve(projectDir), "app"), "project");
}
export function taskSettingsPath(projectDir: string): string {
  return join(dataDir(projectDir), "settings.json");
}
export function readTaskSettings(projectDir: string): TaskSettings {
  const file = taskSettingsPath(projectDir);
  const stored = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  if (stored && typeof stored === "object") delete stored.dream;
  return taskSettingsSchema.parse(stored);
}

/** Validate the whole update before replacing the App-owned settings file. */
export function writeTaskSettings(projectDir: string, input: unknown): TaskSettingsPatch {
  const patch = patchSchema.parse(input);
  const settings = readTaskSettings(projectDir);
  const mergePlan = (current: TaskSettings["heartbeat"], change: TaskSettingsPatch["heartbeat"], defaultPrompt: string) => {
    const { resetPrompt, ...fields } = change ?? {};
    return { ...current, ...fields, prompt: resetPrompt ? defaultPrompt : fields.prompt ?? current.prompt };
  };
  const normalized = taskSettingsSchema.parse({
    heartbeat: mergePlan(settings.heartbeat, patch.heartbeat, heartbeatPrompt)
  });
  const file = taskSettingsPath(projectDir);
  mkdirSync(dirname(file), { recursive: true });
  const stage = join(dirname(file), `${randomUUID()}.tmp`);
  try {
    writeFileSync(stage, JSON.stringify(normalized, null, 2) + "\n", "utf8");
    renameSync(stage, file);
  } finally { rmSync(stage, { force: true }); }
  notifyAppDataChanged(APP_ID, projectDir);
  return patch;
}
