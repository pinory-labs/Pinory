import { join } from "node:path";
import { complete, type Api, type AssistantMessage, type Message, type Model } from "@earendil-works/pi-ai";
import { AuthStorage, ModelRegistry } from "@earendil-works/pi-coding-agent";
import { getPiAgentUIHostApi } from "../../../plugin-runtime/piagentui-host.ts";
import { inferPiTaskDraft, normalizePiTaskDraft, type UiTaskDraft } from "./task-config.ts";

type PreferredTaskDraftModel = {
  provider?: string;
  modelId?: string;
};

type JsonObject = Record<string, unknown>;

const TASK_DRAFT_SYSTEM_PROMPT = [
  "你是 PiAgentUI 的任务语义转换器，只把用户的一句话转换成任务草案，不执行任务，不写入数据。",
  "只输出一个 JSON 对象，不要 Markdown，不要解释。",
  "字段固定为：title, mode, scheduleKind, onceAt, everyMs, firstDelayMs, schedulePreset, cronExpr, cronTz, delivery, channelTarget, executionMode, loopMaxSteps, loopMaxMinutes, prompt, confidence, notes。",
  "mode 只能是 todo、reminder、agent。",
  "todo 表示普通待办，不提醒也不执行。",
  "reminder 表示到点提醒用户，不执行 agent。",
  "agent 表示需要 PiAgent 在后台按时间执行，只有用户明确要求自动执行、检查、整理、总结、生成、更新、运行时才使用。",
  "scheduleKind 只能是 none、once、interval、preset、cron。",
  "onceAt 必须是 ISO 8601 时间；没有一次性时间就用空字符串。",
  "everyMs 和 firstDelayMs 必须是毫秒数字；不适用时用 null。",
  "schedulePreset 只能是 every-morning、every-evening、hourly、weekdays、weekly、monthly 或空字符串；只在 scheduleKind=preset 使用。",
  "cronExpr 是 5 段 cron 表达式；只在 scheduleKind=cron 使用，否则为空字符串。",
  "cronTz 是可选时区，例如 Asia/Shanghai；无法确定时用空字符串。",
  "常见时间优先用 preset；复杂时间用 cron。例如每月第一个周三 09:00 用 cronExpr=0 9 1-7 * 3。",
  "delivery 只能是 headless、current-session、new-session、channel、none。agent 默认 headless，reminder 默认 channel，todo 默认 none。",
  "channelTarget 是提醒通道 ID；无法确定时用空字符串，由用户确认时选择。",
  "executionMode 只能是 single、loop。默认 single；只有任务明确需要持续排查、失败后继续、直到完成/通过/找到原因时才用 loop。",
  "loopMaxSteps 默认 5，范围 1-20；loopMaxMinutes 默认 15，范围 1-180。非 loop 也必须输出默认值。",
  "prompt 只在 mode=agent 时填写，写清楚后台要执行什么；其他模式为空字符串。",
  "confidence 只能是 low、medium、high。",
  "如果语义不确定，优先输出 mode=todo、confidence=low，并在 notes 写明需要用户确认。",
  "不要把 token、密码、API key、cookie、私钥等敏感内容写进标题或执行提示。"
].join("\n");

export async function createTaskDraft(text: string, preferredModel?: PreferredTaskDraftModel): Promise<UiTaskDraft> {
  const normalizedText = text.trim();
  if (!normalizedText) throw new Error("任务内容不能为空");
  try {
    return normalizePiTaskDraft(await createAiTaskDraft(normalizedText, preferredModel));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return inferPiTaskDraft(normalizedText, `AI 转换失败，已用本地规则生成低置信度草案：${message}`);
  }
}

async function createAiTaskDraft(text: string, preferredModel: PreferredTaskDraftModel | undefined): Promise<UiTaskDraft> {
  const api = getPiAgentUIHostApi("pi-tasks");
  const authStorage = AuthStorage.create(join(api.paths.agentDir, "auth.json"));
  const modelRegistry = ModelRegistry.create(authStorage, api.paths.globalModelsFile);
  const model = selectModel(modelRegistry, preferredModel);
  if (!model) throw new Error("没有可用模型");
  const auth = await modelRegistry.getApiKeyAndHeaders(model);
  if (!auth.ok) throw new Error(auth.error);
  if (!auth.apiKey && !auth.headers) throw new Error(`模型 ${model.provider}/${model.id} 没有可用 API Key`);

  const now = new Date();
  const userMessage: Message = {
    role: "user",
    content: [{
      type: "text",
      text: [
        `当前时间：${formatLocalTime(now)}（Asia/Shanghai）`,
        `当前 UTC：${now.toISOString()}`,
        "",
        "用户输入：",
        text
      ].join("\n")
    }],
    timestamp: Date.now()
  };

  const response = await complete(
    model,
    {
      systemPrompt: TASK_DRAFT_SYSTEM_PROMPT,
      messages: [userMessage]
    },
    {
      apiKey: auth.apiKey,
      headers: auth.headers,
      maxTokens: 800,
      temperature: 0,
      signal: AbortSignal.timeout(45_000)
    }
  );
  if (response.stopReason === "error" || response.stopReason === "aborted") {
    throw new Error(response.errorMessage ?? `模型返回 ${response.stopReason}`);
  }

  const parsed = parseJsonObject(extractAssistantText(response.content));
  return normalizeAiDraft(parsed, text);
}

