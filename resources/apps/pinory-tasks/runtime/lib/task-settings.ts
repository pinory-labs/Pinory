import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod/v4";
import { requireExtensionDataDirectory } from "../../../../extension-runtime/extension-data.ts";
import { getExtensionDataDirectories } from "../../../../extension-runtime/extension-context.ts";

export const APP_ID = "pinory-tasks";
export const MIN_TICK_INTERVAL_MS = 5_000;
const MAX_INTERVAL_MS = 365 * 24 * 60 * 60_000;
const heartbeatInterval = 15 * 60_000;
const dreamInterval = 24 * 60 * 60_000;
const heartbeatPrompt = [
  "你是 Pi 项目心跳巡检器，不是后台任务执行器。",
  "只检查计划任务运行状态、连续失败、反复跳过、梦境结果，以及确实需要用户注意的后台事项。",
  "没有需要用户处理的事情时，只输出 HEARTBEAT_OK。需要提醒时，输出一段简短、可执行的提醒。",
  "不要从旧聊天里脑补任务，不要执行重活，不要进行破坏性修改。"
].join("\n");
const dreamPrompt = [
  "你是 Pi 长期记忆治理器，不是聊天总结器。",
  "",
  "只根据本次任务消息里启用的梦境模式执行：",
  "- 整理记忆：检查已有 local/global 记忆，合并重复、冲突、过细的长期记忆。",
  "- 挖掘信息：从最近会话中提取稳定偏好、长期项目决策、可复用流程。",
  "",
  "每次梦境任务最多执行 3 条长期记忆写入、修改、合并或删除操作。优先使用当前项目已启用的长期记忆工具；没有可用记忆工具时跳过相关步骤，不要报错中断。",
  "不要记录临时排错细节、失败命令、日志、路径噪声，也不要记录 token、cookie、密码、私钥、API key 等敏感信息。",
  "无治理价值或无新增长期记忆时，输出一句简短说明。"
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
export const dreamSettingsPatchSchema = heartbeatSettingsPatchSchema.extend({ govern: z.boolean().optional(), discover: z.boolean().optional() });
const defaults = (intervalMs: number, prompt: string) => ({
  enabled: planFields.enabled.default(false), intervalMs: planFields.intervalMs.default(intervalMs),
  firstDelayMs: planFields.firstDelayMs.default(intervalMs), maxFailures: planFields.maxFailures.default(3),
  prompt: planFields.prompt.default(prompt), conditions: taskConditionsSchema.prefault({})
});
const taskSettingsSchema = z.object({
  heartbeat: z.object(defaults(heartbeatInterval, heartbeatPrompt)).strict().prefault({}),
  dream: z.object({ ...defaults(dreamInterval, dreamPrompt), govern: z.boolean().default(true), discover: z.boolean().default(false) }).strict().prefault({})
}).strict();
const patchSchema = z.object({ heartbeat: heartbeatSettingsPatchSchema.optional(), dream: dreamSettingsPatchSchema.optional() }).strict();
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
  return taskSettingsSchema.parse(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});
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
    heartbeat: mergePlan(settings.heartbeat, patch.heartbeat, heartbeatPrompt),
    dream: mergePlan(settings.dream, patch.dream, dreamPrompt)
  });
  const file = taskSettingsPath(projectDir);
  mkdirSync(dirname(file), { recursive: true });
  const stage = join(dirname(file), `${randomUUID()}.tmp`);
  try {
    writeFileSync(stage, JSON.stringify(normalized, null, 2) + "\n", "utf8");
    renameSync(stage, file);
  } finally { rmSync(stage, { force: true }); }
  return patch;
}
