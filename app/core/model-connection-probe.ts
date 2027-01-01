import type { Api, Model, ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { chatProtocolDefaults, resolveChatRequestHeaders } from "../shared/chat-protocol-defaults.ts";
import { resolveModelConnection } from '../shared/model-connections.ts';
import { strictToolCompatKey, supportedApis } from "./model-config-values.ts";
import { modelRequestTransport, redactModelSecrets } from "./model-request-boundary.ts";
import type { UiModelConfigModel } from "./model-config.ts";
const toolProbeMaxTokens = 512;

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }

export type TestProviderModelInput = {
  testKind?: 'generation' | 'tools';
  profile?: string;
  provider: string;
  baseUrl: string;
  apiKey: string;
  modelId: string;
  api: string;
  authHeader: boolean;
  strictTools: boolean;
  developerRoleMode: UiModelConfigModel["developerRoleMode"];
  maxTokensField: UiModelConfigModel["maxTokensField"];
  sessionAffinityFormat: UiModelConfigModel["sessionAffinityFormat"];
};

export type TestProviderModelResult = {
  testKind?: 'generation' | 'tools';
  checkedAt?: string;
  ok: boolean;
  message: string;
  latencyMs: number;
  status?: number;
};

export async function testProviderModel(input: TestProviderModelInput): Promise<TestProviderModelResult> {
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, "");
  const apiKey = input.apiKey.trim();
  const modelId = input.modelId.trim();
  const api = input.api.trim();
  if (!baseUrl) throw new Error("baseUrl 不能为空");
  if (!apiKey) throw new Error("An unsaved connection test requires its own API key");
  if (!modelId) throw new Error("模型 ID 不能为空");
  if (!supportedApis.has(api)) throw new Error(`api 必须是 ${Array.from(supportedApis).join(" / ")}`);

  const compat = buildModelTestCompat(input);
  const model = {
    id: modelId, name: modelId, api: api as Api, provider: input.provider.trim() || "pinory-model-test",
    baseUrl, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000, maxTokens: toolProbeMaxTokens, ...(Object.keys(compat).length > 0 ? { compat } : {})
  } as Model<Api>;
  const { completeSimple } = await import("@earendil-works/pi-ai/compat");
  return runProbe(model, input, completeSimple, {
    apiKey,
    headers: resolveChatRequestHeaders(resolveModelConnection({ profile: input.profile, baseUrl, api }), apiKey, input.authHeader && apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  });
}

export function testSavedModel(runtime: ModelRuntime, model: Model<Api>, input: Pick<TestProviderModelInput, 'testKind' | 'strictTools'>) {
  return runProbe(model, input, runtime.completeSimple.bind(runtime));
}

