import { createHash } from "node:crypto";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { normalizeContext } from "@earendil-works/pi-ai";
import type { Model, Api } from "@earendil-works/pi-ai";
import type { AgentSessionLike } from "./pi-types.ts";
import { estimateContextTokens, estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { recordInputCountingStatus } from "./input-counting-status.ts";
import { sdkHttpCount, sdkGoogleCount, type InputCountRequest } from "./provider-input-count.ts";

type Budget = { input: number; physical: number };
const policies = new WeakMap<ModelRuntime, Map<string, Budget>>();
const httpCountApis = new Set(["openai-responses", "anthropic-messages"]);
const keyFor = (model: Model<Api>) => `${model.provider}\0${model.id}`;

/** The user limit is an input budget; the catalog window also includes the reply. */
export function configureInputBudget(runtime: ModelRuntime, model: Model<Api>, input?: number, physical = model.contextWindow): void {
  let values = policies.get(runtime);
  if (!values) policies.set(runtime, values = new Map());
  if (input && input > 0) values.set(keyFor(model), { input, physical });
  else values.delete(keyFor(model));
}

export function getInputBudget(runtime: ModelRuntime, model: Model<Api>): number | undefined {
  return policies.get(runtime)?.get(keyFor(model))?.input;
}

export class InputBudgetExceeded extends Error {
  tokens: number;
  limit: number;
  constructor(tokens: number, limit: number) {
    super(`INPUT_BUDGET_EXCEEDED: 输入 ${tokens} token，预算 ${limit} token；未发送生成请求。`);
    this.tokens = tokens;
    this.limit = limit;
  }
}

type Stream = AgentSessionLike["agent"]["streamFunction"];
type BudgetStream = (model: Parameters<Stream>[0], context: Parameters<Stream>[1], options?: Parameters<Stream>[2] & { requestPurpose?: "summary" }) => ReturnType<Stream>;
type RequestCheck = (request: InputCountRequest) => Promise<void>;

/** Hashes only, no transcript cache. Repeated identical requests reuse their supplier count. */
export function createCountCache(now: () => number = Date.now) {
  const counts = new Map<string, { tokens: number; expires: number }>();
  const unavailable = new Map<string, { message: string; expires: number; failures: number }>();
  return async (request: Parameters<RequestCheck>[0]): Promise<number> => {
    const endpoint = `${request.model.api}\0${request.model.baseUrl}\0${request.model.provider}\0${request.model.id}`;
    const blocked = unavailable.get(endpoint);
    if (blocked && blocked.expires > now()) throw new Error(blocked.message);
    const digest = createHash("sha256").update(endpoint).update(JSON.stringify(request.payload)).digest("hex");
    const cached = counts.get(digest);
    if (cached && cached.expires > now()) return cached.tokens;
    let tokens: number;
    try {
      tokens = await request.countInputTokens();
      if (!Number.isSafeInteger(tokens) || tokens < 0) throw new Error("计数接口未返回有效的 token 总数");
    } catch (error) {
      const status = (error as { status?: number }).status;
      if ((error as Error).name === "AbortError") throw error;
      // One probe after the cooldown; never add a background model request.
      // A failed counter must not stall every subsequent tool continuation.
      const message = "当前地址暂不能提供完整输入计数，使用默认估算并预留余量；无法精确保证价格档位。";
      const failures = Math.min(4, (blocked?.failures ?? 0) + 1);
      const delay = [401, 403, 404, 405, 501].includes(status ?? 0) ? 60_000 : Math.min(30_000, 5_000 * 2 ** (failures - 1));
      if (!unavailable.has(endpoint) && unavailable.size >= 8) unavailable.delete(unavailable.keys().next().value!);
      unavailable.set(endpoint, { message, expires: now() + delay, failures });
      throw new Error(message, { cause: error });
    }
    if (counts.size >= 8) counts.delete(counts.keys().next().value!);
    unavailable.delete(endpoint);
    counts.set(digest, { tokens, expires: now() + 600_000 });
    return tokens;
  };
}

export function installInputBudgetPolicy(session: AgentSessionLike, runtime: ModelRuntime): void {
  session.agent.streamFunction = createInputBudgetStream(session.agent.streamFunction, {
    budget: model => policies.get(runtime)?.get(keyFor(model)),
    auth: (model, signal) => runtime.getAuth(model, { signal }),
    compact: (signal, model, summarizeAll) => session.compactForInputBudget(signal, model, summarizeAll),
    rebuild: async signal => {
      let messages = session.agent.state.messages.slice();
      if (session.agent.transformContext) messages = await session.agent.transformContext(messages, signal);
      return normalizeContext({ messages: await session.agent.convertToLlm(messages) });
    },
  });
}

export function createInputBudgetStream(stream: Stream, policy: {
  budget: (model: Model<Api>) => Budget | undefined;
  auth?: (model: Model<Api>, signal?: AbortSignal) => ReturnType<ModelRuntime["getAuth"]>;
  compact: (signal: AbortSignal | undefined, model: Model<Api>, summarizeAll?: boolean) => Promise<void>;
  rebuild: (signal?: AbortSignal) => Parameters<Stream>[1] | Promise<Parameters<Stream>[1]>;
}): BudgetStream {
  const count = createCountCache();
  return async (model, originalContext, options) => {
    const summary = options?.requestPurpose === "summary";
    const configured = policy.budget(model);
    // Recovery and manual summaries may pass the chat price ceiling. Only the
    // supplier physical window can require their input to be split into chunks.
    const physical = configured?.physical ?? model.contextWindow;
    const budget = summary ? { input: physical, physical } : configured;
    if (!budget) return stream(model, originalContext, options);
    let context = originalContext;
    for (let attempt = 0; attempt < 3; attempt++) {
      options?.signal?.throwIfAborted();
      let issue: Error | undefined;
      let checked = false;
      let release!: () => void;
      const ready = new Promise<void>(resolve => { release = resolve; });
      const check: RequestCheck = async request => {
        try {
          let tokens: number;
          let estimated = false;
          try {
            tokens = await count(request);
            recordInputCountingStatus(model.provider, model.id, { source: "sdk", note: "使用供应商 SDK 计数，包含缓存输入。" });
          } catch (error) {
            options?.signal?.throwIfAborted();
            estimated = true;
            // Pi uses a fixed image estimate. Base64 transport bytes must not be counted as text tokens.
            const textPayload = JSON.stringify(request.payload, function (key, value: unknown) {
              if (typeof value !== "string") return value;
              if (value.startsWith("data:") && value.includes(";base64,")) return "[image]";
              if (key === "data" && this && (this.type === "base64" || typeof this.mimeType === "string")) return "[image]";
              return value;
            });
            tokens = Math.max(estimateContextTokens(context).tokens, estimateTextTokens(textPayload));
            recordInputCountingStatus(model.provider, model.id, { source: "estimate", note: "当前接口不提供完整计数，使用默认估算并预留余量；无法精确保证价格档位。" });
          }
          const payload = request.payload as Record<string, unknown>;
          const config = payload.config as Record<string, unknown> | undefined;
          const output = Number(payload.max_completion_tokens ?? payload.max_output_tokens ?? payload.max_tokens
            ?? config?.maxCompletionTokens ?? config?.maxOutputTokens ?? config?.maxTokens ?? model.maxTokens ?? 0);
          const safety = estimated ? Math.max(4096, Math.ceil(budget.input * 0.05)) : 0;
          const limit = Math.min(budget.input, budget.physical > 0 ? budget.physical - output : budget.input) - safety;
          // Check the final body, including system/tool declarations, images and cached input.
          if (tokens > limit) throw new InputBudgetExceeded(tokens, limit);
          checked = true;
        } catch (error) { issue = error instanceof Error ? error : new Error(String(error)); throw error; }
        finally { release(); }
      };
      const fetch = options?.fetch ?? globalThis.fetch;
      let requestModel = model;
      const upstream = await stream(model, context, { ...options,
        ...(httpCountApis.has(model.api) ? { fetch: async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          const request = new Request(input, init);
          const url = new URL(request.url);
          if (request.method === "POST" && /\/(responses|messages)\/?$/.test(url.pathname)) {
            const payload = JSON.parse(await request.clone().text());
            await check({ model: requestModel, payload, countInputTokens: () => sdkHttpCount(request, payload, requestModel, fetch) });
          }
          return fetch(input, init);
        } } : {}),
        onPayload: async (payload, payloadModel) => {
          requestModel = payloadModel;
          const transformed = await options?.onPayload?.(payload, requestModel);
          const finalPayload = transformed === undefined ? payload : transformed;
          if (!httpCountApis.has(requestModel.api)) await check({ model: requestModel, payload: finalPayload,
            countInputTokens: async () => {
              if (requestModel.api === "google-generative-ai") {
                const resolved = !options?.apiKey ? await policy.auth?.(requestModel, options?.signal) : undefined;
                return sdkGoogleCount(requestModel, finalPayload as Record<string, unknown>, { ...options,
                  apiKey: options?.apiKey ?? resolved?.auth.apiKey,
                  headers: { ...resolved?.auth.headers, ...options?.headers } });
              }
              throw Object.assign(new Error("SDK has no counting API"), { status: 501 });
            } });
          return finalPayload;
        },
      });
      // Wait only for the count, never for the generated answer. Streaming starts immediately afterwards.
      await Promise.race([ready, upstream.result().then(() => {})]);
      if (!issue) {
        if (!checked) return upstream; // Authentication/provider failure before request preparation.
        return upstream;
      }
      await upstream.result();
      if (!(issue instanceof InputBudgetExceeded) || summary || attempt > 1) throw issue;
      // A single newest message/tool batch can be larger than the retained tail.
      // First use normal Pi compaction; only then allow a summary-only checkpoint.
      await policy.compact(options?.signal, model, attempt > 0);
      context = await policy.rebuild(options?.signal);
    }
    throw new Error("输入预算检查未完成，未发送请求。");
  };
}