function selectModel(modelRegistry: ModelRegistry, preferredModel: PreferredTaskDraftModel | undefined): Model<Api> | undefined {
  if (preferredModel?.provider && preferredModel.modelId) {
    const selected = modelRegistry.find(preferredModel.provider, preferredModel.modelId);
    if (selected && modelRegistry.hasConfiguredAuth(selected)) return selected;
  }
  return modelRegistry.getAvailable()[0];
}

function normalizeAiDraft(value: JsonObject, originalText: string): UiTaskDraft {
  const scheduleKind = readScheduleKind(value.scheduleKind);
  const mode = readMode(value.mode, scheduleKind);
  const onceAt = scheduleKind === "once" ? normalizeOnceAt(value.onceAt) : "";
  const everyMs = scheduleKind === "interval" ? readPositiveNumber(value.everyMs) : null;
  const firstDelayMs = scheduleKind === "interval" ? readNonNegativeNumber(value.firstDelayMs) ?? everyMs : null;
  const schedulePreset = scheduleKind === "preset" ? readSchedulePreset(value.schedulePreset) : "";
  const cronExpr = scheduleKind === "cron" ? readString(value.cronExpr, "") : "";
  const cronTz = scheduleKind === "cron" ? readString(value.cronTz, "") : "";
  return {
    source: "ai",
    originalText,
    title: readString(value.title, originalText),
    mode,
    scheduleKind,
    onceAt,
    everyMs,
    firstDelayMs,
    schedulePreset,
    cronExpr,
    cronTz,
    delivery: readDelivery(value.delivery, mode),
    channelTarget: readChannelTarget(value.channelTarget, mode),
    executionMode: readExecutionMode(value.executionMode, mode),
    loopMaxSteps: readBoundedInteger(value.loopMaxSteps, 5, 1, 20),
    loopMaxMinutes: readBoundedInteger(value.loopMaxMinutes, 15, 1, 180),
    prompt: mode === "agent" ? readString(value.prompt, originalText) : "",
    confidence: value.confidence === "high" || value.confidence === "medium" ? value.confidence : "low",
    notes: readNotes(value.notes)
  };
}

function readMode(value: unknown, scheduleKind: UiTaskDraft["scheduleKind"]): UiTaskDraft["mode"] {
  if (value === "agent" || value === "reminder" || value === "todo") return value;
  return scheduleKind === "none" ? "todo" : "reminder";
}

function readScheduleKind(value: unknown): UiTaskDraft["scheduleKind"] {
  if (value === "once" || value === "interval" || value === "preset" || value === "cron") return value;
  return "none";
}

function readDelivery(value: unknown, mode: UiTaskDraft["mode"]): UiTaskDraft["delivery"] {
  if (value === "headless" || value === "current-session" || value === "new-session" || value === "channel" || value === "none") return value;
  if (mode === "agent") return "headless";
  if (mode === "reminder") return "channel";
  return "none";
}

function readChannelTarget(value: unknown, mode: UiTaskDraft["mode"]): UiTaskDraft["channelTarget"] {
  if (mode !== "reminder") return "";
  return typeof value === "string" ? value.trim() : "";
}

function readExecutionMode(value: unknown, mode: UiTaskDraft["mode"]): UiTaskDraft["executionMode"] {
  return mode === "agent" && value === "loop" ? "loop" : "single";
}

function normalizeOnceAt(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) return "";
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : "";
}

function readPositiveNumber(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : null;
}

function readBoundedInteger(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(number)));
}

function readNonNegativeNumber(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : null;
}

function readSchedulePreset(value: unknown): UiTaskDraft["schedulePreset"] {
  if (value === "every-morning" || value === "every-evening" || value === "hourly" || value === "weekdays" || value === "weekly" || value === "monthly") return value;
  return "";
}

function readString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function readNotes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim()).slice(0, 5);
}

function extractAssistantText(content: AssistantMessage["content"]): string {
  return content
    .filter((item): item is { type: "text"; text: string } => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("\n")
    .trim();
}

function parseJsonObject(text: string): JsonObject {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : extractJsonCandidate(trimmed);
  const parsed = JSON.parse(candidate) as unknown;
  if (!isObject(parsed)) throw new Error("AI 没有返回任务草案对象");
  return parsed;
}

function extractJsonCandidate(text: string): string {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("AI 没有返回 JSON");
  return text.slice(start, end + 1);
}

function formatLocalTime(date: Date): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).format(date);
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