async function runProbe(model: Model<Api>, input: Pick<TestProviderModelInput, 'testKind' | 'strictTools'>,
  completeSimple: ModelRuntime['completeSimple'], auth?: Pick<ModelsSimpleStreamOptions, 'apiKey' | 'headers'>): Promise<TestProviderModelResult> {
  const started = Date.now();
  const testKind = input.testKind ?? (input.strictTools ? 'tools' : 'generation');
  // Some providers count reasoning against the output budget before emitting a tool call.
  const budget = testKind === 'tools' ? toolProbeMaxTokens : auth ? 8 : 64;
  const maxTokens = Math.min(model.maxTokens || budget, budget);
  const resultDetails = { testKind, checkedAt: new Date().toISOString() };
  const controller = new AbortController();
  let timedOut = false;
  let status: number | undefined;
  const requestFetch = modelRequestTransport(model.baseUrl);
  const safe = (value: string) => trimForDisplay(redactModelSecrets(value, [auth?.apiKey]));
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 30000);
  try {
    const { Type } = await import("typebox");
    const strictTool = testKind === 'tools'
      ? {
        name: "pinory_model_test",
        description: "Return the requested test value.",
        parameters: Type.Object({ value: Type.String() }, { additionalProperties: false }),
        ...(input.strictTools ? { constrainedSampling: { type: "json_schema", strict: "prefer" } as const } : {})
      }
      : undefined;
    const message = await completeSimple(model, {
      messages: [{
        role: "user",
        content: strictTool
          ? "Call pinory_model_test with value ok. Do not answer with plain text."
          : "Reply exactly: ok",
        timestamp: Date.now()
      }],
      ...(strictTool ? { tools: [strictTool] } : {})
    }, {
      ...auth,
      signal: controller.signal,
      ...(model.api === "google-generative-ai"
        ? { fetch: requestFetch }
        : {
          async fetch(request: RequestInfo | URL, init?: RequestInit) {
            const response = await requestFetch(request, init);
            status = response.status;
            return response;
          }
        }),
      maxTokens,
      maxRetries: 0,
      timeoutMs: 30000,
      onResponse(response) {
        status = response.status;
      }
    });
    const latencyMs = Date.now() - started;
    if (message.stopReason === "error" || message.stopReason === "aborted") {
      const errorMessage = message.errorMessage || (timedOut ? "测试超时（30 秒）" : "模型请求失败");
      status ??= extractHttpStatus(errorMessage);
      return {
        ...resultDetails,
        ok: false,
        status,
        latencyMs,
        message: safe(errorMessage)
      };
    }
    const assistantText = message.content
      .filter((item): item is Extract<typeof item, { type: "text" }> => item.type === "text")
      .map((item) => item.text)
      .join(" ");
    const returnedToolCall = message.content.some((item) => item.type === "toolCall" && item.name === strictTool?.name && item.arguments.value === 'ok');
    const ok = testKind === 'tools' ? returnedToolCall : !!assistantText.trim();
    if (!ok && message.stopReason === "length") {
      return { ...resultDetails, ok, status, latencyMs,
        message: `模型输出被截断（测试请求上限 ${maxTokens} token），未获得完整测试结果，无法判断模型是否支持${testKind === 'tools' ? '工具调用' : '文字生成'}` };
    }
    return {
      ...resultDetails,
      ok,
      status,
      latencyMs,
      message: testKind === 'tools'
        ? returnedToolCall ? `${input.strictTools ? '严格工具请求' : '工具调用'}成功，模型返回了有效参数；未执行工具` : '请求已被接受，但模型没有返回符合测试要求的工具参数'
        : assistantText.trim() ? `文字生成成功：${safe(assistantText)}` : '请求已被接受，但没有返回文字内容'
    };
  } catch (error) {
    status ??= extractProviderErrorStatus(error);
    return {
      ...resultDetails,
      ok: false,
      status,
      latencyMs: Date.now() - started,
      message: timedOut ? "测试超时（30 秒）" : safe(error instanceof Error ? error.message : String(error))
    };
  } finally {
    clearTimeout(timeout);
  }
}

function extractProviderErrorStatus(error: unknown): number | undefined {
  if (error instanceof Error) {
    const status = extractHttpStatus(error.message);
    if (status !== undefined) return status;
  }
  if (!isRecord(error)) return undefined;
  if (typeof error.status === "number") return error.status;
  const cause = error.cause;
  if (isRecord(cause) && typeof cause.status === "number") return cause.status;
  return cause instanceof Error ? extractHttpStatus(cause.message) : undefined;
}

function extractHttpStatus(value: string): number | undefined {
  const match = value.match(/(?:^|\D)([45]\d{2})(?:\D|$)/);
  return match ? Number(match[1]) : undefined;
}

function buildModelTestCompat(input: TestProviderModelInput): Record<string, unknown> {
  const compat: Record<string, unknown> = { ...chatProtocolDefaults({ profile: input.profile, baseUrl: input.baseUrl, api: input.api }, { id: input.modelId, reasoning: false }).compat };
  if (input.developerRoleMode === "supported") compat.supportsDeveloperRole = true;
  if (input.developerRoleMode === "unsupported") compat.supportsDeveloperRole = false;
  if (input.maxTokensField) compat.maxTokensField = input.maxTokensField;
  if (input.sessionAffinityFormat) compat.sessionAffinityFormat = input.sessionAffinityFormat;
  if (input.strictTools) compat[strictToolCompatKey(input.api)] = true;
  else compat[strictToolCompatKey(input.api)] = false;
  return compat;
}

function trimForDisplay(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > 240 ? `${normalized.slice(0, 240)}...` : normalized;
}
